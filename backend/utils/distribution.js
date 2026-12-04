// Distribución: un CRM para los clientes de producto de cada distribuidor.
//
//   · Cada persona guarda a sus clientes, lo que compraron (producto y cantidad) y cuándo les llega.
//   · Con la fecha de llegada se programan los toques ideales: día 1, 3, 7, 14, 21 y 28 (para lograr relación y recompra).
//     También puede crear toques propios. Cada toque trae un mensaje preestablecido por día y por producto
//     (utils/distribution_messages.js) que se envía por WhatsApp o, si el cliente tiene correo, también por correo
//     (a mano o automático; utils/distribution_mail.js).
//   · Ve cuántos clientes y productos distribuye cada persona de su genealogía que aceptó compartir sus datos
//     (solo cifras: nunca los nombres ni teléfonos de los clientes de otra persona).
//   · Calcula un aproximado del BV mensual si todo el equipo diera el seguimiento ideal a cada cliente.
//
// El BV de cada producto lo mantiene el Líder Supremo (no es público): sin BV el cálculo muestra unidades, no volumen.
// El esquema se asegura solo al cargar el módulo (las migraciones no corren al arrancar).
const db = require('../db');
const B = require('./brand');
const { localDate } = require('./tz');
const M = require('./distribution_messages');

const MARKETS = { US: 'Estados Unidos', CA: 'Canadá', CO: 'Colombia', MX: 'México' };
const TOUCH_DAYS = M.TOUCH_DAYS;                            // seguimiento ideal (1, 3, 7, 14, 21 y 28), contado desde que le llega el producto
const ACTIVE_WINDOW_DAYS = 60;                              // cliente activo: compró en los últimos 60 días
const MAX_CUSTOMERS = 2000;
const STALE_DAYS = 7;                                       // un toque con más de 7 días de atraso al crear el pedido ya no se programa
const MAX_ITEMS = 20;
const DEFAULT_RATES = { ideal: 0.6, baseline: 0.25 };       // supuestos de recompra mensual (editables por la persona)
const MIN_OBSERVED = 15;                                    // pedidos mínimos por grupo para usar la tasa real
// Recompra según el producto: el toque de recompra (day_offset 28) se programa LEAD_DAYS antes de que se le acabe
// el producto (lo que dura 1 unidad × cantidad; si compró varios, el primero que se acaba). Sin dato: día 28.
const REORDER_DAY = 28;
const LEAD_DAYS = 5;                                        // un pedido nuevo toma unos días en llegar
const MIN_CYCLE = 7;
const MAX_CYCLE = 365;
const MIN_REORDER = 5;
const WARM_DAYS = 3;                                        // «Abrieron tu correo»: aperturas y clics de los últimos 3 días

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS dist_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS dist_product_markets (
      product_id INTEGER NOT NULL REFERENCES dist_products(id) ON DELETE CASCADE, market TEXT NOT NULL, bv REAL,
      PRIMARY KEY (product_id, market));
    CREATE TABLE IF NOT EXISTS dist_customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL, phone TEXT, email TEXT, market TEXT NOT NULL, notes TEXT,
      archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_dist_customers_owner ON dist_customers(owner_id, archived);
    CREATE TABLE IF NOT EXISTS dist_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES dist_customers(id) ON DELETE CASCADE,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ordered_on TEXT NOT NULL, arrival_date TEXT NOT NULL, notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_dist_orders_owner ON dist_orders(owner_id, ordered_on);
    CREATE INDEX IF NOT EXISTS idx_dist_orders_customer ON dist_orders(customer_id);
    CREATE TABLE IF NOT EXISTS dist_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL REFERENCES dist_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES dist_products(id), qty INTEGER NOT NULL DEFAULT 1, bv_each REAL);
    CREATE INDEX IF NOT EXISTS idx_dist_items_order ON dist_order_items(order_id);
    CREATE TABLE IF NOT EXISTS dist_touches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      customer_id INTEGER NOT NULL REFERENCES dist_customers(id) ON DELETE CASCADE,
      order_id INTEGER REFERENCES dist_orders(id) ON DELETE CASCADE,
      day_offset INTEGER, due_on TEXT NOT NULL, done_at TEXT, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_dist_touches_owner ON dist_touches(owner_id, done_at, due_on);
    CREATE TABLE IF NOT EXISTS dist_goals (
      owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, month_bv_goal REAL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS dist_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS dist_templates (
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, day INTEGER NOT NULL,
      subject TEXT, whatsapp TEXT, body TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_id, day));
  `);
  const addColumn = (table, col, ddl) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`); };
  addColumn('dist_customers', 'email_touches', 'INTEGER NOT NULL DEFAULT 1');   // 1 = se le envían los toques por correo
  addColumn('dist_customers', 'unsub_token', 'TEXT');                           // enlace de baja del cliente
  addColumn('dist_touches', 'emailed_at', 'TEXT');                              // cuándo se le envió por correo
  addColumn('dist_touches', 'done_via', 'TEXT');                                // 'email' si el correo cerró el toque
  addColumn('dist_touches', 'email_attempts', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('dist_touches', 'email_error', 'TEXT');
  addColumn('dist_touches', 'custom_message', 'TEXT');                          // texto de WhatsApp ajustado para este toque
  // Seguimiento del correo de cada toque (lo actualiza el aviso de Resend: utils/seguimiento_webhook.js).
  addColumn('dist_touches', 'resend_id', 'TEXT');
  addColumn('dist_touches', 'delivered_at', 'TEXT');
  addColumn('dist_touches', 'opened_at', 'TEXT');
  addColumn('dist_touches', 'open_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('dist_touches', 'clicked_at', 'TEXT');
  addColumn('dist_touches', 'click_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('dist_touches', 'bounced_at', 'TEXT');
  addColumn('dist_touches', 'bounce_type', 'TEXT');
  addColumn('dist_touches', 'complained_at', 'TEXT');
  addColumn('dist_touches', 'warm_seen_at', 'TEXT');                            // «ya le escribí» en «Abrieron tu correo»
  db.exec('CREATE INDEX IF NOT EXISTS idx_dist_touches_resend ON dist_touches(resend_id)');
  // Recompra según el producto: cuántos días dura 1 unidad (lo define el Líder Supremo) y el ciclo de cada pedido.
  addColumn('dist_products', 'duration_days', 'INTEGER');
  addColumn('dist_orders', 'cycle_days', 'INTEGER');                            // null = sin dato: recompra al día 28
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_dist_customers_unsub ON dist_customers(unsub_token)');
  db.prepare('SELECT id FROM dist_customers WHERE unsub_token IS NULL').all()
    .forEach((r) => db.prepare('UPDATE dist_customers SET unsub_token = ? WHERE id = ?').run(newToken(), r.id));
}
const newToken = () => require('crypto').randomBytes(16).toString('hex');
ensureSchema();

// Protocolo anterior (15 y 25) → nuevo (14, 21 y 28): una sola vez, los toques que aún no se hacen se reprograman.
// Los que ya se hicieron se conservan como historial.
function migrateTouchProtocol() {
  if (db.prepare("SELECT 1 FROM dist_meta WHERE key = 'protocol_1_3_7_14_21_28'").get()) return;
  const sel = db.prepare('SELECT o.id, o.customer_id, o.owner_id, o.arrival_date FROM dist_orders o JOIN dist_customers c ON c.id = o.customer_id AND c.archived = 0').all();
  db.transaction(() => {
    db.prepare('DELETE FROM dist_touches WHERE day_offset IN (15, 25) AND done_at IS NULL').run();
    sel.forEach((o) => {
      const have = new Set(db.prepare('SELECT day_offset FROM dist_touches WHERE order_id = ? AND day_offset IS NOT NULL').all(o.id).map((t) => t.day_offset));
      const today = localDate(new Date(), tzOf(o.owner_id));
      TOUCH_DAYS.filter((d) => !have.has(d) && ymdAdd(o.arrival_date, d) >= ymdAdd(today, -STALE_DAYS))
        .forEach((d) => db.prepare('INSERT INTO dist_touches (owner_id, customer_id, order_id, day_offset, due_on) VALUES (?, ?, ?, ?, ?)').run(o.owner_id, o.customer_id, o.id, d, ymdAdd(o.arrival_date, d)));
    });
    db.prepare("INSERT OR REPLACE INTO dist_meta (key, value) VALUES ('protocol_1_3_7_14_21_28', '1')").run();
  })();
}

// ─────── Catálogo (nombres tal como aparecen en bhipglobal.com y bhipproducts.com) ───────
const SEED = [
  ['Energy & Fitness', ['US'], ['b:fire Thermogenic Coffee Supplement', 'b:charged Vitamin Energy Blend']],
  ['Energy & Fitness', ['US', 'CA'], ['Blue Energy Blend', 'Pink For Women', 'Red For Men', 'Noni Gia']],
  ['Health & Wellness', ['US'], ['b:multi daily multivitamin', 'b:flex Collagen Blend', 'b:clear Nootropic Blend', 'b:micros Pre/Pro Biotic', 'b:base Essential Minerals']],
  ['Health & Wellness', ['US', 'CA'], ['Purple Caps Xtreme']],
  ['Personal Care', ['US', 'CA'], ['Pleasúr']],
  ['P8', ['US'], ['P8 Sleep & Stress', 'P8 Amino+', 'P8 Charge - Strawberry Kiwi', 'P8 Optimal Weight', 'P8 Performance Gummies']],
  ['bhipone', ['CO', 'MX'], ['Essential Man', 'Essential Woman', 'Energy X-treme', 'Noni X']],
  ['bhipone', ['MX'], ['B-X', 'Go-99']],
];
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
function seedCatalog() {
  if (db.prepare('SELECT COUNT(*) AS c FROM dist_products').get().c > 0) return;
  let sort = 0;
  db.transaction(() => {
    SEED.forEach(([cat, markets, names]) => names.forEach((name) => {
      sort += 1;
      const id = db.prepare('INSERT INTO dist_products (code, name, category, sort) VALUES (?, ?, ?, ?)').run(slug(name), name, cat, sort).lastInsertRowid;
      markets.forEach((m) => db.prepare('INSERT INTO dist_product_markets (product_id, market, bv) VALUES (?, ?, NULL)').run(id, m));
    }));
  })();
}
seedCatalog();

function catalog(includeInactive = false) {
  const prods = db.prepare(`SELECT * FROM dist_products ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY sort, name`).all();
  const mk = {};
  db.prepare('SELECT * FROM dist_product_markets').all().forEach((r) => { (mk[r.product_id] = mk[r.product_id] || []).push({ market: r.market, bv: r.bv }); });
  return prods.map((p) => ({ id: p.id, name: p.name, category: p.category, active: !!p.active, duration_days: p.duration_days == null ? null : p.duration_days, markets: (mk[p.id] || []).sort((a, b) => a.market.localeCompare(b.market)) }));
}
// Días que dura 1 unidad del producto. Al cambiarlo se recalcula la recompra de los pedidos que lo incluyen
// (solo el toque de recompra que aún no se hace ni se envió).
function setDuration(productId, raw) {
  const v = raw === '' || raw == null ? null : Number(raw);
  if (v !== null && (!Number.isInteger(v) || v < MIN_CYCLE || v > MAX_CYCLE)) return { error: `Escribe un número entero de días, entre ${MIN_CYCLE} y ${MAX_CYCLE}.` };
  const r = db.prepare('UPDATE dist_products SET duration_days = ? WHERE id = ?').run(v, productId);
  if (!r.changes) return { error: 'Producto no encontrado.', status: 404 };
  let moved = 0;
  db.transaction(() => {
    db.prepare('SELECT DISTINCT o.id, o.arrival_date FROM dist_orders o JOIN dist_order_items i ON i.order_id = o.id WHERE i.product_id = ?').all(productId).forEach((o) => {
      const cycle = orderCycle(o.id);
      db.prepare('UPDATE dist_orders SET cycle_days = ? WHERE id = ?').run(cycle, o.id);
      moved += db.prepare('UPDATE dist_touches SET due_on = ? WHERE order_id = ? AND day_offset = ? AND done_at IS NULL AND emailed_at IS NULL')
        .run(ymdAdd(o.arrival_date, reorderDay(cycle)), o.id, REORDER_DAY).changes;
    });
  })();
  return { ok: true, duration_days: v, rescheduled: moved };
}
function setBv(productId, market, bvRaw) {
  if (!MARKETS[market]) return { error: 'Mercado no válido.' };
  const bv = bvRaw === '' || bvRaw == null ? null : Number(bvRaw);
  if (bv !== null && (!Number.isFinite(bv) || bv < 0 || bv > 100000)) return { error: 'El BV debe ser un número de 0 en adelante.' };
  const r = db.prepare('UPDATE dist_product_markets SET bv = ? WHERE product_id = ? AND market = ?').run(bv, productId, market);
  return r.changes ? { ok: true } : { error: 'Ese producto no se vende en ese mercado.', status: 404 };
}
function addProduct({ name, category, markets }) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const ms = [...new Set((Array.isArray(markets) ? markets : []).filter((m) => MARKETS[m]))];
  if (!n) return { error: 'Escribe el nombre del producto.' };
  if (!ms.length) return { error: 'Elige al menos un mercado.' };
  if (db.prepare('SELECT 1 FROM dist_products WHERE code = ?').get(slug(n))) return { error: 'Ya existe un producto con ese nombre.' };
  let id;
  db.transaction(() => {
    id = db.prepare('INSERT INTO dist_products (code, name, category, sort) VALUES (?, ?, ?, (SELECT IFNULL(MAX(sort), 0) + 1 FROM dist_products))').run(slug(n), n, String(category || '').slice(0, 40)).lastInsertRowid;
    ms.forEach((m) => db.prepare('INSERT INTO dist_product_markets (product_id, market, bv) VALUES (?, ?, NULL)').run(id, m));
  })();
  return { id };
}
function setProductActive(productId, active) {
  const r = db.prepare('UPDATE dist_products SET active = ? WHERE id = ?').run(active ? 1 : 0, productId);
  return r.changes ? { ok: true } : { error: 'Producto no encontrado.', status: 404 };
}
const bvOf = (productId, market) => { const r = db.prepare('SELECT bv FROM dist_product_markets WHERE product_id = ? AND market = ?').get(productId, market); return r ? r.bv : undefined; };

// Para mostrar: hasta cuándo le alcanza el producto y cuándo toca la recompra.
const cycleInfo = (o) => ({ cycle_days: o.cycle_days == null ? null : o.cycle_days, runs_out_on: o.cycle_days == null ? null : ymdAdd(o.arrival_date, o.cycle_days), reorder_on: ymdAdd(o.arrival_date, reorderDay(o.cycle_days)) });
// Ciclo de un pedido: días hasta que se le acaba el primer producto (dura × cantidad). null si ningún producto tiene dato.
function cycleOf(items) {
  const known = items.filter((i) => i.duration_days != null).map((i) => i.duration_days * i.qty);
  return known.length ? Math.min(...known) : null;
}
const orderCycle = (orderId) => cycleOf(db.prepare('SELECT i.qty, p.duration_days FROM dist_order_items i JOIN dist_products p ON p.id = i.product_id WHERE i.order_id = ?').all(orderId));
// Día (desde la llegada) del toque de recompra.
const reorderDay = (cycle) => (cycle == null ? REORDER_DAY : Math.max(cycle - LEAD_DAYS, MIN_REORDER));
// Toques del pedido: los del protocolo que caen antes de la recompra, y la recompra.
const planFor = (cycle) => { const rd = reorderDay(cycle); return [...TOUCH_DAYS.filter((d) => d !== REORDER_DAY && d < rd).map((d) => [d, d]), [REORDER_DAY, rd]]; };

// ─────── Fechas ───────
const tzOf = (userId) => B.brandOfUser(userId).tz;
const todayOf = (userId, now = new Date()) => localDate(now, tzOf(userId));
// Fecha local (YYYY-MM-DD) de un datetime UTC de SQLite.
const localDayOf = (s, tz) => { const t = Date.parse(`${String(s).replace(' ', 'T')}Z`); return s && Number.isFinite(t) ? new Date(t + tz * 3600e3).toISOString().slice(0, 10) : null; };
function ymdAdd(ymd, n) { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const validYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
function monthRange(today) { const [y, m] = today.split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); const p = (x) => String(x).padStart(2, '0'); return { from: `${y}-${p(m)}-01`, to: `${y}-${p(m)}-${p(last)}`, label: `${y}-${p(m)}` }; }
migrateTouchProtocol();
const defaultMarket = (userId) => { const c = B.brandOfUser(userId).country; return MARKETS[c] ? c : 'CO'; };

// ─────── Clientes ───────
// Texto con saltos de línea (mensajes): conserva los párrafos y limpia lo demás.
const cleanMultiline = (v, n) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const cleanText = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
function customerFields(input, current = null) {
  const name = cleanText(input.full_name !== undefined ? input.full_name : (current && current.full_name), 120);
  if (!name) return { error: 'Escribe el nombre del cliente.' };
  const market = input.market !== undefined ? input.market : (current && current.market);
  if (!MARKETS[market]) return { error: 'Elige el país del cliente.' };
  const email = cleanText(input.email !== undefined ? input.email : (current && current.email), 120).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Ese correo no parece válido.' };
  // El correo es casi obligatorio: con él se le pueden enviar los toques. Solo se omite si se marca que no tiene.
  const noEmail = input.no_email === true || input.no_email === 'true';
  if (!email && !noEmail && (!current || current.email)) return { error: 'Escribe el correo del cliente para poder enviarle sus toques. Si no tiene, marca «Este cliente no tiene correo».' };
  const phone = cleanText(input.phone !== undefined ? input.phone : (current && current.phone), 30);
  const notes = cleanText(input.notes !== undefined ? input.notes : (current && current.notes), 500);
  const wants = input.email_touches !== undefined ? !!input.email_touches : (current ? !!current.email_touches : true);
  return { value: { full_name: name, market, email: email || null, phone: phone || null, notes: notes || null, email_touches: email && wants ? 1 : 0 } };
}
const customerOf = (owner, id) => { const c = db.prepare('SELECT * FROM dist_customers WHERE id = ? AND owner_id = ?').get(id, owner); return c || null; };

function addCustomer(owner, input) {
  const f = customerFields({ market: defaultMarket(owner), ...input });
  if (f.error) return f;
  if (db.prepare('SELECT COUNT(*) AS c FROM dist_customers WHERE owner_id = ? AND archived = 0').get(owner).c >= MAX_CUSTOMERS) return { error: `Llegaste al máximo de ${MAX_CUSTOMERS} clientes.` };
  const v = f.value;
  const id = db.prepare('INSERT INTO dist_customers (owner_id, full_name, phone, email, market, notes, email_touches, unsub_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(owner, v.full_name, v.phone, v.email, v.market, v.notes, v.email_touches, newToken()).lastInsertRowid;
  return { customer: customerOf(owner, id) };
}
function updateCustomer(owner, id, input) {
  const c = customerOf(owner, id); if (!c) return { error: 'Cliente no encontrado.', status: 404 };
  const f = customerFields(input, c); if (f.error) return f;
  const v = f.value;
  if (v.market !== c.market && db.prepare('SELECT 1 FROM dist_orders WHERE customer_id = ?').get(id)) return { error: 'Este cliente ya tiene pedidos: no puedes cambiarle el país.' };
  db.prepare('UPDATE dist_customers SET full_name = ?, phone = ?, email = ?, market = ?, notes = ?, email_touches = ? WHERE id = ?').run(v.full_name, v.phone, v.email, v.market, v.notes, v.email_touches, id);
  return { customer: customerOf(owner, id) };
}
function archiveCustomer(owner, id) {
  const c = customerOf(owner, id); if (!c) return { error: 'Cliente no encontrado.', status: 404 };
  db.prepare('UPDATE dist_customers SET archived = 1 WHERE id = ?').run(id);
  db.prepare('DELETE FROM dist_touches WHERE customer_id = ? AND done_at IS NULL').run(id); // un cliente archivado ya no genera toques
  return { ok: true };
}

// BV de un pedido: el guardado al momento de la compra, o el actual del catálogo. unknown = productos sin BV.
function orderItems(orderId, market) {
  return db.prepare(`SELECT i.id, i.product_id, i.qty, i.bv_each, p.name FROM dist_order_items i JOIN dist_products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.id`).all(orderId)
    .map((i) => { const each = i.bv_each != null ? i.bv_each : bvOf(i.product_id, market); return { ...i, bv_each: each == null ? null : each }; });
}
function orderBv(items) { let bv = 0; let unknown = 0; items.forEach((i) => { if (i.bv_each == null) unknown += i.qty; else bv += i.bv_each * i.qty; }); return { bv: Math.round(bv * 100) / 100, unknown }; }

function customersOf(owner, q = '', now = new Date()) {
  const today = todayOf(owner, now);
  const term = cleanText(q, 60).toLowerCase();
  const rows = db.prepare('SELECT * FROM dist_customers WHERE owner_id = ? AND archived = 0 ORDER BY full_name COLLATE NOCASE').all(owner)
    .filter((c) => !term || c.full_name.toLowerCase().includes(term) || (c.phone || '').includes(term));
  const orders = db.prepare('SELECT * FROM dist_orders WHERE owner_id = ? ORDER BY ordered_on DESC, id DESC').all(owner);
  const byC = {}; orders.forEach((o) => { (byC[o.customer_id] = byC[o.customer_id] || []).push(o); });
  const nextTouch = db.prepare('SELECT customer_id, MIN(due_on) AS due FROM dist_touches WHERE owner_id = ? AND done_at IS NULL GROUP BY customer_id').all(owner);
  const nt = Object.fromEntries(nextTouch.map((t) => [t.customer_id, t.due]));
  const cutoff = ymdAdd(today, -ACTIVE_WINDOW_DAYS);
  return rows.map((c) => {
    const os = byC[c.id] || []; const last = os[0];
    const lastItems = last ? orderItems(last.id, c.market) : [];
    return {
      id: c.id, full_name: c.full_name, phone: c.phone, email: c.email, email_touches: !!c.email_touches, market: c.market, notes: c.notes,
      orders: os.length, repurchases: Math.max(0, os.length - 1), last_order: last ? last.ordered_on : null,
      last_products: lastItems.map((i) => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`),
      active: !!last && last.ordered_on >= cutoff, next_touch: nt[c.id] || null,
      overdue: !!nt[c.id] && nt[c.id] < today,
      runs_out_on: last && last.cycle_days != null ? ymdAdd(last.arrival_date, last.cycle_days) : null,
    };
  });
}

// Todos los clientes de la plataforma (solo Líder Supremo, solo lectura): quién lo registró, su sistema y su estado.
const ALL_LIMIT = 2000;
function allCustomers(viewer, { q = '', systemId = null } = {}, now = new Date()) {
  const today = todayOf(viewer, now);
  const cutoff = ymdAdd(today, -ACTIVE_WINDOW_DAYS);
  const term = cleanText(q, 60).toLowerCase();
  const sys = parseInt(systemId, 10);
  const rows = db.prepare(`SELECT c.id, c.full_name, c.phone, c.email, c.email_touches, c.market, c.created_at, c.owner_id,
      u.full_name AS owner_name, u.distributor_code AS owner_code, s.nombre AS system_name,
      (SELECT COUNT(*) FROM dist_orders o WHERE o.customer_id = c.id) AS orders,
      (SELECT o.id FROM dist_orders o WHERE o.customer_id = c.id ORDER BY o.ordered_on DESC, o.id DESC LIMIT 1) AS last_order_id,
      (SELECT MAX(o.ordered_on) FROM dist_orders o WHERE o.customer_id = c.id) AS last_order,
      (SELECT MIN(t.due_on) FROM dist_touches t WHERE t.customer_id = c.id AND t.done_at IS NULL) AS next_touch
    FROM dist_customers c JOIN users u ON u.id = c.owner_id LEFT JOIN systems s ON s.id = u.system_id
    WHERE c.archived = 0 ${Number.isInteger(sys) ? 'AND u.system_id = ?' : ''}
    ORDER BY c.created_at DESC, c.id DESC`).all(...(Number.isInteger(sys) ? [sys] : []))
    .filter((c) => !term || [c.full_name, c.phone, c.email, c.owner_name, c.owner_code].some((v) => String(v || '').toLowerCase().includes(term)));
  const items = db.prepare('SELECT i.qty, p.name FROM dist_order_items i JOIN dist_products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.id');
  const tz = tzOf(viewer); // created_at está en UTC: se muestra la fecha local
  const localDay = (s) => localDayOf(s, tz);
  const list = rows.slice(0, ALL_LIMIT).map((c) => ({
    id: c.id, full_name: c.full_name, phone: c.phone, email: c.email, email_touches: !!c.email_touches, market: c.market,
    created_at: c.created_at, created_on: c.created_at ? localDay(c.created_at) : null, owner_name: c.owner_name, owner_code: c.owner_code, system_name: c.system_name || null,
    orders: c.orders, repurchases: Math.max(0, c.orders - 1), last_order: c.last_order,
    last_products: c.last_order_id ? items.all(c.last_order_id).map((i) => `${i.qty > 1 ? `${i.qty}× ` : ''}${i.name}`) : [],
    active: !!c.last_order && c.last_order >= cutoff, next_touch: c.next_touch || null, overdue: !!c.next_touch && c.next_touch < today,
  }));
  const totals = {
    customers: rows.length,
    active: rows.filter((c) => c.last_order && c.last_order >= cutoff).length,
    with_email: rows.filter((c) => c.email).length,
    with_orders: rows.filter((c) => c.orders > 0).length,
    owners: new Set(rows.map((c) => c.owner_id)).size,
  };
  return { customers: list, totals, truncated: rows.length > ALL_LIMIT, limit: ALL_LIMIT };
}
// Ficha de cualquier cliente, para el Líder Supremo: la misma ficha que ve su dueño, marcada como solo lectura.
function customerDetailAny(id, now = new Date()) {
  const c = db.prepare('SELECT owner_id FROM dist_customers WHERE id = ?').get(id);
  if (!c) return { error: 'Cliente no encontrado.', status: 404 };
  const d = customerDetail(c.owner_id, id, now);
  if (d.error) return d;
  const o = db.prepare('SELECT u.full_name, u.distributor_code, s.nombre AS system_name FROM users u LEFT JOIN systems s ON s.id = u.system_id WHERE u.id = ?').get(c.owner_id) || {};
  return { ...d, read_only: true, owner: { name: o.full_name || '', code: o.distributor_code || '', system_name: o.system_name || null } };
}

function customerDetail(owner, id, now = new Date()) {
  const c = customerOf(owner, id); if (!c) return { error: 'Cliente no encontrado.', status: 404 };
  const today = todayOf(owner, now);
  const ownerName = ownerCtx(owner);
  const orders = db.prepare('SELECT * FROM dist_orders WHERE customer_id = ? ORDER BY ordered_on DESC, id DESC').all(id).map((o) => {
    const items = orderItems(o.id, c.market);
    const touches = db.prepare('SELECT * FROM dist_touches WHERE order_id = ? ORDER BY due_on, id').all(o.id).map((t) => decorate(t, c, items, today, ownerName, o.cycle_days));
    const mailed = touches.filter((t) => t.email_status);
    const email = mailed.length ? {
      sent: mailed.length, delivered: mailed.filter((t) => t.delivered_at || t.opened_at || t.clicked_at).length,
      opened: mailed.filter((t) => t.opened_at || t.clicked_at).length, clicked: mailed.filter((t) => t.clicked_at).length,
      bounced: mailed.filter((t) => t.bounced_at).length,
    } : null;
    return { ...o, items, ...orderBv(items), ...cycleInfo(o), touches, email };
  });
  const extra = db.prepare('SELECT * FROM dist_touches WHERE customer_id = ? AND order_id IS NULL ORDER BY due_on, id').all(id).map((t) => decorate(t, c, [], today, ownerName));
  return { customer: c, orders, extra_touches: extra, market_label: MARKETS[c.market], today, email_blocked: !!c.email && isSuppressed(c.email) };
}

// ─────── Pedidos y toques ───────
function addOrder(owner, customerId, input, now = new Date()) {
  const c = customerOf(owner, customerId); if (!c || c.archived) return { error: 'Cliente no encontrado.', status: 404 };
  const today = todayOf(owner, now);
  const ordered = input.ordered_on ? String(input.ordered_on) : today;
  const arrival = input.arrival_date ? String(input.arrival_date) : ordered;
  if (!validYmd(ordered) || !validYmd(arrival)) return { error: 'Revisa las fechas del pedido.' };
  if (arrival < ordered) return { error: 'El producto no puede llegar antes de la fecha de compra.' };
  if (ordered > ymdAdd(today, 1)) return { error: 'La fecha de compra no puede ser futura.' };
  const raw = Array.isArray(input.items) ? input.items : [];
  if (!raw.length) return { error: 'Elige al menos un producto.' };
  if (raw.length > MAX_ITEMS) return { error: `Máximo ${MAX_ITEMS} productos por pedido.` };
  const items = []; const seen = new Set();
  for (const it of raw) {
    const pid = parseInt(it.product_id, 10); const qty = parseInt(it.qty || 1, 10);
    if (!Number.isInteger(pid) || seen.has(pid)) return { error: 'Producto repetido o no válido.' };
    if (!Number.isInteger(qty) || qty < 1 || qty > 99) return { error: 'La cantidad debe estar entre 1 y 99.' };
    const p = db.prepare('SELECT id, active FROM dist_products WHERE id = ?').get(pid);
    const bv = bvOf(pid, c.market);
    if (!p || !p.active || bv === undefined) return { error: `Ese producto no se vende en ${MARKETS[c.market]}.` };
    seen.add(pid); items.push({ pid, qty, bv, duration_days: db.prepare('SELECT duration_days FROM dist_products WHERE id = ?').get(pid).duration_days });
  }
  const cycle = cycleOf(items);
  let id;
  db.transaction(() => {
    id = db.prepare('INSERT INTO dist_orders (customer_id, owner_id, ordered_on, arrival_date, notes, cycle_days) VALUES (?, ?, ?, ?, ?, ?)').run(customerId, owner, ordered, arrival, cleanText(input.notes, 300) || null, cycle).lastInsertRowid;
    items.forEach((i) => db.prepare('INSERT INTO dist_order_items (order_id, product_id, qty, bv_each) VALUES (?, ?, ?, ?)').run(id, i.pid, i.qty, i.bv));
    // Pedidos viejos (se registran con retraso): solo se programan los toques que aún tienen sentido (no más de 7 días de atraso).
    // La recompra cae unos días antes de que se le acabe el producto (según lo que dura cada producto).
    planFor(cycle).filter(([, at]) => ymdAdd(arrival, at) >= ymdAdd(today, -STALE_DAYS)).forEach(([d, at]) => db.prepare('INSERT INTO dist_touches (owner_id, customer_id, order_id, day_offset, due_on) VALUES (?, ?, ?, ?, ?)').run(owner, customerId, id, d, ymdAdd(arrival, at)));
  })();
  return { order: db.prepare('SELECT * FROM dist_orders WHERE id = ?').get(id) };
}
function updateOrder(owner, orderId, input) {
  const o = db.prepare('SELECT * FROM dist_orders WHERE id = ? AND owner_id = ?').get(orderId, owner); if (!o) return { error: 'Pedido no encontrado.', status: 404 };
  const arrival = input.arrival_date ? String(input.arrival_date) : o.arrival_date;
  if (!validYmd(arrival) || arrival < o.ordered_on) return { error: 'Revisa la fecha de llegada.' };
  db.transaction(() => {
    db.prepare('UPDATE dist_orders SET arrival_date = ?, notes = ? WHERE id = ?').run(arrival, input.notes !== undefined ? (cleanText(input.notes, 300) || null) : o.notes, orderId);
    // Si cambia la llegada, los toques que aún no se hacen se reprograman.
    db.prepare('SELECT id, day_offset FROM dist_touches WHERE order_id = ? AND done_at IS NULL AND day_offset IS NOT NULL').all(orderId)
      .forEach((t) => db.prepare('UPDATE dist_touches SET due_on = ? WHERE id = ?').run(ymdAdd(arrival, t.day_offset === REORDER_DAY ? reorderDay(o.cycle_days) : t.day_offset), t.id));
  })();
  return { ok: true };
}
function deleteOrder(owner, orderId) {
  const o = db.prepare('SELECT id FROM dist_orders WHERE id = ? AND owner_id = ?').get(orderId, owner); if (!o) return { error: 'Pedido no encontrado.', status: 404 };
  db.prepare('DELETE FROM dist_orders WHERE id = ?').run(orderId);
  return { ok: true };
}

const ownerNameOf = (owner) => (db.prepare('SELECT full_name FROM users WHERE id = ?').get(owner) || {}).full_name || '';
// Quién envía: su nombre y sus plantillas propias (por día). Se carga una vez por pantalla.
function ownerCtx(owner) {
  const tpl = {};
  db.prepare('SELECT * FROM dist_templates WHERE owner_id = ?').all(owner).forEach((r) => { tpl[r.day] = r; });
  return { name: ownerNameOf(owner), tpl };
}
const composeFor = (oc, day, customerName, items) => M.compose(day, { customerName, ownerName: oc.name, items }, oc.tpl[M.normalizeDay(day)] || null);
// Mensaje sugerido (el distribuidor lo adapta): versión corta para WhatsApp. Sin promesas de resultados ni de salud.
function suggestion(touch, customer, items, oc) {
  const first = String(customer.full_name).split(' ')[0];
  if (touch.day_offset == null) {
    const prods = items.length ? items.map((i) => i.name).join(', ') : 'tu producto';
    return touch.note ? `Hola ${first}, ${touch.note}` : `Hola ${first}, ¿cómo estás? Quería saber cómo te va con ${prods}.`;
  }
  return composeFor(oc, touch.day_offset, customer.full_name, items).whatsapp;
}
const validEmail = (e) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const isSuppressed = (email) => { try { return !!db.prepare('SELECT 1 FROM seguimiento_bajas WHERE email = ?').get(String(email || '').toLowerCase()); } catch (e) { return false; } };
// Estado del último correo del toque: el más fuerte que avisó Resend.
function emailStatus(t) {
  if (!t.emailed_at) return null;
  if (t.complained_at) return 'complained';
  if (t.bounced_at) return 'bounced';
  if (t.clicked_at) return 'clicked';
  if (t.opened_at) return 'opened';
  if (t.delivered_at) return 'delivered';
  return 'sent';
}
// Día del protocolo que se muestra: la recompra cae según lo que dura el producto (si hay dato).
const shownDay = (t, cycle) => (t.day_offset === REORDER_DAY ? reorderDay(cycle) : t.day_offset);
function decorate(t, customer, items, today, oc, cycle = null) {
  const done = !!t.done_at;
  const canEmail = validEmail(customer.email) && !isSuppressed(customer.email);
  const day = shownDay(t, cycle);
  return {
    id: t.id, order_id: t.order_id, customer_id: t.customer_id, day_offset: t.day_offset, day, due_on: t.due_on, note: t.note, done, done_at: t.done_at,
    done_via: t.done_via || null, emailed_at: t.emailed_at || null, can_email: canEmail, email_auto: canEmail && !!customer.email_touches,
    email_status: emailStatus(t), delivered_at: t.delivered_at || null, opened_at: t.opened_at || null, open_count: t.open_count || 0,
    clicked_at: t.clicked_at || null, click_count: t.click_count || 0, bounced_at: t.bounced_at || null, bounce_type: t.bounce_type || null,
    custom: t.day_offset == null,
    label: t.day_offset == null ? 'Toque propio' : (t.day_offset === REORDER_DAY && day !== REORDER_DAY ? `Día ${day} · Recompra` : M.labelFor(t.day_offset)),
    status: done ? 'done' : (t.due_on < today ? 'overdue' : (t.due_on === today ? 'today' : 'upcoming')),
    message: t.custom_message || suggestion(t, customer, items, oc), edited: !!t.custom_message,
  };
}
function touchOf(owner, id) { return db.prepare('SELECT * FROM dist_touches WHERE id = ? AND owner_id = ?').get(id, owner) || null; }
function addTouch(owner, customerId, input, now = new Date()) {
  const c = customerOf(owner, customerId); if (!c || c.archived) return { error: 'Cliente no encontrado.', status: 404 };
  const due = String(input.due_on || todayOf(owner, now));
  if (!validYmd(due)) return { error: 'Revisa la fecha del toque.' };
  const note = cleanText(input.note, 200);
  const id = db.prepare('INSERT INTO dist_touches (owner_id, customer_id, order_id, day_offset, due_on, note) VALUES (?, ?, NULL, NULL, ?, ?)').run(owner, customerId, due, note || null).lastInsertRowid;
  return { id };
}
function updateTouch(owner, id, input) {
  const t = touchOf(owner, id); if (!t) return { error: 'Toque no encontrado.', status: 404 };
  const due = input.due_on ? String(input.due_on) : t.due_on;
  if (!validYmd(due)) return { error: 'Revisa la fecha del toque.' };
  // `message` = texto de WhatsApp ajustado para este toque (vacío = volver al sugerido).
  const msg = input.message !== undefined ? (cleanMultiline(input.message, M.LIMITS.whatsapp) || null) : t.custom_message;
  db.prepare('UPDATE dist_touches SET due_on = ?, note = ?, custom_message = ? WHERE id = ?').run(due, input.note !== undefined ? (cleanText(input.note, 200) || null) : t.note, msg, id);
  return { ok: true };
}

// ─────── Plantillas propias por día ───────
// Cada persona puede cambiar el texto de cada día del protocolo (WhatsApp, asunto y texto del correo). Lo que no cambia
// sigue el sugerido. Se usa en «Hoy», en el correo manual y en el correo automático.
function templatesOf(owner) {
  const oc = ownerCtx(owner);
  return {
    tokens: M.TOKENS, limits: M.LIMITS,
    days: M.TOUCH_DAYS.map((day) => {
      const base = M.defaultTemplate(day); const c = oc.tpl[day] || {};
      const current = {}; M.FIELDS.forEach((f) => { current[f] = c[f] || base[f]; });
      return { day, label: M.TOUCH_LABEL[day], default: base, current, custom: M.FIELDS.some((f) => !!c[f]),
        sample: M.compose(day, { customerName: 'Ana', ownerName: oc.name, items: [{ name: 'Essential Man' }] }, c) };
    }),
  };
}
function setTemplate(owner, day, input) {
  if (!M.TOUCH_DAYS.includes(day)) return { error: 'Día no válido.', status: 404 };
  const base = M.defaultTemplate(day); const out = {};
  for (const f of M.FIELDS) {
    const raw = input[f] !== undefined ? input[f] : base[f];
    const v = f === 'subject' ? cleanText(raw, M.LIMITS.subject) : cleanMultiline(raw, M.LIMITS[f]);
    if (!v) return { error: f === 'subject' ? 'El asunto no puede estar vacío.' : f === 'whatsapp' ? 'El mensaje de WhatsApp no puede estar vacío.' : 'El texto del correo no puede estar vacío.' };
    const bad = M.unknownTokens(v);
    if (bad.length) return { error: `No conozco ${bad.map((b) => `{${b}}`).join(', ')}. Puedes usar: ${Object.keys(M.TOKENS).map((k) => `{${k}}`).join(', ')}.` };
    out[f] = v === base[f] ? null : v; // si queda igual al sugerido, sigue el sugerido
  }
  if (M.FIELDS.every((f) => out[f] == null)) db.prepare('DELETE FROM dist_templates WHERE owner_id = ? AND day = ?').run(owner, day);
  else db.prepare("INSERT INTO dist_templates (owner_id, day, subject, whatsapp, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_id, day) DO UPDATE SET subject = excluded.subject, whatsapp = excluded.whatsapp, body = excluded.body, updated_at = datetime('now')").run(owner, day, out.subject, out.whatsapp, out.body);
  return { ok: true };
}
function resetTemplate(owner, day) {
  if (!M.TOUCH_DAYS.includes(day)) return { error: 'Día no válido.', status: 404 };
  db.prepare('DELETE FROM dist_templates WHERE owner_id = ? AND day = ?').run(owner, day);
  return { ok: true };
}
function doneTouch(owner, id, input, undo = false) {
  const t = touchOf(owner, id); if (!t) return { error: 'Toque no encontrado.', status: 404 };
  if (undo) db.prepare('UPDATE dist_touches SET done_at = NULL, done_via = NULL WHERE id = ?').run(id);
  else db.prepare("UPDATE dist_touches SET done_at = datetime('now'), note = COALESCE(?, note) WHERE id = ?").run(input && input.note ? cleanText(input.note, 200) : null, id);
  return { ok: true };
}
function deleteTouch(owner, id) {
  const t = touchOf(owner, id); if (!t) return { error: 'Toque no encontrado.', status: 404 };
  if (t.day_offset != null) return { error: 'Los toques del seguimiento ideal no se borran: márcalo como hecho o bórralo con el pedido.' };
  db.prepare('DELETE FROM dist_touches WHERE id = ?').run(id);
  return { ok: true };
}

// Pantalla "Hoy": lo atrasado, lo de hoy y lo de los próximos 7 días.
function today(owner, now = new Date()) {
  const t = todayOf(owner, now); const horizon = ymdAdd(t, 7);
  const rows = db.prepare(`
    SELECT t.*, c.full_name, c.phone, c.market, c.email, c.email_touches, o.cycle_days FROM dist_touches t JOIN dist_customers c ON c.id = t.customer_id
    LEFT JOIN dist_orders o ON o.id = t.order_id
    WHERE t.owner_id = ? AND t.done_at IS NULL AND c.archived = 0 AND t.due_on <= ? ORDER BY t.due_on, t.id`).all(owner, horizon);
  const itemsCache = {};
  const ownerName = ownerCtx(owner);
  const out = rows.map((r) => {
    const key = r.order_id || 0;
    if (!(key in itemsCache)) itemsCache[key] = r.order_id ? orderItems(r.order_id, r.market) : [];
    const d = decorate(r, { full_name: r.full_name, email: r.email, email_touches: r.email_touches }, itemsCache[key], t, ownerName, r.cycle_days);
    return { ...d, customer_name: r.full_name, phone: r.phone, market: r.market, products: itemsCache[key].map((i) => i.name) };
  });
  const doneToday = db.prepare("SELECT COUNT(*) AS c FROM dist_touches WHERE owner_id = ? AND date(done_at, ?) = ?").get(owner, `${tzOf(owner)} hours`, t).c;
  return { today: t, overdue: out.filter((x) => x.status === 'overdue'), due_today: out.filter((x) => x.status === 'today'), upcoming: out.filter((x) => x.status === 'upcoming'), done_today: doneToday, warm: warmLeads(owner, ownerName), email_stats: emailStats(owner) };
}

// «Abrieron tu correo»: clientes que abrieron (o tocaron un enlace de) un correo de toque en los últimos días y a los que
// todavía no les escribiste. Un buen momento para escribirles por WhatsApp. Un cliente aparece una sola vez (su correo más reciente).
function warmLeads(owner, oc) {
  const rows = db.prepare(`
    SELECT t.*, c.full_name, c.phone, c.market, c.email, c.email_touches, o.cycle_days FROM dist_touches t
    JOIN dist_customers c ON c.id = t.customer_id LEFT JOIN dist_orders o ON o.id = t.order_id
    WHERE t.owner_id = ? AND c.archived = 0 AND t.warm_seen_at IS NULL AND t.bounced_at IS NULL AND t.complained_at IS NULL
      AND COALESCE(t.clicked_at, t.opened_at) >= datetime('now', ?)
    ORDER BY COALESCE(t.clicked_at, t.opened_at) DESC, t.id DESC`).all(owner, `-${WARM_DAYS} days`);
  const seen = new Set(); const out = [];
  rows.forEach((r) => {
    if (seen.has(r.customer_id)) return; seen.add(r.customer_id);
    const items = r.order_id ? orderItems(r.order_id, r.market) : [];
    const d = decorate(r, { full_name: r.full_name, email: r.email, email_touches: r.email_touches }, items, '9999-12-31', oc, r.cycle_days);
    const first = M.firstName(r.full_name); const prod = M.describe(items).ref;
    out.push({ ...d, customer_name: r.full_name, phone: r.phone, market: r.market, products: items.map((i) => i.name), seen_on: localDayOf(r.clicked_at || r.opened_at, tzOf(owner)),
      // Mensaje de WhatsApp neutral: no menciona que abrió el correo.
      message: `Hola ${first || ''}, ¿cómo vas con ${prod}? Si tienes alguna duda o quieres ajustar algo, escríbeme por aquí y lo vemos.`.replace('Hola ,', 'Hola,') });
  });
  return out;
}
function markWarmSeen(owner, touchId) {
  const t = touchOf(owner, touchId); if (!t) return { error: 'Toque no encontrado.', status: 404 };
  // Se marcan todos los correos recientes del mismo cliente, para que no vuelva a aparecer por otro toque.
  db.prepare("UPDATE dist_touches SET warm_seen_at = datetime('now') WHERE customer_id = ? AND owner_id = ? AND warm_seen_at IS NULL AND emailed_at IS NOT NULL").run(t.customer_id, owner);
  return { ok: true };
}

// Correos de toques de los últimos 30 días: enviados, entregados, abiertos, con clic y rebotados.
function emailStats(owner, days = 30) {
  const r = db.prepare(`SELECT COUNT(*) AS sent,
      SUM(CASE WHEN delivered_at IS NOT NULL OR opened_at IS NOT NULL OR clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
      SUM(CASE WHEN opened_at IS NOT NULL OR clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
      SUM(CASE WHEN clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked,
      SUM(CASE WHEN bounced_at IS NOT NULL THEN 1 ELSE 0 END) AS bounced
    FROM dist_touches WHERE owner_id = ? AND emailed_at >= datetime('now', ?)`).get(owner, `-${days} days`);
  const n = (v) => v || 0;
  return { days, sent: n(r.sent), delivered: n(r.delivered), opened: n(r.opened), clicked: n(r.clicked), bounced: n(r.bounced), tracked: !!process.env.RESEND_WEBHOOK_SECRET };
}

// ─────── Metas ───────
const goalOf = (owner) => { const r = db.prepare('SELECT month_bv_goal FROM dist_goals WHERE owner_id = ?').get(owner); return r ? r.month_bv_goal : null; };
function setGoal(owner, raw) {
  const v = raw === '' || raw == null ? null : Number(raw);
  if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10000000)) return { error: 'La meta debe ser un número de 0 en adelante.' };
  db.prepare("INSERT INTO dist_goals (owner_id, month_bv_goal) VALUES (?, ?) ON CONFLICT(owner_id) DO UPDATE SET month_bv_goal = excluded.month_bv_goal, updated_at = datetime('now')").run(owner, v);
  return { goal: goalOf(owner) };
}

// ─────── Equipo (solo cifras, solo de quienes aceptaron compartir en Genealogía) ───────
function teamMembers(owner) {
  const G = require('./genealogy');
  const comp = G.compose(owner).nodes.filter((n) => n.accepted && !n.dup);
  const seen = new Set([owner]); const out = [];
  comp.forEach((n) => { if (!seen.has(n.user_id)) { seen.add(n.user_id); out.push({ user_id: n.user_id, name: n.full_name, team: n.team, kind: n.kind }); } });
  const me = db.prepare('SELECT full_name FROM users WHERE id = ?').get(owner);
  return [{ user_id: owner, name: me ? me.full_name : '', team: 'self', kind: null }, ...out];
}
const intIds = (l) => [...new Set(l)].filter(Number.isInteger);

// Cifras de distribución de un grupo de personas, mes en curso.
function statsFor(userIds, range, todayByUser, now) {
  const ids = intIds(userIds); const out = {};
  ids.forEach((id) => { out[id] = { customers: 0, active: 0, orders_month: 0, units_month: 0, units_total: 0, bv_month: 0, bv_unknown_units: 0, touches_due: 0, touches_done: 0 }; });
  if (!ids.length) return out;
  const IN = ids.join(',');
  db.prepare(`SELECT owner_id, COUNT(*) AS c FROM dist_customers WHERE owner_id IN (${IN}) AND archived = 0 GROUP BY owner_id`).all().forEach((r) => { out[r.owner_id].customers = r.c; });
  const orders = db.prepare(`SELECT o.id, o.owner_id, o.customer_id, o.ordered_on, c.market FROM dist_orders o JOIN dist_customers c ON c.id = o.customer_id WHERE o.owner_id IN (${IN}) AND c.archived = 0`).all();
  const items = {};
  db.prepare(`SELECT i.order_id, i.product_id, i.qty, i.bv_each FROM dist_order_items i JOIN dist_orders o ON o.id = i.order_id WHERE o.owner_id IN (${IN})`).all().forEach((i) => { (items[i.order_id] = items[i.order_id] || []).push(i); });
  const activeSet = {};
  orders.forEach((o) => {
    const s = out[o.owner_id]; const its = items[o.id] || [];
    const units = its.reduce((a, i) => a + i.qty, 0); s.units_total += units;
    const cutoff = ymdAdd(todayByUser[o.owner_id], -ACTIVE_WINDOW_DAYS);
    if (o.ordered_on >= cutoff) (activeSet[o.owner_id] = activeSet[o.owner_id] || new Set()).add(o.customer_id);
    if (o.ordered_on >= range.from && o.ordered_on <= range.to) {
      s.orders_month += 1; s.units_month += units;
      its.forEach((i) => { const each = i.bv_each != null ? i.bv_each : bvOf(i.product_id, o.market); if (each == null) s.bv_unknown_units += i.qty; else s.bv_month += each * i.qty; });
    }
  });
  Object.keys(activeSet).forEach((k) => { out[k].active = activeSet[k].size; });
  db.prepare(`SELECT owner_id, SUM(CASE WHEN done_at IS NOT NULL THEN 1 ELSE 0 END) AS done, COUNT(*) AS total FROM dist_touches WHERE owner_id IN (${IN}) AND day_offset IS NOT NULL AND due_on BETWEEN ? AND ? GROUP BY owner_id`).all(range.from, range.to)
    .forEach((r) => { out[r.owner_id].touches_due = r.total; out[r.owner_id].touches_done = r.done; });
  Object.values(out).forEach((s) => { s.bv_month = Math.round(s.bv_month * 100) / 100; });
  return out;
}

// Recompra observada: de los pedidos que llegaron hace 35+ días, qué parte volvió a comprar en los 45 días siguientes,
// separando los que recibieron el seguimiento completo (los 5 toques) de los demás.
function observedRates(userIds, today) {
  const ids = intIds(userIds); if (!ids.length) return null;
  const IN = ids.join(',');
  const orders = db.prepare(`SELECT id, customer_id, ordered_on, arrival_date FROM dist_orders WHERE owner_id IN (${IN}) AND arrival_date <= ?`).all(ymdAdd(today, -35));
  const tstat = {};
  db.prepare(`SELECT order_id, SUM(CASE WHEN done_at IS NOT NULL THEN 1 ELSE 0 END) AS done FROM dist_touches WHERE owner_id IN (${IN}) AND day_offset IS NOT NULL GROUP BY order_id`).all().forEach((r) => { tstat[r.order_id] = r.done; });
  const byC = {};
  db.prepare(`SELECT customer_id, ordered_on FROM dist_orders WHERE owner_id IN (${IN})`).all().forEach((r) => { (byC[r.customer_id] = byC[r.customer_id] || []).push(r.ordered_on); });
  const g = { full: { n: 0, re: 0 }, other: { n: 0, re: 0 } };
  orders.forEach((o) => {
    const grp = (tstat[o.id] || 0) >= TOUCH_DAYS.length ? g.full : g.other;
    grp.n += 1;
    if ((byC[o.customer_id] || []).some((d) => d > o.ordered_on && d <= ymdAdd(o.ordered_on, 45))) grp.re += 1;
  });
  return { full: { n: g.full.n, rate: g.full.n ? g.full.re / g.full.n : null }, other: { n: g.other.n, rate: g.other.n ? g.other.re / g.other.n : null } };
}

function overview(owner, now = new Date()) {
  const t = todayOf(owner, now); const range = monthRange(t);
  const members = teamMembers(owner);
  const ids = members.map((m) => m.user_id);
  const tby = {}; ids.forEach((id) => { tby[id] = todayOf(id, now); });
  const stats = statsFor(ids, range, tby, now);
  const people = members.map((m) => ({ ...m, ...stats[m.user_id], compliance: stats[m.user_id].touches_due ? Math.round((stats[m.user_id].touches_done / stats[m.user_id].touches_due) * 100) : null }));
  const sum = (list) => list.reduce((a, p) => ({ customers: a.customers + p.customers, active: a.active + p.active, orders_month: a.orders_month + p.orders_month, units_month: a.units_month + p.units_month, units_total: a.units_total + p.units_total, bv_month: a.bv_month + p.bv_month, bv_unknown_units: a.bv_unknown_units + p.bv_unknown_units, touches_due: a.touches_due + p.touches_due, touches_done: a.touches_done + p.touches_done }),
    { customers: 0, active: 0, orders_month: 0, units_month: 0, units_total: 0, bv_month: 0, bv_unknown_units: 0, touches_due: 0, touches_done: 0 });
  const mine = people[0]; const team = sum(people.slice(1)); const all = sum(people);
  const finish = (x) => ({ ...x, bv_month: Math.round(x.bv_month * 100) / 100, compliance: x.touches_due ? Math.round((x.touches_done / x.touches_due) * 100) : null });
  return { today: t, month: range.label, goal: goalOf(owner), markets: MARKETS, people, mine: finish(mine), team: finish(team), total: finish(all), teamSize: members.length - 1 };
}

// Proyección: BV mensual aproximado si todo el equipo diera el seguimiento ideal a cada cliente activo.
//   potencial = Σ (canasta promedio de cada cliente activo) × recompra con seguimiento ideal
//   hoy       = Σ (canasta promedio de cada cliente activo) × recompra sin seguimiento ideal
function projection(owner, opts = {}, now = new Date()) {
  const t = todayOf(owner, now); const range = monthRange(t);
  const members = teamMembers(owner); const ids = members.map((m) => m.user_id);
  const obs = observedRates(ids, t);
  const clamp = (v, d) => { const x = Number(v); return Number.isFinite(x) && x >= 0 && x <= 1 ? x : d; };
  const useObsIdeal = obs && obs.full.n >= MIN_OBSERVED && obs.full.rate != null; const useObsBase = obs && obs.other.n >= MIN_OBSERVED && obs.other.rate != null;
  const defIdeal = useObsIdeal ? obs.full.rate : DEFAULT_RATES.ideal; const defBase = useObsBase ? obs.other.rate : DEFAULT_RATES.baseline;
  const ideal = clamp(opts.ideal, defIdeal); const baseline = clamp(opts.baseline, defBase);
  const cutoff = (id) => ymdAdd(todayOf(id, now), -ACTIVE_WINDOW_DAYS);
  const per = members.map((m) => {
    const custs = db.prepare('SELECT id, market FROM dist_customers WHERE owner_id = ? AND archived = 0').all(m.user_id);
    let active = 0; let potential = 0; let current = 0; let unknown = 0; let unknownCust = 0;
    custs.forEach((c) => {
      const os = db.prepare('SELECT id, ordered_on FROM dist_orders WHERE customer_id = ? ORDER BY ordered_on DESC, id DESC LIMIT 3').all(c.id);
      if (!os.length || os[0].ordered_on < cutoff(m.user_id)) return;
      active += 1;
      const baskets = os.map((o) => orderBv(orderItems(o.id, c.market)));
      const known = baskets.filter((b) => b.unknown === 0);
      if (!known.length) { unknownCust += 1; return; }
      unknown += baskets.reduce((a, b) => a + b.unknown, 0);
      const basket = known.reduce((a, b) => a + b.bv, 0) / known.length;
      potential += basket * ideal; current += basket * baseline;
    });
    return { user_id: m.user_id, name: m.name, team: m.team, active, potential_bv: Math.round(potential * 100) / 100, baseline_bv: Math.round(current * 100) / 100, customers_without_bv: unknownCust };
  });
  const stats = statsFor(ids, range, Object.fromEntries(ids.map((id) => [id, todayOf(id, now)])), now);
  per.forEach((p) => { p.actual_bv = stats[p.user_id].bv_month; });
  const tot = per.reduce((a, p) => ({ active: a.active + p.active, potential_bv: a.potential_bv + p.potential_bv, baseline_bv: a.baseline_bv + p.baseline_bv, actual_bv: a.actual_bv + p.actual_bv, without_bv: a.without_bv + p.customers_without_bv }), { active: 0, potential_bv: 0, baseline_bv: 0, actual_bv: 0, without_bv: 0 });
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    month: range.label, rates: { ideal, baseline, defaults: { ideal: defIdeal, baseline: defBase }, observed: obs, observed_used: { ideal: !!useObsIdeal, baseline: !!useObsBase }, min_observed: MIN_OBSERVED },
    people: per, total: { active: tot.active, potential_bv: r2(tot.potential_bv), baseline_bv: r2(tot.baseline_bv), actual_bv: r2(tot.actual_bv), gain_bv: r2(tot.potential_bv - tot.baseline_bv), customers_without_bv: tot.without_bv },
    goal: goalOf(owner),
  };
}

module.exports = {
  MARKETS, TOUCH_DAYS, TOUCH_LABEL: M.TOUCH_LABEL, ACTIVE_WINDOW_DAYS,
  catalog, setBv, setDuration, addProduct, setProductActive, markWarmSeen, emailStats, REORDER_DAY, LEAD_DAYS,
  customersOf, customerDetail, allCustomers, customerDetailAny, addCustomer, updateCustomer, archiveCustomer,
  addOrder, updateOrder, deleteOrder, addTouch, updateTouch, doneTouch, deleteTouch,
  today, setGoal, overview, projection, defaultMarket,
  orderItems, ownerNameOf, ownerCtx, composeFor, validEmail, isSuppressed, ymdAdd, todayOf, tzOf,
  templatesOf, setTemplate, resetTemplate,
};

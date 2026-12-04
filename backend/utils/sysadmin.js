// Administración del sistema: finanzas básicas de un sistema autosustentable.
//
// Reglas (todo se explica en la pantalla, en lenguaje simple):
//   · Cada miembro paga una membresía mensual; la del líder productivo (y de otros roles) puede costar distinto.
//   · "Activo" = pagó. El Líder de Sistema desactiva a todos al empezar el mes y los activa uno a uno cuando pagan.
//   · Los boletos B.I.T también son ingreso del sistema: lo cobrado (pagos y abonos) y lo que falta por cobrar
//     (saldos de abonados y boletos no pagados).
//   · Los gastos (fijos mensuales y únicos) se restan para saber si el sistema se sostiene.
// Dinero "cobrado" = ya entró · "por cobrar" = te lo deben · "resultado" = cobrado − gastos.
//
// Mes de gracia: quien se une durante el mes en curso no paga hasta el mes siguiente. Mientras tanto no cuenta como
// pendiente ni como ingreso esperado; su aporte entra cuando el Líder de Sistema lo marca como pagó (activación manual).
//
// El mes en curso lo abre y lo cierra el Líder de Sistema (así el historial no se pierde al desactivar a todos).
const db = require('../db');
const B = require('./brand');
const { localDate } = require('./tz');
const { ROLE_LABELS } = require('./stages');

const TIERS = ['member', 'productive', 'module', 'system'];
const TIER_LABEL = { member: 'Miembro', productive: 'Líder productivo', module: 'Líder de módulo', system: 'Líder de sistema' };
const ROLE_TIER = { distributor: 'member', productive_leader: 'productive', module_leader: 'module', system_leader: 'system' };
const CATEGORIES = [
  { key: 'sala', label: 'Sala o local' },
  { key: 'plataforma', label: 'Plataforma y tecnología' },
  { key: 'publicidad', label: 'Publicidad' },
  { key: 'eventos', label: 'Eventos y premios' },
  { key: 'apoyo', label: 'Apoyo y comisiones' },
  { key: 'otros', label: 'Otros' },
];
const CLOSE_FROM_DAY = 25; // desde este día del mes se puede cerrar el mes en curso

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sysadmin_settings (
      system_id INTEGER PRIMARY KEY REFERENCES systems(id) ON DELETE CASCADE,
      price_member REAL, price_productive REAL, price_module REAL, price_system REAL, price_ticket REAL,
      opening_balance REAL NOT NULL DEFAULT 0,
      open_period TEXT, configured_at TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS sysadmin_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period TEXT NOT NULL, tier TEXT NOT NULL, amount REAL NOT NULL,
      paid_at TEXT NOT NULL DEFAULT (datetime('now')), voided INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_sysadmin_payment ON sysadmin_payments(user_id, period) WHERE voided = 0;
    CREATE INDEX IF NOT EXISTS idx_sysadmin_pay_sys ON sysadmin_payments(system_id, period);
    CREATE TABLE IF NOT EXISTS sysadmin_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, system_id INTEGER NOT NULL,
      concept TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('monthly', 'once')),
      start_period TEXT NOT NULL, end_period TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_sysadmin_exp_sys ON sysadmin_expenses(system_id);
    CREATE TABLE IF NOT EXISTS sysadmin_periods (
      system_id INTEGER NOT NULL, period TEXT NOT NULL, closed_at TEXT NOT NULL DEFAULT (datetime('now')),
      members_total INTEGER NOT NULL, members_paid INTEGER NOT NULL,
      memb_expected REAL NOT NULL, memb_cobrado REAL NOT NULL, tickets_cobrado REAL NOT NULL, tickets_vendidos INTEGER NOT NULL,
      gastos REAL NOT NULL, resultado REAL NOT NULL,
      PRIMARY KEY (system_id, period));
  `);
}
ensureSchema();
(function addManualColumn() {
  const cols = db.prepare("PRAGMA table_info('sysadmin_payments')").all().map((c) => c.name);
  if (!cols.includes('manual')) db.exec('ALTER TABLE sysadmin_payments ADD COLUMN manual INTEGER NOT NULL DEFAULT 0'); // 1 = lo marcó el líder
}());

// ─────── Periodos (YYYY-MM) en la hora del país del sistema ───────
const tzOf = (systemId) => B.brandOfSystem(systemId).tz;
const calendarPeriod = (systemId, now = new Date()) => localDate(now, tzOf(systemId)).slice(0, 7);
const calendarDay = (systemId, now = new Date()) => parseInt(localDate(now, tzOf(systemId)).slice(8, 10), 10);
function nextPeriod(p) { const [y, m] = p.split('-').map(Number); const d = new Date(Date.UTC(y, m, 1)); return d.toISOString().slice(0, 7); }
function prevPeriod(p) { const [y, m] = p.split('-').map(Number); const d = new Date(Date.UTC(y, m - 2, 1)); return d.toISOString().slice(0, 7); }

// ─────── Tarifas ───────
const getSettings = (systemId) => db.prepare('SELECT * FROM sysadmin_settings WHERE system_id = ?').get(systemId) || null;
const isConfigured = (s) => !!(s && s.configured_at && s.price_member != null && s.price_productive != null && s.price_ticket != null);
const priceOf = (s, tier) => (s ? s[`price_${tier}`] : null);

// Precio del boleto B.I.T que configuró el Líder de Sistema (null si aún no lo configuró).
function ticketPriceOf(systemId) {
  const s = getSettings(systemId);
  return isConfigured(s) && s.price_ticket > 0 ? s.price_ticket : null;
}

function openPeriod(systemId, now = new Date()) {
  const s = getSettings(systemId);
  return (s && s.open_period) || calendarPeriod(systemId, now);
}
function periodInfo(systemId, now = new Date()) {
  const open = openPeriod(systemId, now);
  const cal = calendarPeriod(systemId, now);
  const day = calendarDay(systemId, now);
  const behind = cal > open;
  const canClose = behind || (cal === open && day >= CLOSE_FROM_DAY);
  return { open, calendar: cal, day, behind, can_close: canClose, close_from_day: CLOSE_FROM_DAY, next: nextPeriod(open) };
}

const money = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 100) / 100 : 0);
function cleanPrice(v, { required = false } = {}) {
  if (v === '' || v == null) return required ? NaN : null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) return NaN;
  return n;
}

// Guarda tarifas. Devuelve { error } o { settings }.
function saveSettings(systemId, input, now = new Date()) {
  const member = cleanPrice(input.price_member, { required: true });
  const productive = cleanPrice(input.price_productive, { required: true });
  const ticket = cleanPrice(input.price_ticket, { required: true });
  const module = cleanPrice(input.price_module ?? input.price_productive, { required: true });
  const system = cleanPrice(input.price_system ?? 0, { required: true });
  const opening = cleanPrice(input.opening_balance ?? 0, { required: true });
  if ([member, productive, ticket, module, system].some(Number.isNaN)) return { error: 'Escribe el precio de cada cosa con números (puede ser 0).' };
  if (Number.isNaN(opening)) return { error: 'El saldo inicial debe ser un número.' };
  const prev = getSettings(systemId);
  const first = !isConfigured(prev);
  db.prepare(`
    INSERT INTO sysadmin_settings (system_id, price_member, price_productive, price_module, price_system, price_ticket, opening_balance, open_period, configured_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(system_id) DO UPDATE SET price_member = excluded.price_member, price_productive = excluded.price_productive,
      price_module = excluded.price_module, price_system = excluded.price_system, price_ticket = excluded.price_ticket,
      opening_balance = excluded.opening_balance, updated_at = datetime('now'),
      open_period = COALESCE(sysadmin_settings.open_period, excluded.open_period),
      configured_at = COALESCE(sysadmin_settings.configured_at, excluded.configured_at)
  `).run(systemId, member, productive, module, system, ticket, opening, calendarPeriod(systemId, now));
  if (first) reconcile(systemId, now); // los miembros que ya están activos cuentan como pagados este mes
  return { settings: getSettings(systemId) };
}

// ─────── Miembros y membresías ───────
// Miembros = todo el sistema salvo Líder Supremo. El rol con la tarifa más alta es el que cuenta (roles múltiples).
function membersOf(systemId) {
  return db.prepare(`
    SELECT u.id, u.full_name, u.role, u.active, u.distributor_code, u.created_at,
           (SELECT GROUP_CONCAT(role) FROM user_roles ur WHERE ur.user_id = u.id) AS roles_concat
    FROM users u WHERE u.system_id = ? AND u.role != 'lider_supremo' ORDER BY u.full_name`).all(systemId);
}
function tierFor(user, settings) {
  const roles = [user.role, ...String(user.roles_concat || '').split(',').filter(Boolean)];
  let best = null;
  roles.forEach((r) => {
    const t = ROLE_TIER[r];
    if (!t) return;
    const p = priceOf(settings, t) || 0;
    if (!best || p > best.price) best = { tier: t, price: p };
  });
  return best || { tier: 'member', price: priceOf(settings, 'member') || 0 };
}

// Mes de gracia: se unió en el mes en curso (o después) → empieza a pagar el mes siguiente.
function isGrace(user, systemId, open) {
  if (!user.created_at) return false;
  const created = localDate(new Date(`${String(user.created_at).replace(' ', 'T')}Z`), tzOf(systemId)).slice(0, 7);
  return created >= open;
}

const paymentOf = (userId, period) => db.prepare('SELECT * FROM sysadmin_payments WHERE user_id = ? AND period = ? AND voided = 0').get(userId, period);

// En el mes en curso, "pagó" = está activo. Esto deja los pagos del periodo igual al estado de activación.
// Los miembros en gracia no se cobran solos: solo cuenta el pago que el Líder de Sistema marca a mano.
function reconcile(systemId, now = new Date()) {
  const s = getSettings(systemId);
  if (!isConfigured(s)) return;
  const period = openPeriod(systemId, now);
  db.transaction(() => {
    membersOf(systemId).forEach((u) => {
      const { tier, price } = tierFor(u, s);
      const pay = paymentOf(u.id, period);
      const grace = isGrace(u, systemId, period);
      if (!(price > 0)) { if (pay) db.prepare('UPDATE sysadmin_payments SET voided = 1 WHERE id = ?').run(pay.id); return; }
      if (!u.active) { if (pay) db.prepare('UPDATE sysadmin_payments SET voided = 1 WHERE id = ?').run(pay.id); return; }
      if (grace) { if (pay && !pay.manual) db.prepare('UPDATE sysadmin_payments SET voided = 1 WHERE id = ?').run(pay.id); return; }
      if (!pay) db.prepare('INSERT INTO sysadmin_payments (system_id, user_id, period, tier, amount) VALUES (?, ?, ?, ?, ?)').run(systemId, u.id, period, tier, price);
    });
  })();
}

// Estado de la membresía de cada miembro en el mes abierto (mismas reglas que el resumen):
//   paid = pagó · pending = debe pagar y no ha pagado · grace = mes de gracia · exempt = tarifa 0.
// Sin tarifas configuradas, «activo = pagó» (así lo maneja el Líder de Sistema) y no hay monto.
function membershipStatus(systemId, now = new Date()) {
  const s = getSettings(systemId);
  const configured = isConfigured(s);
  const period = openPeriod(systemId, now);
  const out = new Map();
  membersOf(systemId).forEach((u) => {
    if (!configured) { out.set(u.id, { status: u.active ? 'paid' : 'pending', price: null }); return; }
    const { price } = tierFor(u, s);
    const exempt = !(price > 0);
    const grace = !exempt && isGrace(u, systemId, period);
    const paid = !!paymentOf(u.id, period) || (!exempt && !grace && !!u.active);
    out.set(u.id, { status: exempt ? 'exempt' : paid ? 'paid' : grace ? 'grace' : 'pending', price: exempt ? 0 : price });
  });
  return { configured, period, members: out };
}

// El Líder de Sistema marca que alguien pagó (también sirve para un miembro en gracia que quiere pagar antes).
function markPaid(systemId, userId, now = new Date()) {
  const s = getSettings(systemId);
  if (!isConfigured(s)) return { error: 'Primero configura las tarifas.', status: 409 };
  const u = membersOf(systemId).find((m) => m.id === userId);
  if (!u) return { error: 'Ese miembro no es de tu sistema.', status: 404 };
  const { tier, price } = tierFor(u, s);
  if (!(price > 0)) return { error: 'Esa persona está exenta de membresía.', status: 400 };
  const period = openPeriod(systemId, now);
  db.transaction(() => {
    if (!u.active) db.prepare('UPDATE users SET active = 1 WHERE id = ?').run(userId);
    const pay = paymentOf(userId, period);
    if (!pay) db.prepare('INSERT INTO sysadmin_payments (system_id, user_id, period, tier, amount, manual) VALUES (?, ?, ?, ?, ?, 1)').run(systemId, userId, period, tier, price);
    else if (!pay.manual) db.prepare('UPDATE sysadmin_payments SET manual = 1 WHERE id = ?').run(pay.id);
  })();
  return { ok: true };
}
// Lo llaman las rutas de usuarios cuando alguien se activa o desactiva.
// manual = true cuando el líder lo activó a propósito (cuenta como pago aunque el miembro esté en gracia).
function onActiveChanged(userId, opts = {}) {
  const now = opts.now || new Date();
  const u = db.prepare('SELECT system_id, active FROM users WHERE id = ?').get(userId);
  if (!u || !u.system_id) return;
  if (opts.manual && u.active) { markPaid(u.system_id, userId, now); return; }
  reconcile(u.system_id, now);
}

// ─────── Boletos ───────
// Recorre la historia de cada invitado: cobrado por mes (pagos y abonos), saldo pendiente y boletos vendidos por mes.
function ticketsOf(systemId, price, now = new Date()) {
  const tz = tzOf(systemId);
  const rows = db.prepare(`
    SELECT h.guest_id, h.to_stage, h.amount, h.scanned_at, g.full_name AS guest_name, u.full_name AS inviter
    FROM stage_history h JOIN guests g ON g.id = h.guest_id JOIN users u ON u.id = g.distributor_id
    WHERE u.system_id = ? AND h.to_stage IN ('BOLETO_PAGO', 'BOLETO_ABONADO', 'BOLETO_NO_PAGO', 'BOLETO_NO_INTERESADO')
    ORDER BY h.guest_id, h.scanned_at, h.id`).all(systemId);
  const periodOf = (ts) => localDate(new Date(`${String(ts).replace(' ', 'T')}Z`), tz).slice(0, 7);
  const cobrado = {};   // periodo → dinero cobrado
  const vendidos = {};  // periodo → boletos registrados (sin "no interesado")
  const pending = [];   // personas con saldo o sin pagar
  let i = 0;
  while (i < rows.length) {
    const gid = rows[i].guest_id;
    let paid = 0; let last = null; let first = null;
    for (; i < rows.length && rows[i].guest_id === gid; i += 1) {
      const r = rows[i]; const p = periodOf(r.scanned_at);
      if (r.to_stage !== 'BOLETO_NO_INTERESADO' && !first) first = r;
      if (r.to_stage === 'BOLETO_ABONADO' && r.amount > 0) { paid += r.amount; cobrado[p] = (cobrado[p] || 0) + r.amount; }
      if (r.to_stage === 'BOLETO_PAGO') {
        const rest = Math.max(0, (price || 0) - paid);
        if (rest > 0) cobrado[p] = (cobrado[p] || 0) + rest;
        paid = Math.max(paid, price || 0);
      }
      last = r;
    }
    // Boleto vendido = quedó registrado y la persona no terminó como "no interesada".
    if (first && last.to_stage !== 'BOLETO_NO_INTERESADO') { const fp = periodOf(first.scanned_at); vendidos[fp] = (vendidos[fp] || 0) + 1; }
    if (!last || last.to_stage === 'BOLETO_PAGO' || last.to_stage === 'BOLETO_NO_INTERESADO') continue;
    const saldo = last.to_stage === 'BOLETO_ABONADO' ? Math.max(0, (price || 0) - paid) : (price || 0);
    if (saldo > 0) {
      const since = periodOf(first ? first.scanned_at : last.scanned_at);
      pending.push({
        guest_id: gid, name: last.guest_name, inviter: last.inviter,
        state: last.to_stage === 'BOLETO_ABONADO' ? 'abonado' : 'no_pago',
        paid: money(paid), balance: money(saldo),
        since: localDate(new Date(`${String((first || last).scanned_at).replace(' ', 'T')}Z`), tz),
        days: Math.max(0, Math.round((Date.parse(`${localDate(now, tz)}T00:00:00Z`) - Date.parse(`${localDate(new Date(`${String((first || last).scanned_at).replace(' ', 'T')}Z`), tz)}T00:00:00Z`)) / 86400000)),
        period: since,
      });
    }
  }
  pending.sort((a, b) => b.days - a.days);
  return {
    cobrado, vendidos, pending,
    pending_total: money(pending.reduce((s, r) => s + r.balance, 0)),
    counts: { abonado: pending.filter((p) => p.state === 'abonado').length, no_pago: pending.filter((p) => p.state === 'no_pago').length },
  };
}

// ─────── Gastos ───────
const expensesOf = (systemId) => db.prepare('SELECT * FROM sysadmin_expenses WHERE system_id = ? ORDER BY kind, concept').all(systemId);
function expenseApplies(e, period) {
  if (e.kind === 'once') return e.start_period === period;
  return e.start_period <= period && (!e.end_period || e.end_period >= period);
}
const expensesFor = (systemId, period) => expensesOf(systemId).filter((e) => expenseApplies(e, period));
const sumExpenses = (list) => money(list.reduce((s, e) => s + e.amount, 0));

function addExpense(systemId, input, now = new Date()) {
  const concept = String(input.concept || '').trim().slice(0, 120);
  const amount = Number(input.amount);
  const kind = input.kind === 'once' ? 'once' : 'monthly';
  const category = CATEGORIES.some((c) => c.key === input.category) ? input.category : 'otros';
  if (!concept) return { error: 'Escribe en qué se gasta.' };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return { error: 'El monto debe ser un número mayor que 0.' };
  const id = db.prepare('INSERT INTO sysadmin_expenses (system_id, concept, category, amount, kind, start_period) VALUES (?, ?, ?, ?, ?, ?)')
    .run(systemId, concept, category, amount, kind, openPeriod(systemId, now)).lastInsertRowid;
  return { expense: db.prepare('SELECT * FROM sysadmin_expenses WHERE id = ?').get(id) };
}
function updateExpense(systemId, id, input, now = new Date()) {
  const e = db.prepare('SELECT * FROM sysadmin_expenses WHERE id = ? AND system_id = ?').get(id, systemId);
  if (!e) return { error: 'Gasto no encontrado.', status: 404 };
  const open = openPeriod(systemId, now);
  const concept = input.concept !== undefined ? String(input.concept).trim().slice(0, 120) : e.concept;
  const amount = input.amount !== undefined ? Number(input.amount) : e.amount;
  const category = input.category !== undefined && CATEGORIES.some((c) => c.key === input.category) ? input.category : e.category;
  if (!concept) return { error: 'Escribe en qué se gasta.' };
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e9) return { error: 'El monto debe ser un número mayor que 0.' };
  if (e.kind === 'once' && e.start_period < open) return { error: 'Ese gasto es de un mes ya cerrado.' };
  // Un gasto mensual que ya venía de meses anteriores: el cambio aplica desde este mes (la historia no cambia).
  if (e.kind === 'monthly' && e.start_period < open && Number(amount) !== Number(e.amount)) {
    db.prepare('UPDATE sysadmin_expenses SET end_period = ? WHERE id = ?').run(prevPeriod(open), e.id);
    const nid = db.prepare('INSERT INTO sysadmin_expenses (system_id, concept, category, amount, kind, start_period) VALUES (?, ?, ?, ?, ?, ?)')
      .run(systemId, concept, category, amount, 'monthly', open).lastInsertRowid;
    return { expense: db.prepare('SELECT * FROM sysadmin_expenses WHERE id = ?').get(nid) };
  }
  db.prepare('UPDATE sysadmin_expenses SET concept = ?, category = ?, amount = ? WHERE id = ?').run(concept, category, amount, e.id);
  return { expense: db.prepare('SELECT * FROM sysadmin_expenses WHERE id = ?').get(e.id) };
}
function removeExpense(systemId, id, now = new Date()) {
  const e = db.prepare('SELECT * FROM sysadmin_expenses WHERE id = ? AND system_id = ?').get(id, systemId);
  if (!e) return { error: 'Gasto no encontrado.', status: 404 };
  const open = openPeriod(systemId, now);
  if (e.kind === 'once') {
    if (e.start_period < open) return { error: 'Ese gasto es de un mes ya cerrado.' };
    db.prepare('DELETE FROM sysadmin_expenses WHERE id = ?').run(e.id);
  } else if (e.start_period >= open) {
    db.prepare('DELETE FROM sysadmin_expenses WHERE id = ?').run(e.id);          // nunca llegó a contar
  } else {
    db.prepare('UPDATE sysadmin_expenses SET end_period = ? WHERE id = ?').run(prevPeriod(open), e.id); // deja de contar desde este mes
  }
  return { ok: true };
}

// ─────── Resumen del mes ───────
function summarize(systemId, now = new Date()) {
  const s = getSettings(systemId);
  const per = periodInfo(systemId, now);
  const period = per.open;
  const tz = tzOf(systemId);
  const brand = B.brandOfSystem(systemId);
  const members = membersOf(systemId).map((u) => {
    const { tier, price } = tierFor(u, s);
    const pay = paymentOf(u.id, period);
    const exempt = !(price > 0);
    const grace = !exempt && isGrace(u, systemId, period);
    const paid = !!pay || (!exempt && !grace && !!u.active);
    return {
      id: u.id, name: u.full_name, role: u.role, role_label: ROLE_LABELS[u.role] || u.role, code: u.distributor_code,
      tier, tier_label: TIER_LABEL[tier], price, exempt, active: !!u.active,
      paid, grace: grace && !paid, paid_at: pay ? pay.paid_at : null,
    };
  });
  // Pagan este mes: todos menos los exentos y los que están en su mes de gracia sin haber pagado.
  const payers = members.filter((m) => !m.exempt && !m.grace);
  const paid = payers.filter((m) => m.paid);
  const pendingMem = payers.filter((m) => !m.paid);
  const membCobrado = money(paid.reduce((t, m) => t + m.price, 0));
  const membPendiente = money(pendingMem.reduce((t, m) => t + m.price, 0));

  const tk = ticketsOf(systemId, s.price_ticket, now);
  const ticketsCobrado = money(tk.cobrado[period] || 0);
  const gastosList = expensesFor(systemId, period);
  const gastos = sumExpenses(gastosList);
  const cobrado = money(membCobrado + ticketsCobrado);
  const porCobrar = money(membPendiente + tk.pending_total);
  const resultado = money(cobrado - gastos);

  // Punto de equilibrio: cuántos miembros pagando cubren lo que falta después de los boletos.
  const avgPrice = payers.length ? payers.reduce((t, m) => t + m.price, 0) / payers.length : 0;
  const needFromMembers = Math.max(0, gastos - ticketsCobrado);
  const membersNeeded = avgPrice > 0 ? Math.ceil(needFromMembers / avgPrice) : 0;
  const coverage = gastos > 0 ? Math.round((cobrado / gastos) * 100) : null;
  const collectionRate = payers.length ? Math.round((paid.length / payers.length) * 100) : null;

  // Caja acumulada = saldo inicial + resultados de meses cerrados + mes en curso.
  const closed = db.prepare('SELECT * FROM sysadmin_periods WHERE system_id = ? ORDER BY period DESC').all(systemId);
  const closedResult = money(closed.reduce((t, c) => t + c.resultado, 0));
  const cash = money((s.opening_balance || 0) + closedResult + resultado);
  const reserveTarget = gastos;

  const history = closed.slice(0, 5).reverse().map((c) => ({
    period: c.period, closed: true, cobrado: money(c.memb_cobrado + c.tickets_cobrado), memb_cobrado: c.memb_cobrado, tickets_cobrado: c.tickets_cobrado,
    gastos: c.gastos, resultado: c.resultado, members_paid: c.members_paid, members_total: c.members_total,
  }));
  history.push({ period, closed: false, cobrado, memb_cobrado: membCobrado, tickets_cobrado: ticketsCobrado, gastos, resultado, members_paid: paid.length, members_total: payers.length });

  // Estado de salud y siguientes pasos en lenguaje simple.
  const fmt = (n) => B.formatMoney(n, brand);
  let level; let message;
  if (gastos <= 0) { level = 'yellow'; message = 'Aún no registras gastos. Sin ellos no puedo decirte si tu sistema se sostiene.'; }
  else if (cobrado >= gastos) { level = 'green'; message = `Tu sistema cubre sus gastos este mes y le sobran ${fmt(resultado)}.`; }
  else if (cobrado >= gastos * 0.5) { level = 'yellow'; message = `Aún no cubres tus gastos: faltan ${fmt(gastos - cobrado)}.`; }
  else { level = 'red'; message = `Hoy solo cubres el ${coverage || 0}% de tus gastos: faltan ${fmt(gastos - cobrado)}.`; }

  const steps = [];
  if (gastos <= 0) steps.push('Registra tus gastos fijos del mes (sala, plataforma, publicidad…) para conocer tu punto de equilibrio.');
  if (pendingMem.length) {
    const pct = gastos > 0 ? Math.min(100, Math.round((membPendiente / gastos) * 100)) : null;
    steps.push(`Cobra a ${pendingMem.length} miembro${pendingMem.length === 1 ? '' : 's'} que aún no ${pendingMem.length === 1 ? 'ha pagado' : 'han pagado'} (${fmt(membPendiente)})${pct != null ? `: eso equivale al ${pct}% de tus gastos` : ''}.`);
  }
  const graceN = members.filter((m) => m.grace).length;
  if (graceN) steps.push(`${graceN} miembro${graceN === 1 ? '' : 's'} nuevo${graceN === 1 ? '' : 's'} en su mes de gracia: empiezan a pagar en ${nextPeriod(period)}. Si pagan antes, márcalos como pagó.`);
  if (tk.pending.length) steps.push(`Tienes ${fmt(tk.pending_total)} por cobrar en boletos de ${tk.pending.length} persona${tk.pending.length === 1 ? '' : 's'}. Empieza por los más antiguos.`);
  if (gastos > 0 && cobrado >= gastos && cash < reserveTarget) steps.push(`Forma una reserva de ${fmt(reserveTarget)} (un mes de gastos) antes de nuevos gastos grandes.`);
  if (per.behind) steps.push(`Ya terminó ${period}: ciérralo para guardar el resumen y empezar el siguiente mes.`);
  if (!steps.length) steps.push('Todo en orden. Revisa tus gastos cada mes y mantén tu reserva.');

  return {
    period, period_info: per, currency: { code: brand.currency, locale: brand.locale, label: brand.label },
    kpis: { cobrado, por_cobrar: porCobrar, gastos, resultado, coverage, potential: money(cobrado + porCobrar - gastos) },
    income: { memberships: membCobrado, tickets: ticketsCobrado },
    pending: { memberships: membPendiente, tickets: tk.pending_total },
    members: {
      list: members, total: payers.length, paid: paid.length, pending: pendingMem.length,
      exempt: members.filter((m) => m.exempt).length, grace: members.filter((m) => m.grace).length, collection_rate: collectionRate,
    },
    break_even: { gastos, tickets_cobrado: ticketsCobrado, need_from_members: money(needFromMembers), avg_price: money(avgPrice), members_needed: membersNeeded, members_paid: paid.length },
    tickets: { sold_this_month: tk.vendidos[period] || 0, cobrado: ticketsCobrado, pending: tk.pending, pending_total: tk.pending_total, counts: tk.counts, price: s.price_ticket },
    expenses: { list: gastosList.map((e) => ({ ...e, category_label: (CATEGORIES.find((c) => c.key === e.category) || {}).label })), total: gastos },
    cash: { balance: cash, opening: s.opening_balance || 0, reserve_target: reserveTarget, reserve_ok: gastos > 0 && cash >= reserveTarget },
    health: { level, message, steps },
    history,
  };
}

// ─────── Cierre del mes ───────
// Guarda el resumen del mes, abre el siguiente y desactiva a todos para que vayan pagando.
function closePeriod(systemId, actorId, now = new Date()) {
  const s = getSettings(systemId);
  if (!isConfigured(s)) return { error: 'Primero configura las tarifas.', status: 409 };
  const per = periodInfo(systemId, now);
  if (!per.can_close) return { error: `Todavía es pronto para cerrar el mes: podrás hacerlo desde el día ${CLOSE_FROM_DAY}.`, status: 409 };
  reconcile(systemId, now);
  const sum = summarize(systemId, now);
  let deactivated = 0;
  db.transaction(() => {
    db.prepare(`
      INSERT OR REPLACE INTO sysadmin_periods (system_id, period, members_total, members_paid, memb_expected, memb_cobrado, tickets_cobrado, tickets_vendidos, gastos, resultado)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(systemId, per.open, sum.members.total, sum.members.paid, money(sum.income.memberships + sum.pending.memberships),
        sum.income.memberships, sum.income.tickets, sum.tickets.sold_this_month, sum.kpis.gastos, sum.kpis.resultado);
    db.prepare('UPDATE sysadmin_settings SET open_period = ?, updated_at = datetime(\'now\') WHERE system_id = ?').run(per.next, systemId);
    deactivated = db.prepare(`
      UPDATE users SET active = 0
      WHERE system_id = ? AND active = 1 AND id != ? AND role NOT IN ('lider_supremo', 'system_leader')`).run(systemId, actorId).changes;
  })();
  reconcile(systemId, now);
  return { ok: true, closed: per.open, opened: per.next, deactivated };
}

module.exports = {
  TIERS, TIER_LABEL, CATEGORIES, CLOSE_FROM_DAY,
  getSettings, isConfigured, ticketPriceOf, saveSettings, periodInfo, openPeriod, calendarPeriod, nextPeriod, prevPeriod,
  membersOf, tierFor, reconcile, markPaid, isGrace, onActiveChanged, membershipStatus,
  ticketsOf, expensesOf, expensesFor, addExpense, updateExpense, removeExpense,
  summarize, closePeriod,
};

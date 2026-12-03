// Comunicados del Líder Supremo: un correo redactado a mano que se envía a todos los usuarios de la plataforma,
// con la identidad de la plataforma (remitente y encabezado «Metanoia»). Reglas:
//   · Solo el Líder Supremo. Antes de enviar a todos puede mandarse una prueba a su propio correo.
//   · Destinatarios: usuarios con correo válido (opcionalmente también los desactivados). Se omiten correos repetidos,
//     rebotes/quejas (seguimiento_bajas), correos que ya rebotaron de forma PERMANENTE (la dirección no existe; los rebotes
//     temporales, como buzón lleno, no se omiten), dominios que no existen (se comprueba al enviar) y quienes se dieron de baja.
//   · Se envía en segundo plano (≈2 por segundo, límite de Resend) y se retoma si el servidor se reinicia: cada
//     destinatario queda registrado como pendiente → enviado/fallido/omitido, así nunca se duplica un envío.
//   · {nombre} se reemplaza por el nombre de cada persona. Cada correo lleva enlace para dejar de recibir comunicados.
const crypto = require('crypto');
const db = require('../db');
const B = require('./brand');
const { sendViaResend } = require('./email');
const S = require('./seguimiento');
const { firstName } = require('./distribution_messages');
const D = require('./announcement_design');

const LIMITS = { subject: 150, body: 8000 };
const GAP_MS = 600;
const FOOTER = 'Recibes este correo porque tienes una cuenta en la plataforma.';
const TOKENS = ['nombre'];
const ROLES = ['lider_supremo', 'system_leader', 'module_leader', 'productive_leader', 'distributor'];

db.exec(`
  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT, subject TEXT NOT NULL, body TEXT NOT NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, include_inactive INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'sending', created_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT);
  CREATE TABLE IF NOT EXISTS announcement_sends (
    announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', error TEXT, sent_at TEXT,
    PRIMARY KEY (announcement_id, user_id));
  CREATE TABLE IF NOT EXISTS announce_optouts (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
`);

// Seguimiento de cada correo (lo llena el aviso de Resend: entregado, abierto, rebotado, queja).
['resend_id TEXT', 'delivered_at TEXT', 'opened_at TEXT', 'open_count INTEGER NOT NULL DEFAULT 0', 'bounced_at TEXT', 'bounce_type TEXT', 'complained_at TEXT'].forEach((def) => {
  const col = def.split(' ')[0];
  if (!db.prepare('PRAGMA table_info(announcement_sends)').all().some((c) => c.name === col)) db.exec(`ALTER TABLE announcement_sends ADD COLUMN ${def}`);
});
db.exec('CREATE INDEX IF NOT EXISTS idx_ann_sends_resend ON announcement_sends(resend_id)');
if (!db.prepare('PRAGMA table_info(announcements)').all().some((c) => c.name === 'roles')) db.exec('ALTER TABLE announcements ADD COLUMN roles TEXT'); // NULL = todos los roles

const validEmail = (e) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const cleanMultiline = (v, n) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const cleanLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const unknownTokens = (t) => [...new Set([...String(t).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !TOKENS.includes(k)))];
const renderFor = (text, user) => String(text).replace(/\{nombre\}/g, firstName(user.full_name) || 'hola');

// ─── Baja de comunicados (sin columna nueva: la firma se calcula con el secreto del servidor) ───
const sig = (userId) => crypto.createHmac('sha256', process.env.JWT_SECRET || 'dev').update(`announce:${userId}`).digest('hex').slice(0, 32);
const unsubUrl = (userId) => `${S.baseUrl()}/api/announcements/baja/${userId}/${sig(userId)}`;
function verifyUnsub(userId, signature) {
  const a = Buffer.from(sig(userId)); const b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const optOut = (userId) => db.prepare('INSERT OR IGNORE INTO announce_optouts (user_id) VALUES (?)').run(userId);

// ─── Destinatarios ───
// roles = lista de roles a los que va dirigido (null = todos). Cuenta el rol principal y los roles adicionales de cada persona.
const parseRoles = (raw) => {
  if (raw == null || raw === '') return { roles: null };
  const list = [...new Set((Array.isArray(raw) ? raw : String(raw).split(',')).map((r) => String(r).trim()).filter(Boolean))];
  if (!list.length) return { error: 'Elige al menos un rol.' };
  const bad = list.filter((r) => !ROLES.includes(r));
  if (bad.length) return { error: 'Hay un rol que no existe.' };
  return { roles: list.length === ROLES.length ? null : list };
};
// Correos que rebotaron de forma PERMANENTE en un comunicado (la dirección no existe) y después no han vuelto a recibir uno.
// Los rebotes temporales (buzón lleno, servidor caído) no cuentan: esa dirección sí existe y se vuelve a intentar.
// Cambiar el correo de la persona la devuelve a la lista, porque el filtro es por dirección.
function bouncedEmails() {
  return new Set(db.prepare(`SELECT DISTINCT lower(s.email) AS e FROM announcement_sends s WHERE s.bounced_at IS NOT NULL AND lower(COALESCE(s.bounce_type, '')) = 'permanent'
    AND NOT EXISTS (SELECT 1 FROM announcement_sends d WHERE lower(d.email) = lower(s.email) AND d.delivered_at IS NOT NULL AND d.delivered_at > s.bounced_at)`).all().map((r) => r.e));
}

// ¿El dominio del correo puede recibir correo? Solo dice NO cuando el DNS confirma que no existe (sin MX ni dirección).
// Ante cualquier duda (DNS caído, tiempo agotado) responde SÍ: nunca se omite un correo real por un fallo de red.
const dns = require('dns').promises;
const domainCache = new Map();
async function domainCanReceive(email) {
  const domain = String(email).split('@')[1];
  if (!domain) return false;
  const hit = domainCache.get(domain);
  if (hit && Date.now() - hit.at < 6 * 3600 * 1000) return hit.ok;
  const gone = (e) => e && (e.code === 'ENOTFOUND' || e.code === 'ENODATA');
  let ok = true;
  try {
    const mx = await dns.resolveMx(domain);
    if (mx.length === 1 && !mx[0].exchange) ok = false; // «MX nulo»: el dominio declara que no recibe correo
  } catch (e) {
    if (gone(e)) {
      const has = (f) => f(domain).then((r) => r.length > 0, (er) => (gone(er) ? false : true));
      ok = (await has(dns.resolve4)) || (await has(dns.resolve6));
    }
  }
  domainCache.set(domain, { ok, at: Date.now() });
  return ok;
}
function recipients(includeInactive = true, roles = null) {
  const rows = db.prepare(`SELECT id, full_name, email, active, role FROM users WHERE email IS NOT NULL AND email != '' ${includeInactive ? '' : 'AND active = 1'} ORDER BY id`).all();
  const bajas = new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email));
  const outs = new Set(db.prepare('SELECT user_id FROM announce_optouts').all().map((r) => r.user_id));
  const bounced = bouncedEmails();
  const skipped = { invalid: 0, suppressed: 0, bounced: 0, optout: 0, duplicate: 0 };
  const extra = {}; db.prepare('SELECT user_id, role FROM user_roles').all().forEach((r) => { (extra[r.user_id] = extra[r.user_id] || new Set()).add(r.role); });
  const allRoles = (u) => new Set([u.role, ...(extra[u.id] || [])]);
  const seen = new Set(); const list = [];
  rows.forEach((u) => {
    if (roles && !roles.some((r) => allRoles(u).has(r))) return; // otro rol: no es destinatario (no cuenta como omitido)
    const email = u.email.trim().toLowerCase();
    if (!validEmail(email)) { skipped.invalid += 1; return; }
    if (bajas.has(email)) { skipped.suppressed += 1; return; }
    if (bounced.has(email)) { skipped.bounced += 1; return; }
    if (outs.has(u.id)) { skipped.optout += 1; return; }
    if (seen.has(email)) { skipped.duplicate += 1; return; }
    seen.add(email); list.push({ ...u, email, roles: [...allRoles(u)] });
  });
  return { list, skipped };
}
function preview(includeInactive = true, rawRoles = null) {
  const pr = parseRoles(rawRoles);
  const everyone = recipients(includeInactive, null).list; // para mostrar cuántas personas tiene cada rol
  const by_role = Object.fromEntries(ROLES.map((r) => [r, everyone.filter((u) => u.roles.includes(r)).length]));
  if (pr.error) return { recipients: 0, users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c, skipped: { invalid: 0, suppressed: 0, bounced: 0, optout: 0, duplicate: 0 }, by_role, error: pr.error };
  const { list, skipped } = recipients(includeInactive, pr.roles);
  return { recipients: list.length, users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c, inactive_included: list.filter((u) => !u.active).length, skipped, by_role };
}

// ─── Validación y envío ───
function parse(input) {
  const subject = cleanLine(input.subject, LIMITS.subject);
  const body = cleanMultiline(input.body, LIMITS.body);
  if (!subject) return { error: 'Escribe el asunto del correo.' };
  if (!body) return { error: 'Escribe el mensaje del correo.' };
  const bad = unknownTokens(`${subject} ${body}`);
  if (bad.length) return { error: `No conozco ${bad.map((b) => `{${b}}`).join(', ')}. Solo puedes usar {nombre}.` };
  return { subject, body };
}
async function deliver({ subject, body }, user, replyTo, prefix = '') {
  const name = firstName(user.full_name) || 'hola';
  const url = unsubUrl(user.id);
  const r = await sendViaResend({
    to: user.email, subject: `${prefix}${renderFor(subject, user)}`, replyTo: replyTo || undefined,
    html: D.buildBrandedHtml(body, { name, unsubUrl: url, brandName: B.PLATFORM_NAME, footerNote: FOOTER, unsubIntro: 'Si no quieres recibir más comunicados de la plataforma,' }),
    text: `${D.plainText(body, name)}\n\n—\nSi no quieres recibir más comunicados: ${url}`,
  });
  if (r && r.skipped) throw new Error('El correo no está configurado en el servidor.');
  return (r && r.messageId) || null;
}
const replyOf = (userId) => { const u = db.prepare('SELECT email FROM users WHERE id = ?').get(userId); return u && validEmail(u.email) ? u.email : null; };

async function sendTest(actor, input) {
  const p = parse(input || {}); if (p.error) return p;
  if (!validEmail(actor.email)) return { error: 'Tu usuario no tiene un correo válido para recibir la prueba.' };
  try { await deliver(p, { id: actor.id, full_name: actor.full_name, email: actor.email }, actor.email, '[Prueba] '); }
  catch (e) { return { error: 'No se pudo enviar la prueba.', detail: String(e.message || e) }; }
  return { ok: true, to: actor.email };
}

function create(actor, input) {
  const p = parse(input || {}); if (p.error) return p;
  if (db.prepare("SELECT 1 FROM announcements WHERE status = 'sending'").get()) return { error: 'Ya hay un correo enviándose. Espera a que termine.' };
  const includeInactive = input.include_inactive !== false;
  const pr = parseRoles(input.roles); if (pr.error) return pr;
  const { list } = recipients(includeInactive, pr.roles);
  if (!list.length) return { error: 'No hay destinatarios con correo válido para esos roles.' };
  let id;
  db.transaction(() => {
    id = db.prepare('INSERT INTO announcements (subject, body, created_by, include_inactive, roles) VALUES (?, ?, ?, ?, ?)').run(p.subject, p.body, actor.id, includeInactive ? 1 : 0, pr.roles ? pr.roles.join(',') : null).lastInsertRowid;
    const ins = db.prepare('INSERT INTO announcement_sends (announcement_id, user_id, email) VALUES (?, ?, ?)');
    list.forEach((u) => ins.run(id, u.id, u.email));
  })();
  setImmediate(processSending);
  return { id, total: list.length };
}

let running = false;
async function processSending() {
  if (running) return;
  running = true;
  try {
    for (const a of db.prepare("SELECT * FROM announcements WHERE status = 'sending'").all()) {
      const reply = a.created_by ? replyOf(a.created_by) : null;
      const bajas = () => { const x = new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email)); bouncedEmails().forEach((e) => x.add(e)); return x; };
      const mark = db.prepare("UPDATE announcement_sends SET status = ?, error = ?, sent_at = datetime('now') WHERE announcement_id = ? AND user_id = ?");
      for (;;) {
        const pending = db.prepare("SELECT s.user_id, s.email, u.full_name FROM announcement_sends s JOIN users u ON u.id = s.user_id WHERE s.announcement_id = ? AND s.status = 'pending' ORDER BY s.user_id LIMIT 100").all(a.id);
        if (!pending.length) break;
        const suppressed = bajas();
        for (const r of pending) {
          // Quien se dio de baja (o rebotó) mientras se enviaba ya no recibe el correo.
          if (suppressed.has(r.email) || db.prepare('SELECT 1 FROM announce_optouts WHERE user_id = ?').get(r.user_id)) { mark.run('skipped', null, a.id, r.user_id); continue; }
          if (!(await domainCanReceive(r.email))) { mark.run('skipped', 'El dominio del correo no existe', a.id, r.user_id); continue; }
          try {
            const rid = await deliver(a, { id: r.user_id, full_name: r.full_name, email: r.email }, reply);
            mark.run('sent', null, a.id, r.user_id);
            if (rid) db.prepare('UPDATE announcement_sends SET resend_id = ? WHERE announcement_id = ? AND user_id = ?').run(rid, a.id, r.user_id);
          }
          catch (e) { mark.run('failed', String(e.message || e).slice(0, 300), a.id, r.user_id); }
          await new Promise((ok) => setTimeout(ok, GAP_MS));
        }
      }
      db.prepare("UPDATE announcements SET status = 'done', finished_at = datetime('now') WHERE id = ?").run(a.id);
      console.log(`[comunicados] ${a.id} terminado`);
    }
  } catch (e) { console.error('[comunicados]', e.message); } finally { running = false; }
}

function list(limit = 15) {
  return db.prepare(`SELECT a.id, a.subject, a.status, a.roles, a.created_at, a.finished_at, u.full_name AS created_by_name,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id) AS total,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'sent') AS sent,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'failed') AS failed,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'skipped') AS skipped,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.delivered_at IS NOT NULL) AS delivered,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.opened_at IS NOT NULL) AS opened,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.bounced_at IS NOT NULL) AS bounced
    FROM announcements a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.id DESC LIMIT ?`).all(limit);
}

// Totales de todos los comunicados. Entregados, abiertos y rebotados llegan por el aviso (webhook) de Resend:
// `tracking` indica si ya llegó alguno, para no mostrar ceros engañosos si el aviso no está configurado.
function totals() {
  const c = (where) => db.prepare(`SELECT COUNT(*) AS c FROM announcement_sends WHERE ${where}`).get().c;
  const sent = c("status = 'sent'");
  const delivered = c('delivered_at IS NOT NULL');
  const opened = c('opened_at IS NOT NULL');
  const bounced = c('bounced_at IS NOT NULL');
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
  return { sent, delivered, opened, bounced, complained: c('complained_at IS NOT NULL'), failed: c("status = 'failed'"),
    delivered_pct: pct(delivered, sent), opened_pct: pct(opened, delivered || sent), bounced_pct: pct(bounced, sent),
    tracking: delivered + opened + bounced > 0 };
}

// Retoma los que quedaron a medias por un reinicio y revisa cada minuto.
function startScheduler() { setImmediate(processSending); setInterval(processSending, 60 * 1000); }

module.exports = { domainCanReceive, LIMITS, TOKENS, ROLES, totals, preview, sendTest, create, list, processSending, startScheduler, verifyUnsub, optOut };

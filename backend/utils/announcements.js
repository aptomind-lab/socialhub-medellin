// Comunicados del Líder Supremo: un correo redactado a mano que se envía a todos los usuarios de la plataforma,
// con la identidad de la plataforma (remitente y encabezado «Metanoia»). Reglas:
//   · Solo el Líder Supremo. Antes de enviar a todos puede mandarse una prueba a su propio correo.
//   · Destinatarios: usuarios con correo válido (opcionalmente también los desactivados). Se omiten correos repetidos,
//     rebotes/quejas (seguimiento_bajas), correos que ya rebotaron de forma PERMANENTE (la dirección no existe; los rebotes
//     temporales, como buzón lleno, no se omiten), dominios que no existen (se comprueba al enviar) y quienes se dieron de baja.
//   · Se envía en segundo plano (≈2 por segundo, límite de Resend) y se retoma si el servidor se reinicia: cada
//     destinatario queda registrado como pendiente → enviado/fallido/omitido, así nunca se duplica un envío.
//   · {nombre} se reemplaza por el nombre de cada persona. Cada correo lleva enlace para dejar de recibir comunicados.
//
// Correos de un Líder de Sistema a los usuarios de SU sistema (Seguimiento → «Correos a tu sistema»): el mismo motor, con
// alcance de sistema (announcements.system_id). Sirven para avisos importantes y para pedir el pago de la membresía:
//   · Público: todos los del sistema, los que tienen la membresía pendiente del mes o los que están al día (y por rol).
//   · Salen con el nombre del sistema como remitente; las respuestas llegan al Líder de Sistema.
//   · Marcas extra: {sistema}, {mes} (mes abierto en Administración) y {monto} (su membresía; solo para pendientes).
//   · Máximo SYSTEM_DAILY_CAP correos por sistema al día, para no saturar a nadie.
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
const SYSTEM_ROLES = ROLES.filter((r) => r !== 'lider_supremo');
const AUDIENCES = { all: 'Todos los usuarios del sistema', pending: 'Membresía pendiente este mes', paid: 'Al día con su membresía' };
const SYSTEM_TOKENS = ['nombre', 'sistema', 'mes', 'monto'];
const SYSTEM_DAILY_CAP = 5;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const monthName = (period) => MONTHS[parseInt(String(period).slice(5, 7), 10) - 1] || '';
const SA = () => require('./sysadmin'); // tarde: evita ciclos al cargar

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
// Alcance: NULL = toda la plataforma (Líder Supremo); un id = solo los usuarios de ese sistema (Líder de Sistema).
if (!db.prepare('PRAGMA table_info(announcements)').all().some((c) => c.name === 'system_id')) db.exec('ALTER TABLE announcements ADD COLUMN system_id INTEGER');
if (!db.prepare('PRAGMA table_info(announcements)').all().some((c) => c.name === 'audience')) db.exec('ALTER TABLE announcements ADD COLUMN audience TEXT'); // all | pending | paid
db.exec('CREATE INDEX IF NOT EXISTS idx_announcements_system ON announcements(system_id, created_at)');

const validEmail = (e) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const cleanMultiline = (v, n) => String(v == null ? '' : v).replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const cleanLine = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const unknownTokens = (t, allowed = TOKENS) => [...new Set([...String(t).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !allowed.includes(k)))];
// vars = valores de las marcas extra de los correos de sistema ({sistema}, {mes}, {monto}).
const renderFor = (text, user, vars = {}) => String(text).replace(/\{(nombre|sistema|mes|monto)\}/g, (m, k) => (k === 'nombre' ? (firstName(user.full_name) || 'hola') : (vars[k] != null ? vars[k] : m)));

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
const parseRoles = (raw, allowed = ROLES) => {
  if (raw == null || raw === '') return { roles: null };
  const list = [...new Set((Array.isArray(raw) ? raw : String(raw).split(',')).map((r) => String(r).trim()).filter(Boolean))];
  if (!list.length) return { error: 'Elige al menos un rol.' };
  const bad = list.filter((r) => !allowed.includes(r));
  if (bad.length) return { error: 'Hay un rol que no existe.' };
  return { roles: list.length === allowed.length ? null : list };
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
// scope = { systemId, audience } para los correos de un Líder de Sistema (solo usuarios de su sistema, sin el Líder Supremo).
function recipients(includeInactive = true, roles = null, scope = null) {
  const sys = scope && scope.systemId;
  const rows = sys
    ? db.prepare(`SELECT id, full_name, email, active, role FROM users WHERE system_id = ? AND role != 'lider_supremo' AND email IS NOT NULL AND email != '' ORDER BY id`).all(sys)
    : db.prepare(`SELECT id, full_name, email, active, role FROM users WHERE email IS NOT NULL AND email != '' ${includeInactive ? '' : 'AND active = 1'} ORDER BY id`).all();
  const memb = sys ? SA().membershipStatus(sys) : null;
  const audience = (scope && scope.audience) || 'all';
  const bajas = new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email));
  const outs = new Set(db.prepare('SELECT user_id FROM announce_optouts').all().map((r) => r.user_id));
  const bounced = bouncedEmails();
  const skipped = { invalid: 0, suppressed: 0, bounced: 0, optout: 0, duplicate: 0 };
  const extra = {}; db.prepare('SELECT user_id, role FROM user_roles').all().forEach((r) => { (extra[r.user_id] = extra[r.user_id] || new Set()).add(r.role); });
  const allRoles = (u) => new Set([u.role, ...(extra[u.id] || [])]);
  const seen = new Set(); const list = [];
  rows.forEach((u) => {
    if (roles && !roles.some((r) => allRoles(u).has(r))) return; // otro rol: no es destinatario (no cuenta como omitido)
    const ms = memb ? (memb.members.get(u.id) || { status: u.active ? 'paid' : 'pending', price: null }) : null;
    if (ms && audience !== 'all' && ms.status !== audience) return; // fuera del público elegido (no cuenta como omitido)
    const email = u.email.trim().toLowerCase();
    if (!validEmail(email)) { skipped.invalid += 1; return; }
    if (bajas.has(email)) { skipped.suppressed += 1; return; }
    if (bounced.has(email)) { skipped.bounced += 1; return; }
    if (outs.has(u.id)) { skipped.optout += 1; return; }
    if (seen.has(email)) { skipped.duplicate += 1; return; }
    seen.add(email); list.push({ ...u, email, roles: [...allRoles(u)], membership: ms });
  });
  return { list, skipped, memb };
}
function preview(includeInactive = true, rawRoles = null) {
  const pr = parseRoles(rawRoles);
  const everyone = recipients(includeInactive, null).list; // para mostrar cuántas personas tiene cada rol
  const by_role = Object.fromEntries(ROLES.map((r) => [r, everyone.filter((u) => u.roles.includes(r)).length]));
  if (pr.error) return { recipients: 0, users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c, skipped: { invalid: 0, suppressed: 0, bounced: 0, optout: 0, duplicate: 0 }, by_role, error: pr.error };
  const { list, skipped } = recipients(includeInactive, pr.roles);
  return { recipients: list.length, users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c, inactive_included: list.filter((u) => !u.active).length, skipped, by_role };
}

// Vista previa de un correo de sistema: destinatarios del público y rol elegidos, y cuántos hay en cada grupo.
function systemPreview(systemId, audienceRaw, rawRoles) {
  const audience = AUDIENCES[audienceRaw] ? audienceRaw : 'all';
  const pr = parseRoles(rawRoles, SYSTEM_ROLES);
  const all = recipients(true, null, { systemId, audience: 'all' });
  const by_audience = { all: all.list.length, pending: 0, paid: 0 };
  all.list.forEach((u) => { if (u.membership && by_audience[u.membership.status] != null) by_audience[u.membership.status] += 1; });
  const base = all.list.filter((u) => audience === 'all' || (u.membership && u.membership.status === audience));
  const by_role = Object.fromEntries(SYSTEM_ROLES.map((r) => [r, base.filter((u) => u.roles.includes(r)).length]));
  const users = db.prepare("SELECT COUNT(*) AS c FROM users WHERE system_id = ? AND role != 'lider_supremo'").get(systemId).c;
  const meta = { by_audience, by_role, users, configured: all.memb.configured, month: monthName(all.memb.period) };
  if (pr.error) return { ...meta, recipients: 0, skipped: { invalid: 0, suppressed: 0, bounced: 0, optout: 0, duplicate: 0 }, error: pr.error };
  const { list, skipped } = recipients(true, pr.roles, { systemId, audience });
  return { ...meta, recipients: list.length, skipped };
}
const sentToday = (systemId) => db.prepare("SELECT COUNT(*) AS c FROM announcements WHERE system_id = ? AND created_at >= datetime('now', '-1 day')").get(systemId).c;

// ─── Validación y envío ───
// scope = { systemId, audience } en los correos de sistema (permite {sistema}, {mes} y, para pendientes, {monto}).
function parse(input, scope = null) {
  const subject = cleanLine(input.subject, LIMITS.subject);
  const body = cleanMultiline(input.body, LIMITS.body);
  if (!subject) return { error: 'Escribe el asunto del correo.' };
  if (!body) return { error: 'Escribe el mensaje del correo.' };
  const allowed = scope ? SYSTEM_TOKENS : TOKENS;
  const bad = unknownTokens(`${subject} ${body}`, allowed);
  if (bad.length) return { error: `No conozco ${bad.map((b) => `{${b}}`).join(', ')}. Puedes usar: ${allowed.map((t) => `{${t}}`).join(', ')}.` };
  if (scope && /\{monto\}/.test(`${subject} ${body}`)) {
    if (scope.audience !== 'pending') return { error: '{monto} solo se puede usar al escribirles a quienes tienen la membresía pendiente.' };
    if (!SA().membershipStatus(scope.systemId).configured) return { error: '{monto} necesita las tarifas de membresía: configúralas en Administración del sistema.' };
  }
  return { subject, body };
}
// Identidad del correo: la plataforma (Líder Supremo) o el sistema (Líder de Sistema).
function senderOf(systemId) {
  if (!systemId) return { from: undefined, brandName: B.PLATFORM_NAME, footer: FOOTER, unsubIntro: 'Si no quieres recibir más comunicados de la plataforma,' };
  const b = B.brandOfSystem(systemId);
  return { from: b.from, brandName: b.name, brand: b, footer: `Recibes este correo porque perteneces a ${b.name}.`, unsubIntro: `Si no quieres recibir más comunicados de ${b.name},` };
}
// Valores de {sistema}, {mes} y {monto} para una persona.
function varsFor(sender, memb, ms) {
  if (!sender.brand) return {};
  return { sistema: sender.brandName, mes: memb ? monthName(memb.period) : '', monto: ms && ms.price ? B.formatMoney(ms.price, sender.brand) : '' };
}
async function deliver({ subject, body }, user, replyTo, prefix = '', sender = senderOf(null), vars = {}) {
  const name = firstName(user.full_name) || 'hola';
  const url = unsubUrl(user.id);
  const filled = renderFor(body, user, vars); // {nombre} lo pone el diseño; las demás marcas se llenan aquí
  const r = await sendViaResend({
    to: user.email, from: sender.from, subject: `${prefix}${renderFor(subject, user, vars)}`, replyTo: replyTo || undefined,
    html: D.buildBrandedHtml(filled, { name, unsubUrl: url, brandName: sender.brandName, footerNote: sender.footer, unsubIntro: sender.unsubIntro }),
    text: `${D.plainText(filled, name)}\n\n—\nSi no quieres recibir más comunicados: ${url}`,
  });
  if (r && r.skipped) throw new Error('El correo no está configurado en el servidor.');
  return (r && r.messageId) || null;
}
const replyOf = (userId) => { const u = db.prepare('SELECT email FROM users WHERE id = ?').get(userId); return u && validEmail(u.email) ? u.email : null; };

async function sendTest(actor, input, scope = null) {
  const p = parse(input || {}, scope); if (p.error) return p;
  if (!validEmail(actor.email)) return { error: 'Tu usuario no tiene un correo válido para recibir la prueba.' };
  const sender = senderOf(scope && scope.systemId);
  let vars = {};
  if (scope) {
    // La prueba usa los datos de alguien del público elegido (o los tuyos si no hay nadie) para que veas el {monto} real.
    const sample = recipients(true, null, scope).list[0];
    const memb = SA().membershipStatus(scope.systemId);
    vars = varsFor(sender, memb, sample ? sample.membership : memb.members.get(actor.id));
  }
  try { await deliver(p, { id: actor.id, full_name: actor.full_name, email: actor.email }, actor.email, '[Prueba] ', sender, vars); }
  catch (e) { return { error: 'No se pudo enviar la prueba.', detail: String(e.message || e) }; }
  return { ok: true, to: actor.email };
}

function create(actor, input, scope = null) {
  const p = parse(input || {}, scope); if (p.error) return p;
  const sys = scope ? scope.systemId : null;
  if (db.prepare("SELECT 1 FROM announcements WHERE status = 'sending' AND system_id IS ?").get(sys)) return { error: 'Ya hay un correo enviándose. Espera a que termine.' };
  if (sys && sentToday(sys) >= SYSTEM_DAILY_CAP) return { error: `Ya se enviaron ${SYSTEM_DAILY_CAP} correos a tu sistema en las últimas 24 horas. Para no saturar a nadie, espera a mañana.` };
  const includeInactive = scope ? true : input.include_inactive !== false;
  const pr = parseRoles(input.roles, scope ? SYSTEM_ROLES : ROLES); if (pr.error) return pr;
  const { list } = recipients(includeInactive, pr.roles, scope);
  if (!list.length) return { error: scope ? 'No hay destinatarios con correo válido en ese grupo.' : 'No hay destinatarios con correo válido para esos roles.' };
  let id;
  db.transaction(() => {
    id = db.prepare('INSERT INTO announcements (subject, body, created_by, include_inactive, roles, system_id, audience) VALUES (?, ?, ?, ?, ?, ?, ?)').run(p.subject, p.body, actor.id, includeInactive ? 1 : 0, pr.roles ? pr.roles.join(',') : null, sys, scope ? scope.audience : null).lastInsertRowid;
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
      const sender = senderOf(a.system_id);
      const memb = a.system_id ? SA().membershipStatus(a.system_id) : null; // {monto} y {mes} al momento de enviar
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
            const rid = await deliver(a, { id: r.user_id, full_name: r.full_name, email: r.email }, reply, '', sender, varsFor(sender, memb, memb && memb.members.get(r.user_id)));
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

// systemId = solo los correos de ese sistema; sin él, todos (lo ve el Líder Supremo, con el sistema de cada uno).
function list(limit = 15, systemId = null) {
  return db.prepare(`SELECT a.id, a.subject, a.status, a.roles, a.audience, a.system_id, sy.nombre AS system_name, a.created_at, a.finished_at, u.full_name AS created_by_name,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id) AS total,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'sent') AS sent,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'failed') AS failed,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'skipped') AS skipped,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.delivered_at IS NOT NULL) AS delivered,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.opened_at IS NOT NULL) AS opened,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.bounced_at IS NOT NULL) AS bounced
    FROM announcements a LEFT JOIN users u ON u.id = a.created_by LEFT JOIN systems sy ON sy.id = a.system_id
    ${systemId ? 'WHERE a.system_id = ?' : ''} ORDER BY a.id DESC LIMIT ?`).all(...(systemId ? [systemId, limit] : [limit]));
}

// Totales de todos los comunicados. Entregados, abiertos y rebotados llegan por el aviso (webhook) de Resend:
// `tracking` indica si ya llegó alguno, para no mostrar ceros engañosos si el aviso no está configurado.
function totals(systemId = null) {
  const c = (where) => (systemId
    ? db.prepare(`SELECT COUNT(*) AS c FROM announcement_sends WHERE announcement_id IN (SELECT id FROM announcements WHERE system_id = ?) AND ${where}`).get(systemId).c
    : db.prepare(`SELECT COUNT(*) AS c FROM announcement_sends WHERE ${where}`).get().c);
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

module.exports = { domainCanReceive, LIMITS, TOKENS, ROLES, SYSTEM_ROLES, SYSTEM_TOKENS, AUDIENCES, SYSTEM_DAILY_CAP, totals, preview, systemPreview, sentToday, sendTest, create, list, processSending, startScheduler, verifyUnsub, optOut };

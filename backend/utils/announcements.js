// Comunicados del Líder Supremo: un correo redactado a mano que se envía a todos los usuarios de la plataforma,
// con la identidad de la plataforma (remitente y encabezado «Metanoia»). Reglas:
//   · Solo el Líder Supremo. Antes de enviar a todos puede mandarse una prueba a su propio correo.
//   · Destinatarios: usuarios con correo válido (opcionalmente también los desactivados). Se omiten correos repetidos,
//     rebotes/quejas (seguimiento_bajas) y quienes se dieron de baja de los comunicados.
//   · Se envía en segundo plano (≈2 por segundo, límite de Resend) y se retoma si el servidor se reinicia: cada
//     destinatario queda registrado como pendiente → enviado/fallido/omitido, así nunca se duplica un envío.
//   · {nombre} se reemplaza por el nombre de cada persona. Cada correo lleva enlace para dejar de recibir comunicados.
const crypto = require('crypto');
const db = require('../db');
const B = require('./brand');
const { sendViaResend } = require('./email');
const S = require('./seguimiento');
const { firstName } = require('./distribution_messages');

const LIMITS = { subject: 150, body: 8000 };
const GAP_MS = 600;
const FOOTER = 'Recibes este correo porque tienes una cuenta en la plataforma.';
const TOKENS = ['nombre'];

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
function recipients(includeInactive = true) {
  const rows = db.prepare(`SELECT id, full_name, email, active FROM users WHERE email IS NOT NULL AND email != '' ${includeInactive ? '' : 'AND active = 1'} ORDER BY id`).all();
  const bajas = new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email));
  const outs = new Set(db.prepare('SELECT user_id FROM announce_optouts').all().map((r) => r.user_id));
  const skipped = { invalid: 0, suppressed: 0, optout: 0, duplicate: 0 };
  const seen = new Set(); const list = [];
  rows.forEach((u) => {
    const email = u.email.trim().toLowerCase();
    if (!validEmail(email)) { skipped.invalid += 1; return; }
    if (bajas.has(email)) { skipped.suppressed += 1; return; }
    if (outs.has(u.id)) { skipped.optout += 1; return; }
    if (seen.has(email)) { skipped.duplicate += 1; return; }
    seen.add(email); list.push({ ...u, email });
  });
  return { list, skipped };
}
function preview(includeInactive = true) {
  const { list, skipped } = recipients(includeInactive);
  const total = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  return { recipients: list.length, users: total, inactive_included: list.filter((u) => !u.active).length, skipped };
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
  const text = renderFor(body, user);
  const url = unsubUrl(user.id);
  const r = await sendViaResend({
    to: user.email, subject: `${prefix}${renderFor(subject, user)}`, replyTo: replyTo || undefined,
    html: S.buildHtml(text, { unsubUrl: url, brandName: B.PLATFORM_NAME, footerNote: FOOTER, unsubIntro: 'Si no quieres recibir más comunicados de la plataforma,' }),
    text: `${text}\n\n—\nSi no quieres recibir más comunicados: ${url}`,
  });
  if (r && r.skipped) throw new Error('El correo no está configurado en el servidor.');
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
  const { list } = recipients(includeInactive);
  if (!list.length) return { error: 'No hay destinatarios con correo válido.' };
  let id;
  db.transaction(() => {
    id = db.prepare('INSERT INTO announcements (subject, body, created_by, include_inactive) VALUES (?, ?, ?, ?)').run(p.subject, p.body, actor.id, includeInactive ? 1 : 0).lastInsertRowid;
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
      const bajas = () => new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email));
      const mark = db.prepare("UPDATE announcement_sends SET status = ?, error = ?, sent_at = datetime('now') WHERE announcement_id = ? AND user_id = ?");
      for (;;) {
        const pending = db.prepare("SELECT s.user_id, s.email, u.full_name FROM announcement_sends s JOIN users u ON u.id = s.user_id WHERE s.announcement_id = ? AND s.status = 'pending' ORDER BY s.user_id LIMIT 100").all(a.id);
        if (!pending.length) break;
        const suppressed = bajas();
        for (const r of pending) {
          // Quien se dio de baja (o rebotó) mientras se enviaba ya no recibe el correo.
          if (suppressed.has(r.email) || db.prepare('SELECT 1 FROM announce_optouts WHERE user_id = ?').get(r.user_id)) { mark.run('skipped', null, a.id, r.user_id); continue; }
          try { await deliver(a, { id: r.user_id, full_name: r.full_name, email: r.email }, reply); mark.run('sent', null, a.id, r.user_id); }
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
  return db.prepare(`SELECT a.id, a.subject, a.status, a.created_at, a.finished_at, u.full_name AS created_by_name,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id) AS total,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'sent') AS sent,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'failed') AS failed,
      (SELECT COUNT(*) FROM announcement_sends s WHERE s.announcement_id = a.id AND s.status = 'skipped') AS skipped
    FROM announcements a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.id DESC LIMIT ?`).all(limit);
}

// Retoma los que quedaron a medias por un reinicio y revisa cada minuto.
function startScheduler() { setImmediate(processSending); setInterval(processSending, 60 * 1000); }

module.exports = { LIMITS, TOKENS, preview, sendTest, create, list, processSending, startScheduler, verifyUnsub, optOut };

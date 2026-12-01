// Avisos push (Web Push con claves VAPID).
// Variables de entorno (Railway): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY y, opcional, VAPID_SUBJECT (mailto:...).
// Se generan una sola vez con:  npx web-push generate-vapid-keys
// Sin las claves el resto del juego funciona igual; solo no se envían avisos.
const db = require('../db');
let webpush = null;
try { webpush = require('web-push'); } catch (e) { /* dependencia ausente: sin avisos */ }

const MAX_PER_DAY = 3;          // tope de avisos por persona y día (hora local)
const DEFAULT_REMINDER = '18:30';

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), last_ok_at TEXT, fail_count INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
    CREATE TABLE IF NOT EXISTS push_prefs (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 1, reminder_time TEXT NOT NULL DEFAULT '${DEFAULT_REMINDER}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS push_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
      local_date TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_push_log_user ON push_log(user_id, local_date);
  `);
}
ensureSchema();

const configured = () => !!(webpush && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
let inited = false;
function init() {
  if (inited || !configured()) return configured();
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:noreply@contacto.trabajaparavivir.com',
    process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  inited = true;
  return true;
}
const publicKey = () => process.env.VAPID_PUBLIC_KEY || null;

// Para pruebas: reemplaza el envío real.
let sender = null;
const setSender = (fn) => { sender = fn; };

// ─────── Suscripciones y preferencias ───────
function subscribe(userId, sub, userAgent) {
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
  if (!/^https:\/\//.test(sub.endpoint) || sub.endpoint.length > 1000) return false;
  // Solo servicios de avisos conocidos de los navegadores: el servidor enviará peticiones a este enlace, así que no puede ser cualquier dirección (SSRF).
  let host = '';
  try { host = new URL(sub.endpoint).hostname.toLowerCase(); } catch (e) { return false; }
  const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
  if (!PUSH_HOSTS.some((re) => re.test(host))) return false;
  db.prepare(`
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, fail_count = 0
  `).run(userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, String(userAgent || '').slice(0, 200));
  db.prepare('INSERT OR IGNORE INTO push_prefs (user_id) VALUES (?)').run(userId);
  return true;
}
function unsubscribe(userId, endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
}
function getPrefs(userId) {
  const p = db.prepare('SELECT enabled, reminder_time FROM push_prefs WHERE user_id = ?').get(userId) || { enabled: 1, reminder_time: DEFAULT_REMINDER };
  const n = db.prepare('SELECT COUNT(*) AS c FROM push_subscriptions WHERE user_id = ?').get(userId).c;
  return { enabled: !!p.enabled, reminder_time: p.reminder_time, subscribed: n > 0, devices: n, configured: configured() };
}
function setPrefs(userId, { enabled, reminder_time: rt }) {
  db.prepare('INSERT OR IGNORE INTO push_prefs (user_id) VALUES (?)').run(userId);
  if (enabled !== undefined) db.prepare("UPDATE push_prefs SET enabled = ?, updated_at = datetime('now') WHERE user_id = ?").run(enabled ? 1 : 0, userId);
  if (rt !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(rt) || rt < '07:00' || rt > '20:30') return false;
    db.prepare("UPDATE push_prefs SET reminder_time = ?, updated_at = datetime('now') WHERE user_id = ?").run(rt, userId);
  }
  return true;
}

// ─────── Límites diarios ───────
const sentOn = (userId, kind, localDate) => !!db.prepare('SELECT 1 FROM push_log WHERE user_id = ? AND kind = ? AND local_date = ?').get(userId, kind, localDate);
const countOn = (userId, localDate) => db.prepare('SELECT COUNT(*) AS c FROM push_log WHERE user_id = ? AND local_date = ?').get(userId, localDate).c;
const sentSince = (userId, kind, fromLocalDate) => !!db.prepare('SELECT 1 FROM push_log WHERE user_id = ? AND kind = ? AND local_date >= ?').get(userId, kind, fromLocalDate);

// Envía un aviso a todos los dispositivos de la persona. payload: { title, body, url, tag }.
// Respeta: que la persona los tenga activados y el tope diario (salvo opts.force).
async function sendToUser(userId, payload, kind, localDate, opts = {}) {
  const prefs = getPrefs(userId);
  if (!prefs.enabled && !opts.force) return { sent: 0, reason: 'disabled' };
  if (!sender && !init()) return { sent: 0, reason: 'not_configured' };
  if (!opts.force && countOn(userId, localDate) >= MAX_PER_DAY) return { sent: 0, reason: 'cap' };
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
  if (!subs.length) return { sent: 0, reason: 'no_subscription' };
  let sent = 0;
  for (const s of subs) {
    const target = { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } };
    try {
      if (sender) await sender(target, payload); else await webpush.sendNotification(target, JSON.stringify(payload), { TTL: 6 * 3600 });
      sent += 1;
      db.prepare("UPDATE push_subscriptions SET last_ok_at = datetime('now'), fail_count = 0 WHERE id = ?").run(s.id);
    } catch (err) {
      const code = err && err.statusCode;
      if (code === 404 || code === 410) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id); // el dispositivo ya no existe
      else if (s.fail_count >= 4) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      else db.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').run(s.id);
    }
  }
  if (sent) db.prepare('INSERT INTO push_log (user_id, kind, local_date) VALUES (?, ?, ?)').run(userId, kind, localDate);
  return { sent };
}

module.exports = {
  MAX_PER_DAY, DEFAULT_REMINDER, configured, publicKey, setSender,
  subscribe, unsubscribe, getPrefs, setPrefs, sendToUser, sentOn, sentSince, countOn,
};

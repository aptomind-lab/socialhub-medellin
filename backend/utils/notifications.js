// Notificaciones dentro de la plataforma (campana del dashboard). Por ahora las usa Genealogía para las solicitudes
// de "te agregaron a mi árbol"; el módulo es genérico para sumar otros avisos después.
const db = require('../db');

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
      data TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), read_at TEXT);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id);
  `);
}
ensureSchema();

function create(userId, { type, title, body = '', data = null }) {
  return db.prepare('INSERT INTO notifications (user_id, type, title, body, data) VALUES (?, ?, ?, ?, ?)')
    .run(userId, type, String(title).slice(0, 200), String(body).slice(0, 600), data ? JSON.stringify(data) : null).lastInsertRowid;
}
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };
function list(userId, limit = 50) {
  return db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit)
    .map((n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, data: parse(n.data), created_at: n.created_at, read: !!n.read_at }));
}
const unreadCount = (userId) => db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId).c;
function markRead(userId, id) {
  db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND id = ? AND read_at IS NULL").run(userId, id);
}
function markAllRead(userId) {
  db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL").run(userId);
}

// Marca como leídas las solicitudes de un nodo (ya se respondieron, no hace falta que sigan "sin leer").
function markRequestRead(userId, nodeId) {
  db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND type = 'genealogy_request' AND json_extract(data, '$.node_id') = ? AND read_at IS NULL").run(userId, nodeId);
}

module.exports = { create, list, unreadCount, markRead, markAllRead, markRequestRead };

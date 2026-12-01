// Registro diario unificado (mensajes + books + TikTok Live).
// Tabla: daily_activity con UPSERT por (user_id, date).
// Endpoint mantiene compatibilidad: si solo llegan `count` y `books_count` (Tipo A),
// se preservan los campos TikTok existentes para esa fecha.
// Las submissions del mismo día acumulan: cada POST suma sus valores a lo ya registrado.
const express = require('express');
const db = require('../db');
const { requireAuth, scopeUsersClause } = require('../middleware/auth');
const { refreshUserBlock } = require('../utils/blocking');
const { localDate } = require('../utils/tz');
const gam = require('../utils/gamification');

const router = express.Router();

function clampInt(v, def = 0) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

// Acepta tanto los nombres nuevos (messages, books, tiktok_minutes, tiktok_leads)
// como los nombres viejos (count, books_count) para retro-compat.
router.post('/', requireAuth, (req, res) => {
  let { user_id, date, count, books_count, messages, books, tiktok_minutes, tiktok_leads, messages_leads, tiktok_books } = req.body || {};
  if (!user_id) user_id = req.user.id;
  if (!date) date = localDate();
  // Solo se registra actividad de hoy o de los últimos 14 días (fechas inventadas del pasado o del futuro permitían inflar puntos y rachas).
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return res.status(400).json({ error: 'Fecha no válida' });
  }
  { const today = localDate(); const oldest = new Date(`${today}T00:00:00Z`); oldest.setUTCDate(oldest.getUTCDate() - 14);
    if (date > today || date < oldest.toISOString().slice(0, 10)) return res.status(400).json({ error: 'Solo puedes registrar actividad de hoy o de los últimos 14 días' }); }

  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(user_id);
  if (!target) return res.status(404).json({ error: 'Usuario no encontrado' });

  const allowed =
    target.id === req.user.id ||
    req.user.role === 'lider_supremo' ||
    (req.user.role === 'system_leader' && target.system_id === req.user.system_id) ||
    (req.user.role === 'module_leader' && target.module_id === req.user.module_id) ||
    (req.user.role === 'productive_leader' && target.productive_leader_id === req.user.id);
  if (!allowed) return res.status(403).json({ error: 'No puedes registrar para este usuario' });

  // Carga la fila existente para preservar campos no enviados.
  const existing = db.prepare(`
    SELECT messages, books, tiktok_minutes, tiktok_leads, messages_leads, tiktok_books FROM daily_activity
    WHERE user_id = ? AND date = ?
  `).get(user_id, date) || { messages: 0, books: 0, tiktok_minutes: 0, tiktok_leads: 0, messages_leads: 0, tiktok_books: 0 };

  // Cada submisión suma al acumulado del día (delta), no sobreescribe.
  // Si el campo no llega en el body, se preserva lo existente.
  const addMessages      = messages       !== undefined ? clampInt(messages, 0)
                         : count          !== undefined ? clampInt(count, 0)
                         : 0;
  const addBooks         = books          !== undefined ? clampInt(books, 0)
                         : books_count    !== undefined ? clampInt(books_count, 0)
                         : 0;
  const addTiktokMinutes = tiktok_minutes !== undefined ? clampInt(tiktok_minutes, 0) : 0;
  const addTiktokLeads   = tiktok_leads   !== undefined ? clampInt(tiktok_leads, 0)   : 0;
  const addMessagesLeads = messages_leads !== undefined ? clampInt(messages_leads, 0) : 0;
  const addTiktokBooks   = tiktok_books   !== undefined ? clampInt(tiktok_books, 0)   : 0;

  const fMessages       = existing.messages       + addMessages;
  const fBooks          = existing.books          + addBooks;
  const fTiktokMinutes  = existing.tiktok_minutes + addTiktokMinutes;
  const fTiktokLeads    = existing.tiktok_leads   + addTiktokLeads;
  const fMessagesLeads  = existing.messages_leads + addMessagesLeads;
  const fTiktokBooks    = existing.tiktok_books   + addTiktokBooks;

  db.prepare(`
    INSERT INTO daily_activity (user_id, date, messages, books, tiktok_minutes, tiktok_leads, messages_leads, tiktok_books)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, date) DO UPDATE SET
      messages       = excluded.messages,
      books          = excluded.books,
      tiktok_minutes = excluded.tiktok_minutes,
      tiktok_leads   = excluded.tiktok_leads,
      messages_leads = excluded.messages_leads,
      tiktok_books   = excluded.tiktok_books,
      updated_at     = datetime('now')
  `).run(user_id, date, fMessages, fBooks, fTiktokMinutes, fTiktokLeads, fMessagesLeads, fTiktokBooks);

  const status = refreshUserBlock(user_id);

  // Gamificación: actualiza racha, XP y revisa logros (no bloqueante en errores).
  let gamResult = null;
  try {
    gamResult = gam.onActivityRegistered(
      user_id, date,
      existing,
      { messages: fMessages, books: fBooks, tiktok_minutes: fTiktokMinutes, tiktok_leads: fTiktokLeads }
    );
  } catch (e) { console.error('[messages/gamification]', e.message); }

  res.json({ ok: true, status, gamification: gamResult });
});

// Hoy del usuario autenticado (UX para el widget topbar y forms).
router.get('/today', requireAuth, (req, res) => {
  const today = localDate();
  const row = db.prepare(`
    SELECT date, messages, books, tiktok_minutes, tiktok_leads, messages_leads, tiktok_books, created_at, updated_at
    FROM daily_activity WHERE user_id = ? AND date = ?
  `).get(req.user.id, today);
  // Mantenemos compat con clientes que esperan count/books_count.
  let compat = null;
  if (row) {
    compat = { ...row, count: row.messages, books_count: row.books };
  }
  res.json({ date: today, record: compat });
});

router.get('/user/:userId', requireAuth, (req, res) => {
  const targetUserId = parseInt(req.params.userId, 10);
  if (targetUserId !== req.user.id) {
    const target = db.prepare('SELECT system_id, module_id, productive_leader_id FROM users WHERE id = ?').get(targetUserId);
    if (!target) return res.status(404).json({ error: 'Usuario no encontrado' });
    const allowed =
      req.user.role === 'lider_supremo' ||
      (req.user.role === 'system_leader' && target.system_id === req.user.system_id) ||
      (req.user.role === 'module_leader' && target.module_id === req.user.module_id) ||
      (req.user.role === 'productive_leader' && target.productive_leader_id === req.user.id);
    if (!allowed) return res.status(403).json({ error: 'Fuera de tu scope' });
  }
  const rows = db.prepare(`
    SELECT date, messages, books, tiktok_minutes, tiktok_leads, messages_leads, tiktok_books, created_at
    FROM daily_activity WHERE user_id = ? ORDER BY date DESC LIMIT 90
  `).all(targetUserId);
  // Compat: emitir también count/books_count.
  const messages = rows.map((r) => ({ ...r, count: r.messages, books_count: r.books }));
  res.json({ messages });
});

router.get('/totals', requireAuth, (req, res) => {
  const { from, to, module_id } = req.query;
  const scope = scopeUsersClause(req.user, 'u');
  let sql = `
    SELECT u.id AS user_id, u.full_name, u.role, u.distributor_code,
           m.number AS module_number,
           IFNULL(SUM(a.messages), 0)       AS total_messages,
           IFNULL(SUM(a.books), 0)          AS total_books,
           IFNULL(SUM(a.tiktok_minutes), 0) AS total_tiktok_minutes,
           IFNULL(SUM(a.tiktok_leads), 0)   AS total_tiktok_leads,
           IFNULL(SUM(a.messages_leads), 0) AS total_messages_leads,
           IFNULL(SUM(a.tiktok_books), 0)   AS total_tiktok_books,
           COUNT(a.id) AS days_logged
    FROM users u
    LEFT JOIN modules m ON m.id = u.module_id
    LEFT JOIN daily_activity a ON a.user_id = u.id
      ${from ? "AND a.date >= ?" : ''}
      ${to ? "AND a.date <= ?" : ''}
    WHERE u.active = 1
    ${scope.sql}
  `;
  const params = [];
  if (from) params.push(from);
  if (to) params.push(to);
  params.push(...scope.params);
  if (module_id) { sql += ' AND u.module_id = ?'; params.push(module_id); }
  sql += ' GROUP BY u.id ORDER BY total_messages DESC';
  res.json({ totals: db.prepare(sql).all(...params) });
});

module.exports = router;

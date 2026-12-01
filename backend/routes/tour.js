// Recorrido de bienvenida por las secciones nuevas: cada persona lo ve una sola vez (también si lo salta).
const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

db.exec(`CREATE TABLE IF NOT EXISTS tour_seen (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  seen_at TEXT NOT NULL DEFAULT (datetime('now')))`);

const router = express.Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  res.json({ seen: !!db.prepare('SELECT 1 FROM tour_seen WHERE user_id = ?').get(req.user.id) });
});
router.post('/seen', (req, res) => {
  db.prepare('INSERT OR IGNORE INTO tour_seen (user_id) VALUES (?)').run(req.user.id);
  res.json({ seen: true });
});

module.exports = router;

// Copias de seguridad: estado y copia manual. Solo Líder Supremo (ver utils/backup.js).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireRole } = require('../middleware/auth');
const Backup = require('../utils/backup');

const router = express.Router();
router.use(requireAuth, requireRole('lider_supremo'));
const runLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 3, message: { error: 'Ya se hicieron varias copias seguidas, espera unos minutos.' } });

router.get('/', (req, res) => res.json(Backup.status()));
router.post('/run', runLimiter, async (req, res) => {
  const r = await Backup.runBackup('manual');
  if (!r.id) return res.status(409).json({ error: r.error }); // ya había una copia en curso
  res.json({ run: { status: r.status, size_bytes: r.size_bytes, users: r.users, remote: !!r.remote_key, remote_error: r.remote_error, error: r.error }, ...Backup.status() });
});

module.exports = router;

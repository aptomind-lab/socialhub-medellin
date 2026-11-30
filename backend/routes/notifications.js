// Campana del dashboard: avisos dentro de la plataforma (por ahora, solicitudes de Genealogía).
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const N = require('../utils/notifications');

const router = express.Router();
router.use(requireAuth);

router.get('/', (req, res) => res.json({ unread: N.unreadCount(req.user.id), items: N.list(req.user.id, 50) }));
router.get('/count', (req, res) => res.json({ unread: N.unreadCount(req.user.id) }));
router.post('/read-all', (req, res) => { N.markAllRead(req.user.id); res.json({ ok: true }); });
router.post('/:id/read', (req, res) => { N.markRead(req.user.id, parseInt(req.params.id, 10)); res.json({ ok: true }); });

module.exports = router;

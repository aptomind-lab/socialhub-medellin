// Alertas de operación: estado y alerta de prueba. Solo Líder Supremo (ver utils/ops_alerts.js).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireRole } = require('../middleware/auth');
const OPS = require('../utils/ops_alerts');

const router = express.Router();
router.use(requireAuth, requireRole('lider_supremo'));
const testLimiter = rateLimit({ windowMs: 10 * 60 * 1000, max: 3, message: { error: 'Ya enviaste varias pruebas, espera unos minutos.' } });

router.get('/', (req, res) => res.json(OPS.overview()));
router.post('/test', testLimiter, async (req, res) => res.json({ result: await OPS.sendTest(req.user), ...OPS.overview() }));

module.exports = router;

// Avisos push: configuración pública, suscripción del dispositivo y preferencias de recordatorio.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const push = require('../utils/push');
const gam = require('../utils/gamification');

const router = express.Router();

router.get('/config', requireAuth, (req, res) => {
  res.json({ configured: push.configured(), public_key: push.publicKey() });
});
router.get('/prefs', requireAuth, (req, res) => res.json(push.getPrefs(req.user.id)));
router.put('/prefs', requireAuth, (req, res) => {
  const b = req.body || {};
  if (!push.setPrefs(req.user.id, { enabled: b.enabled, reminder_time: b.reminder_time })) {
    return res.status(400).json({ error: 'La hora del recordatorio debe estar entre las 07:00 y las 20:30' });
  }
  res.json(push.getPrefs(req.user.id));
});
router.post('/subscribe', requireAuth, (req, res) => {
  if (!push.subscribe(req.user.id, req.body && req.body.subscription, req.headers['user-agent'])) {
    return res.status(400).json({ error: 'Suscripción no válida' });
  }
  res.status(201).json(push.getPrefs(req.user.id));
});
router.post('/unsubscribe', requireAuth, (req, res) => {
  push.unsubscribe(req.user.id, String((req.body && req.body.endpoint) || ''));
  res.json(push.getPrefs(req.user.id));
});
// Aviso de prueba a tus propios dispositivos.
const testLimiter = rateLimit({ windowMs: 60 * 1000, max: 3, message: { error: 'Espera un momento antes de otra prueba' } });
router.post('/test', requireAuth, testLimiter, async (req, res) => {
  const r = await push.sendToUser(req.user.id,
    { title: 'Los avisos funcionan', body: 'Así te avisaremos para que no pierdas tu racha.', url: '/dashboard/#racha', tag: 'test' },
    'test', gam.todayFor(req.user.id), { force: true });
  if (!r.sent) {
    const why = { not_configured: 'El servidor aún no tiene configurados los avisos', no_subscription: 'Este dispositivo aún no está suscrito' }[r.reason] || 'No se pudo enviar';
    return res.status(409).json({ error: why });
  }
  res.json({ ok: true, sent: r.sent });
});

module.exports = router;

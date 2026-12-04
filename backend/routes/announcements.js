// Comunicados del Líder Supremo a todos los usuarios (ver utils/announcements.js).
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireRole } = require('../middleware/auth');
const A = require('../utils/announcements');
const db = require('../db');
const B = require('../utils/brand');

const router = express.Router();

// ───────────── PÚBLICO: dejar de recibir comunicados ─────────────
// GET solo muestra la confirmación; la baja se hace por POST para que los escáneres de enlaces no den de baja a nadie.
function page(res, title, msg, form) {
  res.type('html').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${B.PLATFORM_NAME}</title>
<style>body{margin:0;background:#0B1B2B;color:#F5EFE2;font-family:-apple-system,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}
.c{border:1px solid #C9A24A;border-radius:14px;padding:36px;max-width:420px}h1{font-size:22px;margin:0 0 12px}p{color:#8FA3B8;line-height:1.6}
button{margin-top:8px;padding:12px 22px;border:0;border-radius:8px;background:#C9A24A;color:#0B1B2B;font-weight:600;font-size:14px;cursor:pointer}</style>
</head><body><div class="c"><h1>${title}</h1><p>${msg}</p>${form || ''}</div></body></html>`);
}
const validLink = (req) => { const id = parseInt(req.params.uid, 10); return Number.isInteger(id) && A.verifyUnsub(id, req.params.sig) && db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) ? id : null; };
router.get('/baja/:uid/:sig', (req, res) => {
  if (!validLink(req)) return page(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  page(res, 'Dejar de recibir comunicados', `Confirma que no quieres recibir más comunicados de ${B.PLATFORM_NAME} por correo.`, '<form method="POST"><button type="submit">Sí, darme de baja</button></form>');
});
router.post('/baja/:uid/:sig', express.urlencoded({ extended: false }), (req, res) => {
  const id = validLink(req);
  if (!id) return page(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  A.optOut(id);
  page(res, 'Listo', `No recibirás más comunicados de ${B.PLATFORM_NAME} por correo.`);
});

const sendLimiter = rateLimit({ windowMs: 60 * 1000, max: 6, message: { error: 'Demasiados envíos seguidos, espera un momento' } });
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error, detail: r.detail });

// ───────────── Líder de Sistema: correos a los usuarios de SU sistema ─────────────
// El sistema siempre sale del usuario que inicia sesión: nunca del cuerpo de la petición.
const systemLeader = [requireAuth, requireRole('system_leader'), (req, res, next) => (req.user.system_id ? next() : res.status(409).json({ error: 'Tu usuario no tiene un sistema asignado.' }))];
const scopeOf = (req) => ({ systemId: req.user.system_id, audience: A.AUDIENCES[(req.body && req.body.audience) || req.query.audience] ? ((req.body && req.body.audience) || req.query.audience) : 'all' });
router.get('/system', ...systemLeader, (req, res) => {
  const sys = req.user.system_id;
  res.json({
    announcements: A.list(30, sys), totals: A.totals(sys), limits: A.LIMITS, roles: A.SYSTEM_ROLES, audiences: A.AUDIENCES, tokens: A.SYSTEM_TOKENS,
    daily_cap: A.SYSTEM_DAILY_CAP, sent_today: A.sentToday(sys), system_name: B.brandOfSystem(sys).name,
  });
});
router.get('/system/preview', ...systemLeader, (req, res) => res.json(A.systemPreview(req.user.system_id, req.query.audience, req.query.roles)));
router.post('/system/test', ...systemLeader, sendLimiter, async (req, res) => { const r = await A.sendTest(req.user, req.body, scopeOf(req)); return r.error ? fail(res, r) : res.json(r); });
router.post('/system', ...systemLeader, sendLimiter, (req, res) => { const r = A.create(req.user, req.body, scopeOf(req)); return r.error ? fail(res, r) : res.status(201).json(r); });

// ───────────── Solo Líder Supremo ─────────────
router.use(requireAuth, requireRole('lider_supremo'));

router.get('/', (req, res) => res.json({ announcements: A.list(), totals: A.totals(), limits: A.LIMITS, roles: A.ROLES }));
router.get('/preview', (req, res) => res.json(A.preview(req.query.include_inactive !== '0', req.query.roles)));
router.post('/test', sendLimiter, async (req, res) => { const r = await A.sendTest(req.user, req.body); return r.error ? fail(res, r) : res.json(r); });
router.post('/', sendLimiter, (req, res) => { const r = A.create(req.user, req.body); return r.error ? fail(res, r) : res.status(201).json(r); });

module.exports = router;

// Distribución: CRM de clientes de producto, toques de seguimiento, cifras del equipo y proyección de BV.
// Cada persona solo ve y edita lo suyo; del equipo solo se ven cifras de quienes aceptaron compartir en Genealogía.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const D = require('../utils/distribution');
const Mail = require('../utils/distribution_mail');
const db = require('../db');
const B = require('../utils/brand');
const { suppress } = require('../utils/seguimiento_webhook');

const router = express.Router();

// ───────────── PÚBLICO: baja de los correos de toques ─────────────
// GET solo muestra la confirmación; la baja se hace por POST para que los escáneres de enlaces de los correos no den de baja
// a nadie sin querer. La baja suprime el correo en todos los toques (igual que en Seguimiento).
function bajaPage(res, title, msg, form, brandName = B.PLATFORM_NAME) {
  res.type('html').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${brandName}</title>
<style>body{margin:0;background:#0B1B2B;color:#F5EFE2;font-family:-apple-system,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}
.c{border:1px solid #C9A24A;border-radius:14px;padding:36px;max-width:420px}h1{font-size:22px;margin:0 0 12px}p{color:#8FA3B8;line-height:1.6}
button{margin-top:8px;padding:12px 22px;border:0;border-radius:8px;background:#C9A24A;color:#0B1B2B;font-weight:600;font-size:14px;cursor:pointer}</style>
</head><body><div class="c"><h1>${title}</h1><p>${msg}</p>${form || ''}</div></body></html>`);
}
const bajaCustomer = (token) => db.prepare('SELECT c.id, c.email, u.system_id FROM dist_customers c JOIN users u ON u.id = c.owner_id WHERE c.unsub_token = ?').get(String(token || ''));
router.get('/baja/:token', (req, res) => {
  const c = bajaCustomer(req.params.token);
  if (!c) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  const brand = B.brandOfSystem(c.system_id).name;
  bajaPage(res, 'Dejar de recibir mensajes', `Confirma que no quieres recibir más mensajes de seguimiento de ${brand} por correo.`, '<form method="POST"><button type="submit">Sí, darme de baja</button></form>', brand);
});
router.post('/baja/:token', express.urlencoded({ extended: false }), (req, res) => {
  const c = bajaCustomer(req.params.token);
  if (!c) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  if (c.email) suppress(c.email, 'baja');
  db.prepare('UPDATE dist_customers SET email_touches = 0 WHERE id = ?').run(c.id);
  const brand = B.brandOfSystem(c.system_id).name;
  bajaPage(res, 'Listo', `No recibirás más mensajes de seguimiento de ${brand} por correo.`, '', brand);
});

router.use(requireAuth);
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { error: 'Demasiados cambios seguidos, espera un momento' } });
const mailLimiter = rateLimit({ windowMs: 60 * 1000, max: 20, message: { error: 'Demasiados correos seguidos, espera un momento' } });
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error });
const id = (v) => parseInt(v, 10);
const isSupreme = (req) => req.user.role === 'lider_supremo';

router.get('/catalog', (req, res) => res.json({ products: D.catalog(isSupreme(req)), markets: D.MARKETS, can_edit: isSupreme(req), default_market: D.defaultMarket(req.user.id) }));
router.put('/catalog/:productId/bv', writeLimiter, (req, res) => {
  if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo edita el catálogo.' });
  const r = D.setBv(id(req.params.productId), req.body && req.body.market, req.body && req.body.bv);
  return r.error ? fail(res, r) : res.json(r);
});
// Días que dura 1 unidad del producto: define cuándo cae el toque de recompra.
router.put('/catalog/:productId/duration', writeLimiter, (req, res) => {
  if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo edita el catálogo.' });
  const r = D.setDuration(id(req.params.productId), req.body && req.body.duration_days);
  return r.error ? fail(res, r) : res.json(r);
});
router.post('/catalog', writeLimiter, (req, res) => {
  if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo edita el catálogo.' });
  const r = D.addProduct(req.body || {});
  return r.error ? fail(res, r) : res.status(201).json(r);
});
router.put('/catalog/:productId/active', writeLimiter, (req, res) => {
  if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo edita el catálogo.' });
  const r = D.setProductActive(id(req.params.productId), !!(req.body && req.body.active));
  return r.error ? fail(res, r) : res.json(r);
});

router.get('/today', (req, res) => res.json(D.today(req.user.id)));
router.get('/overview', (req, res) => res.json(D.overview(req.user.id)));
router.get('/projection', (req, res) => res.json(D.projection(req.user.id, { ideal: req.query.ideal, baseline: req.query.baseline })));
router.put('/goal', writeLimiter, (req, res) => { const r = D.setGoal(req.user.id, req.body && req.body.month_bv_goal); return r.error ? fail(res, r) : res.json(r); });

// scope=all: todos los clientes de la plataforma, solo para el Líder Supremo y solo para ver (editar sigue siendo del dueño).
router.get('/customers', (req, res) => {
  if (req.query.scope === 'all') {
    if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo ve todos los clientes.' });
    return res.json(D.allCustomers(req.user.id, { q: req.query.q, systemId: req.query.system_id }));
  }
  res.json({ customers: D.customersOf(req.user.id, req.query.q) });
});
router.post('/customers', writeLimiter, (req, res) => { const r = D.addCustomer(req.user.id, req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });
router.get('/customers/:id', (req, res) => {
  if (req.query.scope === 'all') {
    if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo ve todos los clientes.' });
    const r = D.customerDetailAny(id(req.params.id)); return r.error ? fail(res, r) : res.json(r);
  }
  const r = D.customerDetail(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r);
});
router.patch('/customers/:id', writeLimiter, (req, res) => { const r = D.updateCustomer(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.delete('/customers/:id', writeLimiter, (req, res) => { const r = D.archiveCustomer(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.post('/customers/:id/orders', writeLimiter, (req, res) => { const r = D.addOrder(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });
router.post('/customers/:id/touches', writeLimiter, (req, res) => { const r = D.addTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });

router.patch('/orders/:id', writeLimiter, (req, res) => { const r = D.updateOrder(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.delete('/orders/:id', writeLimiter, (req, res) => { const r = D.deleteOrder(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.patch('/touches/:id', writeLimiter, (req, res) => { const r = D.updateTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.post('/touches/:id/done', writeLimiter, (req, res) => { const r = D.doneTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.get('/templates', (req, res) => res.json(D.templatesOf(req.user.id)));
router.put('/templates/:day', writeLimiter, (req, res) => { const r = D.setTemplate(req.user.id, id(req.params.day), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.delete('/templates/:day', writeLimiter, (req, res) => { const r = D.resetTemplate(req.user.id, id(req.params.day)); return r.error ? fail(res, r) : res.json(r); });
router.get('/touches/:id/email', (req, res) => { const r = Mail.preview(id(req.params.id), req.user.id); return r.error ? fail(res, r) : res.json(r); });
router.post('/touches/:id/email', mailLimiter, async (req, res) => {
  const b = req.body || {};
  const r = await Mail.sendTouchEmail(id(req.params.id), { ownerId: req.user.id, subject: b.subject, body: b.body });
  return r.error ? fail(res, r) : res.json(r);
});
router.post('/touches/:id/warm-seen', writeLimiter, (req, res) => { const r = D.markWarmSeen(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.post('/touches/:id/undo', writeLimiter, (req, res) => { const r = D.doneTouch(req.user.id, id(req.params.id), {}, true); return r.error ? fail(res, r) : res.json(r); });
router.delete('/touches/:id', writeLimiter, (req, res) => { const r = D.deleteTouch(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });

module.exports = router;

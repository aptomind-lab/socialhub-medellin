// Distribución: CRM de clientes de producto, toques de seguimiento, cifras del equipo y proyección de BV.
// Cada persona solo ve y edita lo suyo; del equipo solo se ven cifras de quienes aceptaron compartir en Genealogía.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const D = require('../utils/distribution');

const router = express.Router();
router.use(requireAuth);
const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { error: 'Demasiados cambios seguidos, espera un momento' } });
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error });
const id = (v) => parseInt(v, 10);
const isSupreme = (req) => req.user.role === 'lider_supremo';

router.get('/catalog', (req, res) => res.json({ products: D.catalog(isSupreme(req)), markets: D.MARKETS, can_edit: isSupreme(req), default_market: D.defaultMarket(req.user.id) }));
router.put('/catalog/:productId/bv', writeLimiter, (req, res) => {
  if (!isSupreme(req)) return res.status(403).json({ error: 'Solo el Líder Supremo edita el catálogo.' });
  const r = D.setBv(id(req.params.productId), req.body && req.body.market, req.body && req.body.bv);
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

router.get('/customers', (req, res) => res.json({ customers: D.customersOf(req.user.id, req.query.q) }));
router.post('/customers', writeLimiter, (req, res) => { const r = D.addCustomer(req.user.id, req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });
router.get('/customers/:id', (req, res) => { const r = D.customerDetail(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.patch('/customers/:id', writeLimiter, (req, res) => { const r = D.updateCustomer(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.delete('/customers/:id', writeLimiter, (req, res) => { const r = D.archiveCustomer(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.post('/customers/:id/orders', writeLimiter, (req, res) => { const r = D.addOrder(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });
router.post('/customers/:id/touches', writeLimiter, (req, res) => { const r = D.addTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.status(201).json(r); });

router.patch('/orders/:id', writeLimiter, (req, res) => { const r = D.updateOrder(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.delete('/orders/:id', writeLimiter, (req, res) => { const r = D.deleteOrder(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });
router.patch('/touches/:id', writeLimiter, (req, res) => { const r = D.updateTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.post('/touches/:id/done', writeLimiter, (req, res) => { const r = D.doneTouch(req.user.id, id(req.params.id), req.body || {}); return r.error ? fail(res, r) : res.json(r); });
router.post('/touches/:id/undo', writeLimiter, (req, res) => { const r = D.doneTouch(req.user.id, id(req.params.id), {}, true); return r.error ? fail(res, r) : res.json(r); });
router.delete('/touches/:id', writeLimiter, (req, res) => { const r = D.deleteTouch(req.user.id, id(req.params.id)); return r.error ? fail(res, r) : res.json(r); });

module.exports = router;

// Cronograma (DMO diario) de "Mi racha": armar la semana y marcar lo cumplido de hoy o de ayer.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const P = require('../utils/plan');

const router = express.Router();
router.use(requireAuth);

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, message: { error: 'Demasiados cambios seguidos, espera un momento' } });
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error });

router.get('/', (req, res) => res.json(P.overview(req.user.id)));

router.post('/series', writeLimiter, (req, res) => {
  const r = P.createSeries(req.user.id, req.body);
  if (r.error) return fail(res, r);
  res.status(201).json(r);
});
router.put('/series/:series', writeLimiter, (req, res) => {
  const r = P.updateSeries(req.user.id, String(req.params.series), req.body);
  if (r.error) return fail(res, r);
  res.json(r);
});
router.delete('/series/:series', writeLimiter, (req, res) => res.json(P.deleteSeries(req.user.id, String(req.params.series))));
router.delete('/items/:id', writeLimiter, (req, res) => res.json(P.deleteItem(req.user.id, parseInt(req.params.id, 10))));

router.post('/starter', writeLimiter, (req, res) => {
  const r = P.starter(req.user.id);
  if (r.error) return fail(res, r);
  res.status(201).json(r);
});

// Marcar o desmarcar una actividad de hoy o de ayer.
router.post('/check', writeLimiter, (req, res) => {
  const b = req.body || {};
  const r = P.setCheck(req.user.id, parseInt(b.item_id, 10), String(b.date || ''), b.done !== false);
  if (r.error) return fail(res, r);
  res.json(r);
});

module.exports = router;

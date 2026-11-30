// Administración del sistema: solo para el Líder de Sistema, sobre SU sistema.
const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const sa = require('../utils/sysadmin');
const B = require('../utils/brand');

const router = express.Router();
router.use(requireAuth, requireRole('system_leader'));
router.use((req, res, next) => {
  if (!req.user.system_id) return res.status(400).json({ error: 'Tu usuario no tiene un sistema asignado' });
  req.systemId = req.user.system_id;
  next();
});

function stateOf(systemId) {
  const s = sa.getSettings(systemId);
  const brand = B.brandOfSystem(systemId);
  return {
    configured: sa.isConfigured(s),
    system_name: brand.name,
    currency: { code: brand.currency, locale: brand.locale, label: brand.label },
    settings: s ? {
      price_member: s.price_member, price_productive: s.price_productive, price_module: s.price_module,
      price_system: s.price_system, price_ticket: s.price_ticket, opening_balance: s.opening_balance,
    } : null,
    period_info: sa.periodInfo(systemId),
    categories: sa.CATEGORIES, tier_labels: sa.TIER_LABEL,
  };
}

router.get('/state', (req, res) => res.json(stateOf(req.systemId)));

router.put('/settings', (req, res) => {
  const r = sa.saveSettings(req.systemId, req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  res.json(stateOf(req.systemId));
});

// Todo lo de la pantalla en una sola respuesta.
router.get('/overview', (req, res) => {
  const st = stateOf(req.systemId);
  if (!st.configured) return res.json({ ...st, overview: null });
  sa.reconcile(req.systemId);
  res.json({ ...st, overview: sa.summarize(req.systemId) });
});

router.post('/expenses', (req, res) => {
  const r = sa.addExpense(req.systemId, req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  res.status(201).json({ expense: r.expense });
});
router.patch('/expenses/:id', (req, res) => {
  const r = sa.updateExpense(req.systemId, parseInt(req.params.id, 10), req.body || {});
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json({ expense: r.expense });
});
router.delete('/expenses/:id', (req, res) => {
  const r = sa.removeExpense(req.systemId, parseInt(req.params.id, 10));
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json({ ok: true });
});

// El líder marca que un miembro pagó (lo activa y cuenta su membresía de este mes).
router.post('/members/:id/pay', (req, res) => {
  const r = sa.markPaid(req.systemId, parseInt(req.params.id, 10));
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json({ ok: true });
});

router.post('/close', (req, res) => {
  const r = sa.closePeriod(req.systemId, req.user.id);
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  res.json(r);
});

module.exports = router;

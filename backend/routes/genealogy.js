// Genealogía: cada persona arma su árbol binario; la ven ella y sus líderes (según el alcance del dashboard).
// Los datos de una persona solo se ven cuando ACEPTÓ la solicitud de quien la agregó.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, visibleUserIds } = require('../middleware/auth');
const G = require('../utils/genealogy');

const router = express.Router();
router.use(requireAuth);

const writeLimiter = rateLimit({ windowMs: 60 * 1000, max: 90, message: { error: 'Demasiados cambios seguidos, espera un momento' } });
const lookupLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, message: { error: 'Demasiadas consultas, espera un momento' } });

// ¿Puede el actor ver la genealogía de `ownerId`? Ella misma, o quien la tiene en su alcance (líderes).
function canView(actor, ownerId) {
  if (actor.id === ownerId || actor.role === 'lider_supremo') return true;
  return visibleUserIds(actor).includes(ownerId);
}
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error });
const idParam = (req) => parseInt(req.params.id, 10);

router.get('/', (req, res) => {
  const ownerId = req.query.owner ? parseInt(req.query.owner, 10) : req.user.id;
  if (!Number.isInteger(ownerId)) return res.status(400).json({ error: 'Persona no válida' });
  if (!canView(req.user, ownerId)) return res.status(403).json({ error: 'No tienes acceso a esa genealogía' });
  const ov = G.overview(ownerId, String(req.query.period || 'month'));
  const own = ownerId === req.user.id;
  const people = own ? G.peopleWithTrees(visibleUserIds(req.user), req.user.id) : [];
  if (!own) ov.requests = { incoming: [], pending: 0 }; // las solicitudes recibidas son privadas de cada persona
  res.json({ ...ov, can_edit: own, people, sponsor: G.sponsorOf(ownerId) });
});

// Quién te firmó (patrocinador): por ID BHIP, por nombre o "no lo sé".
router.put('/sponsor', writeLimiter, (req, res) => {
  const r = G.setSponsor(req.user.id, req.body || {});
  if (r.error) return fail(res, r);
  res.json(r);
});

// Solo Líder Supremo: todos los árboles que la gente va llenando, conectados entre sí o no.
router.get('/all', (req, res) => {
  if (req.user.role !== 'lider_supremo') return res.status(403).json({ error: 'Solo el Líder Supremo puede ver todas las genealogías' });
  res.json(G.allTrees());
});

// Solicitudes que recibí de otras personas (y a quién les doy acceso).
router.get('/requests', (req, res) => res.json(G.requestsOf(req.user.id)));

// Para verificar que el ID BHIP escrito es quien crees (nombre, rol, sistema y módulo).
router.get('/lookup', lookupLimiter, (req, res) => res.json(G.lookup(req.query.bhip, req.user.id)));

router.post('/nodes', writeLimiter, (req, res) => {
  const r = G.addNode(req.user.id, req.body || {});
  if (r.error) return fail(res, r);
  res.status(201).json({ node: r.node });
});
router.patch('/nodes/:id', writeLimiter, (req, res) => {
  const r = G.updateNode(req.user.id, idParam(req), req.body || {});
  if (r.error) return fail(res, r);
  res.json({ node: r.node });
});
router.post('/nodes/:id/move', writeLimiter, (req, res) => {
  const r = G.moveNode(req.user.id, idParam(req), req.body || {});
  if (r.error) return fail(res, r);
  res.json({ node: r.node });
});
router.delete('/nodes/:id', writeLimiter, (req, res) => {
  const r = G.removeNode(req.user.id, idParam(req));
  if (r.error) return fail(res, r);
  res.json(r);
});
router.post('/nodes/:id/reinvite', writeLimiter, (req, res) => {
  const r = G.reinvite(req.user.id, idParam(req));
  if (r.error) return fail(res, r);
  res.json(r);
});

// Respuesta de la persona agregada: accept | reject | revoke (dejar de compartir).
router.post('/requests/:id/:action', writeLimiter, (req, res) => {
  const r = G.respond(req.user.id, idParam(req), req.params.action);
  if (r.error) return fail(res, r);
  res.json(r);
});

router.put('/goals', writeLimiter, (req, res) => {
  const r = G.setGoals(req.user.id, req.body || {});
  if (r.error) return fail(res, r);
  res.json(r);
});

// Seguimientos: colocar debajo de quien los invitó (nunca en el equipo de otra persona).
router.post('/followups/:guestId/place', writeLimiter, (req, res) => {
  const b = req.body || {};
  const r = G.placeFollowup(req.user.id, idParam({ params: { id: req.params.guestId } }), b.parent_id, b.side);
  if (r.error) return fail(res, r);
  res.json(r);
});
router.delete('/followups/:guestId/place', writeLimiter, (req, res) => {
  res.json(G.unplaceFollowup(req.user.id, parseInt(req.params.guestId, 10)));
});
// "No sigue": sacar un seguimiento de mi lista (y de mi árbol) · restaurarlo.
router.post('/followups/:guestId/dismiss', writeLimiter, (req, res) => {
  const r = G.dismissFollowup(req.user.id, idParam({ params: { id: req.params.guestId } }));
  if (r.error) return fail(res, r);
  res.json(r);
});
router.delete('/followups/:guestId/dismiss', writeLimiter, (req, res) => {
  const r = G.restoreFollowup(req.user.id, idParam({ params: { id: req.params.guestId } }));
  if (r.error) return fail(res, r);
  res.json(r);
});

module.exports = router;

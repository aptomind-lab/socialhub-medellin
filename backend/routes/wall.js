// Muro: comunidad interna (muro de cada sistema + muro general de Latinoamérica). Ver utils/wall.js.
const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('../middleware/auth');
const W = require('../utils/wall');

const router = express.Router();
const fail = (res, r) => res.status(r.status || 400).json({ error: r.error });
const id = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : 0; };
// Límites por persona (no por IP: en la oficina todos comparten la misma conexión).
const byUser = (req) => (req.user ? `u${req.user.id}` : `ip${req.ip}`);
const limiter = (max, msg) => rateLimit({ windowMs: 60 * 1000, max, keyGenerator: byUser, validate: false, message: { error: msg } });
const writeLimiter = limiter(30, 'Vas muy rápido, espera un momento.');
const uploadLimiter = limiter(12, 'Demasiadas fotos seguidas, espera un momento.');
const mediaLimiter = rateLimit({ windowMs: 60 * 1000, max: 3000, validate: false, message: { error: 'Demasiadas peticiones' } });

// Fotos: las pide el navegador con <img>, sin sesión; por eso van con enlace firmado que vence (ver utils/wall.js).
router.get('/media/:id', mediaLimiter, async (req, res) => {
  try {
    const r = await W.openMedia(id(req.params.id), req.query || {});
    if (r.status !== 200) return res.status(r.status).end();
    res.setHeader('Content-Type', r.mime);
    if (r.bytes) res.setHeader('Content-Length', r.bytes);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    r.stream.on('error', () => { if (!res.headersSent) res.status(500); res.end(); });
    r.stream.pipe(res);
  } catch (e) {
    console.error('[muro] foto', e.message);
    res.status(500).end();
  }
});

// Foto de perfil (misma lógica: enlace firmado por persona).
router.get('/avatar/:userId', mediaLimiter, async (req, res) => {
  try {
    const r = await W.openAvatar(id(req.params.userId), req.query || {});
    if (r.status !== 200) return res.status(r.status).end();
    res.setHeader('Content-Type', r.mime);
    if (r.bytes) res.setHeader('Content-Length', r.bytes);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    r.stream.on('error', () => { if (!res.headersSent) res.status(500); res.end(); });
    r.stream.pipe(res);
  } catch (e) {
    console.error('[muro] foto de perfil', e.message);
    res.status(500).end();
  }
});

router.use(requireAuth);

router.post('/avatar', uploadLimiter, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '1100kb' }), async (req, res) => {
  try {
    const r = await W.setAvatar(req.user, req.body);
    if (r.error) return fail(res, r);
    res.json(r);
  } catch (e) {
    console.error('[muro] subir foto de perfil', e.message);
    res.status(500).json({ error: 'No se pudo guardar la foto. Inténtalo de nuevo.' });
  }
});
router.delete('/avatar', writeLimiter, async (req, res) => {
  try { res.json(await W.removeAvatar(req.user)); } catch (e) { res.status(500).json({ error: 'No se pudo quitar la foto.' }); }
});

router.get('/meta', (req, res) => res.json(W.meta(req.user)));
router.get('/', (req, res) => {
  const q = req.query || {};
  res.json(W.feed(req.user, { wall: String(q.wall || 'latam'), system_id: q.system_id, before: q.before, limit: q.limit }));
});
router.get('/review', (req, res) => {
  const r = W.reviewQueue(req.user);
  if (r.error) return fail(res, r);
  res.json(r);
});
router.get('/posts/:id', (req, res) => {
  const p = W.getPost(req.user, id(req.params.id));
  if (!p) return res.status(404).json({ error: 'Publicación no encontrada.' });
  res.json({ post: p });
});

// Subir una foto (ya comprimida en el teléfono o computador). Cuerpo: la imagen tal cual.
router.post('/media', uploadLimiter, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '2600kb' }), async (req, res) => {
  try {
    const r = await W.addMedia(req.user, req.body, { width: req.query.w, height: req.query.h });
    if (r.error) return fail(res, r);
    res.status(201).json(r);
  } catch (e) {
    console.error('[muro] subir foto', e.message);
    res.status(500).json({ error: 'No se pudo guardar la foto. Inténtalo de nuevo.' });
  }
});

router.post('/posts', writeLimiter, (req, res) => {
  const r = W.createPost(req.user, req.body || {});
  if (r.error) return fail(res, r);
  res.status(201).json(r);
});
router.delete('/posts/:id', writeLimiter, async (req, res) => {
  const r = await W.deletePost(req.user, id(req.params.id));
  if (r.error) return fail(res, r);
  res.json(r);
});
router.post('/posts/:id/react', writeLimiter, (req, res) => {
  const r = W.toggleReaction(req.user, id(req.params.id));
  if (r.error) return fail(res, r);
  res.json(r);
});
router.get('/posts/:id/comments', (req, res) => {
  const r = W.listComments(req.user, id(req.params.id));
  if (r.error) return fail(res, r);
  res.json(r);
});
router.post('/posts/:id/comments', writeLimiter, (req, res) => {
  const r = W.addComment(req.user, id(req.params.id), (req.body || {}).body);
  if (r.error) return fail(res, r);
  res.status(201).json(r);
});
router.delete('/comments/:id', writeLimiter, (req, res) => {
  const r = W.deleteComment(req.user, id(req.params.id));
  if (r.error) return fail(res, r);
  res.json(r);
});

// Moderación y reportes: /posts/:id/hide · /comments/:id/hide · …/review · …/report
const TYPES = { posts: 'post', comments: 'comment' };
router.post('/:type(posts|comments)/:id/hide', writeLimiter, (req, res) => {
  const b = req.body || {};
  const r = W.hide(req.user, TYPES[req.params.type], id(req.params.id), { reason: b.reason, note: b.note });
  if (r.error) return fail(res, r);
  res.json(r);
});
router.post('/:type(posts|comments)/:id/review', writeLimiter, (req, res) => {
  const r = W.review(req.user, TYPES[req.params.type], id(req.params.id), (req.body || {}).decision);
  if (r.error) return fail(res, r);
  res.json(r);
});
router.post('/:type(posts|comments)/:id/report', writeLimiter, (req, res) => {
  const r = W.report(req.user, TYPES[req.params.type], id(req.params.id), (req.body || {}).reason);
  if (r.error) return fail(res, r);
  res.json(r);
});

module.exports = router;

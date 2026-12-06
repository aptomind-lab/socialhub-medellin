// Muro: la comunidad interna. Un muro por sistema y uno general de Latinoamérica; publican todos.
// Enfoque: resultados (ventas del día, nuevos profesionales, avances de rango), aprendizajes, novedades y promociones.
// Cada persona aparece con su foto de perfil y la insignia de su rango BHIP (Profesional → Diamante Negro).
// "Destacadas de hoy": las publicaciones con más reacciones del día suben al inicio del muro.
//
// Interacción: una reacción («🔥 Me impulsa») y comentarios.
// Moderación:
//   · De líder de módulo hacia arriba se puede SILENCIAR una publicación o comentario: se oculta para todos de
//     inmediato y pasa a revisión del Líder Supremo (campana + push). Él decide: BANEAR (queda retirada) o PERMITIR
//     (vuelve a verse). Si quien silencia es el Supremo, queda retirada de una vez.
//   · Cualquiera puede REPORTAR: avisa al líder de módulo y al de sistema de quien publicó. Los reportes no ocultan nada.
// Publicaciones automáticas: nuevos profesionales, logros destacados y nuevos rangos (una sola vez cada una).
const crypto = require('crypto');
const db = require('../db');
const ST = require('./wall_storage');
const N = require('./notifications');
const { ROLE_LABELS } = require('./stages');
const { localDate } = require('./tz');

const LIMITS = { body: 2000, comment: 600, images: 4, link: 500, note: 200, postsPerDay: 15, commentsPerDay: 80, uploadsPerDay: 40, pendingUploads: 8, imageBytes: 2.5 * 1024 * 1024 };
const REASONS = {
  prohibido: 'Contenido prohibido',
  spam: 'Spam o publicidad ajena al negocio',
  ofensivo: 'Ofensivo o irrespetuoso',
  fuera: 'Fuera del enfoque del muro',
  otro: 'Otro motivo',
};
const RANK = { distributor: 0, productive_leader: 1, module_leader: 2, system_leader: 3, lider_supremo: 4 };
// Logros que se publican solos (los demás son muy frecuentes y llenarían el muro).
const AUTO_ACHIEVEMENTS = ['first_sign', 'streak_30', 'streak_100', 'level_10'];
// Cargos de liderazgo que se anuncian al recibirlos.
const AUTO_ROLES = ['productive_leader', 'module_leader', 'system_leader'];
// Rangos BHIP (de menor a mayor). Todo ascenso se anuncia; de Diamante hacia arriba también en Latinoamérica.
const { BHIP_RANKS, rankIndex: bhipIndex } = require('./bhip');
const LATAM_RANK_FROM = bhipIndex('Diamante');
// Destacadas: al menos 3 reacciones recibidas hoy; se muestran hasta 3.
const FEATURED_MIN = 3; const FEATURED_MAX = 3;

// ─────── Esquema (aditivo) ───────
db.exec(`
  CREATE TABLE IF NOT EXISTS wall_posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wall TEXT NOT NULL CHECK (wall IN ('latam', 'system')),
    system_id INTEGER REFERENCES systems(id) ON DELETE CASCADE,
    author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'auto')),
    auto_type TEXT, auto_key TEXT UNIQUE,
    subject_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '', link_url TEXT, data TEXT,
    status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'banned', 'deleted')),
    hidden_by INTEGER, hidden_reason TEXT, hidden_note TEXT, hidden_at TEXT,
    reviewed_by INTEGER, reviewed_at TEXT,
    reaction_count INTEGER NOT NULL DEFAULT 0, comment_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_wall_posts_feed ON wall_posts(wall, system_id, id);
  CREATE INDEX IF NOT EXISTS idx_wall_posts_author ON wall_posts(author_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_wall_posts_status ON wall_posts(status);
  CREATE TABLE IF NOT EXISTS wall_media (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER REFERENCES wall_posts(id) ON DELETE SET NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL UNIQUE, stored_in TEXT NOT NULL, mime TEXT NOT NULL,
    bytes INTEGER NOT NULL, width INTEGER, height INTEGER, position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_wall_media_post ON wall_media(post_id, position);
  CREATE INDEX IF NOT EXISTS idx_wall_media_owner ON wall_media(owner_id, created_at);
  CREATE TABLE IF NOT EXISTS wall_reactions (
    post_id INTEGER NOT NULL REFERENCES wall_posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (post_id, user_id));
  CREATE TABLE IF NOT EXISTS wall_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES wall_posts(id) ON DELETE CASCADE,
    author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'hidden', 'banned', 'deleted')),
    hidden_by INTEGER, hidden_reason TEXT, hidden_note TEXT, hidden_at TEXT,
    reviewed_by INTEGER, reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE INDEX IF NOT EXISTS idx_wall_comments_post ON wall_comments(post_id, id);
  CREATE INDEX IF NOT EXISTS idx_wall_comments_author ON wall_comments(author_id, created_at);
  CREATE TABLE IF NOT EXISTS user_avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    storage_key TEXT NOT NULL, stored_in TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS wall_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL CHECK (target_type IN ('post', 'comment')),
    target_id INTEGER NOT NULL, reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (target_type, target_id, reporter_id));
`);

// ─────── Roles y alcance ───────
function rolesOf(user) {
  const set = new Set([user.role]);
  try { db.prepare('SELECT role FROM user_roles WHERE user_id = ?').all(user.id).forEach((r) => set.add(r.role)); } catch (e) { /* sin tabla */ }
  return set;
}
const rankOf = (user) => Math.max(...[...rolesOf(user)].map((r) => RANK[r] ?? 0));
const isSupreme = (user) => user.role === 'lider_supremo';
const canModerateRole = (user) => rankOf(user) >= RANK.module_leader;
const supremeIds = () => db.prepare("SELECT id FROM users WHERE role = 'lider_supremo' AND active = 1").all().map((r) => r.id);
const userRow = (id) => (id ? db.prepare('SELECT id, full_name, role, system_id, module_id, active, bhip_rank FROM users WHERE id = ?').get(id) : null);
const systemName = (id) => (id ? (db.prepare('SELECT nombre FROM systems WHERE id = ?').get(id) || {}).nombre || null : null);

function canSeePost(actor, p) {
  if (!p || p.status === 'deleted') return false;
  if (p.wall === 'system' && !isSupreme(actor) && p.system_id !== actor.system_id) return false;
  if (p.status === 'visible') return true;
  return p.author_id === actor.id || isSupreme(actor); // silenciada/retirada: solo quien la publicó y el Supremo
}
// Sistema del muro que se pide: el Supremo elige cualquiera; los demás, el suyo.
function resolveSystem(actor, requested) {
  if (isSupreme(actor)) {
    const id = parseInt(requested, 10);
    const s = id ? db.prepare('SELECT id FROM systems WHERE id = ?').get(id) : null;
    return s ? s.id : null;
  }
  return actor.system_id || null;
}

// ─────── Enlaces firmados para las fotos ───────
const secret = () => process.env.MEDIA_SECRET || process.env.JWT_SECRET || 'dev-only-secret';
const hmac = (s) => crypto.createHmac('sha256', secret()).update(s).digest('hex').slice(0, 40);
// El enlace cambia una vez al día (el navegador lo guarda en caché ese día) y vence a los 2 días.
// c=v: solo sirve si la publicación sigue visible · c=p: quien publicó o el Supremo (ve también las silenciadas).
function mediaUrl(id, privileged) {
  const e = (Math.floor(Date.now() / 86400000) + 2) * 86400;
  const c = privileged ? 'p' : 'v';
  return `/api/wall/media/${id}?e=${e}&c=${c}&s=${hmac(`${id}.${e}.${c}`)}`;
}
function checkMediaSig(id, e, c, s) {
  if (!/^\d+$/.test(String(e)) || !['v', 'p'].includes(c) || typeof s !== 'string') return false;
  if (Number(e) * 1000 < Date.now()) return false;
  const want = Buffer.from(hmac(`${id}.${e}.${c}`)); const got = Buffer.from(s);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
async function openMedia(id, q) {
  if (!checkMediaSig(id, q.e, q.c, q.s)) return { status: 403 };
  const m = db.prepare('SELECT m.*, p.status AS post_status FROM wall_media m LEFT JOIN wall_posts p ON p.id = m.post_id WHERE m.id = ?').get(id);
  if (!m || !m.post_id || m.post_status === 'deleted') return { status: 404 };
  if (q.c === 'v' && m.post_status !== 'visible') return { status: 404 };
  const stream = await ST.get(m.storage_key, m.stored_in);
  if (!stream) return { status: 404 };
  return { status: 200, stream, mime: m.mime, bytes: m.bytes };
}

// ─────── Foto de perfil ───────
// Enlace firmado por persona; cambia cuando cambia la foto (v) y una vez al día.
function avatarUrlOf(userId, updatedAt) {
  if (!updatedAt) return null;
  const v = String(Date.parse(`${String(updatedAt).replace(' ', 'T')}Z`) || 0);
  const e = (Math.floor(Date.now() / 86400000) + 2) * 86400;
  return `/api/wall/avatar/${userId}?v=${v}&e=${e}&s=${hmac(`a.${userId}.${v}.${e}`)}`;
}
const avatarRow = (userId) => db.prepare('SELECT * FROM user_avatars WHERE user_id = ?').get(userId);
async function openAvatar(userId, q) {
  const { v, e, s } = q || {};
  if (!/^\d+$/.test(String(e)) || !/^\d+$/.test(String(v)) || typeof s !== 'string' || Number(e) * 1000 < Date.now()) return { status: 403 };
  const want = Buffer.from(hmac(`a.${userId}.${v}.${e}`)); const got = Buffer.from(s);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { status: 403 };
  const a = avatarRow(userId); if (!a) return { status: 404 };
  const stream = await ST.get(a.storage_key, a.stored_in);
  return stream ? { status: 200, stream, mime: a.mime, bytes: a.bytes } : { status: 404 };
}
async function setAvatar(actor, buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return { error: 'No llegó ninguna imagen.' };
  if (buf.length > 1024 * 1024) return { error: 'La foto es demasiado grande (máx. 1 MB).', status: 413 };
  const mime = sniff(buf); if (!mime) return { error: 'Formato no compatible: usa JPG, PNG o WebP.', status: 415 };
  const key = ST.newKey(mime);
  const where = await ST.put(key, buf, mime);
  const old = avatarRow(actor.id);
  db.prepare(`INSERT INTO user_avatars (user_id, storage_key, stored_in, mime, bytes, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET storage_key = excluded.storage_key, stored_in = excluded.stored_in, mime = excluded.mime, bytes = excluded.bytes, updated_at = excluded.updated_at`)
    .run(actor.id, key, where, mime, buf.length);
  if (old) { try { await ST.remove(old.storage_key, old.stored_in); } catch (e) { /* queda huérfana, no pasa nada */ } }
  return { ok: true, avatar_url: avatarUrlOf(actor.id, avatarRow(actor.id).updated_at) };
}
async function removeAvatar(actor) {
  const old = avatarRow(actor.id); if (!old) return { ok: true };
  db.prepare('DELETE FROM user_avatars WHERE user_id = ?').run(actor.id);
  try { await ST.remove(old.storage_key, old.stored_in); } catch (e) { /* */ }
  return { ok: true };
}

// ─────── Forma de una publicación para el cliente ───────
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();
// Persona tal como se muestra: nombre, foto, rango BHIP (con su insignia) y cargo.
function person(id, name, role, rank, avatarAt) {
  if (!id) return null;
  const idx = bhipIndex(rank);
  return {
    id, name, initials: initials(name), role_label: ROLE_LABELS[role] || '',
    rank: idx >= 0 ? rank : 'Profesional', rank_idx: Math.max(idx, 0),
    avatar_url: avatarUrlOf(id, avatarAt),
  };
}
const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };

function shapePost(p, actor, reactedSet) {
  const mine = p.author_id === actor.id;
  const supreme = isSupreme(actor);
  const privileged = mine || supreme;
  const media = db.prepare('SELECT id, width, height FROM wall_media WHERE post_id = ? ORDER BY position, id').all(p.id)
    .map((m) => ({ id: m.id, url: mediaUrl(m.id, privileged && p.status !== 'visible'), w: m.width, h: m.height }));
  const author = person(p.author_id, p.author_name, p.author_role, p.author_rank, p.author_avatar_at);
  const subject = person(p.subject_id, p.subject_name, p.subject_role, p.subject_rank, p.subject_avatar_at);
  const authorIsSupreme = p.author_role === 'lider_supremo';
  return {
    id: p.id, wall: p.wall, system_id: p.system_id, system_name: p.system_name || null,
    kind: p.kind, auto_type: p.auto_type, data: parse(p.data),
    author, subject, body: p.body, link_url: p.link_url || null, media,
    created_at: p.created_at, status: p.status,
    hidden: p.status === 'visible' ? null : {
      reason: REASONS[p.hidden_reason] || p.hidden_reason || '', note: supreme ? (p.hidden_note || '') : '',
      by_name: supreme ? (userRow(p.hidden_by) || {}).full_name || '' : '', at: p.hidden_at, final: p.status === 'banned',
    },
    reaction_count: p.reaction_count, comment_count: p.comment_count, reacted: reactedSet ? reactedSet.has(p.id) : false,
    mine,
    can: {
      delete: (mine && p.kind === 'manual') || supreme,
      hide: p.status === 'visible' && !mine && canModerateRole(actor) && (!authorIsSupreme || supreme),
      review: supreme && (p.status === 'hidden' || p.status === 'banned'),
      report: p.status === 'visible' && !mine,
      react: p.status === 'visible',
      comment: p.status === 'visible',
    },
  };
}
const POST_SELECT = `
  SELECT p.*, a.full_name AS author_name, a.role AS author_role, a.bhip_rank AS author_rank, aa.updated_at AS author_avatar_at,
         su.full_name AS subject_name, su.role AS subject_role, su.bhip_rank AS subject_rank, sa.updated_at AS subject_avatar_at,
         s.nombre AS system_name
  FROM wall_posts p
  LEFT JOIN users a ON a.id = p.author_id
  LEFT JOIN user_avatars aa ON aa.user_id = p.author_id
  LEFT JOIN users su ON su.id = p.subject_id
  LEFT JOIN user_avatars sa ON sa.user_id = p.subject_id
  LEFT JOIN systems s ON s.id = COALESCE(p.system_id, a.system_id, su.system_id)`;

function reactedSetOf(actor, ids) {
  if (!ids.length) return new Set();
  return new Set(db.prepare(`SELECT post_id FROM wall_reactions WHERE user_id = ? AND post_id IN (${ids.map(() => '?').join(',')})`).all(actor.id, ...ids).map((r) => r.post_id));
}

// ─────── Lectura ───────
function feed(actor, { wall = 'latam', system_id, before, limit } = {}) {
  if (!['latam', 'system'].includes(wall)) wall = 'latam';
  const lim = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 30);
  const beforeId = parseInt(before, 10) || null;
  let sysId = null;
  if (wall === 'system') {
    sysId = resolveSystem(actor, system_id);
    if (!sysId) return { wall, system_id: null, posts: [], has_more: false, error: isSupreme(actor) ? 'Elige un sistema' : 'No tienes un sistema asignado' };
  }
  const supreme = isSupreme(actor) ? 1 : 0;
  const rows = db.prepare(`${POST_SELECT}
    WHERE p.wall = ? ${wall === 'system' ? 'AND p.system_id = ?' : ''}
      AND (p.status = 'visible' OR (p.status IN ('hidden', 'banned') AND (p.author_id = ? OR ? = 1)))
      ${beforeId ? 'AND p.id < ?' : ''}
    ORDER BY p.id DESC LIMIT ?`).all(...[wall, ...(wall === 'system' ? [sysId] : []), actor.id, supreme, ...(beforeId ? [beforeId] : []), lim + 1]);
  const page = rows.slice(0, lim);
  const featuredRows = beforeId ? [] : featuredOf(wall, sysId);
  const reacted = reactedSetOf(actor, [...page, ...featuredRows].map((p) => p.id));
  return {
    wall, system_id: sysId, system_name: systemName(sysId),
    featured: featuredRows.map((p) => ({ ...shapePost(p, actor, reacted), today_reactions: p.today_reactions })),
    posts: page.map((p) => shapePost(p, actor, reacted)), has_more: rows.length > lim,
  };
}
// Las de más reacciones recibidas HOY (día del país del sistema; Latinoamérica: hora de Colombia).
function featuredOf(wall, sysId) {
  let tz = -5;
  try { tz = require('./brand').brandOfSystem(sysId).tz; } catch (e) { /* */ }
  const today = localDate(new Date(), tz);
  const top = db.prepare(`
    SELECT r.post_id, COUNT(*) AS n FROM wall_reactions r JOIN wall_posts p ON p.id = r.post_id
    WHERE p.wall = ? ${wall === 'system' ? 'AND p.system_id = ?' : ''} AND p.status = 'visible'
      AND r.created_at >= datetime('now', '-2 days') AND date(r.created_at, ?) = ?
    GROUP BY r.post_id HAVING n >= ? ORDER BY n DESC, p.reaction_count DESC, p.id DESC LIMIT ?`)
    .all(...[wall, ...(wall === 'system' ? [sysId] : []), `${tz} hours`, today, FEATURED_MIN, FEATURED_MAX]);
  return top.map((t) => ({ ...db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(t.post_id), today_reactions: t.n }));
}
function getPost(actor, id) {
  const p = db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(id);
  if (!canSeePost(actor, p)) return null;
  return shapePost(p, actor, reactedSetOf(actor, [p.id]));
}

function meta(actor) {
  const supreme = isSupreme(actor);
  return {
    me: { ...person(actor.id, actor.full_name, actor.role, actor.bhip_rank, (avatarRow(actor.id) || {}).updated_at), can_moderate: canModerateRole(actor), is_supreme: supreme },
    ranks: BHIP_RANKS,
    own_system: actor.system_id ? { id: actor.system_id, name: systemName(actor.system_id) } : null,
    systems: supreme ? db.prepare('SELECT id, nombre AS name FROM systems WHERE active = 1 ORDER BY nombre').all() : [],
    reasons: Object.entries(REASONS).map(([key, label]) => ({ key, label })),
    limits: { body: LIMITS.body, comment: LIMITS.comment, images: LIMITS.images, link: LIMITS.link, note: LIMITS.note },
    pending_review: supreme ? pendingCount() : 0,
    storage: ST.backend(),
  };
}

// ─────── Fotos ───────
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
async function addMedia(actor, buf, { width, height } = {}) {
  if (!actor.active) return { error: 'Tu cuenta está inactiva.', status: 403 };
  if (!Buffer.isBuffer(buf) || !buf.length) return { error: 'No llegó ninguna imagen.' };
  if (buf.length > LIMITS.imageBytes) return { error: 'La imagen es demasiado grande (máx. 2,5 MB).', status: 413 };
  const mime = sniff(buf);
  if (!mime) return { error: 'Formato no compatible: usa JPG, PNG o WebP.', status: 415 };
  if (!isSupreme(actor)) {
    const pending = db.prepare('SELECT COUNT(*) c FROM wall_media WHERE owner_id = ? AND post_id IS NULL').get(actor.id).c;
    if (pending >= LIMITS.pendingUploads) return { error: 'Tienes demasiadas fotos sin publicar. Publica o espera un momento.', status: 429 };
    const today = db.prepare("SELECT COUNT(*) c FROM wall_media WHERE owner_id = ? AND created_at >= datetime('now', '-1 day')").get(actor.id).c;
    if (today >= LIMITS.uploadsPerDay) return { error: 'Llegaste al máximo de fotos por día.', status: 429 };
  }
  const dim = (v) => { const n = parseInt(v, 10); return n > 0 && n < 20000 ? n : null; };
  const key = ST.newKey(mime);
  const where = await ST.put(key, buf, mime);
  const id = db.prepare('INSERT INTO wall_media (owner_id, storage_key, stored_in, mime, bytes, width, height) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(actor.id, key, where, mime, buf.length, dim(width), dim(height)).lastInsertRowid;
  return { ok: true, id };
}
async function dropMedia(rows) {
  for (const m of rows) {
    try { await ST.remove(m.storage_key, m.stored_in); } catch (e) { console.error('[muro] no se pudo borrar foto', m.id, e.message); continue; }
    db.prepare('DELETE FROM wall_media WHERE id = ?').run(m.id);
  }
}

// ─────── Publicar ───────
function cleanLink(v) {
  const s = String(v || '').trim();
  if (!s) return { value: null };
  if (s.length > LIMITS.link) return { error: 'El enlace es demasiado largo.' };
  let u; try { u = new URL(s); } catch (e) { return { error: 'El enlace no es válido (debe empezar con https://).' }; }
  if (!['https:', 'http:'].includes(u.protocol)) return { error: 'El enlace debe empezar con https://' };
  return { value: u.href };
}
function createPost(actor, input = {}) {
  if (!actor.active) return { error: 'Tu cuenta está inactiva.', status: 403 };
  const wall = input.wall === 'system' ? 'system' : 'latam';
  let sysId = null;
  if (wall === 'system') {
    sysId = resolveSystem(actor, input.system_id);
    if (!sysId) return { error: isSupreme(actor) ? 'Elige el sistema donde publicar.' : 'No tienes un sistema asignado.' };
  }
  const body = String(input.body || '').replace(/\r\n/g, '\n').trim();
  if (body.length > LIMITS.body) return { error: `El texto es muy largo (máx. ${LIMITS.body} caracteres).` };
  const link = cleanLink(input.link_url); if (link.error) return { error: link.error };
  const ids = [...new Set((Array.isArray(input.media_ids) ? input.media_ids : []).map((x) => parseInt(x, 10)).filter((x) => x > 0))];
  if (ids.length > LIMITS.images) return { error: `Máximo ${LIMITS.images} fotos por publicación.` };
  const media = ids.length ? db.prepare(`SELECT id FROM wall_media WHERE owner_id = ? AND post_id IS NULL AND id IN (${ids.map(() => '?').join(',')})`).all(actor.id, ...ids) : [];
  if (media.length !== ids.length) return { error: 'Alguna foto ya no está disponible; vuelve a agregarla.' };
  if (!body && !ids.length && !link.value) return { error: 'Escribe algo, agrega una foto o un enlace.' };
  if (!isSupreme(actor)) {
    const n = db.prepare("SELECT COUNT(*) c FROM wall_posts WHERE author_id = ? AND kind = 'manual' AND created_at >= datetime('now', '-1 day')").get(actor.id).c;
    if (n >= LIMITS.postsPerDay) return { error: 'Llegaste al máximo de publicaciones por día. Inténtalo mañana.', status: 429 };
  }
  const id = db.transaction(() => {
    const pid = db.prepare('INSERT INTO wall_posts (wall, system_id, author_id, kind, body, link_url) VALUES (?, ?, ?, ?, ?, ?)')
      .run(wall, sysId, actor.id, 'manual', body, link.value).lastInsertRowid;
    ids.forEach((mid, i) => db.prepare('UPDATE wall_media SET post_id = ?, position = ? WHERE id = ?').run(pid, i, mid));
    return pid;
  })();
  return { ok: true, post: getPost(actor, id) };
}

async function deletePost(actor, id) {
  const p = db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(id);
  if (!canSeePost(actor, p)) return { error: 'Publicación no encontrada.', status: 404 };
  const allowed = (p.author_id === actor.id && p.kind === 'manual') || isSupreme(actor);
  if (!allowed) return { error: 'Solo quien la publicó puede eliminarla.', status: 403 };
  db.prepare("UPDATE wall_posts SET status = 'deleted' WHERE id = ?").run(p.id);
  markReviewNotifsRead('post', p.id);
  await dropMedia(db.prepare('SELECT * FROM wall_media WHERE post_id = ?').all(p.id));
  return { ok: true };
}

// ─────── Reaccionar ───────
function toggleReaction(actor, id) {
  const p = db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(id);
  if (!canSeePost(actor, p) || p.status !== 'visible') return { error: 'Publicación no encontrada.', status: 404 };
  const had = db.prepare('SELECT 1 FROM wall_reactions WHERE post_id = ? AND user_id = ?').get(p.id, actor.id);
  if (had) db.prepare('DELETE FROM wall_reactions WHERE post_id = ? AND user_id = ?').run(p.id, actor.id);
  else db.prepare('INSERT OR IGNORE INTO wall_reactions (post_id, user_id) VALUES (?, ?)').run(p.id, actor.id);
  const c = db.prepare('SELECT COUNT(*) c FROM wall_reactions WHERE post_id = ?').get(p.id).c;
  db.prepare('UPDATE wall_posts SET reaction_count = ? WHERE id = ?').run(c, p.id);
  return { ok: true, reacted: !had, reaction_count: c };
}

// ─────── Comentarios ───────
const recountComments = (postId) => db.prepare("UPDATE wall_posts SET comment_count = (SELECT COUNT(*) FROM wall_comments WHERE post_id = ? AND status = 'visible') WHERE id = ?").run(postId, postId);
function shapeComment(c, actor) {
  const mine = c.author_id === actor.id; const supreme = isSupreme(actor);
  return {
    id: c.id, post_id: c.post_id, body: c.body, created_at: c.created_at, status: c.status, mine,
    author: person(c.author_id, c.author_name, c.author_role, c.author_rank, c.author_avatar_at),
    hidden: c.status === 'visible' ? null : { reason: REASONS[c.hidden_reason] || '', note: supreme ? (c.hidden_note || '') : '', final: c.status === 'banned' },
    can: {
      delete: mine || supreme,
      hide: c.status === 'visible' && !mine && canModerateRole(actor) && (c.author_role !== 'lider_supremo' || supreme),
      review: supreme && (c.status === 'hidden' || c.status === 'banned'),
      report: c.status === 'visible' && !mine,
    },
  };
}
const COMMENT_SELECT = `SELECT c.*, u.full_name AS author_name, u.role AS author_role, u.bhip_rank AS author_rank, ua.updated_at AS author_avatar_at
  FROM wall_comments c JOIN users u ON u.id = c.author_id LEFT JOIN user_avatars ua ON ua.user_id = c.author_id`;
function listComments(actor, postId) {
  const p = db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(postId);
  if (!canSeePost(actor, p)) return { error: 'Publicación no encontrada.', status: 404 };
  const rows = db.prepare(`${COMMENT_SELECT} WHERE c.post_id = ? AND (c.status = 'visible' OR (c.status IN ('hidden', 'banned') AND (c.author_id = ? OR ? = 1))) ORDER BY c.id LIMIT 300`)
    .all(p.id, actor.id, isSupreme(actor) ? 1 : 0);
  return { ok: true, comments: rows.map((c) => shapeComment(c, actor)) };
}
function addComment(actor, postId, bodyRaw) {
  if (!actor.active) return { error: 'Tu cuenta está inactiva.', status: 403 };
  const p = db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(postId);
  if (!canSeePost(actor, p) || p.status !== 'visible') return { error: 'Publicación no encontrada.', status: 404 };
  const body = String(bodyRaw || '').replace(/\r\n/g, '\n').trim();
  if (!body) return { error: 'Escribe tu comentario.' };
  if (body.length > LIMITS.comment) return { error: `El comentario es muy largo (máx. ${LIMITS.comment} caracteres).` };
  if (!isSupreme(actor)) {
    const n = db.prepare("SELECT COUNT(*) c FROM wall_comments WHERE author_id = ? AND created_at >= datetime('now', '-1 day')").get(actor.id).c;
    if (n >= LIMITS.commentsPerDay) return { error: 'Llegaste al máximo de comentarios por día.', status: 429 };
  }
  const id = db.prepare('INSERT INTO wall_comments (post_id, author_id, body) VALUES (?, ?, ?)').run(p.id, actor.id, body).lastInsertRowid;
  recountComments(p.id);
  // Aviso en la campana a quien publicó (o a la persona de la publicación automática), sin repetir mientras no lo lea.
  const target = p.kind === 'manual' ? p.author_id : p.subject_id;
  if (target && target !== actor.id) {
    const unread = db.prepare("SELECT 1 FROM notifications WHERE user_id = ? AND type = 'wall_comment' AND read_at IS NULL AND json_extract(data, '$.post_id') = ?").get(target, p.id);
    if (!unread) {
      try {
        N.create(target, { type: 'wall_comment', title: `${actor.full_name} comentó ${p.kind === 'manual' ? 'tu publicación' : 'tu logro'} en el muro`, body: body.slice(0, 160), data: { post_id: p.id } });
      } catch (e) { /* secundario */ }
    }
  }
  const c = db.prepare(`${COMMENT_SELECT} WHERE c.id = ?`).get(id);
  return { ok: true, comment: shapeComment(c, actor), comment_count: db.prepare('SELECT comment_count FROM wall_posts WHERE id = ?').get(p.id).comment_count };
}
function deleteComment(actor, id) {
  const c = db.prepare('SELECT * FROM wall_comments WHERE id = ?').get(id);
  const p = c ? db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(c.post_id) : null;
  if (!c || c.status === 'deleted' || !canSeePost(actor, p)) return { error: 'Comentario no encontrado.', status: 404 };
  if (c.author_id !== actor.id && !isSupreme(actor)) return { error: 'Solo quien lo escribió puede eliminarlo.', status: 403 };
  db.prepare("UPDATE wall_comments SET status = 'deleted' WHERE id = ?").run(c.id);
  markReviewNotifsRead('comment', c.id);
  recountComments(c.post_id);
  return { ok: true };
}

// ─────── Moderación ───────
function loadTarget(type, id) {
  if (type === 'post') {
    const t = db.prepare('SELECT p.*, a.role AS author_role FROM wall_posts p LEFT JOIN users a ON a.id = p.author_id WHERE p.id = ?').get(id);
    return t ? { t, post: t, table: 'wall_posts' } : null;
  }
  const t = db.prepare('SELECT c.*, a.role AS author_role FROM wall_comments c JOIN users a ON a.id = c.author_id WHERE c.id = ?').get(id);
  if (!t) return null;
  return { t, post: db.prepare('SELECT * FROM wall_posts WHERE id = ?').get(t.post_id), table: 'wall_comments' };
}
const snippet = (s, n = 90) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };
const describe = (type, t) => (type === 'post' ? (snippet(t.body) || (t.link_url ? 'una publicación con enlace' : 'una publicación con fotos')) : snippet(t.body));
function pushTo(ids, payload, kind) {
  let P; try { P = require('./push'); } catch (e) { return; }
  const today = localDate();
  ids.forEach((id) => { Promise.resolve(P.sendToUser(id, payload, kind, today, { force: true })).catch(() => {}); });
}
function markReviewNotifsRead(type, id) {
  try {
    db.prepare("UPDATE notifications SET read_at = datetime('now') WHERE type = 'wall_review' AND read_at IS NULL AND json_extract(data, '$.target_type') = ? AND json_extract(data, '$.target_id') = ?").run(type, id);
  } catch (e) { /* secundario */ }
}

function hide(actor, type, id, { reason, note } = {}) {
  if (!['post', 'comment'].includes(type)) return { error: 'Tipo inválido.' };
  const L = loadTarget(type, id);
  if (!L || !canSeePost(actor, L.post) || L.t.status === 'deleted') return { error: 'No encontrado.', status: 404 };
  if (!canModerateRole(actor)) return { error: 'Solo líderes de módulo hacia arriba pueden silenciar.', status: 403 };
  if (L.t.status !== 'visible') return { error: 'Ya está silenciado.', status: 409 };
  if (L.t.author_id === actor.id) return { error: 'No puedes silenciar lo tuyo; puedes eliminarlo.', status: 400 };
  if (L.t.author_role === 'lider_supremo' && !isSupreme(actor)) return { error: 'No puedes silenciar una publicación del Líder Supremo.', status: 403 };
  if (!REASONS[reason]) return { error: 'Elige el motivo.' };
  const n = String(note || '').trim().slice(0, LIMITS.note);
  const supreme = isSupreme(actor);
  const status = supreme ? 'banned' : 'hidden';
  db.prepare(`UPDATE ${L.table} SET status = ?, hidden_by = ?, hidden_reason = ?, hidden_note = ?, hidden_at = datetime('now'),
    reviewed_by = ?, reviewed_at = ${supreme ? "datetime('now')" : 'NULL'} WHERE id = ? AND status = 'visible'`)
    .run(status, actor.id, reason, n || null, supreme ? actor.id : null, L.t.id);
  if (type === 'comment') recountComments(L.post.id);
  const what = type === 'post' ? 'publicación' : 'comentario';
  const wallName = L.post.wall === 'latam' ? 'Latinoamérica' : (systemName(L.post.system_id) || 'su sistema');
  const authorId = L.t.author_id;
  try {
    if (supreme) {
      if (authorId) N.create(authorId, { type: 'wall_moderation', title: `Tu ${what} del muro fue retirado${type === 'post' ? 'a' : ''}`, body: `Motivo: ${REASONS[reason]}. Recuerda: el muro es para información de valor y crecimiento.`, data: { post_id: L.post.id, target_type: type, target_id: L.t.id } });
    } else {
      supremeIds().forEach((sid) => N.create(sid, {
        type: 'wall_review', title: `Revisión del muro: ${what} silenciad${type === 'post' ? 'a' : 'o'}`,
        body: `${actor.full_name} (${ROLE_LABELS[actor.role] || ''}) ${type === 'post' ? 'la' : 'lo'} silenció en el muro de ${wallName}. Motivo: ${REASONS[reason]}${n ? ` — ${n}` : ''}. «${describe(type, L.t)}»`,
        data: { post_id: L.post.id, target_type: type, target_id: L.t.id },
      }));
      if (authorId) N.create(authorId, { type: 'wall_moderation', title: `Tu ${what} del muro está en revisión`, body: `Un líder ${type === 'post' ? 'la' : 'lo'} silenció (motivo: ${REASONS[reason]}). El Líder Supremo decidirá si vuelve a verse.`, data: { post_id: L.post.id, target_type: type, target_id: L.t.id } });
    }
  } catch (e) { console.error('[muro] aviso', e.message); }
  if (!supreme) pushTo(supremeIds(), { title: 'Revisión del muro', body: `${actor.full_name} silenció ${type === 'post' ? 'una publicación' : 'un comentario'}: ${REASONS[reason]}`, url: `/dashboard/#muro/${L.post.id}`, tag: `wall-review-${type}-${L.t.id}` }, 'wall_review');
  return { ok: true, status };
}

function review(actor, type, id, decision) {
  if (!isSupreme(actor)) return { error: 'Solo el Líder Supremo decide.', status: 403 };
  if (!['post', 'comment'].includes(type) || !['ban', 'allow'].includes(decision)) return { error: 'Decisión inválida.' };
  const L = loadTarget(type, id);
  if (!L || L.t.status === 'deleted' || L.post.status === 'deleted') return { error: 'No encontrado.', status: 404 };
  if (!['hidden', 'banned'].includes(L.t.status)) return { error: 'No está en revisión.', status: 409 };
  const prev = L.t.status;
  const status = decision === 'ban' ? 'banned' : 'visible';
  db.prepare(`UPDATE ${L.table} SET status = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`).run(status, actor.id, L.t.id);
  if (type === 'comment') recountComments(L.post.id);
  markReviewNotifsRead(type, L.t.id);
  const what = type === 'post' ? 'publicación' : 'comentario'; const a = type === 'post' ? 'a' : 'o';
  try {
    const data = { post_id: L.post.id, target_type: type, target_id: L.t.id };
    if (L.t.author_id && !(decision === 'ban' && prev === 'banned')) {
      N.create(L.t.author_id, decision === 'ban'
        ? { type: 'wall_moderation', title: `Tu ${what} del muro fue retirad${a}`, body: `El Líder Supremo confirmó que no cumple el enfoque del muro (${REASONS[L.t.hidden_reason] || 'motivo no indicado'}).`, data }
        : { type: 'wall_moderation', title: `Tu ${what} del muro volvió a verse`, body: 'El Líder Supremo la revisó y la permitió.', data });
    }
    if (L.t.hidden_by && L.t.hidden_by !== actor.id) {
      N.create(L.t.hidden_by, { type: 'wall_moderation', title: decision === 'ban' ? `El Líder Supremo retiró ${type === 'post' ? 'la publicación' : 'el comentario'} que silenciaste` : `El Líder Supremo permitió ${type === 'post' ? 'la publicación' : 'el comentario'} que silenciaste`, body: `«${describe(type, L.t)}»`, data });
    }
  } catch (e) { console.error('[muro] aviso', e.message); }
  return { ok: true, status };
}

const pendingCount = () => db.prepare("SELECT (SELECT COUNT(*) FROM wall_posts WHERE status = 'hidden') + (SELECT COUNT(*) FROM wall_comments c JOIN wall_posts p ON p.id = c.post_id WHERE c.status = 'hidden' AND p.status <> 'deleted') AS n").get().n;
function reviewQueue(actor) {
  if (!isSupreme(actor)) return { error: 'Solo el Líder Supremo.', status: 403 };
  const reportsOf = (type, id) => db.prepare('SELECT COUNT(*) c FROM wall_reports WHERE target_type = ? AND target_id = ?').get(type, id).c;
  const posts = db.prepare(`${POST_SELECT} WHERE p.status = 'hidden' ORDER BY p.hidden_at`).all()
    .map((p) => ({ type: 'post', ...shapePost(p, actor, null), reports: reportsOf('post', p.id) }));
  const comments = db.prepare(`${COMMENT_SELECT} JOIN wall_posts p ON p.id = c.post_id WHERE c.status = 'hidden' AND p.status <> 'deleted' ORDER BY c.hidden_at`).all()
    .map((c) => {
      const p = db.prepare('SELECT body, wall, system_id FROM wall_posts WHERE id = ?').get(c.post_id);
      return { type: 'comment', ...shapeComment(c, actor), post_snippet: snippet(p.body, 80), wall: p.wall, system_name: systemName(p.system_id), hidden_by_name: (userRow(c.hidden_by) || {}).full_name || '', hidden_at: c.hidden_at, reports: reportsOf('comment', c.id) };
    });
  return { ok: true, items: [...posts, ...comments].sort((x, y) => String((x.hidden && x.hidden.at) || x.hidden_at).localeCompare(String((y.hidden && y.hidden.at) || y.hidden_at))) };
}

// ─────── Reportar ───────
function leadersOf(author) {
  if (!author) return [];
  const ids = new Set();
  const byRole = (role, col, val) => db.prepare(`SELECT id FROM users WHERE active = 1 AND ${col} = ? AND (role = ? OR id IN (SELECT user_id FROM user_roles WHERE role = ?))`).all(val, role, role).forEach((r) => ids.add(r.id));
  if (author.module_id) byRole('module_leader', 'module_id', author.module_id);
  if (author.system_id) byRole('system_leader', 'system_id', author.system_id);
  return [...ids];
}
function report(actor, type, id, reason) {
  if (!['post', 'comment'].includes(type)) return { error: 'Tipo inválido.' };
  const L = loadTarget(type, id);
  if (!L || !canSeePost(actor, L.post) || L.t.status !== 'visible') return { error: 'No encontrado.', status: 404 };
  if (L.t.author_id === actor.id) return { error: 'No puedes reportar lo tuyo.' };
  if (!REASONS[reason]) return { error: 'Elige el motivo.' };
  const ins = db.prepare('INSERT OR IGNORE INTO wall_reports (target_type, target_id, reporter_id, reason) VALUES (?, ?, ?, ?)').run(type, L.t.id, actor.id, reason);
  if (!ins.changes) return { ok: true, already: true };
  const count = db.prepare('SELECT COUNT(*) c FROM wall_reports WHERE target_type = ? AND target_id = ?').get(type, L.t.id).c;
  if (count === 1 || count === 3) {
    const author = userRow(L.t.author_id);
    let to = (author && author.role !== 'lider_supremo') ? leadersOf(author) : [];
    if (!to.length) to = supremeIds();
    to = to.filter((x) => x !== actor.id && x !== L.t.author_id);
    const what = type === 'post' ? 'una publicación' : 'un comentario';
    try {
      to.forEach((uid) => N.create(uid, {
        type: 'wall_report', title: count === 1 ? `Reportaron ${what} del muro` : `${count} personas reportaron ${what} del muro`,
        body: `${author ? `De ${author.full_name}. ` : ''}Motivo: ${REASONS[reason]}. «${describe(type, L.t)}» Si no cumple el enfoque del muro, puedes silenciarl${type === 'post' ? 'a' : 'o'}.`,
        data: { post_id: L.post.id, target_type: type, target_id: L.t.id },
      }));
    } catch (e) { /* secundario */ }
  }
  return { ok: true };
}

// ─────── Publicaciones automáticas ───────
// Nunca rompen el flujo que las dispara: cualquier error se registra y se sigue.
function autoPost({ type, key, subjectId, body, data, latam = false }) {
  try {
    const s = userRow(subjectId); if (!s) return null;
    const out = [];
    const ins = (wall, sysId, k) => {
      const r = db.prepare('INSERT OR IGNORE INTO wall_posts (wall, system_id, kind, auto_type, auto_key, subject_id, body, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(wall, sysId, 'auto', type, k, s.id, body, data ? JSON.stringify(data) : null);
      if (r.changes) out.push(r.lastInsertRowid);
    };
    if (s.system_id) ins('system', s.system_id, key);
    if (latam || !s.system_id) ins('latam', null, `${key}:latam`);
    return out;
  } catch (e) { console.error('[muro] publicación automática', type, e.message); return null; }
}
function onNewProfessional(newUserId, inviterId) {
  const u = userRow(newUserId); if (!u) return null;
  const inv = userRow(inviterId);
  return autoPost({
    type: 'new_pro', key: `new_pro:${u.id}`, subjectId: u.id,
    body: `Damos la bienvenida al equipo a ${u.full_name}: firmó como nuevo profesional${inv ? ` gracias a la invitación de ${inv.full_name}` : ''}.`,
    data: { inviter_name: inv ? inv.full_name : null, inviter_id: inv ? inv.id : null },
  });
}
function onAchievement(userId, key) {
  if (!AUTO_ACHIEVEMENTS.includes(key)) return null;
  let a = null; try { a = require('./gamification').ACHIEVEMENTS.find((x) => x.key === key); } catch (e) { /* */ }
  if (!a) return null;
  const u = userRow(userId); if (!u || u.role === 'lider_supremo') return null;
  return autoPost({ type: 'achievement', key: `ach:${u.id}:${key}`, subjectId: u.id, body: `${u.full_name} desbloqueó el logro «${a.label}»: ${a.desc}.`, data: { key, label: a.label, desc: a.desc, icon: a.icon } });
}
// Cargo de liderazgo: solo si es un ascenso (el nuevo es mayor que el más alto que tenía; bajar nunca se anuncia).
function onRoleGranted(userId, role, prevRank) {
  if (!AUTO_ROLES.includes(role)) return null;
  if (prevRank != null && (RANK[role] ?? 0) <= prevRank) return null;
  const u = userRow(userId); if (!u) return null;
  return autoPost({ type: 'role', key: `role:${u.id}:${role}`, subjectId: u.id, body: `${u.full_name} ahora es ${ROLE_LABELS[role]}. ¡Felicidades por este nuevo paso de liderazgo!`, data: { role, label: ROLE_LABELS[role] }, latam: role === 'system_leader' });
}
// Rango BHIP: se anuncia cuando sube (Profesional → Bronce → … → Diamante Negro). Cada rango, una sola vez por persona.
function onBhipRank(userId, newRank, oldRank) {
  const ni = bhipIndex(newRank); const oi = bhipIndex(oldRank);
  if (ni <= 0 || ni <= oi) return null;
  const u = userRow(userId); if (!u) return null;
  return autoPost({
    type: 'rank', key: `rank:${u.id}:${newRank}`, subjectId: u.id,
    body: `${u.full_name} alcanzó el rango ${newRank}. ¡Felicidades por este gran avance!`,
    data: { rank: newRank, rank_idx: ni, from: oi >= 0 ? oldRank : null }, latam: ni >= LATAM_RANK_FROM,
  });
}

// ─────── Limpieza (cada hora) ───────
async function cleanup() {
  const orphans = db.prepare("SELECT * FROM wall_media WHERE post_id IS NULL AND created_at < datetime('now', '-1 day') LIMIT 200").all();
  const ofDeleted = db.prepare("SELECT m.* FROM wall_media m JOIN wall_posts p ON p.id = m.post_id WHERE p.status = 'deleted' LIMIT 200").all();
  await dropMedia([...orphans, ...ofDeleted]);
  return { removed: orphans.length + ofDeleted.length };
}
let timer = null;
function startScheduler() {
  if (timer) return;
  const run = () => cleanup().catch((e) => console.error('[muro] limpieza', e.message));
  setTimeout(run, 2 * 60 * 1000).unref();
  timer = setInterval(run, 60 * 60 * 1000); timer.unref();
}

module.exports = {
  LIMITS, REASONS, AUTO_ACHIEVEMENTS, AUTO_ROLES, FEATURED_MIN,
  meta, feed, getPost, createPost, deletePost, toggleReaction,
  listComments, addComment, deleteComment,
  hide, review, reviewQueue, pendingCount, report,
  addMedia, openMedia, mediaUrl, checkMediaSig,
  onNewProfessional, onAchievement, onRoleGranted, onBhipRank,
  setAvatar, removeAvatar, openAvatar, avatarUrlOf,
  cleanup, startScheduler, rankOf, isSupreme,
};

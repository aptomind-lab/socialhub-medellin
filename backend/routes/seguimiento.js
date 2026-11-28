// Seguimiento: toques (correos programados) para empujar a los books por el embudo.
// Solo lider_supremo / system_leader / module_leader. Cada uno ve y administra
// únicamente los toques creados dentro de su alcance (misma regla scopeUsersClause
// que el resto del dashboard), y un toque solo llega a los books de su alcance.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { requireAuth, requireRole, scopeUsersClause } = require('../middleware/auth');
const { sendViaResend } = require('../utils/email');
const { localDate } = require('../utils/tz');
const S = require('../utils/seguimiento');

const router = express.Router();
const leaders = [requireAuth, requireRole(...S.LEADER_ROLES)];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// ───────────── PÚBLICO: baja de recordatorios ─────────────
// GET solo muestra una confirmación; la baja se hace por POST para que los
// escáneres de enlaces de los correos no den de baja a nadie sin querer.
function bajaPage(res, title, msg, form) {
  res.type('html').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>SHM</title>
<style>body{margin:0;background:#0B1B2B;color:#F5EFE2;font-family:-apple-system,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}
.c{border:1px solid #C9A24A;border-radius:14px;padding:36px;max-width:420px}h1{font-size:22px;margin:0 0 12px}p{color:#8FA3B8;line-height:1.6}
button{margin-top:8px;padding:12px 22px;border:0;border-radius:8px;background:#C9A24A;color:#0B1B2B;font-weight:600;font-size:14px;cursor:pointer}</style>
</head><body><div class="c"><h1>${title}</h1><p>${msg}</p>${form || ''}</div></body></html>`);
}
router.get('/baja/:token', (req, res) => {
  const g = db.prepare('SELECT 1 FROM guests WHERE qr_token = ?').get(req.params.token);
  if (!g) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  bajaPage(res, 'Dejar de recibir recordatorios',
    'Confirma que no quieres recibir más recordatorios de SHM por correo.',
    `<form method="POST"><button type="submit">Sí, darme de baja</button></form>`);
});
router.post('/baja/:token', express.urlencoded({ extended: false }), (req, res) => {
  const g = db.prepare('SELECT email FROM guests WHERE qr_token = ?').get(req.params.token);
  if (!g) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  db.prepare('INSERT OR IGNORE INTO seguimiento_bajas (email) VALUES (?)').run(String(g.email).toLowerCase());
  bajaPage(res, 'Listo', 'No recibirás más recordatorios de SHM por correo.');
});

// ───────────── Helpers ─────────────
function visibleToque(id, actor) {
  const scope = scopeUsersClause(actor, 'cu');
  return db.prepare(`
    SELECT t.*, cu.full_name AS creator_name
    FROM seguimiento_toques t
    JOIN users cu ON cu.id = t.created_by
    WHERE t.id = ? ${scope.sql}
  `).get(id, ...scope.params);
}
function shape(t) {
  return {
    id: t.id, name: t.name,
    audience: t.audience, audience_label: S.AUDIENCES[t.audience].short,
    recurring: !!t.recurring,
    weekdays: t.weekdays ? t.weekdays.split(',').map(Number) : [],
    send_time: t.send_time, days_before: t.days_before,
    bom_date: t.bom_date, bom_label: t.bom_date ? S.formatBomDate(t.bom_date) : null,
    send_at_local: S.utcToColombiaLocal(t.send_at), // única: hora fija · repetitivo: próximo envío
    subject: t.subject, body: t.body, status: t.status,
    creator_name: t.creator_name, created_by: t.created_by,
    last_run_local: S.utcToColombiaLocal(t.last_run_at),
    runs_count: t.runs_count, sent_count: t.sent_count, failed_count: t.failed_count,
  };
}
// Valida y normaliza el payload de crear/editar. Devuelve { error } o { value }.
// Al editar, la audiencia y el tipo (una vez / repetitivo) no cambian.
function validate(input, current) {
  const audience = current ? current.audience : String(input.audience || '');
  const aud = S.AUDIENCES[audience];
  if (!aud) return { error: 'Elige a quién va dirigido el toque' };
  const recurring = current ? !!current.recurring : input.mode === 'recurring';

  const v = {
    name: String(input.name ?? current?.name ?? '').trim(),
    subject: String(input.subject ?? current?.subject ?? '').trim(),
    body: String(input.body ?? current?.body ?? '').trim(),
  };
  if (!v.name || v.name.length > 120) return { error: 'Ponle un nombre al toque (máx. 120 caracteres)' };
  if (!v.subject || v.subject.length > 200) return { error: 'El asunto es obligatorio (máx. 200 caracteres)' };
  if (!v.body || v.body.length > 5000) return { error: 'El texto del correo es obligatorio (máx. 5000 caracteres)' };
  const bad = [...S.unknownVars(v.subject, aud.vars), ...S.unknownVars(v.body, aud.vars)];
  if (bad.length) {
    return { error: `Variable(s) no disponible(s) en este tipo de toque: ${bad.map((b) => `{${b}}`).join(', ')}. Disponibles: ${aud.vars.map((a) => `{${a}}`).join(', ')}` };
  }

  const out = { ...v, audience, recurring: recurring ? 1 : 0, weekdays: null, send_time: null, days_before: 0, bom_date: null, send_at: null };

  if (!recurring) {
    if (audience === 'bom') {
      const bomDate = String(input.bom_date ?? current?.bom_date ?? '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bomDate)) return { error: 'Elige el B.O.M al que va dirigido' };
      if (bomDate < localDate()) return { error: 'Ese B.O.M ya pasó' };
      out.bom_date = bomDate;
    }
    let sendAt;
    if (input.send_at_local !== undefined || !current) {
      sendAt = S.colombiaLocalToUtc(input.send_at_local);
      if (!sendAt) return { error: 'Elige la fecha y hora de envío' };
      if (sendAt <= new Date().toISOString().slice(0, 19).replace('T', ' ')) {
        return { error: 'La fecha de envío debe ser futura' };
      }
    } else {
      sendAt = current.send_at;
    }
    if (audience === 'bom' && S.utcToColombiaLocal(sendAt).slice(0, 10) > out.bom_date) {
      return { error: 'El envío debe ser a más tardar el día del B.O.M' };
    }
    out.send_at = sendAt;
    return { value: out };
  }

  // Repetitivo: días de la semana + hora (+ días de anticipación en B.O.M).
  const rawDays = input.weekdays ?? (current && current.weekdays ? current.weekdays.split(',') : []);
  const days = [...new Set((Array.isArray(rawDays) ? rawDays : []).map(Number))].sort((a, b) => a - b);
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return { error: 'Elige al menos un día de la semana' };
  }
  const sendTime = String(input.send_time ?? current?.send_time ?? '').trim();
  if (!HHMM.test(sendTime)) return { error: 'Elige la hora de envío' };
  let daysBefore = 0;
  if (audience === 'bom') {
    daysBefore = parseInt(input.days_before ?? current?.days_before ?? 0, 10);
    if (!Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 3) {
      return { error: 'Los días de anticipación deben estar entre 0 y 3' };
    }
  }
  const next = S.computeNextRun({ audience, weekdays: days, send_time: sendTime, days_before: daysBefore });
  if (!next) return { error: 'No se pudo calcular el próximo envío con esos días' };
  Object.assign(out, { weekdays: days.join(','), send_time: sendTime, days_before: daysBefore, send_at: next.send_at, bom_date: next.bom_date });
  return { value: out };
}

// ───────────── Rutas protegidas ─────────────

// Datos para el formulario: B.O.M próximos con books pendientes + tipos de toque.
router.get('/meta', ...leaders, (req, res) => {
  const scope = scopeUsersClause(req.user, 'u');
  const boms = db.prepare(`
    SELECT g.bom_assigned_date AS bom_date, COUNT(DISTINCT lower(g.email)) AS books
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    WHERE g.current_stage = 'REGISTRO'
      AND g.bom_assigned_date >= ?
      AND g.email IS NOT NULL AND g.email != ''
      AND lower(g.email) NOT IN (SELECT email FROM seguimiento_bajas)
      ${scope.sql}
    GROUP BY g.bom_assigned_date
    ORDER BY g.bom_assigned_date
  `).all(localDate(), ...scope.params).map((r) => ({ ...r, label: S.formatBomDate(r.bom_date) }));

  const audiences = Object.entries(S.AUDIENCES).map(([key, a]) => ({
    key, label: a.label, short: a.short, vars: a.vars,
    count: key === 'bom' ? null : S.audienceCount(key, req.user), // books en esa etapa ahora mismo
  }));
  res.json({ boms, audiences });
});

// Lista de toques visibles para ti.
router.get('/', ...leaders, (req, res) => {
  const scope = scopeUsersClause(req.user, 'cu');
  const rows = db.prepare(`
    SELECT t.*, cu.full_name AS creator_name
    FROM seguimiento_toques t
    JOIN users cu ON cu.id = t.created_by
    WHERE 1=1 ${scope.sql}
    ORDER BY t.send_at DESC
    LIMIT 300
  `).all(...scope.params);
  res.json({ toques: rows.map(shape) });
});

// Correo de prueba a tu propio correo (con un invitado de ejemplo).
const testLimiter = rateLimit({ windowMs: 60 * 1000, max: 5, message: { error: 'Demasiadas pruebas, espera un momento' } });
router.post('/test', ...leaders, testLimiter, async (req, res) => {
  if (!req.user.email) return res.status(400).json({ error: 'Tu usuario no tiene correo registrado' });
  const audience = S.AUDIENCES[req.body.audience] ? req.body.audience : 'bom';
  const subject = String(req.body.subject || '').trim();
  const body = String(req.body.body || '').trim();
  if (!subject || !body) return res.status(400).json({ error: 'Escribe asunto y texto para probar' });
  const bad = [...S.unknownVars(subject, S.AUDIENCES[audience].vars), ...S.unknownVars(body, S.AUDIENCES[audience].vars)];
  if (bad.length) return res.status(400).json({ error: `Variable(s) no disponible(s): ${bad.map((b) => `{${b}}`).join(', ')}` });

  const bomDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.bom_date || '') ? req.body.bom_date : localDate();
  const vars = S.varsFor({ full_name: 'Invitado de Ejemplo' }, { audience, bom_date: bomDate }, req.user.full_name);
  const text = S.renderText(body, vars);
  try {
    const r = await sendViaResend({
      to: req.user.email,
      subject: `[PRUEBA] ${S.renderText(subject, vars)}`,
      html: S.buildHtml(text, { leaderName: req.user.full_name, unsubUrl: '#' }),
      text,
    });
    if (r && r.skipped) return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor' });
    res.json({ ok: true, sent_to: req.user.email });
  } catch (e) {
    res.status(502).json({ error: `No se pudo enviar la prueba: ${e.message}` });
  }
});

// Crear toque.
router.post('/', ...leaders, (req, res) => {
  const out = validate(req.body || {}, null);
  if (out.error) return res.status(400).json({ error: out.error });
  const v = out.value;
  const info = db.prepare(`
    INSERT INTO seguimiento_toques
      (name, audience, recurring, bom_date, send_at, weekdays, send_time, days_before, subject, body, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(v.name, v.audience, v.recurring, v.bom_date, v.send_at, v.weekdays, v.send_time, v.days_before, v.subject, v.body, req.user.id);
  res.status(201).json({ toque: shape(visibleToque(info.lastInsertRowid, req.user)) });
});

// Detalle + últimos envíos (solo dentro de tu alcance).
router.get('/:id', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  const envios = db.prepare(`
    SELECT e.email, e.status, e.error, e.occurrence, e.sent_at, g.full_name
    FROM seguimiento_envios e JOIN guests g ON g.id = e.guest_id
    WHERE e.toque_id = ? ORDER BY e.id DESC LIMIT 500
  `).all(t.id);
  res.json({ toque: shape(t), envios });
});

// Editar (solo mientras esté programado/activo). Audiencia y tipo no cambian.
router.patch('/:id', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  if (t.status !== 'scheduled') return res.status(409).json({ error: 'Solo se pueden editar toques programados' });
  const out = validate(req.body || {}, t);
  if (out.error) return res.status(400).json({ error: out.error });
  const v = out.value;
  const r = db.prepare(`
    UPDATE seguimiento_toques
       SET name=?, bom_date=?, send_at=?, weekdays=?, send_time=?, days_before=?, subject=?, body=?
     WHERE id=? AND status='scheduled'
  `).run(v.name, v.bom_date, v.send_at, v.weekdays, v.send_time, v.days_before, v.subject, v.body, t.id);
  if (!r.changes) return res.status(409).json({ error: 'El toque ya empezó a enviarse' });
  res.json({ toque: shape(visibleToque(t.id, req.user)) });
});

// Cancelar un toque programado (o detener uno repetitivo).
router.post('/:id/cancel', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  const r = db.prepare("UPDATE seguimiento_toques SET status='cancelled' WHERE id=? AND status='scheduled'").run(t.id);
  if (!r.changes) return res.status(409).json({ error: 'Solo se pueden cancelar toques programados' });
  res.json({ ok: true });
});

// Eliminar (solo programados o cancelados; los enviados quedan como historial).
router.delete('/:id', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  const r = db.prepare("DELETE FROM seguimiento_toques WHERE id=? AND status IN ('scheduled','cancelled')").run(t.id);
  if (!r.changes) return res.status(409).json({ error: 'Los toques enviados no se pueden eliminar' });
  res.json({ ok: true });
});

module.exports = router;

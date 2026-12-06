// Seguimiento: toques (correos programados) para empujar a los books por el embudo y
// hacer retargeting (no-show, boleto sin pagar...).
// Solo lider_supremo / system_leader / module_leader. Cada uno ve y administra
// únicamente los toques creados dentro de su alcance (misma regla scopeUsersClause
// que el resto del dashboard), y un toque solo llega a los books de su alcance.
//
// Contenido de un toque (content_mode):
//   custom → el líder escribe su propio asunto y texto.
//   preset → una de las versiones preestablecidas (A/B/C o R = recordatorio; NA.. PA.. SA.. = retargeting).
//   ab     → prueba A/B: el sistema reparte al azar (equilibrado) las versiones activas del grupo
//            entre los destinatarios. Solo el Líder Supremo ve la comparación entre versiones.
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const { requireAuth, requireRole, scopeUsersClause } = require('../middleware/auth');
const { sendViaResend } = require('../utils/email');
const { localDate } = require('../utils/tz');
const B = require('../utils/brand');
const SA = require('../utils/sysadmin');
const tzOf = (user) => B.brandOfSystem(user && user.system_id).tz; // huso del país del sistema
const S = require('../utils/seguimiento');
const W = require('../utils/seguimiento_webhook');

const router = express.Router();
const leaders = [requireAuth, requireRole(...S.LEADER_ROLES)];
const supremo = [requireAuth, requireRole('lider_supremo')];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EVENT_NAMES = { bom: 'B.O.M', bit_ticket: 'B.I.T', power_talk: 'Power Talk' };

// ───────────── PÚBLICO: webhook de Resend ─────────────
// Resend avisa aquí cuando un correo se entrega, rebota, es marcado como spam, abierto o clicado.
// Solo se aceptan avisos con firma válida (RESEND_WEBHOOK_SECRET).
router.post('/webhook', (req, res) => {
  if (!process.env.RESEND_WEBHOOK_SECRET) return res.status(503).json({ error: 'Webhook no configurado' });
  const raw = req.rawBody;
  if (!raw) return res.status(400).json({ error: 'Cuerpo vacío' });
  const check = W.verifySignature(raw, req.headers);
  if (!check.ok) return res.status(401).json({ error: 'Firma inválida' });
  try {
    const out = W.processEvent(req.headers['svix-id'], req.body);
    res.json({ ok: true, ...out });
  } catch (e) {
    console.error('[seguimiento/webhook]', e.message);
    res.status(500).json({ error: 'Error procesando el aviso' }); // Resend reintenta
  }
});

// ───────────── PÚBLICO: baja de recordatorios ─────────────
// GET solo muestra una confirmación; la baja se hace por POST para que los
// escáneres de enlaces de los correos no den de baja a nadie sin querer.
function bajaPage(res, title, msg, form, brandName = B.PLATFORM_NAME) {
  res.type('html').send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${brandName}</title>
<style>body{margin:0;background:#0B1B2B;color:#F5EFE2;font-family:-apple-system,Helvetica,Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px}
.c{border:1px solid #C9A24A;border-radius:14px;padding:36px;max-width:420px}h1{font-size:22px;margin:0 0 12px}p{color:#8FA3B8;line-height:1.6}
button{margin-top:8px;padding:12px 22px;border:0;border-radius:8px;background:#C9A24A;color:#0B1B2B;font-weight:600;font-size:14px;cursor:pointer}</style>
</head><body><div class="c"><h1>${title}</h1><p>${msg}</p>${form || ''}</div></body></html>`);
}
router.get('/baja/:token', (req, res) => {
  const g = db.prepare('SELECT 1 FROM guests WHERE qr_token = ?').get(req.params.token);
  if (!g) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  const brand = B.brandOfGuestToken(req.params.token).name;
  bajaPage(res, 'Dejar de recibir recordatorios',
    `Confirma que no quieres recibir más recordatorios de ${brand} por correo.`,
    `<form method="POST"><button type="submit">Sí, darme de baja</button></form>`, brand);
});
router.post('/baja/:token', express.urlencoded({ extended: false }), (req, res) => {
  const g = db.prepare('SELECT email FROM guests WHERE qr_token = ?').get(req.params.token);
  if (!g) return bajaPage(res.status(404), 'Enlace inválido', 'Este enlace no es válido o ya expiró.');
  W.suppress(g.email, 'baja');
  const brand = B.brandOfGuestToken(req.params.token).name;
  bajaPage(res, 'Listo', `No recibirás más recordatorios de ${brand} por correo.`, '', brand);
});

// ───────────── Helpers ─────────────
const TOQUE_SELECT = `
  SELECT t.*, cu.full_name AS creator_name, p.variant AS preset_variant, p.label AS preset_label,
    (SELECT COUNT(*) FROM seguimiento_envios e WHERE e.toque_id = t.id AND e.opened_at IS NOT NULL)    AS opened_count,
    (SELECT COUNT(*) FROM seguimiento_envios e WHERE e.toque_id = t.id AND e.clicked_at IS NOT NULL)   AS clicked_count,
    (SELECT COUNT(*) FROM seguimiento_envios e WHERE e.toque_id = t.id AND (e.bounced_at IS NOT NULL OR e.complained_at IS NOT NULL)) AS problem_count
  FROM seguimiento_toques t
  JOIN users cu ON cu.id = t.created_by
  LEFT JOIN seguimiento_presets p ON p.id = t.preset_id
`;
function visibleToque(id, actor) {
  const scope = scopeUsersClause(actor, 'cu');
  return db.prepare(`${TOQUE_SELECT} WHERE t.id = ? ${scope.sql}`).get(id, ...scope.params);
}
function contentLabel(t) {
  if (t.content_mode === 'ab') return 'Prueba A/B (al azar)';
  if (t.content_mode === 'preset' && t.preset_variant) return `Versión ${t.preset_variant} · ${t.preset_label}`;
  return null;
}
function shape(t) {
  const tz = t.tz_offset ?? -5;
  const seg = S.getSegment(t.audience, t.segment) || S.SEGMENTS['bom:upcoming'];
  return {
    id: t.id, name: t.name,
    audience: t.audience, segment: t.segment, retarget: seg.retarget,
    audience_label: seg.short,
    recurring: !!t.recurring,
    weekdays: t.weekdays ? t.weekdays.split(',').map(Number) : [],
    send_time: t.send_time, days_before: t.days_before,
    window_days: t.window_days,
    bom_date: t.bom_date, bom_label: t.bom_date ? S.formatBomDate(t.bom_date) : null,
    send_at_local: S.utcToColombiaLocal(t.send_at, tz), // única: hora fija · repetitivo: próximo envío
    content_mode: t.content_mode, preset_id: t.preset_id, content_label: contentLabel(t),
    reply_mode: t.reply_mode || 'creator',
    ev_hora: t.ev_hora || '', ev_lugar: t.ev_lugar || '', ev_duracion: t.ev_duracion || '', ev_pago: t.ev_pago || '',
    subject: t.subject, body: t.body, status: t.status,
    creator_name: t.creator_name, created_by: t.created_by,
    last_run_local: S.utcToColombiaLocal(t.last_run_at, tz),
    runs_count: t.runs_count, sent_count: t.sent_count, failed_count: t.failed_count,
    skipped_count: t.skipped_count || 0,
    opened_count: t.opened_count || 0, clicked_count: t.clicked_count || 0, problem_count: t.problem_count || 0,
  };
}

// Resuelve y valida el contenido (texto propio / versión / A/B) y los datos del evento.
// Devuelve { error } o { mode, subject, body, presetId, items, ev }.
//   items = plantillas que se usarían: [{ id, variant, subject, body }]
function resolveContent(input, current, seg, actor) {
  const mode = String(input.content_mode ?? current?.content_mode ?? 'custom');
  if (!S.CONTENT_MODES.includes(mode)) return { error: 'Elige qué correo vas a enviar' };

  let subject = '', body = '', presetId = null, items = [];
  if (mode === 'custom') {
    subject = String(input.subject ?? current?.subject ?? '').trim();
    body = String(input.body ?? current?.body ?? '').trim();
    if (!subject || subject.length > 200) return { error: 'El asunto es obligatorio (máx. 200 caracteres)' };
    if (!body || body.length > 5000) return { error: 'El texto del correo es obligatorio (máx. 5000 caracteres)' };
    const bad = [...S.unknownVars(subject, seg.vars), ...S.unknownVars(body, seg.vars)];
    if (bad.length) {
      return { error: `Variable(s) no disponible(s) en este tipo de toque: ${bad.map((b) => `{${b}}`).join(', ')}. Disponibles: ${seg.vars.map((a) => `{${a}}`).join(', ')}` };
    }
    items = [{ id: null, variant: null, subject, body }];
  } else if (mode === 'preset') {
    presetId = parseInt(input.preset_id ?? current?.preset_id, 10);
    const p = Number.isInteger(presetId)
      ? db.prepare('SELECT * FROM seguimiento_presets WHERE id = ?').get(presetId) : null;
    // Al editar un toque, su versión actual sigue siendo válida aunque la hayan desactivado después.
    const keepsCurrent = current && current.preset_id === presetId;
    if (!p || p.audience !== seg.audience || p.segment !== seg.segment || (!p.active && !keepsCurrent)) {
      return { error: 'Elige una versión válida del correo' };
    }
    items = [p];
  } else {
    items = db.prepare(`
      SELECT * FROM seguimiento_presets
      WHERE audience = ? AND segment = ? AND in_ab = 1 AND active = 1 ORDER BY variant
    `).all(seg.audience, seg.segment);
    if (items.length < 2) return { error: 'Para la prueba A/B se necesitan al menos 2 versiones activas' };
  }

  // Datos del evento: solo se exigen los que el texto realmente usa.
  const ev = {
    ev_hora: String(input.ev_hora ?? current?.ev_hora ?? '').trim(),
    ev_lugar: String(input.ev_lugar ?? current?.ev_lugar ?? '').trim(),
    ev_duracion: String(input.ev_duracion ?? current?.ev_duracion ?? '').trim(),
    ev_pago: String(input.ev_pago ?? current?.ev_pago ?? '').trim(),
  };
  if (ev.ev_hora && !HHMM.test(ev.ev_hora)) return { error: 'La hora del evento no es válida' };
  if (ev.ev_lugar.length > 200) return { error: 'El lugar es demasiado largo (máx. 200 caracteres)' };
  if (ev.ev_duracion.length > 60) return { error: 'La duración es demasiado larga (máx. 60 caracteres)' };
  if (ev.ev_pago.length > 400) return { error: 'Los datos de pago son demasiado largos (máx. 400 caracteres)' };
  const used = S.usedVars(...items.flatMap((i) => [i.subject, i.body]));
  if (used.has('hora') && !ev.ev_hora) return { error: 'Falta la hora del evento' };
  if (used.has('lugar') && !ev.ev_lugar) return { error: 'Falta el lugar del evento' };
  if (used.has('duracion') && !ev.ev_duracion) return { error: 'Falta la duración del evento (ej. 2 horas)' };
  return { mode, subject, body, presetId, items, ev };
}

// Valida y normaliza el payload de crear/editar. Devuelve { error } o { value }.
// Al editar, el grupo y el tipo (una vez / repetitivo) no cambian.
const canRouteReplies = (u) => u.role === 'lider_supremo' || u.role === 'system_leader';

function validate(input, current, actor) {
  // Hora del país del sistema del creador; un toque ya creado conserva la suya.
  const tz = current ? (current.tz_offset ?? -5) : tzOf(actor);
  const audience = current ? current.audience : String(input.audience || '');
  const segment = current ? current.segment : String(input.segment || 'upcoming');
  const seg = S.getSegment(audience, segment);
  if (!seg) return { error: 'Elige a quién va dirigido el toque' };
  const recurring = current ? !!current.recurring : input.mode === 'recurring';
  const tiedToBom = audience === 'bom' && !seg.retarget; // recordatorio de un B.O.M concreto

  const name = String(input.name ?? current?.name ?? '').trim();
  if (!name || name.length > 120) return { error: 'Ponle un nombre al toque (máx. 120 caracteres)' };

  // Todo grupo salvo el recordatorio de B.O.M se dirige según el evento activo de Eventos
  // (a quién llegó a la etapa o a qué evento invitarlo); sin evento no hay forma de saber a quién.
  if (!tiedToBom && !S.nextEvent(audience, actor.system_id, new Date(), tz)) {
    return { error: `No hay un evento ${EVENT_NAMES[audience]} activo en Eventos: sin él no puedo saber a quién dirigir el toque` };
  }

  const content = resolveContent(input, current, seg, actor);
  if (content.error) return { error: content.error };

  let windowDays = 14;
  if (seg.retarget) {
    windowDays = parseInt(input.window_days ?? current?.window_days ?? 14, 10);
    if (!S.WINDOW_OPTIONS.includes(windowDays)) return { error: 'La ventana de tiempo debe ser de 7 o 14 días' };
  }

  // A quién le llegan las respuestas de los books. Elegir "el líder de módulo de cada book"
  // solo tiene sentido para quien ve varios módulos (líder de sistema o Líder Supremo).
  let replyMode = current?.reply_mode || 'creator';
  if (canRouteReplies(actor) && input.reply_mode !== undefined) {
    if (!S.REPLY_MODES.includes(input.reply_mode)) return { error: 'Elige a quién le llegan las respuestas' };
    replyMode = input.reply_mode;
  }

  const out = {
    reply_mode: replyMode,
    name, audience, segment, recurring: recurring ? 1 : 0, window_days: windowDays,
    content_mode: content.mode, preset_id: content.presetId,
    subject: content.subject, body: content.body, ...content.ev,
    weekdays: null, send_time: null, days_before: 0, bom_date: null, send_at: null, tz_offset: tz,
  };

  if (!recurring) {
    if (tiedToBom) {
      const bomDate = String(input.bom_date ?? current?.bom_date ?? '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bomDate)) return { error: 'Elige el B.O.M al que va dirigido' };
      if (bomDate < localDate(new Date(), tz)) return { error: 'Ese B.O.M ya pasó' };
      out.bom_date = bomDate;
    }
    let sendAt;
    if (input.send_at_local !== undefined || !current) {
      sendAt = S.colombiaLocalToUtc(input.send_at_local, tz);
      if (!sendAt) return { error: 'Elige la fecha y hora de envío' };
      if (sendAt <= new Date().toISOString().slice(0, 19).replace('T', ' ')) {
        return { error: 'La fecha de envío debe ser futura' };
      }
    } else {
      sendAt = current.send_at;
    }
    if (tiedToBom && S.utcToColombiaLocal(sendAt, tz).slice(0, 10) > out.bom_date) {
      return { error: 'El envío debe ser a más tardar el día del B.O.M' };
    }
    out.send_at = sendAt;
    return { value: out };
  }

  // Repetitivo: días de la semana + hora (+ días de anticipación en el recordatorio de B.O.M).
  const rawDays = input.weekdays ?? (current && current.weekdays ? current.weekdays.split(',') : []);
  const days = [...new Set((Array.isArray(rawDays) ? rawDays : []).map(Number))].sort((a, b) => a - b);
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return { error: 'Elige al menos un día de la semana' };
  }
  // En el recordatorio de B.O.M, los días deben coincidir con los del B.O.M activo en Eventos.
  if (tiedToBom) {
    const evDays = S.eventWeekdays('bom', actor.system_id);
    if (evDays.length && days.some((d) => !evDays.includes(d))) {
      const names = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
      return { error: `Elige solo días con B.O.M activo en Eventos: ${evDays.map((d) => names[d]).join(', ')}` };
    }
  }
  const sendTime = String(input.send_time ?? current?.send_time ?? '').trim();
  if (!HHMM.test(sendTime)) return { error: 'Elige la hora de envío' };
  let daysBefore = 0;
  if (tiedToBom) {
    daysBefore = parseInt(input.days_before ?? current?.days_before ?? 0, 10);
    if (!Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 3) {
      return { error: 'Los días de anticipación deben estar entre 0 y 3' };
    }
  }
  const next = S.computeNextRun({ audience, segment, weekdays: days, send_time: sendTime, days_before: daysBefore, tz });
  if (!next) return { error: 'No se pudo calcular el próximo envío con esos días' };
  Object.assign(out, { weekdays: days.join(','), send_time: sendTime, days_before: daysBefore, send_at: next.send_at, bom_date: next.bom_date });
  return { value: out };
}

// ───────────── Rutas protegidas ─────────────

// Datos para el formulario: B.O.M próximos, grupos, versiones activas y hora/fecha sugeridas.
router.get('/meta', ...leaders, (req, res) => {
  const scope = scopeUsersClause(req.user, 'u');
  const brand = B.brandOfSystem(req.user.system_id);
  const tz = brand.tz;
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
  `).all(localDate(new Date(), tz), ...scope.params).map((r) => ({ ...r, label: S.formatBomDate(r.bom_date) }));

  const segments = Object.entries(S.SEGMENTS).map(([key, s]) => {
    const ev = S.nextEvent(s.audience, req.user.system_id, new Date(), tz);
    const countable = key !== 'bom:upcoming' && !!ev;
    return {
      key, audience: s.audience, segment: s.segment, retarget: s.retarget,
      label: s.label, short: s.short, vars: s.vars,
      // Evento activo de Eventos al que se dirige (sin él, estos grupos no se pueden crear).
      event: ev ? { date: ev.date, date_label: S.formatBomDate(ev.date) } : null,
      // Books que entrarían hoy (los de retargeting con la ventana de 14 días).
      count: countable ? S.segmentCount(s.audience, s.segment, req.user, 14) : null,
    };
  });
  const presets = db.prepare(`
    SELECT id, audience, segment, variant, label, subject, body, in_ab
    FROM seguimiento_presets WHERE active = 1 ORDER BY audience, segment, variant
  `).all();
  const eventDefaults = {};
  Object.keys(S.AUDIENCES).forEach((k) => {
    const e = S.nextEvent(k, req.user.system_id, new Date(), tz);
    eventDefaults[k] = e ? { date: e.date, time: e.time, date_label: S.formatBomDate(e.date) } : null;
  });
  // Días de la semana con B.O.M activo en Eventos (para limitar los recordatorios repetitivos de B.O.M).
  const eventDays = { bom: S.eventWeekdays('bom', req.user.system_id) };
  res.json({
    boms, segments, presets, event_defaults: eventDefaults, ticket_price: SA.ticketPriceOf(req.user.system_id), event_days: eventDays,
    window_options: S.WINDOW_OPTIONS, caps: S.CAPS,
    // Las respuestas de los books llegan al correo del líder (el correo sale desde noreply@ con "Responder a").
    reply: { my_email: S.validEmail(req.user.email) ? req.user.email.trim() : null, can_route: canRouteReplies(req.user) },
    // Identidad del sistema de quien crea el toque: define la hora local y el nombre en los correos.
    brand: { name: brand.name, country: brand.country, country_label: brand.label, tz: brand.tz, tz_name: brand.tzName, currency: brand.currency },
  });
});

// Lista de destinatarios (para revisarla antes de programar).
router.post('/preview', ...leaders, (req, res) => {
  const b = req.body || {};
  const seg = S.getSegment(String(b.audience || ''), String(b.segment || 'upcoming'));
  if (!seg) return res.status(400).json({ error: 'Elige a quién va dirigido el toque' });
  const windowDays = S.WINDOW_OPTIONS.includes(parseInt(b.window_days, 10)) ? parseInt(b.window_days, 10) : 14;
  const bomDate = /^\d{4}-\d{2}-\d{2}$/.test(b.bom_date || '') ? b.bom_date : null;
  if (seg.audience === 'bom' && !seg.retarget && !bomDate) {
    return res.status(400).json({ error: 'Elige primero el B.O.M al que va dirigido' });
  }
  const out = S.previewRecipients({ audience: seg.audience, segment: seg.segment, window_days: windowDays, bom_date: bomDate, tz_offset: tzOf(req.user) }, req.user);
  res.json(out);
});

// Lista de toques visibles para ti.
router.get('/', ...leaders, (req, res) => {
  const scope = scopeUsersClause(req.user, 'cu');
  const rows = db.prepare(`${TOQUE_SELECT} WHERE 1=1 ${scope.sql} ORDER BY t.send_at DESC LIMIT 300`).all(...scope.params);
  res.json({ toques: rows.map(shape) });
});

// Correo(s) de prueba a tu propio correo (con un invitado de ejemplo).
// En modo A/B se envía una prueba de cada versión activa para que las veas todas.
const testLimiter = rateLimit({ windowMs: 60 * 1000, max: 5, message: { error: 'Demasiadas pruebas, espera un momento' } });
router.post('/test', ...leaders, testLimiter, async (req, res) => {
  if (!req.user.email) return res.status(400).json({ error: 'Tu usuario no tiene correo registrado' });
  const seg = S.getSegment(String(req.body.audience || 'bom'), String(req.body.segment || 'upcoming')) || S.SEGMENTS['bom:upcoming'];
  const content = resolveContent(req.body || {}, null, seg, req.user);
  if (content.error) return res.status(400).json({ error: content.error });

  const brand = B.brandOfSystem(req.user.system_id);
  const tz = brand.tz;
  const today = localDate(new Date(), tz);
  const bomDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.bom_date || '') ? req.body.bom_date : today;
  const ctxEvent = S.nextEvent(seg.audience, req.user.system_id, new Date(), tz);
  const eventDate = seg.audience === 'bom' && !seg.retarget ? bomDate : (ctxEvent ? ctxEvent.date : today);
  const fake = { audience: seg.audience, segment: seg.segment, bom_date: bomDate, ...content.ev };
  const vars = S.varsFor({ full_name: 'Invitado de Ejemplo' }, fake, req.user.full_name, {
    eventDate, missedDate: S.ymdAdd(today, -3), abono: 40000, tz, brand,
    // Ejemplo: usa el precio de boleto de tu sistema; si aún no lo configuras, uno de muestra (100.000).
    ticketPrice: SA.ticketPriceOf(req.user.system_id) || 100000,
  });

  try {
    let sent = 0;
    for (const it of content.items) {
      const text = S.renderText(it.body, vars, { dropEmpty: true });
      const r = await sendViaResend({
        to: req.user.email,
        from: brand.from,
        replyTo: S.validEmail(req.user.email) ? req.user.email.trim() : undefined, // así pruebas que "Responder" te llega a ti
        subject: `[PRUEBA${it.variant ? ` · ${it.variant}` : ''}] ${S.renderText(it.subject, vars)}`,
        html: S.buildHtml(text, { unsubUrl: '#', brandName: brand.name }),
        text,
      });
      if (r && r.skipped) return res.status(503).json({ error: 'El envío de correo no está configurado en el servidor' });
      sent += 1;
      if (sent < content.items.length) await sleep(600);
    }
    res.json({ ok: true, sent_to: req.user.email, count: sent });
  } catch (e) {
    res.status(502).json({ error: `No se pudo enviar la prueba: ${e.message}` });
  }
});

// ───────────── Problemas de entrega (rebotes y quejas), dentro de tu alcance ─────────────
router.get('/problems', ...leaders, (req, res) => {
  const scope = scopeUsersClause(req.user, 'u');
  const rows = db.prepare(`
    SELECT e.id, e.email, e.bounced_at, e.bounce_type, e.complained_at, g.full_name, t.name AS toque_name,
           EXISTS (SELECT 1 FROM seguimiento_bajas b WHERE b.email = lower(e.email)) AS suppressed
    FROM seguimiento_envios e
    JOIN guests g ON g.id = e.guest_id
    JOIN users u ON u.id = g.distributor_id
    JOIN seguimiento_toques t ON t.id = e.toque_id
    WHERE (e.bounced_at IS NOT NULL OR e.complained_at IS NOT NULL) ${scope.sql}
    ORDER BY COALESCE(e.complained_at, e.bounced_at) DESC LIMIT 200
  `).all(...scope.params).map((r) => ({
    id: r.id, name: r.full_name, email: r.email, toque_name: r.toque_name,
    problem: r.complained_at ? 'spam' : 'rebote',
    detail: r.complained_at ? 'Marcó el correo como spam' : (r.bounce_type === 'Permanent' ? 'El correo no existe o no recibe mensajes' : 'El correo rebotó'),
    at_local: S.utcToColombiaLocal(r.complained_at || r.bounced_at, tzOf(req.user)),
    suppressed: !!r.suppressed,
  }));
  res.json({ problems: rows });
});

// ───────────── Solo Líder Supremo ─────────────
// Correos suprimidos (bajas voluntarias, rebotes permanentes y quejas) y su reactivación.
router.get('/suppressed', ...supremo, (req, res) => {
  const rows = db.prepare(`
    SELECT b.email, b.reason, b.created_at,
           (SELECT g.full_name FROM guests g WHERE lower(g.email) = b.email LIMIT 1) AS full_name
    FROM seguimiento_bajas b ORDER BY b.created_at DESC LIMIT 500
  `).all().map((r) => ({ ...r, reason: r.reason || 'baja', at_local: S.utcToColombiaLocal(r.created_at, tzOf(req.user)) }));
  res.json({ suppressed: rows });
});
// Importar rebotes (p. ej. el CSV de Emails → filtro «Bounced» de Resend) a la lista de suprimidos, para no volver a escribirles.
// Solo AGREGA a la lista; no borra nada. Se salta lo que no debe suprimirse:
//   · rebotes que nuestro propio registro marca como temporales (la dirección existe),
//   · direcciones que después del rebote sí recibieron un correo (ya funcionan).
// Con dry_run:true solo cuenta, para confirmar antes de aplicar.
router.post('/suppressed/import', ...supremo, (req, res) => {
  const b = req.body || {};
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return res.status(400).json({ error: 'No hay correos para importar.' });
  if (items.length > 3000) return res.status(400).json({ error: 'Máximo 3.000 correos por importación.' });
  const RE = /^[^\s@,;<>()[\]\\"]+@[^\s@,;<>()[\]\\"]+\.[^\s@,;<>()[\]\\".]{2,}$/;
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 19).replace('T', ' ') : null);

  const seen = new Map(); // email → fecha del rebote más reciente
  let invalid = 0;
  items.forEach((it) => {
    const e = norm(it && typeof it === 'object' ? it.email : it);
    if (!RE.test(e) || e.length > 254) { invalid += 1; return; }
    const at = day(it && it.at);
    if (!seen.has(e) || (at && at > (seen.get(e) || ''))) seen.set(e, at);
  });

  const already = new Set(db.prepare('SELECT email FROM seguimiento_bajas').all().map((r) => r.email));
  // Tipo de rebote según los avisos que ya recibimos de Resend: si ninguno fue permanente, es temporal.
  const kinds = new Map();
  db.prepare("SELECT lower(email) AS email, detail FROM seguimiento_eventos WHERE type = 'email.bounced' AND email IS NOT NULL").all().forEach((r) => {
    let t = ''; try { t = String((JSON.parse(r.detail || '{}') || {}).type || '').toLowerCase(); } catch (e) { /* sin detalle */ }
    const k = kinds.get(r.email) || { permanent: false, any: false };
    k.any = true; if (t === 'permanent') k.permanent = true; kinds.set(r.email, k);
  });
  const deliveredAfter = (email, at) => {
    if (!at) return false;
    const q1 = db.prepare('SELECT 1 FROM announcement_sends WHERE lower(email) = ? AND delivered_at IS NOT NULL AND delivered_at > ? LIMIT 1').get(email, at);
    const q2 = db.prepare('SELECT 1 FROM seguimiento_envios WHERE lower(email) = ? AND delivered_at IS NOT NULL AND delivered_at > ? LIMIT 1').get(email, at);
    return !!(q1 || q2);
  };

  const toAdd = []; const out = { total: seen.size, invalid, already: 0, temporal: 0, delivered_after: 0 };
  seen.forEach((at, email) => {
    if (already.has(email)) { out.already += 1; return; }
    const k = kinds.get(email);
    if (k && k.any && !k.permanent) { out.temporal += 1; return; }
    if (deliveredAfter(email, at)) { out.delivered_after += 1; return; }
    toAdd.push(email);
  });
  out.to_suppress = toAdd.length;
  if (b.dry_run === true) return res.json({ ok: true, dry_run: true, ...out });

  const ins = db.prepare("INSERT OR IGNORE INTO seguimiento_bajas (email, reason) VALUES (?, 'rebote')");
  db.transaction(() => toAdd.forEach((e) => ins.run(e)))();
  res.json({ ok: true, dry_run: false, ...out, imported: toAdd.length });
});
router.delete('/suppressed/:email', ...supremo, (req, res) => {
  const r = db.prepare('DELETE FROM seguimiento_bajas WHERE email = ?').run(String(req.params.email).toLowerCase());
  if (!r.changes) return res.status(404).json({ error: 'Ese correo no está suprimido' });
  res.json({ ok: true });
});

// Resultados de la prueba A/B y del retargeting. "Éxito" depende del grupo:
//   recordatorios → el book llegó a la etapa del evento después de recibir el correo y hasta el
//                   día siguiente al evento (solo se mide si el evento ya terminó).
//   retargeting   → el book llegó a la etapa buscada (asistió / pagó) dentro de la ventana de
//                   recuperación del grupo (7 o 14 días después del envío).
function successSql() {
  const closed = [];
  const success = [];
  Object.values(S.SEGMENTS).forEach((s) => {
    const cond = `t.audience = '${s.audience}' AND t.segment = '${s.segment}'`;
    if (!s.retarget) {
      closed.push(`WHEN ${cond} THEN (e.event_date IS NOT NULL AND date(e.event_date, '+1 day') < date('now', '-5 hours'))`);
      success.push(`WHEN ${cond} THEN EXISTS (SELECT 1 FROM stage_history h WHERE h.guest_id = e.guest_id
        AND h.to_stage = '${s.success_stage}' AND h.scanned_at > e.sent_at
        AND date(h.scanned_at, '-5 hours') <= date(e.event_date, '+1 day'))`);
    } else {
      const stages = s.recovery.stages.map((x) => `'${x}'`).join(',');
      const win = `date(e.sent_at, '-5 hours', '+${s.recovery.days} days')`;
      closed.push(`WHEN ${cond} THEN (${win} < date('now', '-5 hours'))`);
      success.push(`WHEN ${cond} THEN EXISTS (SELECT 1 FROM stage_history h WHERE h.guest_id = e.guest_id
        AND h.to_stage IN (${stages}) AND h.scanned_at > e.sent_at
        AND date(h.scanned_at, '-5 hours') <= ${win})`);
    }
  });
  return { closed: `CASE ${closed.join(' ')} ELSE 0 END`, success: `CASE ${success.join(' ')} ELSE 0 END` };
}
router.get('/analytics', ...supremo, (req, res) => {
  const presets = db.prepare(
    'SELECT id, audience, segment, variant, label, in_ab, active FROM seguimiento_presets ORDER BY audience, segment, variant'
  ).all();
  const sql = successSql();
  const rows = db.prepare(`
    SELECT t.audience AS audience, t.segment AS segment,
           COALESCE(e.variant, 'PROPIO') AS variant,
           CASE WHEN t.content_mode = 'ab' THEN 'ab' ELSE 'manual' END AS source,
           COUNT(*) AS sent,
           SUM(CASE WHEN (${sql.closed}) THEN 1 ELSE 0 END) AS closed,
           SUM(CASE WHEN (${sql.closed}) AND (${sql.success}) THEN 1 ELSE 0 END) AS shows,
           SUM(CASE WHEN e.opened_at IS NOT NULL THEN 1 ELSE 0 END) AS opened,
           SUM(CASE WHEN e.clicked_at IS NOT NULL THEN 1 ELSE 0 END) AS clicked,
           SUM(CASE WHEN e.bounced_at IS NOT NULL OR e.complained_at IS NOT NULL THEN 1 ELSE 0 END) AS problems
    FROM seguimiento_envios e
    JOIN seguimiento_toques t ON t.id = e.toque_id
    WHERE e.status = 'sent'
    GROUP BY t.audience, t.segment, variant, source
    ORDER BY t.audience, t.segment, variant, source
  `).all();
  const MIN_N = 100; // por debajo de esto la diferencia entre versiones puede ser azar
  const stats = rows.map((r) => ({
    ...r,
    pending: r.sent - r.closed,
    rate: r.closed ? Math.round((r.shows / r.closed) * 1000) / 10 : null,
    open_rate: r.sent ? Math.round((r.opened / r.sent) * 1000) / 10 : null,
    click_rate: r.sent ? Math.round((r.clicked / r.sent) * 1000) / 10 : null,
    reliable: r.closed >= MIN_N,
  }));
  // Mejor versión por grupo: solo entre envíos al azar con muestra suficiente.
  const best = {};
  stats.filter((s) => s.source === 'ab' && s.reliable).forEach((s) => {
    const k = `${s.audience}:${s.segment}`;
    if (!best[k] || s.rate > best[k].rate) best[k] = s;
  });
  stats.forEach((s) => { s.best = !!(best[`${s.audience}:${s.segment}`] === s); });
  res.json({
    presets, stats, min_sample: MIN_N,
    segments: Object.fromEntries(Object.entries(S.SEGMENTS).map(([k, s]) => [k, { short: s.short, retarget: s.retarget }])),
  });
});

// Activar/desactivar una versión (no se borra: se conserva el historial). Siempre debe
// quedar al menos una versión A/B activa por grupo.
router.patch('/presets/:id', ...supremo, (req, res) => {
  const p = db.prepare('SELECT * FROM seguimiento_presets WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Versión no encontrada' });
  const active = req.body && req.body.active ? 1 : 0;
  if (!active && p.in_ab) {
    const others = db.prepare(`
      SELECT COUNT(*) AS c FROM seguimiento_presets
      WHERE audience = ? AND segment = ? AND in_ab = 1 AND active = 1 AND id != ?
    `).get(p.audience, p.segment, p.id).c;
    if (others < 1) return res.status(409).json({ error: 'Debe quedar al menos una versión A/B activa para este grupo' });
  }
  db.prepare('UPDATE seguimiento_presets SET active = ? WHERE id = ?').run(active, p.id);
  res.json({ ok: true, active });
});

// Crear toque.
router.post('/', ...leaders, (req, res) => {
  const out = validate(req.body || {}, null, req.user);
  if (out.error) return res.status(400).json({ error: out.error });
  const v = out.value;
  const info = db.prepare(`
    INSERT INTO seguimiento_toques
      (name, audience, segment, window_days, recurring, bom_date, send_at, weekdays, send_time, days_before, subject, body,
       content_mode, preset_id, ev_hora, ev_lugar, ev_duracion, ev_pago, tz_offset, reply_mode, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(v.name, v.audience, v.segment, v.window_days, v.recurring, v.bom_date, v.send_at, v.weekdays, v.send_time, v.days_before,
    v.subject, v.body, v.content_mode, v.preset_id, v.ev_hora, v.ev_lugar, v.ev_duracion, v.ev_pago, v.tz_offset, v.reply_mode, req.user.id);
  res.status(201).json({ toque: shape(visibleToque(info.lastInsertRowid, req.user)) });
});

// Detalle + últimos envíos con su estado de entrega (solo dentro de tu alcance).
router.get('/:id', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  const envios = db.prepare(`
    SELECT e.email, e.status, e.error, e.occurrence, e.sent_at, e.variant, g.full_name,
           e.delivered_at, e.bounced_at, e.bounce_type, e.complained_at,
           e.opened_at, e.open_count, e.clicked_at, e.click_count
    FROM seguimiento_envios e JOIN guests g ON g.id = e.guest_id
    WHERE e.toque_id = ? ORDER BY e.id DESC LIMIT 500
  `).all(t.id);
  res.json({ toque: shape(t), envios });
});

// Editar (solo mientras esté programado/activo). Grupo y tipo no cambian.
router.patch('/:id', ...leaders, (req, res) => {
  const t = visibleToque(req.params.id, req.user);
  if (!t) return res.status(404).json({ error: 'Toque no encontrado' });
  if (t.status !== 'scheduled') return res.status(409).json({ error: 'Solo se pueden editar toques programados' });
  const out = validate(req.body || {}, t, req.user);
  if (out.error) return res.status(400).json({ error: out.error });
  const v = out.value;
  const r = db.prepare(`
    UPDATE seguimiento_toques
       SET name=?, window_days=?, bom_date=?, send_at=?, weekdays=?, send_time=?, days_before=?, subject=?, body=?,
           content_mode=?, preset_id=?, ev_hora=?, ev_lugar=?, ev_duracion=?, ev_pago=?, reply_mode=?
     WHERE id=? AND status='scheduled'
  `).run(v.name, v.window_days, v.bom_date, v.send_at, v.weekdays, v.send_time, v.days_before, v.subject, v.body,
    v.content_mode, v.preset_id, v.ev_hora, v.ev_lugar, v.ev_duracion, v.ev_pago, v.reply_mode, t.id);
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

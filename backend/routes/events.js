const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { STAGES, SCANNABLE_STAGES, nextStageAfterScan, STAGE_LABELS } = require('../utils/stages');
const { eventHappensToday, dayOfWeekLabel, DAYS_ES, DAYS, getISOWeek, dayOfWeekKey, nextOccurrenceForWeeklyEvent, nextOccurrencesForWeeklyEvent } = require('../utils/calendar');
const { localDate, localTime } = require('../utils/tz');
const wg = require('../utils/wg');
const colors = require('../utils/colors');
const gam = require('../utils/gamification');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const activeOnly = req.query.active_only === 'true';
  const todayOnly = req.query.today === 'true';

  // Filtro por sistema:
  //   lider_supremo → ve TODOS los eventos (todos los sistemas + globales), sin excepción.
  //   resto         → eventos de su propio sistema + globales (system_id IS NULL),
  //                    salvo que su sistema haya "eliminado de su vista" ese global
  //                    puntual (event_hidden_for_system) — eso no afecta a otros sistemas.
  let scopeSql = '';
  const params = [];
  if (req.user.role !== 'lider_supremo') {
    scopeSql = ` AND (
      system_id = ?
      OR (system_id IS NULL AND id NOT IN (
        SELECT event_id FROM event_hidden_for_system WHERE system_id = ?
      ))
    )`;
    params.push(req.user.system_id, req.user.system_id);
  }

  const base = activeOnly
    ? `SELECT * FROM events WHERE active = 1 ${scopeSql} ORDER BY date DESC, id DESC`
    : `SELECT * FROM events WHERE 1=1 ${scopeSql} ORDER BY active DESC, date DESC, id DESC`;
  let events = db.prepare(base).all(...params);
  if (todayOnly) events = events.filter((ev) => eventHappensToday(ev));

  // Decorar con label legible de día
  events = events.map((ev) => ({
    ...ev,
    recurrence_days_label: ev.recurrence_days
      ? ev.recurrence_days.split(',').map((d) => DAYS_ES[d.trim()] || d.trim()).join(', ')
      : null,
  }));

  res.json({
    events,
    stages: STAGES,
    scannable_stages: SCANNABLE_STAGES,
    stage_labels: STAGE_LABELS,
    today_label: dayOfWeekLabel(),
  });
});

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

router.post('/', requireAuth, requireRole('lider_supremo', 'system_leader', 'module_leader'), (req, res) => {
  const { name, stage_target, date, recurrence_type, recurrence_days, system_id, wg_session, event_time } = req.body || {};
  if (!name || !stage_target || !date) return res.status(400).json({ error: 'Faltan campos' });
  if (!SCANNABLE_STAGES.includes(stage_target)) return res.status(400).json({ error: 'Etapa inválida' });
  if (event_time && !TIME_RE.test(event_time)) return res.status(400).json({ error: 'Hora inválida (HH:MM)' });

  // system_id:
  //   lider_supremo → puede crear global (NULL) o específico (envía system_id)
  //   resto         → siempre del sistema propio
  let finalSystemId;
  if (req.user.role === 'lider_supremo') {
    finalSystemId = system_id === null ? null : (system_id ? parseInt(system_id, 10) : null);
  } else {
    finalSystemId = req.user.system_id;
  }
  const wgs = (wg_session != null && wg_session !== '') ? parseInt(wg_session, 10) : null;

  const info = db.prepare(`
    INSERT INTO events (name, stage_target, date, recurrence_type, recurrence_days, system_id, wg_session, event_time)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, stage_target, date, recurrence_type || 'one_time', recurrence_days || null, finalSystemId, wgs, event_time || null);
  res.status(201).json({ event: db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid) });
});

router.patch('/:id', requireAuth, requireRole('lider_supremo', 'system_leader', 'module_leader'), (req, res) => {
  const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Evento no encontrado' });
  // Scope: lider_supremo edita cualquiera; resto solo eventos de su propio
  // sistema (los huérfanos/globales con system_id NULL quedan fuera de su alcance).
  if (req.user.role !== 'lider_supremo' && existing.system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Fuera de tu sistema' });
  }

  const { name, stage_target, date, active, recurrence_type, recurrence_days, wg_session, event_time } = req.body || {};
  const fields = [], values = [];
  if (name !== undefined)            { fields.push('name = ?');            values.push(name); }
  if (stage_target !== undefined) {
    if (!SCANNABLE_STAGES.includes(stage_target)) return res.status(400).json({ error: 'Etapa inválida' });
    fields.push('stage_target = ?'); values.push(stage_target);
  }
  if (date !== undefined)            { fields.push('date = ?');            values.push(date); }
  if (active !== undefined)          { fields.push('active = ?');          values.push(active ? 1 : 0); }
  if (recurrence_type !== undefined) { fields.push('recurrence_type = ?'); values.push(recurrence_type); }
  if (recurrence_days !== undefined) { fields.push('recurrence_days = ?'); values.push(recurrence_days || null); }
  if (event_time !== undefined) {
    if (event_time && !TIME_RE.test(event_time)) return res.status(400).json({ error: 'Hora inválida (HH:MM)' });
    fields.push('event_time = ?'); values.push(event_time || null);
  }
  if (wg_session !== undefined) {
    const v = (wg_session === null || wg_session === '') ? null : parseInt(wg_session, 10);
    fields.push('wg_session = ?'); values.push(v);
  }
  if (!fields.length) return res.status(400).json({ error: 'Sin campos' });
  values.push(req.params.id);
  db.prepare(`UPDATE events SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  res.json({ event: db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) });
});

router.delete('/:id', requireAuth, requireRole('lider_supremo', 'system_leader'), (req, res) => {
  const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Evento no encontrado' });

  if (req.user.role === 'lider_supremo') {
    db.prepare('DELETE FROM events WHERE id = ?').run(req.params.id);
    return res.json({ ok: true });
  }

  // system_leader:
  //   - evento de OTRO sistema → prohibido.
  //   - evento global (system_id NULL) → NO se borra ni se oculta para otros
  //     sistemas; solo se registra que SU sistema ya no quiere verlo.
  //   - evento de SU PROPIO sistema → es suyo, se borra de verdad.
  if (existing.system_id !== null && existing.system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Fuera de tu sistema' });
  }
  if (existing.system_id === null) {
    db.prepare(`
      INSERT OR IGNORE INTO event_hidden_for_system (event_id, system_id, hidden_by)
      VALUES (?, ?, ?)
    `).run(existing.id, req.user.system_id, req.user.id);
    return res.json({ ok: true, hidden_only: true });
  }
  db.prepare('DELETE FROM events WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Etapas de boleto en las que el líder elige a cuál B.I.T próximo asistirá el invitado.
const BIT_ASSIGNABLE_BOLETO_STAGES = ['BOLETO_PAGO', 'BOLETO_ABONADO', 'BOLETO_NO_PAGO'];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.post('/scan', requireAuth, requireRole('lider_supremo', 'system_leader', 'module_leader', 'productive_leader'), (req, res) => {
  const { event_id, qr_token, amount, bit_assigned_date } = req.body || {};
  if (!event_id || !qr_token) return res.status(400).json({ error: 'event_id y qr_token requeridos' });

  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(event_id);
  if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
  // Solo se escanea con eventos propios del sistema (o generales): nadie avanza invitados usando eventos de otro sistema.
  if (req.user.role !== 'lider_supremo' && event.system_id != null && event.system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Ese evento es de otro sistema' });
  }

  const cleanedToken = String(qr_token).trim().split('/').pop();
  const guest = db.prepare(`
    SELECT g.*, u.full_name AS distributor_name, u.system_id AS owner_system_id, m.number AS module_number
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    LEFT JOIN modules m ON m.id = u.module_id
    WHERE g.qr_token = ?
  `).get(cleanedToken);
  if (!guest || (req.user.role !== 'lider_supremo' && guest.owner_system_id != null && guest.owner_system_id !== req.user.system_id)) {
    return res.status(404).json({ error: 'QR inválido o no encontrado' });
  }

  const isWG = event.stage_target === 'WORKING_GROUP';
  // Plan de Trabajo (martes) registra Plan Trabajo Y el primer WG del martes con un solo scan.
  const isPlanTrabajo = event.stage_target === 'PLAN_TRABAJO';

  // Bloquear doble escaneo: si el invitado ya tiene registrada esta etapa en su
  // historial, no permitir un segundo scan del mismo evento. WG queda exento
  // porque su asistencia es recurrente (se rastrea en wg_attendance).
  if (!isWG) {
    const alreadyRegistered = db.prepare(
      `SELECT 1 FROM stage_history WHERE guest_id = ? AND to_stage = ? LIMIT 1`
    ).get(guest.id, event.stage_target);
    if (alreadyRegistered) {
      return res.status(409).json({ error: 'Ya fue registrado en esta etapa.' });
    }
  }

  const newStage = nextStageAfterScan(guest.current_stage, event.stage_target);
  const advanced = newStage !== guest.current_stage;

  if (advanced) {
    db.prepare("UPDATE guests SET current_stage = ?, updated_at = datetime('now') WHERE id = ?")
      .run(newStage, guest.id);
    // Sellar fechas clave al alcanzar cada hito por primera vez (hora local Colombia)
    const today = localDate();
    // BOM: reemplaza la fecha prospectiva (asignada al registrarse) por la fecha
    // real de asistencia. Si el invitado no asistió al B.O.M originalmente asignado
    // y llega a uno posterior, queda correctamente atribuido a ese ("Show" real).
    // El scan a BOM solo ocurre una vez por invitado (bloqueado por alreadyRegistered).
    if (newStage === 'BOM') {
      db.prepare(`UPDATE guests SET bom_assigned_date = ? WHERE id = ?`).run(today, guest.id);
    }
    if (newStage === 'BIT' && !guest.bit_date) {
      db.prepare(`UPDATE guests SET bit_date = ? WHERE id = ?`).run(today, guest.id);
    }
    if (newStage === 'POWER_TALK' && !guest.power_talk_date) {
      db.prepare(`UPDATE guests SET power_talk_date = ? WHERE id = ?`).run(today, guest.id);
    }
  }
  // Monto solo aplica a BOLETO_ABONADO (sub-stage que requiere registrar valor).
  const finalAmount = (event.stage_target === 'BOLETO_ABONADO' && amount != null) ? parseFloat(amount) : null;

  // B.I.T asignado: el líder elige a cuál de los próximos B.I.T asistirá el invitado
  // al escanear un boleto (Pago/Abonado/No Pago). Se guarda en el registro del
  // escaneo y también en el invitado (para el filtro Ciclo B.I.T del Embudo).
  const finalBitAssignedDate = (BIT_ASSIGNABLE_BOLETO_STAGES.includes(event.stage_target)
    && bit_assigned_date && ISO_DATE_RE.test(bit_assigned_date)) ? bit_assigned_date : null;
  if (finalBitAssignedDate) {
    db.prepare(`UPDATE guests SET bit_assigned_date = ? WHERE id = ?`).run(finalBitAssignedDate, guest.id);
  }

  db.prepare(`
    INSERT INTO stage_history (guest_id, from_stage, to_stage, scanned_by, notes, event_id, amount, bit_assigned_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(guest.id, guest.current_stage, advanced ? newStage : guest.current_stage,
         req.user.id, `${advanced ? 'Avance' : 'Re-scan'} en evento: ${event.name}`, event.id, finalAmount, finalBitAssignedDate);

  // Asistencia WG: se registra si el evento es WG O si es Plan Trabajo (1-scan martes).
  let wgInfo = null;
  if (isWG || isPlanTrabajo) {
    const today = new Date();
    const att = wg.recordAttendance({ guestId: guest.id, scannedBy: req.user.id, refDate: today });
    const status = wg.calculateStatus(guest.id);
    wgInfo = {
      attended_date: att.attended_date,
      day_of_week: att.day_of_week,
      day_label: DAYS_ES[att.day_of_week],
      iso_week: att.iso_week,
      already_attended_today: !att.inserted,
      auto_from_plan_trabajo: isPlanTrabajo && !isWG,
      status,
    };
  }

  // Recalcular color tras cualquier scan (avance o re-scan a WG)
  let colorInfo = null;
  try {
    const res = colors.refreshColor(guest.id);
    if (res && res.changed) colorInfo = res;
  } catch (e) { console.error('[scan/color]', e.message); }

  // Gamificación: XP al contactador del guest (distributor_id) cuando hay avance real.
  try {
    if (advanced && newStage === 'BOM') gam.onShowScanned(guest.distributor_id, guest.id);
    if (advanced && newStage === 'BIT') gam.onBitScanned(guest.distributor_id, guest.id);
  } catch (e) { console.error('[scan/gamification]', e.message); }

  const updated = db.prepare('SELECT * FROM guests WHERE id = ?').get(guest.id);
  res.json({
    ok: true, advanced,
    guest: updated,
    previous_stage: guest.current_stage,
    new_stage: updated.current_stage,
    event,
    wg: wgInfo,
    color_changed: colorInfo,
  });
});

// Próximas 4 fechas del B.I.T activo (autenticado — lo consume el Scanner al
// escanear un boleto, para que el líder elija a cuál asistirá el invitado).
// Prioriza el B.I.T del sistema del actor; cae a un B.I.T global si no hay uno propio.
router.get('/next-bit-dates', requireAuth, (req, res) => {
  const systemId = req.user.system_id;
  let ev;
  if (systemId) {
    ev = db.prepare(`
      SELECT recurrence_days FROM events
       WHERE stage_target = 'BIT' AND active = 1 AND recurrence_type = 'weekly'
         AND (system_id = ? OR system_id IS NULL)
       ORDER BY (system_id IS NULL) ASC, id ASC
       LIMIT 1
    `).get(systemId);
  } else {
    ev = db.prepare(`
      SELECT recurrence_days FROM events
       WHERE stage_target = 'BIT' AND active = 1 AND recurrence_type = 'weekly'
       ORDER BY (system_id IS NULL) DESC, id ASC
       LIMIT 1
    `).get();
  }
  if (!ev || !ev.recurrence_days) return res.json({ dates: [] });
  res.json({ dates: nextOccurrencesForWeeklyEvent(ev.recurrence_days, 4, new Date()) });
});

router.get('/scan/today-count', requireAuth, (req, res) => {
  const today = localDate();
  const row = db.prepare(`
    SELECT COUNT(*) AS c FROM stage_history
    WHERE scanned_by = ? AND date(scanned_at, '-5 hours') = ?
  `).get(req.user.id, today);
  res.json({ count: row.c });
});

// Próximo B.O.M activo (público — lo consume el landing para mostrar al invitado).
// El landing está fuera del flujo autenticado, así que NO usamos requireAuth aquí.
// Para que sea verdaderamente público hay que registrarlo en server.js antes del gate.
router.get('/next-bom-public', (req, res) => {
  // El landing pasa ?ref=CODIGO del invitador. Resolvemos su system_id para
  // mostrar SOLO el B.O.M del sistema correcto (sin cruzar oficinas).
  const ref = req.query.ref ? String(req.query.ref).toUpperCase().trim() : null;
  let systemId = null;
  if (ref) {
    const contactor = db.prepare('SELECT system_id FROM users WHERE distributor_code = ?').get(ref);
    if (contactor) systemId = contactor.system_id;
  }

  // ?bom=YYYY-MM-DD (nuevo, opcional): el invitado viene de un link donde el
  // invitador ya eligió una fecha específica desde Mi Perfil. En vez de
  // calcular "la próxima", se confirma y describe ESA fecha puntual (con su
  // hora real, si está configurada). Sin este parámetro el endpoint se
  // comporta exactamente igual que antes — no se toca ese camino.
  const bomParam = req.query.bom && /^\d{4}-\d{2}-\d{2}$/.test(req.query.bom) ? req.query.bom : null;
  if (bomParam) {
    const dayKey = DAYS[new Date(bomParam + 'T00:00:00Z').getUTCDay()];
    const candidates = systemId
      ? db.prepare(`
          SELECT name, recurrence_days, system_id, event_time FROM events
           WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
             AND (system_id = ? OR system_id IS NULL)
           ORDER BY (system_id IS NULL) ASC, id ASC
        `).all(systemId)
      : db.prepare(`
          SELECT name, recurrence_days, system_id, event_time FROM events
           WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
           ORDER BY (system_id IS NULL) DESC, id ASC
        `).all();
    const match = candidates.find((c) =>
      c.recurrence_days && c.recurrence_days.split(',').map((s) => s.trim().toLowerCase()).includes(dayKey)
    );
    if (!match) return res.status(404).json({ error: 'Fecha de B.O.M inválida o vencida' });
    return res.json({
      date: bomParam,
      day_of_week: dayKey,
      day_label: DAYS_ES[dayKey],
      event_time: match.event_time || null,
      name: match.name,
      system_id: match.system_id,
      iso: bomParam,
    });
  }

  // Si hay sistema → buscar BOM de ese sistema; fallback a evento global (system_id IS NULL).
  // Sin ref → usa el primer BOM global o, si no hay, cualquier BOM activo.
  let ev;
  if (systemId) {
    ev = db.prepare(`
      SELECT recurrence_days, system_id FROM events
       WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
         AND (system_id = ? OR system_id IS NULL)
       ORDER BY (system_id IS NULL) ASC, id ASC
       LIMIT 1
    `).get(systemId);
  } else {
    ev = db.prepare(`
      SELECT recurrence_days, system_id FROM events
       WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
       ORDER BY (system_id IS NULL) DESC, id ASC
       LIMIT 1
    `).get();
  }

  if (!ev || !ev.recurrence_days) {
    return res.status(404).json({ error: 'Sin B.O.M activo' });
  }
  const date = nextOccurrenceForWeeklyEvent(ev.recurrence_days, new Date());
  if (!date) return res.status(404).json({ error: 'Sin próxima ocurrencia' });
  const d = new Date(date + 'T00:00:00Z');
  const dayKey = DAYS[d.getUTCDay()];
  res.json({
    date,
    day_of_week: dayKey,
    day_label: DAYS_ES[dayKey],
    system_id: ev.system_id,
    iso: date,
  });
});

// GET /api/events/next-bom-dates — próximas N (default 3) ocurrencias de
// TODOS los B.O.M activos (recurrentes semanales) del sistema del actor,
// combinadas y ordenadas por fecha. Si la ocurrencia es HOY y ya tiene
// event_time configurada y esa hora ya pasó, se excluye. Para Mi Perfil:
// el usuario elige una fecha puntual para su link de registro.
router.get('/next-bom-dates', requireAuth, (req, res) => {
  const count = Math.min(parseInt(req.query.count, 10) || 3, 10);
  const systemId = req.user.system_id;

  const evs = systemId
    ? db.prepare(`
        SELECT id, name, recurrence_days, event_time FROM events
         WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
           AND (system_id = ? OR system_id IS NULL)
      `).all(systemId)
    : db.prepare(`
        SELECT id, name, recurrence_days, event_time FROM events
         WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
      `).all();

  const today = localDate();
  const nowHHMM = localTime();
  const candidates = [];
  for (const ev of evs) {
    if (!ev.recurrence_days) continue;
    // Se piden de más (count) por evento — luego se combinan y se recorta.
    // +1 de colchón: si la ocurrencia de hoy se excluye por hora ya pasada,
    // igual se completan las `count` fechas pedidas en vez de quedar corto.
    for (const date of nextOccurrencesForWeeklyEvent(ev.recurrence_days, count + 1, new Date())) {
      // Si la ocurrencia es HOY y ya pasó su hora configurada, no aparece.
      if (date === today && ev.event_time && ev.event_time <= nowHHMM) continue;
      candidates.push({ date, event_id: ev.id, name: ev.name, event_time: ev.event_time || null });
    }
  }
  candidates.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.event_time && b.event_time) return a.event_time < b.event_time ? -1 : 1;
    return 0;
  });

  const dates = candidates.slice(0, count).map((c) => {
    const dayKey = DAYS[new Date(c.date + 'T00:00:00Z').getUTCDay()];
    return { ...c, day_of_week: dayKey, day_label: DAYS_ES[dayKey] };
  });
  res.json({ dates });
});

module.exports = router;

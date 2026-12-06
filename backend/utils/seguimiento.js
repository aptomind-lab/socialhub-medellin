// Seguimiento: correos programados ("toques") para empujar a los books por el embudo.
//
// Cada toque tiene una audiencia (etapa del embudo) y un grupo (segment):
//
//   RECORDATORIO del próximo evento (segment = 'upcoming'):
//     bom         → books asignados a ESE B.O.M (por su fecha) y aún en REGISTRO.
//     bit_ticket  → con boleto Pago/Abonado asignado al próximo B.I.T (o, sin fecha asignada,
//                   conseguido desde el B.I.T anterior) y aún sin show al B.I.T.
//     power_talk  → con show al B.I.T desde el Power Talk anterior, aún sin pasar a Power Talk.
//
//   RETARGETING (ventana de 7 o 14 días hacia atrás):
//     bom:noshow         → asignados a un B.O.M ya pasado, sin show.
//     bit_ticket:noshow  → con boleto pago/abonado cuyo B.I.T ya pasó y no hicieron show.
//     power_talk:noshow  → hicieron B.I.T y se perdieron el Power Talk que les tocaba.
//     bit_ticket:nopago  → se llevaron un boleto No Pago y no lo han pagado.
//     bit_ticket:abonado → abonaron el boleto y falta el saldo.
//
// Programación: una vez (fecha y hora) o repetitivo (días de la semana + hora). Los destinatarios
// se resuelven al momento de enviar, siempre dentro del alcance de quien creó el toque
// (scopeUsersClause); entran los books nuevos y se omiten los que ya avanzaron o se dieron de baja.
//
// Tope por persona (suma de todos sus toques): recordatorios hasta 3 en 48 h; retargeting
// hasta 2 por día. Si se alcanza, ese book se omite en este envío.
const db = require('../db');
const { scopeUsersClause } = require('../middleware/auth');
const { sendViaResend } = require('./email');
const { TZ_OFFSET_HOURS, localDate, localTime } = require('./tz');
const B = require('./brand');
const SA = require('./sysadmin');
const { nextOccurrencesForWeeklyEvent, DAYS } = require('./calendar');
const { PRESETS } = require('./seguimiento_presets');

const LEADER_ROLES = ['lider_supremo', 'system_leader', 'module_leader'];
// El correo nunca lleva el nombre del líder (va como marca SHM). {lider} ya no se ofrece; los toques
// antiguos que lo usaban se envían con esa línea omitida.
const BASE_VARS = ['nombre', 'nombre_completo'];
const EVENT_VARS = ['hora', 'lugar', 'duracion']; // datos del evento que escribe quien crea el toque
const PAID_OR_LATER = ['BOLETO_PAGO', 'BOLETO_ABONADO', 'BIT', 'POWER_TALK', 'PLAN_TRABAJO', 'FIRMADO'];

// Catálogo de grupos. key = `${audience}:${segment}`.
const SEGMENTS = {
  'bom:upcoming': {
    audience: 'bom', segment: 'upcoming', retarget: false,
    label: 'Registrados para un B.O.M que aún no hacen show',
    short: 'Pendientes de B.O.M',
    vars: [...BASE_VARS, 'fecha_bom', ...EVENT_VARS],
    success_stage: 'BOM',
  },
  'bit_ticket:upcoming': {
    audience: 'bit_ticket', segment: 'upcoming', retarget: false,
    label: 'Con boleto para el próximo B.I.T, aún sin show al B.I.T',
    short: 'Boleto B.I.T pendiente',
    vars: [...BASE_VARS, 'fecha_bit', ...EVENT_VARS],
    success_stage: 'BIT',
  },
  'power_talk:upcoming': {
    audience: 'power_talk', segment: 'upcoming', retarget: false,
    label: 'Hicieron show al B.I.T, aún sin pasar a Power Talk',
    short: 'B.I.T → Power Talk',
    vars: [...BASE_VARS, 'fecha_pt', ...EVENT_VARS],
    success_stage: 'POWER_TALK',
  },
  'bom:noshow': {
    audience: 'bom', segment: 'noshow', retarget: true,
    label: 'No hicieron show al B.O.M',
    short: 'No-show B.O.M',
    vars: [...BASE_VARS, 'fecha_perdida', 'fecha_bom', ...EVENT_VARS],
    recovery: { stages: ['BOM'], days: 14 },
  },
  'bit_ticket:noshow': {
    audience: 'bit_ticket', segment: 'noshow', retarget: true,
    label: 'Con boleto pago/abonado que no hicieron show al B.I.T',
    short: 'No-show B.I.T',
    vars: [...BASE_VARS, 'fecha_perdida', 'fecha_bit', ...EVENT_VARS],
    recovery: { stages: ['BIT'], days: 14 },
  },
  'power_talk:noshow': {
    audience: 'power_talk', segment: 'noshow', retarget: true,
    label: 'No hicieron show al Power Talk',
    short: 'No-show Power Talk',
    vars: [...BASE_VARS, 'fecha_perdida', 'fecha_pt', ...EVENT_VARS],
    recovery: { stages: ['POWER_TALK'], days: 14 },
  },
  'bit_ticket:nopago': {
    audience: 'bit_ticket', segment: 'nopago', retarget: true,
    label: 'Boleto sin pagar',
    short: 'Boleto sin pagar',
    vars: [...BASE_VARS, 'fecha_bit', 'datos_pago', ...EVENT_VARS],
    recovery: { stages: PAID_OR_LATER, days: 7 },
  },
  'bit_ticket:abonado': {
    audience: 'bit_ticket', segment: 'abonado', retarget: true,
    label: 'Abonaron el boleto y falta el saldo',
    short: 'Boleto abonado',
    // abono = total abonado hasta hoy · precio_boleto = precio del boleto del sistema · saldo = lo que falta para completarlo
    vars: [...BASE_VARS, 'abono', 'precio_boleto', 'saldo', 'fecha_bit', 'datos_pago', ...EVENT_VARS],
    recovery: { stages: ['BOLETO_PAGO', 'BIT', 'POWER_TALK', 'PLAN_TRABAJO', 'FIRMADO'], days: 7 },
  },
};
const getSegment = (audience, segment) => SEGMENTS[`${audience}:${segment || 'upcoming'}`] || null;
// Eventos de Eventos que corresponden a cada audiencia.
const EVENT_STAGE = { bom: 'BOM', bit_ticket: 'BIT', power_talk: 'POWER_TALK' };
const AUDIENCES = Object.fromEntries(['bom', 'bit_ticket', 'power_talk'].map((a) => [a, { ...SEGMENTS[`${a}:upcoming`], event_stage: EVENT_STAGE[a] }]));

const CONTENT_MODES = ['custom', 'preset', 'ab'];
const WINDOW_OPTIONS = [7, 14];
const CAPS = {
  reminder: { hours: 48, max: 3, label: 'recordatorios: hasta 3 en 48 horas' },
  retarget: { hours: 24, max: 2, label: 'retargeting: hasta 2 por día' },
};
const SEND_GAP_MS = 600; // Resend permite ~2 req/s

function ensureSchema() {
  // Esquema anterior (sin audiencia): si está vacío se recrea con el nuevo.
  const cols = db.prepare('PRAGMA table_info(seguimiento_toques)').all();
  if (cols.length && !cols.some((c) => c.name === 'audience')) {
    const n = db.prepare('SELECT COUNT(*) AS c FROM seguimiento_toques').get().c;
    if (n === 0) db.exec('DROP TABLE IF EXISTS seguimiento_envios; DROP TABLE seguimiento_toques;');
    else console.warn('[seguimiento] esquema antiguo con datos: no se migró automáticamente');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS seguimiento_toques (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT    NOT NULL,
      audience     TEXT    NOT NULL DEFAULT 'bom' CHECK (audience IN ('bom','bit_ticket','power_talk')),
      recurring    INTEGER NOT NULL DEFAULT 0,
      bom_date     TEXT,
      send_at      TEXT    NOT NULL,
      weekdays     TEXT,
      send_time    TEXT,
      days_before  INTEGER NOT NULL DEFAULT 0,
      subject      TEXT    NOT NULL,
      body         TEXT    NOT NULL,
      status       TEXT    NOT NULL DEFAULT 'scheduled'
                   CHECK (status IN ('scheduled','sending','sent','cancelled')),
      created_by   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
      sent_at      TEXT,
      last_run_at  TEXT,
      runs_count   INTEGER NOT NULL DEFAULT 0,
      sent_count   INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_toques_due ON seguimiento_toques(status, send_at);
    CREATE INDEX IF NOT EXISTS idx_toques_creator ON seguimiento_toques(created_by);

    CREATE TABLE IF NOT EXISTS seguimiento_envios (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      toque_id   INTEGER NOT NULL REFERENCES seguimiento_toques(id) ON DELETE CASCADE,
      guest_id   INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
      occurrence TEXT    NOT NULL DEFAULT '',
      email      TEXT    NOT NULL,
      status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
      error      TEXT,
      resend_id  TEXT,
      sent_at    TEXT,
      UNIQUE(toque_id, guest_id, occurrence)
    );
    CREATE INDEX IF NOT EXISTS idx_envios_toque ON seguimiento_envios(toque_id);

    CREATE TABLE IF NOT EXISTS seguimiento_bajas (
      email      TEXT PRIMARY KEY,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Correos preestablecidos (A/B/C + recordatorio R + retargeting). El Líder Supremo puede
    -- desactivar versiones; no se borran para conservar el historial.
    CREATE TABLE IF NOT EXISTS seguimiento_presets (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      audience TEXT    NOT NULL CHECK (audience IN ('bom','bit_ticket','power_talk')),
      variant  TEXT    NOT NULL,
      label    TEXT    NOT NULL,
      subject  TEXT    NOT NULL,
      body     TEXT    NOT NULL,
      in_ab    INTEGER NOT NULL DEFAULT 1,
      active   INTEGER NOT NULL DEFAULT 1,
      UNIQUE(audience, variant)
    );

    -- Avisos de Resend (entregado, rebote, spam, apertura, clic). svix_id evita procesar dos veces el mismo aviso.
    CREATE TABLE IF NOT EXISTS seguimiento_eventos (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      svix_id    TEXT UNIQUE,
      envio_id   INTEGER REFERENCES seguimiento_envios(id) ON DELETE SET NULL,
      resend_id  TEXT,
      type       TEXT NOT NULL,
      email      TEXT,
      detail     TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_seg_eventos_envio ON seguimiento_eventos(envio_id);
  `);

  // Columnas añadidas después de la primera versión (aditivas, seguras en producción).
  const addColumn = (table, col, ddl) => {
    const cols2 = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols2.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  };
  addColumn('seguimiento_toques', 'content_mode', "TEXT NOT NULL DEFAULT 'custom'"); // custom | preset | ab
  addColumn('seguimiento_toques', 'preset_id', 'INTEGER');
  addColumn('seguimiento_toques', 'ev_hora', 'TEXT');
  addColumn('seguimiento_toques', 'ev_lugar', 'TEXT');
  addColumn('seguimiento_toques', 'ev_duracion', 'TEXT');
  addColumn('seguimiento_toques', 'segment', "TEXT NOT NULL DEFAULT 'upcoming'"); // upcoming | noshow | nopago | abonado
  addColumn('seguimiento_toques', 'window_days', 'INTEGER NOT NULL DEFAULT 14');   // retargeting: 7 | 14
  addColumn('seguimiento_toques', 'ev_pago', 'TEXT');                              // datos de pago (opcional)
  addColumn('seguimiento_toques', 'tz_offset', 'INTEGER NOT NULL DEFAULT -5');    // huso del país del creador (horas)
  addColumn('seguimiento_toques', 'skipped_count', 'INTEGER NOT NULL DEFAULT 0');  // omitidos por el tope
  addColumn('seguimiento_toques', 'reply_mode', "TEXT NOT NULL DEFAULT 'creator'"); // a quién llegan las respuestas
  addColumn('seguimiento_envios', 'variant', 'TEXT');      // A/B/C/R/NA..., NULL = texto propio
  addColumn('seguimiento_envios', 'preset_id', 'INTEGER');
  addColumn('seguimiento_envios', 'event_date', 'TEXT');   // fecha del evento al que se les invitó
  addColumn('seguimiento_envios', 'queued_at', 'TEXT');    // cuándo se registró el envío (para el tope)
  addColumn('seguimiento_envios', 'delivered_at', 'TEXT');
  addColumn('seguimiento_envios', 'bounced_at', 'TEXT');
  addColumn('seguimiento_envios', 'bounce_type', 'TEXT');
  addColumn('seguimiento_envios', 'complained_at', 'TEXT');
  addColumn('seguimiento_envios', 'opened_at', 'TEXT');
  addColumn('seguimiento_envios', 'open_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('seguimiento_envios', 'clicked_at', 'TEXT');
  addColumn('seguimiento_envios', 'click_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('seguimiento_presets', 'segment', "TEXT NOT NULL DEFAULT 'upcoming'");
  addColumn('seguimiento_bajas', 'reason', 'TEXT');        // baja | rebote | queja
  db.exec('CREATE INDEX IF NOT EXISTS idx_envios_resend ON seguimiento_envios(resend_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_envios_guest ON seguimiento_envios(guest_id)');

  // Siembra de presets: solo los que no existan (no pisa ediciones ni desactivaciones).
  const seed = db.prepare(`
    INSERT OR IGNORE INTO seguimiento_presets (audience, variant, label, subject, body, in_ab, segment)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  PRESETS.forEach((p) => seed.run(p.audience, p.variant, p.label, p.subject, p.body, p.in_ab, p.segment));

  // Correcciones de redacción: se actualiza el texto solo de las versiones que todavía
  // no se han enviado a nadie. Una vez usada, su texto queda congelado para no alterar
  // la comparación de la prueba A/B.
  const refresh = db.prepare(`
    UPDATE seguimiento_presets SET label = ?, subject = ?, body = ?, segment = ?
    WHERE audience = ? AND variant = ?
      AND (subject != ? OR body != ? OR label != ? OR segment != ?)
      AND NOT EXISTS (SELECT 1 FROM seguimiento_envios e WHERE e.preset_id = seguimiento_presets.id)
  `);
  PRESETS.forEach((p) => refresh.run(
    p.label, p.subject, p.body, p.segment, p.audience, p.variant, p.subject, p.body, p.label, p.segment,
  ));
}
ensureSchema();

// ─────── Fechas (hora local del país del sistema; por defecto Colombia UTC-5) ───────
// `tz` = horas respecto a UTC (Colombia -5, México -6). Los nombres *Colombia* se conservan por compatibilidad.
// 'YYYY-MM-DDTHH:MM' en hora Colombia → 'YYYY-MM-DD HH:MM:SS' UTC (formato de datetime('now')).
function colombiaLocalToUtc(local, tz = TZ_OFFSET_HOURS) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - tz * 3600 * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
// 'YYYY-MM-DD HH:MM:SS' UTC → 'YYYY-MM-DDTHH:MM' hora Colombia.
function utcToColombiaLocal(utc, tz = TZ_OFFSET_HOURS) {
  if (!utc) return null;
  const d = new Date(String(utc).replace(' ', 'T') + 'Z');
  return new Date(d.getTime() + tz * 3600 * 1000).toISOString().slice(0, 16);
}
function formatBomDate(iso) {
  return new Intl.DateTimeFormat('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(iso + 'T00:00:00Z'));
}
const ymdAdd = (ymd, n) => {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekdayOf = (ymd) => new Date(ymd + 'T00:00:00Z').getUTCDay(); // 0=domingo

// Próximo envío de un toque repetitivo posterior a `after`.
//   recordatorio de B.O.M → para cada B.O.M (fecha D) cuyo día esté elegido, el envío es
//                           `days_before` días antes de D a la hora indicada; devuelve también D.
//   los demás             → cada día elegido a la hora indicada.
function computeNextRun({ audience, segment, weekdays, send_time, days_before, tz = TZ_OFFSET_HOURS }, after = new Date()) {
  const tiedToBom = audience === 'bom' && (segment || 'upcoming') === 'upcoming';
  const afterUtc = after.toISOString().slice(0, 19).replace('T', ' ');
  const start = localDate(after, tz);
  const horizon = tiedToBom ? 60 : 21;
  for (let i = 0; i <= horizon; i++) {
    const day = ymdAdd(start, i);
    if (!weekdays.includes(weekdayOf(day))) continue;
    const fireDay = tiedToBom ? ymdAdd(day, -(days_before || 0)) : day;
    const fire = colombiaLocalToUtc(`${fireDay}T${send_time}`, tz);
    if (fire && fire > afterUtc) return { send_at: fire, bom_date: tiedToBom ? day : null };
  }
  return null;
}

// ─────── Plantilla ───────
function unknownVars(text, allowed) {
  const bad = new Set();
  String(text || '').replace(/\{(\w+)\}/g, (m, v) => { if (!allowed.includes(v)) bad.add(v); return m; });
  return [...bad];
}
// Reemplaza {variables}. En el cuerpo (dropEmpty) una línea cuya variable quedó vacía se
// omite entera (p. ej. la línea de "datos de pago" si el líder no los escribió).
function renderText(text, vars, { dropEmpty = false } = {}) {
  if (!dropEmpty) return String(text || '').replace(/\{(\w+)\}/g, (m, v) => (v in vars ? vars[v] : m));
  const out = [];
  for (const line of String(text || '').split('\n')) {
    let drop = false;
    const rendered = line.replace(/\{(\w+)\}/g, (m, v) => {
      if (!(v in vars)) return m;
      if (vars[v] === '') drop = true;
      return vars[v];
    });
    if (!drop) out.push(rendered);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
// Variables {x} que usa un texto.
function usedVars(...texts) {
  const used = new Set();
  texts.forEach((t) => String(t || '').replace(/\{(\w+)\}/g, (m, v) => { used.add(v); return m; }));
  return used;
}
// '19:00' → '7:00 p. m.'
function fmtHora(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm || '');
  if (!m) return '';
  let h = +m[1];
  const suf = h >= 12 ? 'p. m.' : 'a. m.';
  h = h % 12 || 12;
  return `${h}:${m[2]} ${suf}`;
}
// Dinero con la moneda del país del sistema (por defecto COP).
function formatMoney(n, brand) { return B.formatMoney(n, brand); }
const formatCOP = (n) => B.formatMoney(n, B.COUNTRIES.CO);

// ─────── Eventos (sección Eventos) ───────
// Eventos activos de la etapa de la audiencia (los de su sistema + los globales que no haya ocultado).
function eventsFor(audience, systemId) {
  const stage = EVENT_STAGE[audience];
  if (!stage) return [];
  try {
    return systemId == null
      ? db.prepare('SELECT * FROM events WHERE stage_target = ? AND active = 1').all(stage)
      : db.prepare(`
          SELECT * FROM events
          WHERE stage_target = ? AND active = 1
            AND (system_id = ? OR (system_id IS NULL AND id NOT IN (
              SELECT event_id FROM event_hidden_for_system WHERE system_id = ?)))
        `).all(stage, systemId, systemId);
  } catch (e) {
    return db.prepare('SELECT * FROM events WHERE stage_target = ? AND active = 1').all(stage);
  }
}

// Días de la semana (0=domingo) en que hay evento activo de esa etapa (solo semanales).
function eventWeekdays(audience, systemId) {
  const days = new Set();
  eventsFor(audience, systemId).forEach((ev) => {
    if (ev.recurrence_type === 'weekly' && ev.recurrence_days) {
      ev.recurrence_days.split(',').forEach((d) => {
        const i = DAYS.indexOf(d.trim().toLowerCase());
        if (i >= 0) days.add(i);
      });
    }
  });
  return [...days].sort((a, b) => a - b);
}

// Ocurrencia anterior de un evento semanal respecto a `dateIso` (o null si no es semanal).
function prevOccurrence(ev, dateIso) {
  if (ev && ev.recurrence_type === 'weekly' && ev.recurrence_days) {
    const days = ev.recurrence_days.split(',').map((s) => s.trim().toLowerCase());
    for (let i = 1; i <= 14; i++) {
      const d = ymdAdd(dateIso, -i);
      if (days.includes(DAYS[weekdayOf(d)])) return d;
    }
  }
  return null;
}

// Próxima fecha (y hora) del evento de la etapa de la audiencia, según Eventos.
// Las variables {fecha_bit} / {fecha_pt} / la hora sugerida salen de aquí. { date, time, ev } o null.
function nextEvent(audience, systemId, after = new Date(), tz = TZ_OFFSET_HOURS) {
  if (!EVENT_STAGE[audience]) return null;
  const events = eventsFor(audience, systemId);
  const today = localDate(after, tz);
  const nowHHMM = localTime(after, tz);
  const ref = new Date(today + 'T00:00:00Z');
  let best = null;
  for (const ev of events) {
    let dates = [];
    if (ev.recurrence_type === 'weekly' && ev.recurrence_days) {
      dates = nextOccurrencesForWeeklyEvent(ev.recurrence_days, 2, ref);
    } else if (ev.date && ev.date >= today) {
      dates = [ev.date];
    }
    // Si el evento es hoy pero su hora ya pasó, el próximo es el siguiente.
    const d = dates.find((x) => !(x === today && ev.event_time && ev.event_time <= nowHHMM));
    if (d && (!best || d < best.date)) best = { date: d, time: ev.event_time || null, ev };
  }
  return best;
}

// Última ocurrencia del evento ANTERIOR a `beforeDate` (para el retargeting). { date, ev } o null.
function lastEvent(audience, systemId, beforeDate) {
  let best = null;
  for (const ev of eventsFor(audience, systemId)) {
    let d = null;
    if (ev.recurrence_type === 'weekly' && ev.recurrence_days) d = prevOccurrence(ev, beforeDate);
    else if (ev.date && ev.date < beforeDate) d = ev.date;
    if (d && (!best || d > best.date)) best = { date: d, ev };
  }
  return best;
}

// Ventana de un recordatorio (boleto B.I.T / Power Talk): el próximo evento y la fecha del
// evento anterior. Solo entran quienes llegaron a la etapa DESDE el evento anterior.
function audienceWindow(audience, systemId, after = new Date(), tz = TZ_OFFSET_HOURS) {
  const e = nextEvent(audience, systemId, after, tz);
  if (!e) return null;
  return { eventDate: e.date, since: prevOccurrence(e.ev, e.date) || ymdAdd(e.date, -7) };
}

// ─────── Variables y HTML ───────
function varsFor(guest, toque, leaderName, ctx = {}) {
  const seg = getSegment(toque.audience, toque.segment) || SEGMENTS['bom:upcoming'];
  const full = String(guest.full_name || '').trim();
  const vars = {
    nombre: full.split(/\s+/)[0] || '',
    nombre_completo: full,
    lider: '', // sin nombre del líder en ningún correo
    hora: fmtHora(toque.ev_hora),
    lugar: toque.ev_lugar || '',
    duracion: toque.ev_duracion || '',
    datos_pago: toque.ev_pago || '',
  };
  const fmt = (d) => (d ? formatBomDate(d) : '');
  if (!seg.retarget && toque.audience === 'bom') {
    vars.fecha_bom = fmt(toque.bom_date);
  } else if (toque.audience === 'bom') {
    vars.fecha_bom = fmt(ctx.eventDate);
  }
  if (toque.audience === 'bit_ticket') {
    // Boleto sin pagar / abonado: si ya eligieron a cuál B.I.T irán, esa fecha; si no, el próximo B.I.T.
    const own = ctx.guestBitDate && ctx.guestBitDate >= localDate(new Date(), ctx.tz ?? TZ_OFFSET_HOURS) ? ctx.guestBitDate : null;
    vars.fecha_bit = fmt(['nopago', 'abonado'].includes(toque.segment) ? (own || ctx.eventDate) : ctx.eventDate);
  }
  if (toque.audience === 'power_talk') vars.fecha_pt = fmt(ctx.eventDate);
  vars.fecha_perdida = fmt(ctx.missedDate);
  // Abonados: total abonado, precio del boleto del sistema y cuánto falta para confirmarlo como boleto pago.
  // Si el sistema aún no configuró el precio (o falta el monto del abono), esas líneas se omiten del correo.
  const price = Number(ctx.ticketPrice) > 0 ? Number(ctx.ticketPrice) : null;
  const paid = ctx.abono != null ? Number(ctx.abono) : null;
  vars.abono = paid != null ? formatMoney(paid, ctx.brand) : '';
  vars.precio_boleto = price ? formatMoney(price, ctx.brand) : '';
  vars.saldo = price && paid != null && price - paid > 0 ? formatMoney(price - paid, ctx.brand) : '';
  return vars;
}
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function baseUrl() {
  return (process.env.PUBLIC_BASE_URL || 'https://web-production-5c3eb.up.railway.app').replace(/\/$/, '');
}
function unsubscribeUrl(token) { return `${baseUrl()}/api/seguimiento/baja/${token}`; }

// Texto del enlace: los de mapas se muestran como "Ver ubicación en el mapa" y los
// demás enlaces muy largos como "Abrir enlace". Si es corto, se muestra tal cual.
function linkLabel(url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { /* URL inválida: se muestra tal cual */ }
  const isMap = host === 'maps.app.goo.gl' || host === 'maps.google.com' || /(^|\.)waze\.com$/.test(host)
    || ((host === 'goo.gl' || /(^|\.)google\.[a-z.]+$/.test(host)) && /\/maps/.test(url));
  if (isMap) return 'Ver ubicación en el mapa';
  return url.length > 45 ? 'Abrir enlace' : null;
}
// Escapa el texto y convierte las URL en enlaces (sin arrastrar la puntuación final).
function renderBodyHtml(text) {
  const re = /https?:\/\/[^\s<>"]+/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    let url = m[0];
    let trail = '';
    const t = /[.,;:!?)\]]+$/.exec(url);
    if (t) { trail = t[0]; url = url.slice(0, -trail.length); }
    out += esc(text.slice(last, m.index));
    out += `<a href="${esc(url)}" style="color:#C9A24A;">${esc(linkLabel(url) || url)}</a>${esc(trail)}`;
    last = m.index + m[0].length;
  }
  out += esc(text.slice(last));
  return out.replace(/\r?\n/g, '<br>');
}

function buildHtml(bodyText, { unsubUrl, brandName = B.PLATFORM_NAME, footerNote = '', unsubIntro = 'Si no quieres recibir más recordatorios,' }) {
  const bodyHtml = renderBodyHtml(bodyText);
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><title>${esc(brandName)}</title></head>
<body style="margin:0;padding:0;background:#0B1B2B;font-family:'Helvetica Neue',Arial,sans-serif;color:#F5EFE2;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0B1B2B;padding:32px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0F2236;border:1px solid #C9A24A;border-radius:14px;">
        <tr><td style="padding:28px 36px 0 36px;font-size:11px;letter-spacing:6px;color:#C9A24A;text-transform:uppercase;">${esc(brandName)}</td></tr>
        <tr><td style="padding:18px 36px 8px 36px;font-size:15px;line-height:1.7;color:#E8DFC9;">${bodyHtml}</td></tr>
        <tr><td style="padding:18px 36px 28px 36px;font-size:11px;line-height:1.6;color:#8FA3B8;border-top:1px solid rgba(201,162,74,0.2);">
          ${esc(unsubIntro)} <a href="${unsubUrl}" style="color:#8FA3B8;">haz clic aquí</a>.${footerNote ? `<br><span style="font-size:10px;color:#6F8296;">${esc(footerNote)}</span>` : ''}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// ─────── Audiencias ───────
const LAST_STAGE_SCAN_TZ = (stages, tz = TZ_OFFSET_HOURS) =>
  `date((SELECT MAX(h.scanned_at) FROM stage_history h WHERE h.guest_id = g.id AND h.to_stage IN (${stages.map((s) => `'${s}'`).join(',')})), '${Number(tz)} hours')`;

// Condición SQL de un toque según su grupo. Devuelve { sql, params, missed(row) } o null si
// no se puede dirigir (p. ej. no hay evento activo en Eventos).
function recipientQuery(toque, actor) {
  const seg = getSegment(toque.audience, toque.segment);
  if (!seg) return null;
  const tz = toque.tz_offset ?? TZ_OFFSET_HOURS;
  const today = localDate(new Date(), tz);
  const winStart = ymdAdd(today, -(toque.window_days || 14));
  const sid = actor.system_id;
  const LAST_STAGE_SCAN = (st) => LAST_STAGE_SCAN_TZ(st, tz); // eslint-disable-line no-shadow
  const boletoScan = LAST_STAGE_SCAN(['BOLETO_PAGO', 'BOLETO_ABONADO']);

  switch (`${toque.audience}:${toque.segment || 'upcoming'}`) {
    case 'bom:upcoming':
      return { sql: "g.current_stage = 'REGISTRO' AND g.bom_assigned_date = ?", params: [toque.bom_date], missed: null };

    case 'bit_ticket:upcoming': {
      const w = audienceWindow('bit_ticket', sid, new Date(), tz);
      if (!w) return null;
      // Si el líder asignó el B.I.T al escanear el boleto, manda esa fecha; sin fecha, el boleto reciente.
      return {
        sql: `g.current_stage IN ('BOLETO_PAGO','BOLETO_ABONADO')
              AND (g.bit_assigned_date = ? OR (g.bit_assigned_date IS NULL AND ${boletoScan} >= ?))`,
        params: [w.eventDate, w.since], missed: null,
      };
    }
    case 'power_talk:upcoming': {
      const w = audienceWindow('power_talk', sid, new Date(), tz);
      if (!w) return null;
      return { sql: `g.current_stage = 'BIT' AND ${LAST_STAGE_SCAN(['BIT'])} >= ?`, params: [w.since], missed: null };
    }

    case 'bom:noshow':
      if (!nextEvent('bom', sid, new Date(), tz)) return null; // sin un próximo B.O.M no hay a qué invitarlos
      return {
        sql: "g.current_stage = 'REGISTRO' AND g.bom_assigned_date IS NOT NULL AND g.bom_assigned_date < ? AND g.bom_assigned_date >= ?",
        params: [today, winStart], missed: (r) => r.bom_assigned_date,
      };

    case 'bit_ticket:noshow': {
      if (!nextEvent('bit_ticket', sid, new Date(), tz)) return null;
      const last = lastEvent('bit_ticket', sid, today);
      const lastDate = last ? last.date : null;
      return {
        sql: `g.current_stage IN ('BOLETO_PAGO','BOLETO_ABONADO') AND (
                (g.bit_assigned_date IS NOT NULL AND g.bit_assigned_date < ? AND g.bit_assigned_date >= ?)
                OR (g.bit_assigned_date IS NULL AND ? IS NOT NULL AND ? >= ? AND ${boletoScan} <= ?))`,
        params: [today, winStart, lastDate, lastDate, winStart, lastDate],
        missed: (r) => r.bit_assigned_date || lastDate,
      };
    }
    case 'power_talk:noshow': {
      if (!nextEvent('power_talk', sid, new Date(), tz)) return null;
      const last = lastEvent('power_talk', sid, today);
      if (!last || last.date < winStart) return null;
      const prev = prevOccurrence(last.ev, last.date) || ymdAdd(last.date, -7);
      return {
        sql: `g.current_stage = 'BIT' AND ${LAST_STAGE_SCAN(['BIT'])} >= ? AND ${LAST_STAGE_SCAN(['BIT'])} <= ?`,
        params: [prev, last.date], missed: () => last.date,
      };
    }
    case 'bit_ticket:nopago':
      if (!nextEvent('bit_ticket', sid, new Date(), tz)) return null;
      return { sql: `g.current_stage = 'BOLETO_NO_PAGO' AND ${LAST_STAGE_SCAN(['BOLETO_NO_PAGO'])} >= ?`, params: [winStart], missed: null };
    case 'bit_ticket:abonado':
      if (!nextEvent('bit_ticket', sid, new Date(), tz)) return null;
      return { sql: `g.current_stage = 'BOLETO_ABONADO' AND ${LAST_STAGE_SCAN(['BOLETO_ABONADO'])} >= ?`, params: [winStart], missed: null };
    default:
      return null;
  }
}

// Books del grupo, dentro del alcance de `actor`, sin bajas, un correo por persona.
function recipientsFor(toque, actor) {
  const q = recipientQuery(toque, actor);
  if (!q) return [];
  const scope = scopeUsersClause(actor, 'u');
  const rows = db.prepare(`
    SELECT g.id, g.full_name, g.email, g.qr_token, g.bit_assigned_date, g.bom_assigned_date, u.system_id AS system_id, u.module_id AS module_id,
           (SELECT SUM(h.amount) FROM stage_history h
             WHERE h.guest_id = g.id AND h.to_stage = 'BOLETO_ABONADO' AND h.amount IS NOT NULL) AS abono
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    WHERE ${q.sql}
      AND g.email IS NOT NULL AND g.email != ''
      AND lower(g.email) NOT IN (SELECT email FROM seguimiento_bajas)
      ${scope.sql}
    ORDER BY g.id
  `).all(...q.params, ...scope.params);
  const seen = new Set();
  return rows.filter((r) => {
    const k = r.email.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    r.missed_date = q.missed ? q.missed(r) : null;
    return true;
  });
}
// Cuántos books entrarían hoy en un grupo (para mostrarlo en el formulario).
function segmentCount(audience, segment, actor, windowDays = 14) {
  return recipientsFor({ audience, segment, window_days: windowDays, bom_date: null, tz_offset: B.brandOfSystem(actor.system_id).tz }, actor).length;
}
// "Abonó $X · le faltan $Y" (el saldo solo si el sistema configuró el precio del boleto).
function abonadoDetail(toque, r) {
  if (toque.segment !== 'abonado' || r.abono == null) return '';
  const brand = B.brandOfSystem(r.system_id);
  const price = SA.ticketPriceOf(r.system_id);
  const rest = price ? price - r.abono : 0;
  return `Abonó ${formatMoney(r.abono, brand)}${rest > 0 ? ` · le faltan ${formatMoney(rest, brand)}` : ''}`;
}
// Lista de destinatarios para que el líder la revise antes de programar.
function previewRecipients(toque, actor, limit = 200) {
  const rows = recipientsFor(toque, actor);
  return {
    total: rows.length,
    recipients: rows.slice(0, limit).map((r) => ({
      id: r.id, name: r.full_name, email: r.email,
      detail: r.missed_date ? `Faltó el ${formatBomDate(r.missed_date)}`
        : abonadoDetail(toque, r),
    })),
  };
}

// ─────── Tope por persona ───────
// Recordatorios: hasta 3 en 48 h. Retargeting: hasta 2 en 24 h. Cuenta TODOS los toques de esa persona.
function capReached(guestId, retarget) {
  const cap = retarget ? CAPS.retarget : CAPS.reminder;
  const n = db.prepare(`
    SELECT COUNT(*) AS c FROM seguimiento_envios e
    JOIN seguimiento_toques t ON t.id = e.toque_id
    WHERE e.guest_id = ? AND e.status IN ('pending', 'sent')
      AND COALESCE(e.queued_at, e.sent_at) >= datetime('now', ?)
      AND (CASE WHEN t.segment = 'upcoming' THEN 0 ELSE 1 END) = ?
  `).get(guestId, `-${cap.hours} hours`, retarget ? 1 : 0).c;
  return n >= cap.max;
}

// ─────── Envío ───────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────── Responder a ───────
// El correo sale desde el dominio verificado (noreply@…), pero lleva "Responder a" con el
// correo de un líder: si el book contesta, la respuesta le llega a esa persona.
//   creator        → quien creó el toque.
//   module_leader  → el líder del módulo del distribuidor que invitó a ese book;
//                    si ese módulo no tiene líder con correo, el líder de su sistema; si tampoco, el creador.
const REPLY_MODES = ['creator', 'module_leader'];
const validEmail = (e) => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
function replyResolver(toque, creator) {
  const own = validEmail(creator.email) ? creator.email.trim() : null;
  if (toque.reply_mode !== 'module_leader') return () => own;
  const modQ = db.prepare(`SELECT email FROM users WHERE role = 'module_leader' AND active = 1 AND module_id = ?
                             AND email IS NOT NULL AND email != '' ORDER BY id`);
  const sysQ = db.prepare(`SELECT email FROM users WHERE role = 'system_leader' AND active = 1 AND system_id = ?
                             AND email IS NOT NULL AND email != '' ORDER BY id`);
  const first = (rows) => { const r = rows.find((x) => validEmail(x.email)); return r ? r.email.trim() : null; };
  const byModule = new Map(); const bySystem = new Map();
  const sysLeader = (sid) => {
    if (!sid) return null;
    if (!bySystem.has(sid)) bySystem.set(sid, first(sysQ.all(sid)));
    return bySystem.get(sid);
  };
  return (g) => {
    let m = null;
    if (g.module_id) {
      if (!byModule.has(g.module_id)) byModule.set(g.module_id, first(modQ.all(g.module_id)));
      m = byModule.get(g.module_id);
    }
    return m || sysLeader(g.system_id) || own;
  };
}

async function sendToque(toque) {
  const creator = db.prepare(
    'SELECT id, full_name, email, role, system_id, module_id, active FROM users WHERE id = ?'
  ).get(toque.created_by);
  const seg = getSegment(toque.audience, toque.segment);
  // Si el creador ya no existe, perdió el rol de líder o el grupo ya no es válido, el toque se cancela.
  if (!creator || !LEADER_ROLES.includes(creator.role) || !seg) {
    db.prepare("UPDATE seguimiento_toques SET status = 'cancelled' WHERE id = ?").run(toque.id);
    console.warn(`[seguimiento] toque ${toque.id} cancelado: el creador ya no puede enviar`);
    return;
  }
  // Si está desactivado temporalmente (p.ej. membresía sin pagar) no se envía en su
  // nombre: un toque único se cancela; uno repetitivo salta este envío y sigue activo.
  const creatorInactive = !creator.active;
  if (creatorInactive) console.warn(`[seguimiento] toque ${toque.id}: creador desactivado, se omite el envío`);

  const tz = toque.tz_offset ?? TZ_OFFSET_HOURS; // huso del país del creador
  const replyToFor = replyResolver(toque, creator);
  const brandCache = new Map(); // marca (nombre, moneda) por sistema del invitador
  const brandOf = (sid) => { const k = sid || 0; if (!brandCache.has(k)) brandCache.set(k, B.brandOfSystem(sid)); return brandCache.get(k); };

  const upcomingBom = toque.audience === 'bom' && !seg.retarget;
  // Cada ejecución es una "ocurrencia": en recordatorio de B.O.M, el B.O.M; en el resto, el día del envío.
  const occurrence = upcomingBom
    ? toque.bom_date
    : (utcToColombiaLocal(toque.send_at, tz) || '').slice(0, 10);
  // Un recordatorio de B.O.M cuyo día ya pasó no tiene sentido (p.ej. servidor caído).
  const stale = upcomingBom && toque.bom_date < localDate(new Date(), tz);

  // Fecha del evento al que se invita (próximo evento de Eventos): variables {fecha_*} y medición.
  const nextEv = upcomingBom ? null : nextEvent(toque.audience, creator.system_id, new Date(), tz);
  const eventDate = upcomingBom ? toque.bom_date : (nextEv ? nextEv.date : null);

  // Contenido: texto propio, una versión elegida, o prueba A/B (reparto equilibrado).
  let fixed = null;
  let variants = [];
  if (toque.content_mode === 'preset') {
    fixed = db.prepare('SELECT * FROM seguimiento_presets WHERE id = ?').get(toque.preset_id);
  } else if (toque.content_mode === 'ab') {
    variants = db.prepare(`
      SELECT * FROM seguimiento_presets
      WHERE audience = ? AND segment = ? AND in_ab = 1 AND active = 1 ORDER BY variant
    `).all(toque.audience, toque.segment || 'upcoming');
  }
  const contentReady = toque.content_mode === 'custom' || !!fixed || variants.length > 0;
  const texts = fixed ? [fixed.subject, fixed.body]
    : toque.content_mode === 'ab' ? variants.flatMap((v) => [v.subject, v.body])
    : [toque.subject, toque.body];
  const used = usedVars(...texts);
  const needsDate = ['fecha_bit', 'fecha_pt'].some((v) => used.has(v)) || (seg.retarget && used.has('fecha_bom'));
  const missingDate = needsDate && !eventDate;
  if (!contentReady) console.warn(`[seguimiento] toque ${toque.id}: sin contenido disponible, se omite`);
  if (missingDate) console.warn(`[seguimiento] toque ${toque.id}: no hay evento configurado en Eventos, se omite`);
  // Sin evento activo en Eventos no se puede saber a quién dirigir (ni a qué evento invitarlos).
  const noEvent = !upcomingBom && !eventDate;
  if (noEvent) console.warn(`[seguimiento] toque ${toque.id}: no hay evento activo en Eventos, se omite`);
  const skip = stale || creatorInactive || !contentReady || missingDate || noEvent;

  // Equilibrio A/B: cada book recibe la versión que menos envíos lleva (empate al azar).
  const counts = {};
  if (variants.length) {
    variants.forEach((v) => { counts[v.variant] = 0; });
    db.prepare(`
      SELECT e.variant, COUNT(*) AS c FROM seguimiento_envios e
      JOIN seguimiento_toques t ON t.id = e.toque_id
      WHERE t.audience = ? AND t.segment = ? AND t.content_mode = 'ab' AND e.variant IS NOT NULL GROUP BY e.variant
    `).all(toque.audience, toque.segment || 'upcoming').forEach((r) => { if (r.variant in counts) counts[r.variant] = r.c; });
  }
  const pickVariant = () => {
    const min = Math.min(...variants.map((v) => counts[v.variant]));
    const pool = variants.filter((v) => counts[v.variant] === min);
    const v = pool[Math.floor(Math.random() * pool.length)];
    counts[v.variant] += 1;
    return v;
  };

  const configured = !!process.env.RESEND_API_KEY;
  const insertEnvio = db.prepare(`
    INSERT OR IGNORE INTO seguimiento_envios
      (toque_id, guest_id, occurrence, email, status, variant, preset_id, event_date, queued_at)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, datetime('now'))
  `);
  const markEnvio = db.prepare(
    "UPDATE seguimiento_envios SET status = ?, error = ?, resend_id = ?, sent_at = datetime('now') WHERE toque_id = ? AND guest_id = ? AND occurrence = ?"
  );

  let sent = 0, failed = 0, skippedCap = 0;
  for (const g of skip ? [] : recipientsFor(toque, creator)) {
    // Tope por persona (suma de todos sus toques): se omite en este envío, sin registrar nada.
    if (capReached(g.id, seg.retarget)) { skippedCap += 1; continue; }
    const chosen = fixed || (variants.length ? pickVariant() : null);
    // 'pending' se inserta ANTES de enviar: si el proceso se cae a la mitad, al
    // retomar ese book se omite (como mucho un correo, nunca duplicados).
    const ins = insertEnvio.run(toque.id, g.id, occurrence, g.email,
      chosen ? chosen.variant : null, chosen ? chosen.id : null, eventDate);
    if (!ins.changes) {
      if (variants.length && chosen) counts[chosen.variant] -= 1;
      continue;
    }
    try {
      if (!configured) throw new Error('RESEND_API_KEY no configurada');
      // Cada correo sale con el nombre y la moneda del sistema de quien invitó a ese book.
      const brand = brandOf(g.system_id);
      const vars = varsFor(g, toque, creator.full_name, {
        eventDate, missedDate: g.missed_date, guestBitDate: g.bit_assigned_date, abono: g.abono, tz, brand,
        ticketPrice: SA.ticketPriceOf(g.system_id), // el precio del boleto lo fija cada sistema
      });
      const subjectTpl = chosen ? chosen.subject : toque.subject;
      const bodyTpl = chosen ? chosen.body : toque.body;
      const bodyText = renderText(bodyTpl, vars, { dropEmpty: true });
      const unsubUrl = unsubscribeUrl(g.qr_token);
      const r = await sendViaResend({
        to: g.email,
        from: brand.from,
        replyTo: replyToFor(g) || undefined, // las respuestas del book le llegan al líder
        subject: renderText(subjectTpl, vars),
        html: buildHtml(bodyText, { unsubUrl, brandName: brand.name }),
        text: `${bodyText}\n\n—\nSi no quieres recibir más recordatorios: ${unsubUrl}`,
      });
      if (r && r.skipped) throw new Error('Correo no configurado en el servidor');
      markEnvio.run('sent', null, (r && r.messageId) || null, toque.id, g.id, occurrence);
      sent++;
    } catch (err) {
      markEnvio.run('failed', String(err.message || err).slice(0, 300), null, toque.id, g.id, occurrence);
      failed++;
    }
    await sleep(SEND_GAP_MS);
  }

  if (toque.recurring) {
    // Se reprograma al siguiente envío; el toque sigue activo hasta que lo detengan.
    const next = computeNextRun({
      audience: toque.audience,
      segment: toque.segment,
      weekdays: String(toque.weekdays || '').split(',').filter(Boolean).map(Number),
      send_time: toque.send_time,
      days_before: toque.days_before,
      tz,
    }, new Date());
    db.prepare(`
      UPDATE seguimiento_toques
         SET status = ?, send_at = COALESCE(?, send_at), bom_date = ?,
             last_run_at = datetime('now'), runs_count = runs_count + ?,
             sent_count = sent_count + ?, failed_count = failed_count + ?, skipped_count = skipped_count + ?
       WHERE id = ?
    `).run(next ? 'scheduled' : 'cancelled', next ? next.send_at : null, next ? next.bom_date : toque.bom_date,
      skip ? 0 : 1, sent, failed, skippedCap, toque.id);
  } else if (creatorInactive) {
    db.prepare("UPDATE seguimiento_toques SET status = 'cancelled' WHERE id = ?").run(toque.id);
  } else {
    db.prepare(`
      UPDATE seguimiento_toques
         SET status = 'sent', sent_at = datetime('now'), last_run_at = datetime('now'),
             runs_count = runs_count + 1, sent_count = sent_count + ?, failed_count = failed_count + ?,
             skipped_count = skipped_count + ?
       WHERE id = ?
    `).run(sent, failed, skippedCap, toque.id);
  }
  console.log(`[seguimiento] toque ${toque.id} (${occurrence}): ${sent} enviados, ${failed} fallidos, ${skippedCap} omitidos por el tope`);
}

let running = false;
async function processDueToques() {
  if (running) return;
  running = true;
  try {
    const due = db.prepare(`
      SELECT * FROM seguimiento_toques
      WHERE status = 'scheduled' AND send_at <= datetime('now')
      ORDER BY send_at LIMIT 50
    `).all();
    for (const t of due) {
      // Reclamo atómico: evita doble envío si dos ticks se solapan.
      const claimed = db.prepare(
        "UPDATE seguimiento_toques SET status = 'sending' WHERE id = ? AND status = 'scheduled'"
      ).run(t.id);
      if (claimed.changes) await sendToque(t);
    }
  } catch (e) {
    console.error('[seguimiento]', e.message);
  } finally {
    running = false;
  }
}

function startScheduler() {
  // Toques que quedaron 'sending' por un reinicio: se retoman (los envíos ya
  // registrados no se repiten gracias a UNIQUE(toque_id, guest_id, occurrence)).
  db.prepare("UPDATE seguimiento_toques SET status = 'scheduled' WHERE status = 'sending'").run();
  setInterval(processDueToques, 60 * 1000);
}

module.exports = {
  LEADER_ROLES, REPLY_MODES, validEmail, AUDIENCES, SEGMENTS, CONTENT_MODES, EVENT_VARS, WINDOW_OPTIONS, CAPS, PAID_OR_LATER,
  getSegment, usedVars, fmtHora, formatCOP, formatMoney, nextEvent, lastEvent, eventWeekdays, audienceWindow,
  colombiaLocalToUtc, utcToColombiaLocal, formatBomDate, computeNextRun, ymdAdd,
  unknownVars, renderText, varsFor, buildHtml, unsubscribeUrl, baseUrl,
  recipientsFor, segmentCount, previewRecipients, capReached, startScheduler, processDueToques,
};

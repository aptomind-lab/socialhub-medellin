// Seguimiento: correos programados ("toques") para empujar a los books por el embudo.
//
// Audiencias (a quién va dirigido el toque):
//   bom         → books que aún no hicieron show al B.O.M (etapa REGISTRO, con fecha de B.O.M).
//   bit_ticket  → hicieron show al B.O.M y tienen boleto (Pago/Abonado) para el B.I.T,
//                 pero todavía no hacen show al B.I.T.
//   power_talk  → hicieron show al B.I.T y todavía no pasan a Power Talk.
//
// Programación:
//   una vez      → fecha y hora fijas (en bom, además, el B.O.M al que va dirigido).
//   repetitivo   → días de la semana + hora. En bom, aplica a cada B.O.M que caiga en
//                  esos días (con N días de anticipación); si ese B.O.M no tiene books,
//                  simplemente no se envía nada.
//
// Los destinatarios se resuelven al momento de enviar, siempre dentro del alcance de
// quien creó el toque (scopeUsersClause), así que entran los books nuevos y se omiten
// los que ya avanzaron de etapa.
const db = require('../db');
const { scopeUsersClause } = require('../middleware/auth');
const { sendViaResend } = require('./email');
const { TZ_OFFSET_HOURS, localDate, localTime } = require('./tz');
const { nextOccurrencesForWeeklyEvent, DAYS } = require('./calendar');
const { PRESETS } = require('./seguimiento_presets');

const LEADER_ROLES = ['lider_supremo', 'system_leader', 'module_leader'];
const BASE_VARS = ['nombre', 'nombre_completo', 'lider'];
const EVENT_VARS = ['hora', 'lugar', 'duracion']; // datos del evento que escribe quien crea el toque
const AUDIENCES = {
  bom: {
    label: 'Books registrados para un B.O.M que aún no hacen show',
    short: 'Pendientes de B.O.M',
    vars: [...BASE_VARS, 'fecha_bom', ...EVENT_VARS],
    event_stage: 'BOM',        // events.stage_target del evento al que se les invita
    show_stage: 'BOM',         // etapa que cuenta como "show" en el análisis
  },
  bit_ticket: {
    label: 'Con boleto para el próximo B.I.T (desde el B.I.T anterior), aún sin show al B.I.T',
    short: 'Boleto B.I.T pendiente',
    vars: [...BASE_VARS, 'fecha_bit', ...EVENT_VARS],
    event_stage: 'BIT',
    show_stage: 'BIT',
  },
  power_talk: {
    label: 'Hicieron show al B.I.T (desde el Power Talk anterior), aún sin pasar a Power Talk',
    short: 'B.I.T → Power Talk',
    vars: [...BASE_VARS, 'fecha_pt', ...EVENT_VARS],
    event_stage: 'POWER_TALK',
    show_stage: 'POWER_TALK',
  },
};
const CONTENT_MODES = ['custom', 'preset', 'ab'];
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

    -- Correos preestablecidos (A/B/C + recordatorio R). El Líder Supremo puede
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
  addColumn('seguimiento_envios', 'variant', 'TEXT');      // A/B/C/R, NULL = texto propio
  addColumn('seguimiento_envios', 'preset_id', 'INTEGER');
  addColumn('seguimiento_envios', 'event_date', 'TEXT');   // fecha del evento al que se les invitó

  // Siembra de presets: solo los que no existan (no pisa ediciones ni desactivaciones).
  const seed = db.prepare(`
    INSERT OR IGNORE INTO seguimiento_presets (audience, variant, label, subject, body, in_ab)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  PRESETS.forEach((p) => seed.run(p.audience, p.variant, p.label, p.subject, p.body, p.in_ab));

  // Correcciones de redacción: se actualiza el texto solo de las versiones que todavía
  // no se han enviado a nadie. Una vez usada, su texto queda congelado para no alterar
  // la comparación de la prueba A/B.
  const refresh = db.prepare(`
    UPDATE seguimiento_presets SET label = ?, subject = ?, body = ?
    WHERE audience = ? AND variant = ?
      AND (subject != ? OR body != ? OR label != ?)
      AND NOT EXISTS (SELECT 1 FROM seguimiento_envios e WHERE e.preset_id = seguimiento_presets.id)
  `);
  PRESETS.forEach((p) => refresh.run(p.label, p.subject, p.body, p.audience, p.variant, p.subject, p.body, p.label));
}
ensureSchema();

// ─────── Fechas (hora Colombia, UTC-5 sin DST) ───────
// 'YYYY-MM-DDTHH:MM' en hora Colombia → 'YYYY-MM-DD HH:MM:SS' UTC (formato de datetime('now')).
function colombiaLocalToUtc(local) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(local || ''));
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - TZ_OFFSET_HOURS * 3600 * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}
// 'YYYY-MM-DD HH:MM:SS' UTC → 'YYYY-MM-DDTHH:MM' hora Colombia.
function utcToColombiaLocal(utc) {
  if (!utc) return null;
  const d = new Date(String(utc).replace(' ', 'T') + 'Z');
  return new Date(d.getTime() + TZ_OFFSET_HOURS * 3600 * 1000).toISOString().slice(0, 16);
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
//   bom   → para cada B.O.M (fecha D) cuyo día de semana esté elegido, el envío es
//           `days_before` días antes de D a la hora indicada; devuelve también D.
//   otros → cada día elegido a la hora indicada.
function computeNextRun({ audience, weekdays, send_time, days_before }, after = new Date()) {
  const afterUtc = after.toISOString().slice(0, 19).replace('T', ' ');
  const start = localDate(after);
  const horizon = audience === 'bom' ? 60 : 21;
  for (let i = 0; i <= horizon; i++) {
    const day = ymdAdd(start, i);
    if (!weekdays.includes(weekdayOf(day))) continue;
    const fireDay = audience === 'bom' ? ymdAdd(day, -(days_before || 0)) : day;
    const fire = colombiaLocalToUtc(`${fireDay}T${send_time}`);
    if (fire && fire > afterUtc) return { send_at: fire, bom_date: audience === 'bom' ? day : null };
  }
  return null;
}

// ─────── Plantilla ───────
function unknownVars(text, allowed) {
  const bad = new Set();
  String(text || '').replace(/\{(\w+)\}/g, (m, v) => { if (!allowed.includes(v)) bad.add(v); return m; });
  return [...bad];
}
function renderText(text, vars) {
  return String(text || '').replace(/\{(\w+)\}/g, (m, v) => (v in vars ? vars[v] : m));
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

// Eventos activos de la etapa de la audiencia, según Eventos (los de su sistema +
// los globales que no haya ocultado).
function eventsFor(audience, systemId) {
  const aud = AUDIENCES[audience];
  if (!aud) return [];
  try {
    return systemId == null
      ? db.prepare('SELECT * FROM events WHERE stage_target = ? AND active = 1').all(aud.event_stage)
      : db.prepare(`
          SELECT * FROM events
          WHERE stage_target = ? AND active = 1
            AND (system_id = ? OR (system_id IS NULL AND id NOT IN (
              SELECT event_id FROM event_hidden_for_system WHERE system_id = ?)))
        `).all(aud.event_stage, systemId, systemId);
  } catch (e) {
    return db.prepare('SELECT * FROM events WHERE stage_target = ? AND active = 1').all(aud.event_stage);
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

// Ventana de una audiencia (boleto B.I.T / Power Talk): el próximo evento de esa etapa y
// la fecha del evento anterior. Solo entran los books que llegaron a la etapa DESDE el
// evento anterior (los recién registrados para el evento de esa semana); los antiguos no.
function audienceWindow(audience, systemId, after = new Date()) {
  const e = nextEvent(audience, systemId, after);
  if (!e) return null;
  return { eventDate: e.date, since: prevOccurrence(e.ev, e.date) || ymdAdd(e.date, -7) };
}

// Próxima fecha (y hora) del evento de la etapa de la audiencia, según Eventos.
// El A/B y las variables {fecha_bit} / {fecha_pt} / la hora sugerida salen de aquí.
// Devuelve { date, time, ev } o null.
function nextEvent(audience, systemId, after = new Date()) {
  const aud = AUDIENCES[audience];
  if (!aud) return null;
  const events = eventsFor(audience, systemId);
  const today = localDate(after);
  const nowHHMM = localTime(after);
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

function varsFor(guest, toque, leaderName, ctx = {}) {
  const full = String(guest.full_name || '').trim();
  const vars = {
    nombre: full.split(/\s+/)[0] || '',
    nombre_completo: full,
    lider: leaderName || '',
    hora: fmtHora(toque.ev_hora),
    lugar: toque.ev_lugar || '',
    duracion: toque.ev_duracion || '',
  };
  if (toque.audience === 'bom' && toque.bom_date) vars.fecha_bom = formatBomDate(toque.bom_date);
  if (ctx.eventDate) {
    if (toque.audience === 'bit_ticket') vars.fecha_bit = formatBomDate(ctx.eventDate);
    if (toque.audience === 'power_talk') vars.fecha_pt = formatBomDate(ctx.eventDate);
  }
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

function buildHtml(bodyText, { leaderName, unsubUrl }) {
  const bodyHtml = renderBodyHtml(bodyText);
  // "Enviado por X" solo si el texto no está ya firmado con ese nombre (evita repetirlo).
  const signed = leaderName && String(bodyText).toLowerCase().includes(String(leaderName).toLowerCase());
  const sentBy = leaderName && !signed ? `Enviado por ${esc(leaderName)}.<br>` : '';
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><title>SHM</title></head>
<body style="margin:0;padding:0;background:#0B1B2B;font-family:'Helvetica Neue',Arial,sans-serif;color:#F5EFE2;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0B1B2B;padding:32px 0;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#0F2236;border:1px solid #C9A24A;border-radius:14px;">
        <tr><td style="padding:28px 36px 0 36px;font-size:11px;letter-spacing:6px;color:#C9A24A;text-transform:uppercase;">SHM</td></tr>
        <tr><td style="padding:18px 36px 8px 36px;font-size:15px;line-height:1.7;color:#E8DFC9;">${bodyHtml}</td></tr>
        <tr><td style="padding:18px 36px 28px 36px;font-size:11px;line-height:1.6;color:#8FA3B8;border-top:1px solid rgba(201,162,74,0.2);">
          ${sentBy}
          Si no quieres recibir más recordatorios, <a href="${unsubUrl}" style="color:#8FA3B8;">haz clic aquí</a>.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// ─────── Audiencias ───────
// Quién entra en cada audiencia:
//   bom         → books asignados a ESE B.O.M (por su fecha) y aún en REGISTRO.
//   bit_ticket  → con boleto Pago/Abonado conseguido desde el B.I.T anterior (>= since).
//   power_talk  → con show al B.I.T desde el Power Talk anterior (>= since).
// `since` sale de los eventos activos (ver audienceWindow): así solo reciben el toque los
// recién registrados para el evento de esa semana, no todos los que alguna vez llegaron a la etapa.
function audienceClause(audience, bomDate, since) {
  if (audience === 'bom') return { sql: "g.current_stage = 'REGISTRO' AND g.bom_assigned_date = ?", params: [bomDate] };
  if (audience === 'bit_ticket') {
    return {
      sql: `g.current_stage IN ('BOLETO_PAGO','BOLETO_ABONADO')
        AND date((SELECT MAX(h.scanned_at) FROM stage_history h
                  WHERE h.guest_id = g.id AND h.to_stage IN ('BOLETO_PAGO','BOLETO_ABONADO')), '-5 hours') >= ?`,
      params: [since],
    };
  }
  return { // power_talk
    sql: `g.current_stage = 'BIT'
      AND date((SELECT MAX(h.scanned_at) FROM stage_history h
                WHERE h.guest_id = g.id AND h.to_stage = 'BIT'), '-5 hours') >= ?`,
    params: [since],
  };
}

// Books de la audiencia, dentro del alcance de `actor`, sin bajas, un correo por persona.
// Para boleto B.I.T / Power Talk hace falta un evento activo en Eventos; sin él no hay a quién dirigir.
function recipientsFor(toque, actor) {
  let since = null;
  if (toque.audience !== 'bom') {
    const w = audienceWindow(toque.audience, actor.system_id);
    if (!w) return [];
    since = w.since;
  }
  const a = audienceClause(toque.audience, toque.bom_date, since);
  const scope = scopeUsersClause(actor, 'u');
  const rows = db.prepare(`
    SELECT g.id, g.full_name, g.email, g.qr_token
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    WHERE ${a.sql}
      AND g.email IS NOT NULL AND g.email != ''
      AND lower(g.email) NOT IN (SELECT email FROM seguimiento_bajas)
      ${scope.sql}
    ORDER BY g.id
  `).all(...a.params, ...scope.params);
  const seen = new Set();
  return rows.filter((r) => {
    const k = r.email.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
function audienceCount(audience, actor) {
  return recipientsFor({ audience, bom_date: null }, actor).length;
}

// ─────── Envío ───────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function sendToque(toque) {
  const creator = db.prepare(
    'SELECT id, full_name, role, system_id, module_id, active FROM users WHERE id = ?'
  ).get(toque.created_by);
  // Si el creador ya no existe o perdió el rol de líder, el toque se cancela.
  if (!creator || !LEADER_ROLES.includes(creator.role)) {
    db.prepare("UPDATE seguimiento_toques SET status = 'cancelled' WHERE id = ?").run(toque.id);
    console.warn(`[seguimiento] toque ${toque.id} cancelado: el creador ya no puede enviar`);
    return;
  }
  // Si está desactivado temporalmente (p.ej. membresía sin pagar) no se envía en su
  // nombre: un toque único se cancela; uno repetitivo salta este envío y sigue activo.
  const creatorInactive = !creator.active;
  if (creatorInactive) console.warn(`[seguimiento] toque ${toque.id}: creador desactivado, se omite el envío`);

  // Cada ejecución es una "ocurrencia": en bom, el B.O.M; en el resto, el día del envío.
  const occurrence = toque.audience === 'bom'
    ? toque.bom_date
    : (utcToColombiaLocal(toque.send_at) || '').slice(0, 10);
  // Un recordatorio de B.O.M cuyo día ya pasó no tiene sentido (p.ej. servidor caído).
  const stale = toque.audience === 'bom' && toque.bom_date < localDate();

  // Fecha del evento al que se invita: para {fecha_bit}/{fecha_pt} y para medir el show.
  const eventDate = toque.audience === 'bom'
    ? toque.bom_date
    : ((nextEvent(toque.audience, creator.system_id) || {}).date || null);

  // Contenido: texto propio, una versión elegida, o prueba A/B (reparto equilibrado).
  let fixed = null;
  let variants = [];
  if (toque.content_mode === 'preset') {
    fixed = db.prepare('SELECT * FROM seguimiento_presets WHERE id = ?').get(toque.preset_id);
  } else if (toque.content_mode === 'ab') {
    variants = db.prepare(
      'SELECT * FROM seguimiento_presets WHERE audience = ? AND in_ab = 1 AND active = 1 ORDER BY variant'
    ).all(toque.audience);
  }
  const contentReady = toque.content_mode === 'custom' || !!fixed || variants.length > 0;
  const texts = fixed ? [fixed.subject, fixed.body]
    : toque.content_mode === 'ab' ? variants.flatMap((v) => [v.subject, v.body])
    : [toque.subject, toque.body];
  const needsDate = [...usedVars(...texts)].some((v) => v === 'fecha_bit' || v === 'fecha_pt');
  const missingDate = needsDate && !eventDate;
  if (!contentReady) console.warn(`[seguimiento] toque ${toque.id}: sin contenido disponible, se omite`);
  if (missingDate) console.warn(`[seguimiento] toque ${toque.id}: no hay evento configurado en Eventos, se omite`);
  // Sin evento activo en Eventos no se puede saber a quién dirigir un toque de B.I.T / Power Talk.
  const noEvent = toque.audience !== 'bom' && !eventDate;
  if (noEvent) console.warn(`[seguimiento] toque ${toque.id}: no hay evento activo en Eventos, se omite`);
  const skip = stale || creatorInactive || !contentReady || missingDate || noEvent;

  // Equilibrio A/B: cada book recibe la versión que menos envíos lleva (empate al azar).
  const counts = {};
  if (variants.length) {
    variants.forEach((v) => { counts[v.variant] = 0; });
    db.prepare(`
      SELECT e.variant, COUNT(*) AS c FROM seguimiento_envios e
      JOIN seguimiento_toques t ON t.id = e.toque_id
      WHERE t.audience = ? AND t.content_mode = 'ab' AND e.variant IS NOT NULL GROUP BY e.variant
    `).all(toque.audience).forEach((r) => { if (r.variant in counts) counts[r.variant] = r.c; });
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
    INSERT OR IGNORE INTO seguimiento_envios (toque_id, guest_id, occurrence, email, status, variant, preset_id, event_date)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)
  `);
  const markEnvio = db.prepare(
    "UPDATE seguimiento_envios SET status = ?, error = ?, resend_id = ?, sent_at = datetime('now') WHERE toque_id = ? AND guest_id = ? AND occurrence = ?"
  );

  let sent = 0, failed = 0;
  for (const g of skip ? [] : recipientsFor(toque, creator)) {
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
      const vars = varsFor(g, toque, creator.full_name, { eventDate });
      const subjectTpl = chosen ? chosen.subject : toque.subject;
      const bodyTpl = chosen ? chosen.body : toque.body;
      const bodyText = renderText(bodyTpl, vars);
      const unsubUrl = unsubscribeUrl(g.qr_token);
      const r = await sendViaResend({
        to: g.email,
        subject: renderText(subjectTpl, vars),
        html: buildHtml(bodyText, { leaderName: creator.full_name, unsubUrl }),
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
      weekdays: String(toque.weekdays || '').split(',').filter(Boolean).map(Number),
      send_time: toque.send_time,
      days_before: toque.days_before,
    }, new Date());
    db.prepare(`
      UPDATE seguimiento_toques
         SET status = ?, send_at = COALESCE(?, send_at), bom_date = ?,
             last_run_at = datetime('now'), runs_count = runs_count + ?,
             sent_count = sent_count + ?, failed_count = failed_count + ?
       WHERE id = ?
    `).run(next ? 'scheduled' : 'cancelled', next ? next.send_at : null, next ? next.bom_date : toque.bom_date,
      skip ? 0 : 1, sent, failed, toque.id);
  } else if (creatorInactive) {
    db.prepare("UPDATE seguimiento_toques SET status = 'cancelled' WHERE id = ?").run(toque.id);
  } else {
    db.prepare(`
      UPDATE seguimiento_toques
         SET status = 'sent', sent_at = datetime('now'), last_run_at = datetime('now'),
             runs_count = runs_count + 1, sent_count = sent_count + ?, failed_count = failed_count + ?
       WHERE id = ?
    `).run(sent, failed, toque.id);
  }
  console.log(`[seguimiento] toque ${toque.id} (${occurrence}): ${sent} enviados, ${failed} fallidos`);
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
  LEADER_ROLES, AUDIENCES, CONTENT_MODES, EVENT_VARS,
  usedVars, fmtHora, nextEvent, eventWeekdays, audienceWindow,
  colombiaLocalToUtc, utcToColombiaLocal, formatBomDate, computeNextRun,
  unknownVars, renderText, varsFor, buildHtml, unsubscribeUrl,
  recipientsFor, audienceCount, startScheduler, processDueToques,
};

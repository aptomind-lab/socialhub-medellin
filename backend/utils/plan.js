// Cronograma (DMO diario): cada persona arma su semana tipo y cada día marca lo que cumplió.
//
// Reglas (todo se explica en la pantalla "Mi racha"):
//   · El cronograma es una semana que se repite: cada actividad tiene día(s), hora de inicio y duración.
//   · Cada actividad cumplida da XP (máx. 8 por día, para que no se pueda inflar) y cumplir el día da un bono.
//   · Un día queda CUMPLIDO si marcas al menos el 80 % de sus actividades (mínimo 3 actividades programadas).
//     Un día cumplido cuenta para la racha, igual que registrar la actividad o llegar a la meta de XP.
//   · Dormir y tiempo libre se ven en el día pero no se marcan ni dan XP.
//   · Solo se puede marcar hoy o ayer (la misma ventana que usa registrar la actividad).
//   · Desmarcar quita el XP que esa marca había dado (y el día, si dejó de cumplirse). Marcar nunca quita nada.
const crypto = require('crypto');
const db = require('../db');
const gam = require('./gamification');

const RULES = {
  task_xp: gam.XP.plan_task, day_xp: gam.XP.plan_day,
  max_xp_tasks: 8, min_tasks: 3, pct: 0.8,
  max_items: 150, max_label: 40,
};

// Actividades predefinidas. group: team | grow | follow | rest (define el color y si se marca).
// start y dur son solo sugerencias al agregarla; la persona las ajusta.
const hm = (h, m = 0) => h * 60 + m;
const PRESETS = [
  { key: 'workshop',  label: 'Workshop',                       group: 'team',   start: hm(9, 30),  dur: 60 },
  { key: 'wg',        label: 'Working Group',                  group: 'team',   start: hm(19),     dur: 60 },
  { key: 'bom',       label: 'B.O.M',                          group: 'team',   start: hm(19),     dur: 90 },
  { key: 'bit',       label: 'B.I.T',                          group: 'team',   start: hm(19),     dur: 120 },
  { key: 'training',  label: 'Entrenamiento con el equipo',    group: 'team',   start: hm(15),     dur: 60 },
  { key: 'content',   label: 'Creación de contenido',          group: 'grow',   start: hm(11),     dur: 60 },
  { key: 'tiktok',    label: 'TikTok Live',                    group: 'grow',   start: hm(20),     dur: 60 },
  { key: 'scripts',   label: 'Enviar scripts',                 group: 'grow',   start: hm(10, 30), dur: 30 },
  { key: 'oneone',    label: 'One on one con seguimientos',    group: 'follow', start: hm(14),     dur: 60 },
  { key: 'plan',      label: 'Plan de trabajo',                group: 'follow', start: hm(8, 30),  dur: 30 },
  { key: 'free',      label: 'Tiempo libre',                   group: 'rest',   start: hm(17),     dur: 60 },
  { key: 'sleep',     label: 'Dormir',                         group: 'rest',   start: hm(22),     dur: 480 },
];
const PRESET = Object.fromEntries(PRESETS.map((p) => [p.key, p]));
const groupOf = (preset) => (preset && PRESET[preset] ? PRESET[preset].group : 'other');
const isRest = (preset) => groupOf(preset) === 'rest';

// Cronograma sugerido (lunes a viernes) para quien empieza de cero.
const STARTER = ['plan', 'workshop', 'content', 'oneone', 'scripts', 'wg', 'sleep'];
const STARTER_TIMES = { plan: hm(8, 30), workshop: hm(9, 30), content: hm(11), oneone: hm(14), scripts: hm(16), wg: hm(19), sleep: hm(22) };

// ─────── Esquema ───────
function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plan_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      series TEXT NOT NULL,                 -- las actividades creadas juntas (varios días) comparten serie
      weekday INTEGER NOT NULL,             -- 0 = lunes … 6 = domingo
      start_min INTEGER NOT NULL,           -- minutos desde las 00:00
      dur_min INTEGER NOT NULL,
      preset TEXT,                          -- actividad predefinida, o NULL si la escribió la persona
      label TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_plan_items_user ON plan_items(user_id, weekday, start_min);
    CREATE INDEX IF NOT EXISTS idx_plan_items_series ON plan_items(user_id, series);
    CREATE TABLE IF NOT EXISTS plan_checks (
      item_id INTEGER NOT NULL REFERENCES plan_items(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      checked_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (item_id, date));
    CREATE INDEX IF NOT EXISTS idx_plan_checks_user ON plan_checks(user_id, date);
  `);
}
ensureSchema();

// ─────── Utilidades ───────
const weekdayOf = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
const refOf = (date) => parseInt(date.replace(/-/g, ''), 10);
function localMinutes(userId, now) {
  const shifted = new Date(now.getTime() + gam.tzOf(userId) * 3600 * 1000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}
const fail = (error, status = 400) => ({ error, status });

// Valida y normaliza el cuerpo de crear/editar una actividad.
function parseBody(b) {
  const preset = b.preset && PRESET[b.preset] ? b.preset : null;
  let label = preset ? PRESET[preset].label : String(b.label || '').replace(/\s+/g, ' ').trim();
  if (!label) return fail('Escribe el nombre de la actividad');
  if (label.length > RULES.max_label) return fail(`El nombre puede tener hasta ${RULES.max_label} letras`);
  const start = parseInt(b.start_min, 10);
  const dur = parseInt(b.dur_min, 10);
  if (!Number.isInteger(start) || start < 0 || start > 1439) return fail('La hora de inicio no es válida');
  if (!Number.isInteger(dur) || dur < 5 || dur > 720) return fail('La duración debe ser de 5 minutos a 12 horas');
  const days = [...new Set((Array.isArray(b.days) ? b.days : []).map((d) => parseInt(d, 10)))].filter((d) => d >= 0 && d <= 6);
  if (!days.length) return fail('Elige al menos un día');
  return { preset, label, start, dur, days };
}
const countItems = (userId) => db.prepare('SELECT COUNT(*) AS c FROM plan_items WHERE user_id = ?').get(userId).c;

// ─────── Editar el cronograma ───────
function createSeries(userId, body) {
  const p = parseBody(body || {});
  if (p.error) return p;
  if (countItems(userId) + p.days.length > RULES.max_items) return fail('Tu cronograma ya tiene demasiadas actividades. Quita algunas antes de agregar más.');
  const series = crypto.randomBytes(6).toString('hex');
  const ins = db.prepare('INSERT INTO plan_items (user_id, series, weekday, start_min, dur_min, preset, label) VALUES (?, ?, ?, ?, ?, ?, ?)');
  db.transaction(() => p.days.forEach((d) => ins.run(userId, series, d, p.start, p.dur, p.preset, p.label)))();
  return { series };
}

// Cambia la actividad en todos sus días: actualiza los que siguen, agrega los nuevos y quita los que se desmarcaron.
function updateSeries(userId, series, body) {
  const rows = db.prepare('SELECT id, weekday FROM plan_items WHERE user_id = ? AND series = ?').all(userId, series);
  if (!rows.length) return fail('No encontramos esa actividad', 404);
  const p = parseBody(body || {});
  if (p.error) return p;
  const have = new Map(rows.map((r) => [r.weekday, r.id]));
  const added = p.days.filter((d) => !have.has(d)).length;
  if (countItems(userId) + added > RULES.max_items) return fail('Tu cronograma ya tiene demasiadas actividades. Quita algunas antes de agregar más.');
  const upd = db.prepare('UPDATE plan_items SET start_min = ?, dur_min = ?, preset = ?, label = ? WHERE id = ?');
  const ins = db.prepare('INSERT INTO plan_items (user_id, series, weekday, start_min, dur_min, preset, label) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const del = db.prepare('DELETE FROM plan_items WHERE id = ?');
  db.transaction(() => {
    have.forEach((id, wd) => { if (p.days.includes(wd)) upd.run(p.start, p.dur, p.preset, p.label, id); else del.run(id); });
    p.days.forEach((d) => { if (!have.has(d)) ins.run(userId, series, d, p.start, p.dur, p.preset, p.label); });
  })();
  return { series };
}
const deleteSeries = (userId, series) => ({ removed: db.prepare('DELETE FROM plan_items WHERE user_id = ? AND series = ?').run(userId, series).changes });
const deleteItem = (userId, id) => ({ removed: db.prepare('DELETE FROM plan_items WHERE user_id = ? AND id = ?').run(userId, id).changes });

// Cronograma sugerido de lunes a viernes; solo si todavía no hay nada.
function starter(userId) {
  if (countItems(userId)) return fail('Ya tienes actividades en tu cronograma');
  STARTER.forEach((key) => createSeries(userId, { preset: key, start_min: STARTER_TIMES[key], dur_min: PRESET[key].dur, days: [0, 1, 2, 3, 4] }));
  return { ok: true };
}

// ─────── Un día ───────
function dayStats(userId, date) {
  const items = db.prepare('SELECT id, preset FROM plan_items WHERE user_id = ? AND weekday = ?').all(userId, weekdayOf(date)).filter((i) => !isRest(i.preset));
  const checked = new Set(db.prepare('SELECT item_id FROM plan_checks WHERE user_id = ? AND date = ?').all(userId, date).map((r) => r.item_id));
  const total = items.length;
  const done = items.filter((i) => checked.has(i.id)).length;
  const need = total >= RULES.min_tasks ? Math.ceil(RULES.pct * total) : 0;
  return { total, done, need, met: total >= RULES.min_tasks && done >= need, min_tasks: RULES.min_tasks };
}

function overview(userId, now = new Date()) {
  const today = gam.todayFor(userId, now);
  const yesterday = gam.ymdAdd(today, -1);
  const items = db.prepare('SELECT id, series, weekday, start_min, dur_min, preset, label FROM plan_items WHERE user_id = ? ORDER BY weekday, start_min, id').all(userId)
    .map((i) => ({ ...i, group: groupOf(i.preset) }));
  const checksOn = (date) => db.prepare('SELECT item_id FROM plan_checks WHERE user_id = ? AND date = ?').all(userId, date).map((r) => r.item_id);
  return {
    today, yesterday, weekday: weekdayOf(today), now_min: localMinutes(userId, now),
    items, checks: { [today]: checksOn(today), [yesterday]: checksOn(yesterday) },
    stats: { [today]: dayStats(userId, today), [yesterday]: dayStats(userId, yesterday) },
    presets: PRESETS.map(({ key, label, group, start, dur }) => ({ key, label, group, start, dur })),
    rules: RULES,
  };
}

// Pone el XP, el bono, la racha y la meta de XP en línea con lo que hay marcado ese día.
// Al marcar solo se suma; al desmarcar también se quita lo que esa marca había dado.
function reconcile(userId, date, now, allowRevoke) {
  const ev = { gained: [], dayCompleted: false, goalReached: false, freezeEarned: false, unlocked: [] };
  const st = dayStats(userId, date);
  const ref = refOf(date);
  const count = (action) => db.prepare('SELECT COUNT(*) AS c FROM xp_events WHERE user_id = ? AND action_type = ? AND ref_id = ?').get(userId, action, ref).c;
  const drop = (action, n) => db.prepare('DELETE FROM xp_events WHERE id IN (SELECT id FROM xp_events WHERE user_id = ? AND action_type = ? AND ref_id = ? ORDER BY id DESC LIMIT ?)').run(userId, action, ref, n);

  // XP por actividad (con tope diario).
  const target = Math.min(st.done, RULES.max_xp_tasks);
  const cur = count('plan_task');
  if (target > cur) {
    for (let i = cur; i < target; i += 1) gam.awardXp(userId, 'plan_task', gam.XP.plan_task, 'plan', ref);
    ev.gained.push({ action: 'plan_task', xp: gam.XP.plan_task * (target - cur), count: target - cur });
  } else if (target < cur && allowRevoke) drop('plan_task', cur - target);

  // Bono y racha del día.
  const hadBonus = count('plan_day') > 0;
  if (st.met) {
    if (!hadBonus) { gam.awardXp(userId, 'plan_day', gam.XP.plan_day, 'plan', ref); ev.gained.push({ action: 'plan_day', xp: gam.XP.plan_day }); }
    const r = gam.completeDay(userId, date, 'plan', now);
    if (r.newly) { ev.dayCompleted = true; ev.freezeEarned = r.freezeEarned; }
  } else if (allowRevoke) {
    if (hadBonus) drop('plan_day', 1);
    gam.revokeDay(userId, date, 'plan');
  }

  // Meta diaria de XP de hoy: el XP de ayer también cae hoy, y quitar XP puede dejarla sin cumplir.
  const today = gam.todayFor(userId, now);
  if (allowRevoke) {
    const goalRef = refOf(today);
    const bonus = db.prepare("SELECT id, xp_earned FROM xp_events WHERE user_id = ? AND action_type = 'daily_goal' AND ref_id = ?").get(userId, goalRef);
    const base = gam.xpOnDate(userId, today) - (bonus ? bonus.xp_earned : 0);
    if (base < (gam.getStreak(userId).goal_xp || gam.DEFAULT_GOAL)) {
      if (bonus) db.prepare('DELETE FROM xp_events WHERE id = ?').run(bonus.id);
      gam.revokeDay(userId, today, 'xp_goal');
    }
  }
  const g = gam.checkGoal(userId, now);
  ev.goalReached = g.goalReached;
  ev.dayCompleted = ev.dayCompleted || g.dayCompleted;
  ev.freezeEarned = ev.freezeEarned || g.freezeEarned;
  ev.unlocked = g.unlocked;
  return ev;
}

function setCheck(userId, itemId, date, done, now = new Date()) {
  const today = gam.todayFor(userId, now);
  if (date !== today && date !== gam.ymdAdd(today, -1)) return fail('Solo puedes marcar las actividades de hoy o de ayer');
  const it = db.prepare('SELECT id, weekday, preset FROM plan_items WHERE id = ? AND user_id = ?').get(itemId, userId);
  if (!it) return fail('No encontramos esa actividad', 404);
  if (it.weekday !== weekdayOf(date)) return fail('Esa actividad no es de ese día');
  if (isRest(it.preset)) return fail('Los descansos no se marcan');

  return db.transaction(() => {
    if (done) db.prepare('INSERT OR IGNORE INTO plan_checks (item_id, user_id, date) VALUES (?, ?, ?)').run(itemId, userId, date);
    else db.prepare('DELETE FROM plan_checks WHERE item_id = ? AND user_id = ? AND date = ?').run(itemId, userId, date);
    const ev = reconcile(userId, date, now, !done);
    const stats = dayStats(userId, date);
    return {
      date, done: !!done, stats,
      streak: gam.streakInfo(userId, now), goal: gam.goalInfo(userId, now), level: gam.levelInfo(gam.totalXp(userId)),
      xp_gained: ev.gained, goal_reached: ev.goalReached, just_incremented: ev.dayCompleted,
      freeze_earned: ev.freezeEarned, unlocked: ev.unlocked,
    };
  })();
}

module.exports = { RULES, PRESETS, createSeries, updateSeries, deleteSeries, deleteItem, starter, overview, setCheck, dayStats, weekdayOf };

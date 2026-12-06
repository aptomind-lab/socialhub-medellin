// Motor de gamificación: racha, meta diaria de XP, protectores, niveles y logros.
//
// Cómo se gana y se mantiene la racha (todo se explica en la pantalla "Mi racha"):
//   · Un DÍA CUENTA para la racha si registras tu actividad del día, cumples tu cronograma (Mi día) O llegas a tu meta diaria de XP.
//   · Cada 7 días seguidos ganas un PROTECTOR de racha (máx. 2): si fallas un día, se usa solo.
//   · Si fallas más días de los que cubren tus protectores, la racha vuelve a cero.
//   · Las fechas se calculan en la hora del país del sistema del usuario.
// La racha se guarda como días completados (streak_days): siempre se puede recalcular y auditar.
const db = require('../db');
const B = require('./brand');
const { localDate } = require('./tz');

const XP = {
  daily_activity: 10,  // registrar la actividad del día
  book: 50,            // por cada book nuevo registrado
  show: 75,            // un invitado hace show al B.O.M
  bit: 150,            // un invitado hace show al B.I.T
  firmado: 500,        // un profesional firmado
  daily_goal: 20,      // bono por cumplir la meta diaria
  plan_task: 3,        // por cada actividad del cronograma que marcas como cumplida (máx. 8 al día, ver utils/plan.js)
  plan_day: 15,        // bono por cumplir tu cronograma del día
};
const GOAL_OPTIONS = [20, 40, 80];   // Casual · Regular · Intenso
const DEFAULT_GOAL = 40;
const MAX_FREEZES = 2;
const FREEZE_EVERY = 7;              // un protector por cada 7 días seguidos

// Cómo se muestra cada fuente de XP (también lo usa la pantalla "Cómo ganar XP").
const XP_SOURCES = [
  { key: 'daily_activity', label: 'Registrar tu actividad del día', xp: XP.daily_activity, per: 'una vez al día', where: 'Mensajes' },
  { key: 'book',           label: 'Cada book que registras',        xp: XP.book,           per: 'por book',       where: 'Mensajes' },
  { key: 'show',           label: 'Un invitado tuyo hace show al B.O.M', xp: XP.show,      per: 'por invitado',   where: 'Se suma solo al escanearlo' },
  { key: 'bit',            label: 'Un invitado tuyo hace show al B.I.T', xp: XP.bit,       per: 'por invitado',   where: 'Se suma solo al escanearlo' },
  { key: 'firmado',        label: 'Un invitado tuyo queda firmado', xp: XP.firmado,        per: 'por firma',      where: 'Se suma solo al firmar' },
  { key: 'daily_goal',     label: 'Cumplir tu meta diaria de XP',   xp: XP.daily_goal,     per: 'una vez al día', where: 'Automático' },
  { key: 'plan_task',      label: 'Cumplir una actividad de tu cronograma', xp: XP.plan_task, per: 'por actividad (máx. 8 al día)', where: 'Mi día' },
  { key: 'plan_day',       label: 'Cumplir tu cronograma del día',  xp: XP.plan_day,       per: 'una vez al día', where: 'Mi día' },
];

const ACHIEVEMENTS = [
  { key: 'first_sign',     label: 'Primera firma',      icon: 'award',    desc: 'Tu primer profesional firmado' },
  { key: 'first_show',     label: 'Primer show',        icon: 'target',   desc: 'Tu primer invitado hace show al B.O.M' },
  { key: 'first_bit',      label: 'Primer B.I.T',       icon: 'ticket',   desc: 'Tu primer invitado hace show al B.I.T' },
  { key: 'streak_3',       label: 'Encendido',          icon: 'flame',    desc: '3 días seguidos de racha' },
  { key: 'streak_7',       label: 'En racha',           icon: 'flame',    desc: '7 días seguidos de racha' },
  { key: 'streak_14',      label: 'Imparable',          icon: 'bolt',     desc: '14 días seguidos de racha' },
  { key: 'streak_30',      label: 'Constante',          icon: 'star',     desc: '30 días seguidos de racha' },
  { key: 'streak_100',     label: 'Leyenda',            icon: 'crown',    desc: '100 días seguidos de racha' },
  { key: 'goal_7',         label: 'Meta cumplida x7',   icon: 'check',    desc: 'Cumple tu meta diaria de XP 7 veces' },
  { key: 'plan_7',         label: 'Día en orden x7',    icon: 'target',   desc: 'Cumple tu cronograma del día 7 veces' },
  { key: 'books_10_week',  label: 'Máquina de books',   icon: 'books',    desc: '10 books en una semana' },
  { key: 'tiktok_5h_week', label: 'Live master',        icon: 'video',    desc: '5 horas de TikTok Live en una semana' },
  { key: 'level_5',        label: 'Nivel 5',            icon: 'chart',    desc: 'Llega al nivel 5' },
  { key: 'level_10',       label: 'Nivel 10',           icon: 'rocket',   desc: 'Llega al nivel 10' },
  { key: 'league_up',      label: 'Sube de liga',       icon: 'trophy',   desc: 'Asciende de liga al cierre de una semana' },
];

// ─────── Esquema (se asegura solo al cargar; las migraciones no corren al arrancar) ───────
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info('${table}')`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
function ensureSchema() {
  // streaks / achievements / xp_events vienen de la migración 007; por si faltan (BD nueva sin migrar):
  db.exec(`
    CREATE TABLE IF NOT EXISTS streaks (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      current_streak INTEGER NOT NULL DEFAULT 0, longest_streak INTEGER NOT NULL DEFAULT 0,
      last_active_date TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS achievements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      achievement_key TEXT NOT NULL, unlocked_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(user_id, achievement_key));
    CREATE TABLE IF NOT EXISTS xp_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      action_type TEXT NOT NULL, xp_earned INTEGER NOT NULL, ref_type TEXT, ref_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_xp_user ON xp_events(user_id);
  `);
  addColumn('streaks', 'freezes', 'INTEGER NOT NULL DEFAULT 0');             // protectores disponibles
  addColumn('streaks', 'goal_xp', `INTEGER NOT NULL DEFAULT ${DEFAULT_GOAL}`); // meta diaria elegida
  addColumn('streaks', 'freeze_granted_at', 'INTEGER NOT NULL DEFAULT 0');   // racha en que se dio el último protector
  db.exec(`
    CREATE TABLE IF NOT EXISTS streak_days (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      via TEXT NOT NULL,                       -- activity | xp_goal | freeze
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, date));
    CREATE TABLE IF NOT EXISTS gam_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX IF NOT EXISTS idx_xp_user_created ON xp_events(user_id, created_at);
  `);
  // Una sola vez: convierte las rachas que ya existían en días completados.
  if (!db.prepare("SELECT 1 FROM gam_meta WHERE key = 'streak_days_backfilled'").get()) {
    const ins = db.prepare('INSERT OR IGNORE INTO streak_days (user_id, date, via) VALUES (?, ?, ?)');
    db.transaction(() => {
      db.prepare('SELECT user_id, current_streak, last_active_date FROM streaks WHERE current_streak > 0 AND last_active_date IS NOT NULL')
        .all().forEach((s) => { for (let i = 0; i < s.current_streak; i += 1) ins.run(s.user_id, ymdAdd(s.last_active_date, -i), 'activity'); });
      db.prepare("INSERT OR REPLACE INTO gam_meta (key, value) VALUES ('streak_days_backfilled', '1')").run();
    })();
  }
}

// ─────── Fechas (hora del país del usuario) ───────
function ymdAdd(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function mondayOf(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // lunes = 0
  return ymdAdd(dateStr, -dow);
}
const tzOf = (userId) => B.brandOfUser(userId).tz;
const todayFor = (userId, now = new Date()) => localDate(now, tzOf(userId));

function xpOnDate(userId, date, tz = tzOf(userId)) {
  return db.prepare(`SELECT COALESCE(SUM(xp_earned), 0) AS t FROM xp_events WHERE user_id = ? AND date(created_at, ?) = ?`)
    .get(userId, `${tz} hours`, date).t;
}
function xpBetween(userId, fromDate, toDate, tz = tzOf(userId)) {
  return db.prepare(`SELECT COALESCE(SUM(xp_earned), 0) AS t FROM xp_events WHERE user_id = ? AND date(created_at, ?) BETWEEN ? AND ?`)
    .get(userId, `${tz} hours`, fromDate, toDate).t;
}

// ─────── XP y nivel ───────
function awardXp(userId, actionType, xp, refType = null, refId = null) {
  if (!xp || xp <= 0) return;
  db.prepare('INSERT INTO xp_events (user_id, action_type, xp_earned, ref_type, ref_id) VALUES (?, ?, ?, ?, ?)')
    .run(userId, actionType, xp, refType, refId);
  // Quien gana XP entra a un grupo de la liga de esta semana.
  try { require('./league').ensureMembership(userId, mondayOf(todayFor(userId))); } catch (e) { /* la liga nunca rompe el XP */ }
}
function totalXp(userId) {
  return db.prepare('SELECT IFNULL(SUM(xp_earned), 0) AS t FROM xp_events WHERE user_id = ?').get(userId).t;
}
// Nivel n empieza en 60·(n−1)² XP: nivel 2 = 60, nivel 3 = 240, nivel 5 = 960, nivel 10 = 4 860.
const xpForLevel = (lvl) => 60 * (lvl - 1) ** 2;
function levelInfo(xp) {
  const level = 1 + Math.floor(Math.sqrt(xp / 60));
  const from = xpForLevel(level);
  const to = xpForLevel(level + 1);
  return { level, xp, level_from: from, level_to: to, into: xp - from, needed: to - xp, pct: Math.round(((xp - from) / (to - from)) * 100) };
}

// ─────── Racha ───────
function getStreakRow(userId) {
  let s = db.prepare('SELECT * FROM streaks WHERE user_id = ?').get(userId);
  if (!s) {
    db.prepare('INSERT INTO streaks (user_id) VALUES (?)').run(userId);
    s = db.prepare('SELECT * FROM streaks WHERE user_id = ?').get(userId);
  }
  return s;
}
const dayRow = (userId, date) => db.prepare('SELECT via FROM streak_days WHERE user_id = ? AND date = ?').get(userId, date);

// Racha actual: días seguidos (el protector mantiene la cadena pero no suma).
function chainFor(userId, today) {
  const start = dayRow(userId, today) ? today : ymdAdd(today, -1);
  let d = start;
  let count = 0;
  let any = false;
  for (let i = 0; i < 4000; i += 1) {
    const r = dayRow(userId, d);
    if (!r) break;
    any = true;
    if (r.via !== 'freeze') count += 1;
    d = ymdAdd(d, -1);
  }
  return any ? count : 0;
}

// Si pasaron días sin completar, los protectores los cubren (todo o nada); si no alcanzan, la racha se pierde.
function settle(userId, today = todayFor(userId)) {
  const last = db.prepare('SELECT MAX(date) AS d FROM streak_days WHERE user_id = ?').get(userId).d;
  if (!last) return;
  const missed = [];
  for (let d = ymdAdd(last, 1); d < today; d = ymdAdd(d, 1)) missed.push(d);
  if (!missed.length) return;
  const s = getStreakRow(userId);
  if (s.freezes >= missed.length && chainFor(userId, last) > 0) {
    const ins = db.prepare("INSERT OR IGNORE INTO streak_days (user_id, date, via) VALUES (?, ?, 'freeze')");
    db.transaction(() => {
      missed.forEach((d) => ins.run(userId, d));
      db.prepare('UPDATE streaks SET freezes = freezes - ? WHERE user_id = ?').run(missed.length, userId);
    })();
  }
}

// keepGrant: al deshacer un día no se vuelve a regalar el protector si la persona lo recupera (evita sacar protectores marcando y desmarcando).
function refreshCounters(userId, today = todayFor(userId), keepGrant = false) {
  const current = chainFor(userId, today);
  const s = getStreakRow(userId);
  const longest = Math.max(s.longest_streak || 0, current);
  const lastDone = db.prepare("SELECT MAX(date) AS d FROM streak_days WHERE user_id = ? AND via != 'freeze'").get(userId).d;
  let { freezes, freeze_granted_at: granted } = s;
  let freezeEarned = false;
  if (current < granted && !keepGrant) granted = 0; // la racha se reinició: vuelve a contar desde cero
  if (current >= FREEZE_EVERY && current - granted >= FREEZE_EVERY) {
    if (freezes < MAX_FREEZES) { freezes += 1; freezeEarned = true; }
    granted = current - (current % FREEZE_EVERY);
  }
  db.prepare("UPDATE streaks SET current_streak = ?, longest_streak = ?, last_active_date = ?, freezes = ?, freeze_granted_at = ?, updated_at = datetime('now') WHERE user_id = ?")
    .run(current, longest, lastDone, freezes, granted, userId);
  return { current, longest, freezes, freezeEarned };
}

// Marca un día como completado. Devuelve { newly, streak, freezeEarned }.
function completeDay(userId, date, via, now = new Date()) {
  getStreakRow(userId);
  const r = db.prepare('INSERT OR IGNORE INTO streak_days (user_id, date, via) VALUES (?, ?, ?)').run(userId, date, via);
  if (!r.changes) return { newly: false, streak: getStreakRow(userId).current_streak, freezeEarned: false };
  const c = refreshCounters(userId, localDate(now, tzOf(userId)));
  return { newly: true, streak: c.current, longest: c.longest, freezeEarned: c.freezeEarned };
}

// Deshace un día completado por `via` (solo si la persona desmarca lo que lo completó).
function revokeDay(userId, date, via) {
  const r = db.prepare('DELETE FROM streak_days WHERE user_id = ? AND date = ? AND via = ?').run(userId, date, via);
  if (r.changes) refreshCounters(userId, todayFor(userId), true);
  return r.changes > 0;
}

// ─────── Resumen para la pantalla ───────
function weekStrip(userId, today) {
  const monday = mondayOf(today);
  const names = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
  return names.map((n, i) => {
    const date = ymdAdd(monday, i);
    const r = dayRow(userId, date);
    let state = 'empty';
    if (r) state = r.via === 'freeze' ? 'freeze' : 'done';
    else if (date === today) state = 'today';
    else if (date > today) state = 'future';
    else state = 'missed';
    return { date, name: n, state, is_today: date === today };
  });
}

function streakInfo(userId, now = new Date()) {
  const tz = tzOf(userId);
  const today = localDate(now, tz);
  settle(userId, today);
  const c = refreshCounters(userId, today);
  const done = !!dayRow(userId, today);
  const lastDone = db.prepare("SELECT MAX(date) AS d FROM streak_days WHERE user_id = ? AND via != 'freeze'").get(userId).d;
  const s = getStreakRow(userId);
  return {
    current: c.current, longest: c.longest, freezes: s.freezes, max_freezes: MAX_FREEZES, freeze_every: FREEZE_EVERY,
    today, today_done: done, at_risk: c.current > 0 && !done,
    next_freeze_in: c.current >= 0 ? FREEZE_EVERY - (c.current % FREEZE_EVERY) : FREEZE_EVERY,
    last_done: lastDone, week: weekStrip(userId, today),
  };
}

function goalInfo(userId, now = new Date()) {
  const tz = tzOf(userId);
  const today = localDate(now, tz);
  const goal = getStreakRow(userId).goal_xp || DEFAULT_GOAL;
  const xpToday = xpOnDate(userId, today, tz);
  return { goal_xp: goal, xp_today: xpToday, pct: Math.min(100, Math.round((xpToday / goal) * 100)), reached: xpToday >= goal, options: GOAL_OPTIONS };
}
function setGoal(userId, goal) {
  if (!GOAL_OPTIONS.includes(goal)) return false;
  getStreakRow(userId);
  db.prepare('UPDATE streaks SET goal_xp = ? WHERE user_id = ?').run(goal, userId);
  checkGoal(userId);
  return true;
}

const ACTION_LABEL = Object.fromEntries(XP_SOURCES.map((x) => [x.key, x.label]));
function recentXp(userId, limit = 12) {
  return db.prepare('SELECT action_type, xp_earned, created_at FROM xp_events WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(userId, limit)
    .map((r) => ({ action: r.action_type, label: ACTION_LABEL[r.action_type] || r.action_type, xp: r.xp_earned, at: r.created_at }));
}

function getAchievements(userId) {
  return db.prepare('SELECT achievement_key, unlocked_at FROM achievements WHERE user_id = ?').all(userId);
}
function unlock(userId, key) {
  try {
    db.prepare('INSERT INTO achievements (user_id, achievement_key) VALUES (?, ?)').run(userId, key);
  } catch (e) { return false; } // ya desbloqueado
  try { require('./wall').onAchievement(userId, key); } catch (e) { console.error('[muro] logro', e.message); } // logros destacados al muro
  return true;
}

function summary(userId, now = new Date()) {
  const streak = streakInfo(userId, now);
  const total = totalXp(userId);
  const tz = tzOf(userId);
  const weekStart = mondayOf(streak.today);
  const unlocked = getAchievements(userId);
  const have = new Set(unlocked.map((a) => a.achievement_key));
  return {
    streak, goal: goalInfo(userId, now), level: levelInfo(total), xp_total: total,
    xp_week: xpBetween(userId, weekStart, ymdAdd(weekStart, 6), tz),
    achievements: ACHIEVEMENTS.map((a) => ({ ...a, unlocked: have.has(a.key), unlocked_at: unlocked.find((u) => u.achievement_key === a.key)?.unlocked_at || null })),
    xp_sources: XP_SOURCES, recent: recentXp(userId),
    country: B.brandOfUser(userId).label,
  };
}

// ─────── Reglas que se disparan al ganar XP ───────
// Devuelve los eventos que la pantalla puede celebrar (y que los avisos push pueden usar).
function checkGoal(userId, now = new Date()) {
  const events = { goalReached: false, dayCompleted: false, streak: null, freezeEarned: false, unlocked: [] };
  const tz = tzOf(userId);
  const today = localDate(now, tz);
  const g = goalInfo(userId, now);
  if (g.reached) {
    const refId = parseInt(today.replace(/-/g, ''), 10);
    const had = db.prepare("SELECT 1 FROM xp_events WHERE user_id = ? AND action_type = 'daily_goal' AND ref_id = ?").get(userId, refId);
    if (!had) {
      awardXp(userId, 'daily_goal', XP.daily_goal, 'date', refId);
      events.goalReached = true;
    }
    const r = completeDay(userId, today, 'xp_goal', now);
    if (r.newly) { events.dayCompleted = true; events.streak = r.streak; events.freezeEarned = r.freezeEarned; }
  }
  events.unlocked = checkAchievements(userId);
  return events;
}

function checkAchievements(userId) {
  const got = [];
  const t = (key, cond) => { if (cond && unlock(userId, key)) got.push(key); };
  const streak = getStreakRow(userId);
  const best = Math.max(streak.current_streak || 0, streak.longest_streak || 0);
  t('streak_3', best >= 3); t('streak_7', best >= 7); t('streak_14', best >= 14);
  t('streak_30', best >= 30); t('streak_100', best >= 100);
  const goals = db.prepare("SELECT COUNT(*) AS c FROM xp_events WHERE user_id = ? AND action_type = 'daily_goal'").get(userId).c;
  t('goal_7', goals >= 7);
  const planDays = db.prepare("SELECT COUNT(*) AS c FROM xp_events WHERE user_id = ? AND action_type = 'plan_day'").get(userId).c;
  t('plan_7', planDays >= 7);
  const lvl = levelInfo(totalXp(userId)).level;
  t('level_5', lvl >= 5); t('level_10', lvl >= 10);
  const count = (a) => db.prepare('SELECT COUNT(*) AS c FROM xp_events WHERE user_id = ? AND action_type = ?').get(userId, a).c;
  t('first_show', count('show') >= 1); t('first_bit', count('bit') >= 1); t('first_sign', count('firmado') >= 1);
  return got;
}

// ─────── Hooks públicos (los llaman las rutas de mensajes, escaneo y firma) ───────
const notify = (userId, kind, data) => {
  try { require('./gam_push').onEvent(userId, kind, data); } catch (e) { /* los avisos nunca rompen el juego */ }
};

// Tras guardar la actividad del día. prev/next: valores antes y después (para saber cuántos books son nuevos).
function onActivityRegistered(userId, dateStr, prev, next) {
  const now = new Date();
  const today = todayFor(userId, now);
  const refId = parseInt(dateStr.replace(/-/g, ''), 10);
  const gained = [];
  const before = streakInfo(userId, now);

  // XP por registrar el día: una vez por fecha.
  if (!db.prepare("SELECT 1 FROM xp_events WHERE user_id = ? AND action_type = 'daily_activity' AND ref_id = ?").get(userId, refId)) {
    awardXp(userId, 'daily_activity', XP.daily_activity, 'date', refId);
    gained.push({ action: 'daily_activity', xp: XP.daily_activity });
  }
  // XP por books NUEVOS.
  const bookDelta = Math.max(0, (next.books || 0) - (prev.books || 0));
  if (bookDelta > 0) {
    awardXp(userId, 'book', XP.book * bookDelta, 'date', refId);
    gained.push({ action: 'book', xp: XP.book * bookDelta, count: bookDelta });
  }

  // La racha solo cuenta días de hoy o de ayer (evita rellenar fechas viejas o futuras).
  let completed = { newly: false, streak: before.current, freezeEarned: false };
  if (dateStr === today || dateStr === ymdAdd(today, -1)) completed = completeDay(userId, dateStr, 'activity', now);

  const goalEv = checkGoal(userId, now);

  // Logros semanales.
  const weekStart = mondayOf(dateStr);
  const w = db.prepare('SELECT IFNULL(SUM(books), 0) AS wb, IFNULL(SUM(tiktok_minutes), 0) AS wt FROM daily_activity WHERE user_id = ? AND date >= ?').get(userId, weekStart);
  const unlocked = [...goalEv.unlocked];
  if (w.wb >= 10 && unlock(userId, 'books_10_week')) unlocked.push('books_10_week');
  if (w.wt >= 300 && unlock(userId, 'tiktok_5h_week')) unlocked.push('tiktok_5h_week');
  unlocked.push(...checkAchievements(userId).filter((k) => !unlocked.includes(k)));

  const after = streakInfo(userId, now);
  const result = {
    streak: after, goal: goalInfo(userId, now), level: levelInfo(totalXp(userId)),
    xp_gained: gained, goal_reached: goalEv.goalReached,
    just_incremented: completed.newly || goalEv.dayCompleted,
    freeze_earned: completed.freezeEarned || goalEv.freezeEarned,
    unlocked,
  };
  return result; // quien registra su día está en la pantalla: se celebra ahí, no con un aviso push
}

function afterScan(userId, action, xp, guestId) {
  awardXp(userId, action, xp, 'guest', guestId);
  const ev = checkGoal(userId);
  if (ev.goalReached) notify(userId, 'goal', {});
  ev.unlocked.forEach((key) => notify(userId, 'achievement', { key }));
  notify(userId, 'xp', { action, xp });
  return ev;
}
const onShowScanned = (userId, guestId) => afterScan(userId, 'show', XP.show, guestId);
const onBitScanned = (userId, guestId) => afterScan(userId, 'bit', XP.bit, guestId);
const onFirmado = (userId, guestId) => afterScan(userId, 'firmado', XP.firmado, guestId);

ensureSchema();

module.exports = {
  XP, XP_SOURCES, ACHIEVEMENTS, GOAL_OPTIONS, DEFAULT_GOAL, MAX_FREEZES, FREEZE_EVERY,
  awardXp, totalXp, levelInfo, xpForLevel, xpOnDate, xpBetween,
  getStreak: getStreakRow, streakInfo, goalInfo, setGoal, summary, recentXp,
  completeDay, revokeDay, settle, refreshCounters, checkGoal, checkAchievements,
  unlock, getAchievements,
  onActivityRegistered, onShowScanned, onBitScanned, onFirmado,
  mondayOf, ymdAdd, todayFor, tzOf,
};

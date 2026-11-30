// Ligas semanales: grupos de hasta 30 personas del mismo sistema y nivel que compiten por XP de lunes a domingo.
// Al cerrar la semana, los mejores ascienden de liga y los últimos descienden (con ≥ 5 en el grupo).
// Los grupos se arman cuando alguien entra a "Mi racha" o gana XP esa semana (no se llenan de cuentas dormidas).
const db = require('../db');
const B = require('./brand');
const { localDate } = require('./tz');
const gam = require('./gamification');

const TIERS = ['Bronce', 'Plata', 'Oro', 'Platino', 'Zafiro', 'Rubí', 'Esmeralda', 'Diamante', 'Diamante Azul', 'Diamante Negro'];
const COHORT_SIZE = 30;
const MIN_FOR_MOVES = 5;

function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS league_tiers (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      tier INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS league_cohorts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, week_start TEXT NOT NULL, tier INTEGER NOT NULL, pool INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS league_members (
      week_start TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cohort_id INTEGER NOT NULL REFERENCES league_cohorts(id) ON DELETE CASCADE, tier INTEGER NOT NULL,
      PRIMARY KEY (week_start, user_id));
    CREATE TABLE IF NOT EXISTS league_results (
      week_start TEXT NOT NULL, user_id INTEGER NOT NULL, tier_from INTEGER NOT NULL, tier_to INTEGER NOT NULL,
      rank INTEGER NOT NULL, xp INTEGER NOT NULL, size INTEGER NOT NULL,
      PRIMARY KEY (week_start, user_id));
    CREATE TABLE IF NOT EXISTS league_closed (week_start TEXT PRIMARY KEY, closed_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS idx_league_members_cohort ON league_members(cohort_id);
  `);
}
ensureSchema();

const tierOf = (userId) => (db.prepare('SELECT tier FROM league_tiers WHERE user_id = ?').get(userId) || { tier: 0 }).tier;
const poolOf = (userId) => (db.prepare('SELECT system_id FROM users WHERE id = ?').get(userId) || {}).system_id || 0;

// Zonas del ranking según el tamaño del grupo.
function zonesFor(size) {
  if (size < MIN_FOR_MOVES) return { up: 0, down: 0 };
  const n = Math.min(5, Math.max(1, Math.floor(size * 0.2)));
  return { up: n, down: n };
}

// Mete al usuario en un grupo de la semana (si aún no está).
function ensureMembership(userId, weekStart) {
  const has = db.prepare('SELECT cohort_id FROM league_members WHERE week_start = ? AND user_id = ?').get(weekStart, userId);
  if (has) return has.cohort_id;
  const tier = tierOf(userId);
  const pool = poolOf(userId);
  let cohort = db.prepare(`
    SELECT c.id FROM league_cohorts c
    WHERE c.week_start = ? AND c.tier = ? AND c.pool = ?
      AND (SELECT COUNT(*) FROM league_members m WHERE m.cohort_id = c.id) < ?
    ORDER BY c.id LIMIT 1`).get(weekStart, tier, pool, COHORT_SIZE);
  if (!cohort) {
    const id = db.prepare('INSERT INTO league_cohorts (week_start, tier, pool) VALUES (?, ?, ?)').run(weekStart, tier, pool).lastInsertRowid;
    cohort = { id };
  }
  db.prepare('INSERT OR IGNORE INTO league_members (week_start, user_id, cohort_id, tier) VALUES (?, ?, ?, ?)').run(weekStart, userId, cohort.id, tier);
  return cohort.id;
}

function weekXpFor(userId, weekStart) {
  return gam.xpBetween(userId, weekStart, gam.ymdAdd(weekStart, 6), gam.tzOf(userId));
}

// Ranking del grupo del usuario esta semana.
function getLeague(userId, now = new Date()) {
  const tz = gam.tzOf(userId);
  const today = localDate(now, tz);
  const weekStart = gam.mondayOf(today);
  const cohortId = ensureMembership(userId, weekStart);
  const members = db.prepare(`
    SELECT m.user_id AS id, u.full_name, s.nombre AS system_name
    FROM league_members m JOIN users u ON u.id = m.user_id LEFT JOIN systems s ON s.id = u.system_id
    WHERE m.cohort_id = ?`).all(cohortId);
  const rows = members.map((m) => ({ ...m, xp: weekXpFor(m.id, weekStart) }))
    .sort((a, b) => b.xp - a.xp || a.full_name.localeCompare(b.full_name));
  const { up, down } = zonesFor(rows.length);
  rows.forEach((r, i) => {
    r.rank = i + 1;
    r.zone = r.xp > 0 && i < up ? 'up' : (i >= rows.length - down && down > 0 ? 'down' : 'stay');
    r.me = r.id === userId;
  });
  const tier = tierOf(userId);
  // Fin de semana = próximo lunes 00:00 hora local → milisegundos restantes.
  const endUtc = Date.parse(`${gam.ymdAdd(weekStart, 7)}T00:00:00Z`) - tz * 3600 * 1000;
  const me = rows.find((r) => r.me);
  return {
    tier, tier_name: TIERS[tier], next_tier_name: TIERS[tier + 1] || null, tiers: TIERS,
    week_start: weekStart, ends_in_hours: Math.max(0, Math.round((endUtc - now.getTime()) / 3600000)),
    size: rows.length, zones: { up, down }, rows, my_rank: me ? me.rank : null, my_zone: me ? me.zone : 'stay',
    // XP que le faltan para entrar a la zona de ascenso (si aún no está)
    xp_to_promotion: me && up && me.rank > up ? Math.max(1, rows[up - 1].xp - me.xp + 1) : 0,
  };
}

// Cierra las semanas ya terminadas: ascensos, descensos y resultados. Idempotente.
// `notify(userId, result)` se llama por cada persona con su resultado.
function closeWeeks(now = new Date(), notify = null) {
  // Semana cerrada = termina antes del lunes de la hora más atrasada que usamos (México, UTC-6).
  const limit = gam.mondayOf(localDate(now, -6));
  const pending = db.prepare(`
    SELECT DISTINCT week_start FROM league_members
    WHERE week_start < ? AND week_start NOT IN (SELECT week_start FROM league_closed)`).all(limit).map((r) => r.week_start);
  const out = [];
  pending.forEach((weekStart) => {
    db.transaction(() => {
      db.prepare('SELECT id, tier FROM league_cohorts WHERE week_start = ?').all(weekStart).forEach((c) => {
        const ms = db.prepare('SELECT user_id FROM league_members WHERE cohort_id = ?').all(c.id)
          .map((m) => ({ id: m.user_id, xp: weekXpFor(m.user_id, weekStart), name: (db.prepare('SELECT full_name FROM users WHERE id = ?').get(m.user_id) || {}).full_name || '' }))
          .sort((a, b) => b.xp - a.xp || a.name.localeCompare(b.name));
        const { up, down } = zonesFor(ms.length);
        ms.forEach((m, i) => {
          let to = c.tier;
          if (m.xp > 0 && i < up) to = Math.min(TIERS.length - 1, c.tier + 1);
          else if (down && i >= ms.length - down) to = Math.max(0, c.tier - 1);
          db.prepare('INSERT OR REPLACE INTO league_tiers (user_id, tier) VALUES (?, ?)').run(m.id, to);
          db.prepare('INSERT OR REPLACE INTO league_results (week_start, user_id, tier_from, tier_to, rank, xp, size) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(weekStart, m.id, c.tier, to, i + 1, m.xp, ms.length);
          if (to > c.tier) gam.unlock(m.id, 'league_up');
          out.push({ user_id: m.id, week_start: weekStart, from: c.tier, to, rank: i + 1, size: ms.length, xp: m.xp });
        });
      });
      db.prepare('INSERT OR IGNORE INTO league_closed (week_start) VALUES (?)').run(weekStart);
    })();
  });
  if (notify) out.forEach((r) => { try { notify(r.user_id, r); } catch (e) { /* nunca rompe el cierre */ } });
  return out;
}

module.exports = { TIERS, COHORT_SIZE, zonesFor, ensureMembership, getLeague, closeWeeks, tierOf };

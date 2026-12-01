// Uso de la plataforma: guarda los días en que cada persona entró (al menos una petición autenticada ese día, hora de
// Colombia). Alimenta el conteo «usuarios que la usaron por lo menos una vez en el mes» del Líder Supremo.
//
// Antes de existir este registro no se guardaba quién entraba; por eso, una sola vez, se reconstruyen los días anteriores
// a partir de lo que dejó cada persona (actividad registrada, XP ganado y escaneos). Cuando no hay otra señal, un usuario
// que solo entró a mirar y no hizo nada antes de este registro no aparece como activo.
const db = require('../db');
const { localDate } = require('./tz');

db.exec(`
  CREATE TABLE IF NOT EXISTS user_active_days (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    src TEXT NOT NULL DEFAULT 'app',             -- app = entró a la plataforma · backfill = reconstruido
    PRIMARY KEY (user_id, day));
  CREATE INDEX IF NOT EXISTS idx_uad_day ON user_active_days(day);
  CREATE TABLE IF NOT EXISTS usage_meta (key TEXT PRIMARY KEY, value TEXT);
`);

const seen = new Map(); // userId → último día guardado (evita escribir en cada petición)
function touch(userId) {
  try {
    const today = localDate();
    if (seen.get(userId) === today) return;
    db.prepare("INSERT OR IGNORE INTO user_active_days (user_id, day, src) VALUES (?, ?, 'app')").run(userId, today);
    seen.set(userId, today);
  } catch (e) { /* el registro de uso nunca rompe una petición */ }
}

// Se llama al arrancar el servidor, cuando ya existen todas las tablas.
function backfillOnce() {
  try {
    if (db.prepare("SELECT 1 FROM usage_meta WHERE key = 'backfill_v1'").get()) return;
    db.transaction(() => {
      db.exec("INSERT OR IGNORE INTO user_active_days (user_id, day, src) SELECT user_id, date, 'backfill' FROM daily_activity WHERE user_id IN (SELECT id FROM users)");
      db.exec("INSERT OR IGNORE INTO user_active_days (user_id, day, src) SELECT user_id, date(created_at, '-5 hours'), 'backfill' FROM xp_events WHERE user_id IN (SELECT id FROM users)");
      db.exec("INSERT OR IGNORE INTO user_active_days (user_id, day, src) SELECT scanned_by, date(scanned_at, '-5 hours'), 'backfill' FROM stage_history WHERE scanned_by IN (SELECT id FROM users)");
      db.prepare("INSERT OR REPLACE INTO usage_meta (key, value) VALUES ('backfill_v1', '1')").run();
    })();
  } catch (e) { console.warn('[uso] no se pudo reconstruir el uso anterior:', e.message); }
}

function stats(now = new Date()) {
  const today = localDate(now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const one = (sql, ...p) => db.prepare(sql).get(...p).c;
  const registered = one('SELECT COUNT(*) AS c FROM users');
  const used = one('SELECT COUNT(DISTINCT d.user_id) AS c FROM user_active_days d JOIN users u ON u.id = d.user_id WHERE d.day >= ? AND d.day <= ?', monthStart, today);
  const since = db.prepare("SELECT MIN(day) AS d FROM user_active_days WHERE src = 'app'").get().d;
  return {
    month: today.slice(0, 7), registered, active_accounts: one('SELECT COUNT(*) AS c FROM users WHERE active = 1'),
    used_month: used, used_pct: registered ? Math.round((used / registered) * 100) : 0,
    tracking_since: since,
  };
}

module.exports = { touch, backfillOnce, stats };

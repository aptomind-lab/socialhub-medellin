// Top de la semana en "Mi racha": los 3 con más clientes nuevos y los 3 con más books de lunes a domingo.
// Se ve de toda Latinoamérica (todos los sistemas) o solo del sistema de la persona.
//
// Qué cuenta:
//   · Books           invitados que cada uno registró en Invitados esa semana (cada uno con nombre y QR: verificable).
//   · Clientes nuevos clientes de producto registrados esa semana en Distribución que ya tienen al menos un pedido
//                     (sin archivar). Si se decide medir otra cosa (p. ej. firmados), solo cambia METRICS.clients.
// Cada registro se ubica en la semana según la hora del país de su sistema (Colombia, México…), igual que la racha.
// Empates: arriba queda quien llegó primero a esa cifra.
// No entra el Líder Supremo (es el dueño de la plataforma, no compite).
const db = require('../db');
const B = require('./brand');
const gam = require('./gamification');

// Hora local del sistema de cada usuario, para SQLite: '-5 hours', '-6 hours'…
const TZ_SQL = `CASE s.country ${Object.values(B.COUNTRIES).map((c) => `WHEN '${c.code}' THEN '${c.tz} hours'`).join(' ')} ELSE '${B.COUNTRIES[B.DEFAULT_COUNTRY].tz} hours' END`;

const METRICS = {
  books: {
    label: 'books',
    sql: `SELECT g.distributor_id AS uid, COUNT(*) AS n, MAX(g.created_at) AS last_at
          FROM guests g JOIN users u ON u.id = g.distributor_id LEFT JOIN systems s ON s.id = u.system_id
          WHERE g.created_at >= ? AND g.created_at < ? AND date(g.created_at, ${TZ_SQL}) BETWEEN ? AND ?
          GROUP BY g.distributor_id`,
  },
  clients: {
    label: 'clientes nuevos',
    sql: `SELECT c.owner_id AS uid, COUNT(*) AS n, MAX(c.created_at) AS last_at
          FROM dist_customers c JOIN users u ON u.id = c.owner_id LEFT JOIN systems s ON s.id = u.system_id
          WHERE c.archived = 0 AND c.created_at >= ? AND c.created_at < ? AND date(c.created_at, ${TZ_SQL}) BETWEEN ? AND ?
            AND EXISTS (SELECT 1 FROM dist_orders o WHERE o.customer_id = c.id)
          GROUP BY c.owner_id`,
  },
};

const hasTable = (t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);

// Lista completa (de mayor a menor) de una métrica en la semana, con la racha viva de cada uno.
function ranking(metric, from, to, systemId, yesterday) {
  if (metric === 'clients' && !hasTable('dist_customers')) return [];
  // Rango amplio en UTC para usar el índice; el filtro exacto por día local va en el date(...).
  const lo = `${gam.ymdAdd(from, -1)} 00:00:00`; const hi = `${gam.ymdAdd(to, 2)} 00:00:00`;
  return db.prepare(`
    WITH counts AS (${METRICS[metric].sql})
    SELECT u.id, u.full_name, u.system_id, s.nombre AS system_name, counts.n,
           CASE WHEN st.last_active_date >= ? THEN IFNULL(st.current_streak, 0) ELSE 0 END AS streak
    FROM counts JOIN users u ON u.id = counts.uid
    LEFT JOIN systems s ON s.id = u.system_id
    LEFT JOIN streaks st ON st.user_id = u.id
    WHERE u.active = 1 AND u.role <> 'lider_supremo' ${systemId ? 'AND u.system_id = ?' : ''}
    ORDER BY counts.n DESC, counts.last_at ASC, u.full_name COLLATE NOCASE ASC -- en empate, queda arriba quien llegó primero a esa cifra
  `).all(lo, hi, from, to, yesterday, ...(systemId ? [systemId] : []));
}

function board(rows, viewerId) {
  const top = rows.slice(0, 3).map((r) => ({ id: r.id, name: r.full_name, system_name: r.system_name, n: r.n, streak: r.streak, me: r.id === viewerId }));
  const mine = rows.find((r) => r.id === viewerId);
  const n = mine ? mine.n : 0;
  const rank = mine ? 1 + rows.filter((r) => r.n > n).length : null;
  const third = rows[2] ? rows[2].n : 0;
  const inTop = !!(mine && rows.slice(0, 3).some((r) => r.id === viewerId));
  // Para entrar al top 3 hay que superar al 3.º (si aún no hay 3, basta con sumar 1).
  const need = inTop ? 0 : Math.max(1, rows.length < 3 ? 1 - n : third - n + 1);
  return { top, total: rows.length, me: { n, rank, in_top: inTop, need } };
}

// viewer: req.user. scope: 'latam' | 'system'. systemId solo lo puede elegir el Líder Supremo.
function topWeek(viewer, scope = 'latam', requestedSystemId = null) {
  const today = gam.todayFor(viewer.id);
  const from = gam.mondayOf(today); const to = gam.ymdAdd(from, 6);
  const yesterday = gam.ymdAdd(today, -1);
  const isSupreme = viewer.role === 'lider_supremo';
  const systems = isSupreme ? db.prepare('SELECT id, nombre FROM systems WHERE active = 1 ORDER BY nombre').all() : [];
  let systemId = null;
  if (scope === 'system') {
    systemId = isSupreme ? (systems.find((s) => s.id === Number(requestedSystemId)) || systems[0] || {}).id || null : viewer.system_id || null;
    if (!systemId) scope = 'latam';
  }
  const own = viewer.system_id ? db.prepare('SELECT nombre FROM systems WHERE id = ?').get(viewer.system_id) : null;
  const shown = systemId ? db.prepare('SELECT nombre FROM systems WHERE id = ?').get(systemId) : null;
  // Días que faltan para el cierre (domingo a medianoche, hora del país de quien mira).
  const daysLeft = Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${today}T00:00:00Z`)) / 86400000);
  return {
    week_start: from, week_end: to, days_left: daysLeft,
    competes: !isSupreme, scope, system_id: systemId, system_name: shown ? shown.nombre : null,
    own_system_name: own ? own.nombre : null, systems,
    clients: board(ranking('clients', from, to, systemId, yesterday), viewer.id),
    books: board(ranking('books', from, to, systemId, yesterday), viewer.id),
  };
}

module.exports = { topWeek };

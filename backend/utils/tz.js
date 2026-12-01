// Colombia es UTC-5 sin DST. Centralizado para que filtros de fecha sobre
// stage_history (embudo, today-count) y sellos como bit_date se interpreten
// en hora local. El storage sigue siendo UTC (datetime('now')).
const TZ_OFFSET_HOURS = -5;
const SQL_TZ = `${TZ_OFFSET_HOURS} hours`; // p.ej. '-5 hours' para SQLite date(x, ...)

// Devuelve la fecha local en formato YYYY-MM-DD (por defecto Colombia; `offset` en horas para otro país).
function localDate(d = new Date(), offset = TZ_OFFSET_HOURS) {
  const shifted = new Date(d.getTime() + offset * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

// Devuelve la hora local Colombia en formato HH:MM (24h) — para comparar
// contra events.event_time y saber si la ocurrencia de hoy ya pasó.
function localTime(d = new Date(), offset = TZ_OFFSET_HOURS) {
  const shifted = new Date(d.getTime() + offset * 3600 * 1000);
  return shifted.toISOString().slice(11, 16);
}

// "Ahora" en hora local: un Date cuyos campos UTC (getUTCFullYear, getUTCMonth, getUTCDate…) son la hora de pared local.
// Úsalo en vez de `new Date()` para calcular "hoy", "esta semana" o "este mes"; con UTC puro, pasadas las 7 p.m.
// de Colombia ya es el día (y a fin de mes, el mes) siguiente.
function localNow(offset = TZ_OFFSET_HOURS) {
  return new Date(Date.now() + offset * 3600 * 1000);
}

module.exports = { SQL_TZ, TZ_OFFSET_HOURS, localDate, localTime, localNow };

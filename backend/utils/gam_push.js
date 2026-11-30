// Avisos del juego: recordatorios de racha, aviso de liga y celebraciones de logros/XP.
// El programador corre cada 5 minutos y decide por persona según su hora local (la del país de su sistema).
const db = require('../db');
const gam = require('./gamification');
const league = require('./league');
const push = require('./push');
const { localDate } = require('./tz');

const URL = '/dashboard/#racha';
const hhmm = (now, tz) => new Date(now.getTime() + tz * 3600 * 1000).toISOString().slice(11, 16);
const addMinutes = (t, m) => { const [h, mi] = t.split(':').map(Number); const x = Math.min(23 * 60 + 59, h * 60 + mi + m); return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

// ─────── Textos ───────
function reminderText(streak, name, seed) {
  const first = String(name || '').split(/\s+/)[0] || '';
  if (streak >= 30) return { title: `${streak} días de racha`, body: `${first}, un mes entero no se tira por un día. Regístralo y sigue.` };
  if (streak >= 7) return { title: `Tu racha de ${streak} días está en juego`, body: pick([`Te toma un minuto: registra tu actividad de hoy y sigue encendida.`, `${first}, hoy todavía no suma. No dejes que se apague.`], seed) };
  if (streak >= 1) return { title: `No pierdas tu racha de ${streak} día${streak === 1 ? '' : 's'}`, body: `Registra tu actividad de hoy y mañana serán ${streak + 1}.` };
  return { title: 'Hoy puedes empezar una racha', body: `${first}, registra tu actividad del día y arranca de nuevo. El primer día es el más fácil.` };
}
function lastCallText(streak) {
  return { title: 'Última llamada', body: `Tu racha de ${streak} días se apaga a medianoche. Registra tu día ahora.` };
}

// ─────── Avisos por evento (los dispara el juego al ganar XP o desbloquear logros) ───────
function onEvent(userId, kind, data) {
  const today = gam.todayFor(userId);
  let payload = null;
  let k = kind;
  if (kind === 'achievement') {
    const a = gam.ACHIEVEMENTS.find((x) => x.key === data.key);
    if (a) payload = { title: 'Logro desbloqueado', body: `${a.label}: ${a.desc}`, url: URL, tag: `ach-${a.key}` };
  } else if (kind === 'goal') {
    payload = { title: 'Meta del día cumplida', body: `+${gam.XP.daily_goal} XP de bono. Tu racha de hoy está asegurada.`, url: URL, tag: 'goal' };
  } else if (kind === 'xp') {
    const label = { show: 'Un invitado tuyo hizo show al B.O.M', bit: 'Un invitado tuyo hizo show al B.I.T', firmado: 'Un invitado tuyo quedó firmado' }[data.action];
    if (label) { payload = { title: `+${data.xp} XP`, body: label, url: URL, tag: `xp-${data.action}` }; k = `xp_${data.action}`; }
  }
  if (!payload) return;
  push.sendToUser(userId, payload, k, today).catch(() => {});
}

// ─────── Resultado semanal de la liga ───────
function notifyLeagueResult(userId, r) {
  const T = league.TIERS;
  const today = gam.todayFor(userId);
  let body;
  if (r.to > r.from) body = `Subiste a la liga ${T[r.to]}. Puesto ${r.rank} de ${r.size}.`;
  else if (r.to < r.from) body = `Bajaste a la liga ${T[r.to]}. Esta semana puedes volver a subir.`;
  else body = `Te quedas en la liga ${T[r.to]}. Terminaste en el puesto ${r.rank} de ${r.size}.`;
  push.sendToUser(userId, { title: 'Cerró la liga de la semana', body, url: URL, tag: 'league-result' }, 'league_result', today).catch(() => {});
}

// ─────── Programador ───────
async function tick(now = new Date()) {
  const out = { sent: [] };
  try { league.closeWeeks(now, notifyLeagueResult); } catch (e) { console.error('[liga] cierre', e.message); }
  const users = db.prepare(`
    SELECT p.user_id, p.reminder_time, u.full_name FROM push_prefs p JOIN users u ON u.id = p.user_id
    WHERE p.enabled = 1 AND u.active = 1 AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = p.user_id)`).all();
  for (const u of users) {
    try {
      const tz = gam.tzOf(u.user_id);
      const today = localDate(now, tz);
      const t = hhmm(now, tz);
      const info = gam.streakInfo(u.user_id, now);
      const recentlyActive = info.last_done && dayDiff(info.last_done, today) <= 7;
      const send = async (kind, payload) => {
        const r = await push.sendToUser(u.user_id, { url: URL, tag: kind, ...payload }, kind, today);
        if (r.sent) out.sent.push({ user: u.user_id, kind });
        return r;
      };

      // 1) Recordatorio a la hora elegida, si hoy todavía no cumple.
      if (!info.today_done && recentlyActive && t >= u.reminder_time && t < '21:30' && !push.sentOn(u.user_id, 'streak_reminder', today)) {
        await send('streak_reminder', reminderText(info.current, u.full_name, u.user_id + dayDiff('2026-01-01', today)));
      }
      // 2) Última llamada 2 h 30 después (máx. 22:00), solo con racha en juego.
      const lastCall = addMinutes(u.reminder_time, 150) > '22:00' ? '22:00' : addMinutes(u.reminder_time, 150);
      if (!info.today_done && info.current >= 2 && t >= lastCall && t < '23:00'
          && push.sentOn(u.user_id, 'streak_reminder', today) && !push.sentOn(u.user_id, 'streak_last', today)) {
        await send('streak_last', lastCallText(info.current));
      }
      // 3) Racha perdida: un mensaje, por la mañana, para volver a empezar.
      if (info.current === 0 && info.last_done && dayDiff(info.last_done, today) === 2 && t >= '09:00' && t < '12:00'
          && !push.sentOn(u.user_id, 'streak_lost', today)) {
        await send('streak_lost', { title: 'Tu racha se apagó', body: `Hoy puedes empezar una nueva. Tu mejor racha es de ${gam.getStreak(u.user_id).longest_streak} días: puedes superarla.` });
      }
      // 4) Sábado por la tarde: cómo vas en la liga (una vez por semana).
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7; // lunes = 0
      if (dow === 5 && t >= '17:00' && t < '21:00' && !push.sentSince(u.user_id, 'league_warn', gam.mondayOf(today))) {
        const lg = league.getLeague(u.user_id, now);
        if (lg.size >= 2) {
          let body = null;
          if (lg.my_zone === 'up') body = `Vas en el puesto ${lg.my_rank} de ${lg.size}, zona de ascenso. Defiéndelo hasta el domingo.`;
          else if (lg.my_zone === 'down') body = `Estás en zona de descenso (puesto ${lg.my_rank} de ${lg.size}). Aún puedes salir esta semana.`;
          else if (lg.xp_to_promotion > 0 && lg.xp_to_promotion <= 150) body = `Te faltan ${lg.xp_to_promotion} XP para entrar a la zona de ascenso.`;
          if (body) await send('league_warn', { title: `Liga ${lg.tier_name}`, body });
        }
      }
    } catch (e) { console.error('[avisos] usuario', u.user_id, e.message); }
  }
  return out;
}

let timer = null;
function startScheduler() {
  if (timer) return;
  const run = () => tick().catch((e) => console.error('[avisos]', e.message));
  setTimeout(run, 30 * 1000);
  timer = setInterval(run, 5 * 60 * 1000);
  console.log(`[avisos] programador activo (${push.configured() ? 'claves VAPID configuradas' : 'sin claves VAPID: no se envían push'})`);
}

module.exports = { onEvent, tick, startScheduler, notifyLeagueResult, reminderText };

// Alertas de operación: avisan al Líder Supremo cuando algo de la plataforma falla, sin que tenga que entrar a revisar.
//
// Qué vigila:
//   · backup_failed   la copia diaria falló
//   · backup_remote   la copia quedó solo en el servidor (no se pudo subir fuera)
//   · backup_stale    pasaron más de 30 horas sin una copia buena
//   · disk            el disco de datos está casi lleno
//   · errors          varios errores internos (respuestas 500) en pocos minutos
//   · email_provider  el proveedor de correo (Resend) está rechazando los envíos
//   · crash           el servidor se cayó por un error inesperado y se reinició
//   · test            alerta de prueba lanzada desde el panel
//
// Cómo avisa (los tres a la vez, para que un canal caído no deje a nadie a ciegas):
//   1) Correo a ALERT_EMAILS (variable opcional, separados por coma) o, si no existe, a los Líderes Supremos activos.
//   2) Notificación en la campana del dashboard.
//   3) Aviso push al celular, si el Líder Supremo lo tiene activado.
//
// Cada problema abre UNA alerta. Mientras siga abierta no se repite el aviso, salvo un recordatorio cada REPEAT_HOURS.
// Cuando el problema se resuelve solo (p. ej. la siguiente copia sale bien), se cierra y se avisa que volvió a la normalidad.
// La caída del servidor completo no se puede detectar desde adentro: para eso va un monitor externo (ver el panel).
const fs = require('fs');
const path = require('path');
const db = require('../db');

const REPEAT_HOURS = 12;
const MAX_EMAILS_PER_HOUR = 8;
const ERROR_WINDOW_MIN = 10;
const ERROR_THRESHOLD = 3;          // errores 500 en la ventana para abrir la alerta
const ERROR_QUIET_MIN = 60;         // sin errores este tiempo → se cierra
const BACKUP_STALE_HOURS = 30;
const DISK_WARN = 0.85; const DISK_CRIT = 0.95; const DISK_OK = 0.8;

const KINDS = {
  backup_failed: { label: 'Copia de seguridad fallida' },
  backup_remote: { label: 'Copia sin subir fuera del servidor' },
  backup_stale: { label: 'Copias de seguridad atrasadas' },
  disk: { label: 'Disco casi lleno' },
  errors: { label: 'Errores internos' },
  email_provider: { label: 'Problema con el envío de correos' },
  crash: { label: 'El servidor se reinició por un error', event: true },
  test: { label: 'Alerta de prueba', event: true },
};

db.exec(`CREATE TABLE IF NOT EXISTS ops_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'warning',
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', count INTEGER NOT NULL DEFAULT 1,
  first_at TEXT NOT NULL DEFAULT (datetime('now')), last_at TEXT NOT NULL DEFAULT (datetime('now')),
  notified_at TEXT, notify_result TEXT, resolved_at TEXT, resolved_notice_at TEXT);
  CREATE INDEX IF NOT EXISTS idx_ops_alerts_kind ON ops_alerts(kind, resolved_at);`);

const isEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
function recipients() {
  const fromEnv = String(process.env.ALERT_EMAILS || '').split(',').map((s) => s.trim()).filter(isEmail);
  if (fromEnv.length) return { emails: [...new Set(fromEnv)], source: 'env' };
  const ls = db.prepare("SELECT email FROM users WHERE role = 'lider_supremo' AND active = 1 AND email IS NOT NULL AND email <> ''").all().map((r) => r.email.trim()).filter(isEmail);
  return { emails: [...new Set(ls)], source: 'lider_supremo' };
}
const supremeIds = () => db.prepare("SELECT id FROM users WHERE role = 'lider_supremo' AND active = 1").all().map((r) => r.id);
function dashboardUrl() {
  const origin = String(process.env.FRONTEND_URL || '').split(',').map((s) => s.trim()).find((s) => /^https?:\/\//.test(s));
  return origin ? `${origin.replace(/\/+$/, '')}/dashboard/` : null;
}

// ─── Abrir / cerrar ───
const openOf = (kind) => db.prepare('SELECT * FROM ops_alerts WHERE kind = ? AND resolved_at IS NULL ORDER BY id DESC LIMIT 1').get(kind);
function raise(kind, { title, detail = '', severity = 'warning' } = {}) {
  try {
    const t = String(title || (KINDS[kind] && KINDS[kind].label) || kind).slice(0, 200);
    const d = String(detail || '').slice(0, 2000);
    const open = KINDS[kind] && KINDS[kind].event ? null : openOf(kind);
    if (open) db.prepare("UPDATE ops_alerts SET count = count + 1, last_at = datetime('now'), title = ?, detail = ?, severity = ? WHERE id = ?").run(t, d, severity, open.id);
    else db.prepare('INSERT INTO ops_alerts (kind, severity, title, detail) VALUES (?, ?, ?, ?)').run(kind, severity, t, d);
    soon();
  } catch (e) { console.error('[alertas] no se pudo registrar:', e.message); }
}
function resolve(kind) {
  try {
    const r = db.prepare("UPDATE ops_alerts SET resolved_at = datetime('now') WHERE kind = ? AND resolved_at IS NULL").run(kind);
    if (r.changes) soon();
  } catch (e) { console.error('[alertas] no se pudo cerrar:', e.message); }
}

// ─── Avisar ───
let sentTimes = [];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function emailHtml(a, mode) {
  const head = mode === 'resolved' ? 'Volvió a la normalidad' : mode === 'reminder' ? 'Sigue pendiente' : (a.severity === 'critical' ? 'Alerta crítica' : 'Alerta');
  const color = mode === 'resolved' ? '#3E9E78' : a.severity === 'critical' ? '#C0444F' : '#C9A24A';
  const url = dashboardUrl();
  return `<!DOCTYPE html><html><body style="margin:0;background:#0B1B2B;font-family:-apple-system,Helvetica,Arial,sans-serif;color:#F5EFE2;">
<div style="max-width:560px;margin:0 auto;padding:28px 22px;">
<div style="font-size:11px;letter-spacing:4px;text-transform:uppercase;color:${color};margin-bottom:10px;">${esc(head)} · Metanoia</div>
<h1 style="font-size:20px;font-weight:600;margin:0 0 14px;color:#F5EFE2;">${esc(a.title)}</h1>
${a.detail ? `<div style="white-space:pre-wrap;font-size:14px;line-height:1.55;color:#C9D4DF;background:#13283C;border-radius:10px;padding:14px 16px;">${esc(a.detail)}</div>` : ''}
<p style="font-size:13px;color:#8FA3B8;margin:16px 0 0;">Desde: ${esc(a.first_at)} UTC${a.count > 1 ? ` · ${a.count} veces` : ''}</p>
${url ? `<p style="margin:20px 0 0;"><a href="${esc(url)}" style="display:inline-block;background:#C9A24A;color:#0B1B2B;text-decoration:none;font-weight:600;font-size:14px;padding:11px 18px;border-radius:8px;">Abrir el panel</a></p>` : ''}
<p style="font-size:12px;color:#6B8096;margin:24px 0 0;">Aviso automático de la plataforma. Lo ves en Usuarios → Alertas del sistema.</p>
</div></body></html>`;
}

async function notify(a, mode) {
  const result = { email: 'skipped', bell: 0, push: 0 };
  const prefix = mode === 'resolved' ? 'Resuelto: ' : mode === 'reminder' ? 'Sigue pendiente: ' : '⚠️ ';
  const title = `${prefix}${a.title}`;
  const body = mode === 'resolved' ? 'Volvió a funcionar con normalidad.' : (a.detail || '').split('\n')[0].slice(0, 300);
  // 2) Campana
  try { const N = require('./notifications'); supremeIds().forEach((id) => { N.create(id, { type: 'ops_alert', title, body, data: { alert_id: a.id, kind: a.kind } }); result.bell += 1; }); }
  catch (e) { console.error('[alertas] campana:', e.message); }
  // 3) Push (best-effort)
  try {
    const P = require('./push'); const today = new Date().toISOString().slice(0, 10);
    for (const id of supremeIds()) { if (!P.getPrefs(id).enabled) continue; const r = await P.sendToUser(id, { title, body, url: '/dashboard/', tag: `ops-${a.kind}` }, 'ops_alert', today, { force: true }); result.push += r.sent || 0; }
  } catch (e) { /* sin push configurado */ }
  // 1) Correo (con tope por hora para no inundar la bandeja)
  const { emails } = recipients();
  sentTimes = sentTimes.filter((t) => Date.now() - t < 3600 * 1000);
  if (!emails.length) result.email = 'sin destinatarios';
  else if (sentTimes.length >= MAX_EMAILS_PER_HOUR) result.email = 'tope por hora';
  else {
    try {
      inAlertSend = true;
      const r = await require('./email').sendViaResend({ to: emails, subject: `[Metanoia] ${title}`, html: emailHtml(a, mode), text: `${title}\n\n${a.detail || ''}` });
      sentTimes.push(Date.now());
      result.email = r && r.skipped ? 'correo no configurado' : 'enviado';
    } catch (e) { result.email = `falló: ${String(e.message || e).slice(0, 160)}`; }
    finally { inAlertSend = false; }
  }
  return result;
}

let flushing = false; let timer = null;
function soon() { if (timer) return; timer = setTimeout(() => { timer = null; flush().catch((e) => console.error('[alertas]', e.message)); }, 3000); if (timer.unref) timer.unref(); }
async function flush() {
  if (flushing) return; flushing = true;
  try {
    const pending = db.prepare(`SELECT * FROM ops_alerts WHERE resolved_at IS NULL AND (notified_at IS NULL OR notified_at <= datetime('now', ?)) ORDER BY id`).all(`-${REPEAT_HOURS} hours`);
    for (const a of pending) {
      const mode = a.notified_at ? 'reminder' : 'new';
      const r = await notify(a, mode);
      const closeEvent = KINDS[a.kind] && KINDS[a.kind].event;
      db.prepare(`UPDATE ops_alerts SET notified_at = datetime('now'), notify_result = ?${closeEvent ? ", resolved_at = datetime('now'), resolved_notice_at = datetime('now')" : ''} WHERE id = ?`).run(JSON.stringify(r), a.id);
      console.log(`[alertas] ${mode} · ${a.kind} · correo: ${r.email}`);
    }
    const fixed = db.prepare('SELECT * FROM ops_alerts WHERE resolved_at IS NOT NULL AND notified_at IS NOT NULL AND resolved_notice_at IS NULL ORDER BY id').all();
    for (const a of fixed) {
      await notify(a, 'resolved');
      db.prepare("UPDATE ops_alerts SET resolved_notice_at = datetime('now') WHERE id = ?").run(a.id);
    }
    // Lo que se resolvió antes de avisar no necesita aviso de "resuelto".
    db.prepare("UPDATE ops_alerts SET resolved_notice_at = resolved_at WHERE resolved_at IS NOT NULL AND notified_at IS NULL AND resolved_notice_at IS NULL").run();
  } finally { flushing = false; }
}

// ─── Errores 500 (los registra un middleware en server.js) ───
let errorLog = []; // { t, where, msg }
const cleanPath = (p) => String(p || '').split('?')[0].split('/').map((s) => (/^\d+$/.test(s) || s.length > 20 ? ':x' : s)).join('/').slice(0, 120);
function recordError(method, reqPath, message) {
  errorLog.push({ t: Date.now(), where: `${method} ${cleanPath(reqPath)}`, msg: String(message || '').slice(0, 160) });
  if (errorLog.length > 200) errorLog = errorLog.slice(-200);
  checkErrors();
}
function checkErrors() {
  const now = Date.now();
  const recent = errorLog.filter((e) => now - e.t < ERROR_WINDOW_MIN * 60 * 1000);
  if (recent.length >= ERROR_THRESHOLD) {
    const byWhere = {};
    recent.forEach((e) => { const k = `${e.where}${e.msg ? ` — ${e.msg}` : ''}`; byWhere[k] = (byWhere[k] || 0) + 1; });
    const lines = Object.entries(byWhere).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${n}× ${k}`);
    raise('errors', { title: `${recent.length} errores internos en ${ERROR_WINDOW_MIN} minutos`, detail: `Algunas acciones de la plataforma están fallando. Lo que falló:\n${lines.join('\n')}`, severity: recent.length >= 20 ? 'critical' : 'warning' });
  } else if (!errorLog.some((e) => now - e.t < ERROR_QUIET_MIN * 60 * 1000)) resolve('errors');
}

// ─── Proveedor de correo (lo llama utils/email.js) ───
let inAlertSend = false; let mailFails = [];
const SYSTEMIC = new Set(['missing_api_key', 'invalid_api_key', 'restricted_api_key', 'daily_quota_exceeded', 'monthly_quota_exceeded', 'rate_limit_exceeded', 'application_error', 'internal_server_error', 'security_error', 'invalid_access']);
function isSystemicMailError(err) {
  if (!err) return false;
  if (!err.code) return true; // red caída, tiempo agotado, etc.
  if (SYSTEMIC.has(err.code)) return true;
  return /domain is not verified|not verified|api key/i.test(err.message || '');
}
function mailFailed(err) {
  if (inAlertSend || !isSystemicMailError(err)) return;
  mailFails.push({ t: Date.now(), msg: `${err.code ? `${err.code}: ` : ''}${String(err.message || err).slice(0, 200)}` });
  mailFails = mailFails.filter((f) => Date.now() - f.t < 15 * 60 * 1000);
  if (mailFails.length >= 3) raise('email_provider', { title: 'Los correos no se están enviando', detail: `Resend rechazó ${mailFails.length} envíos en los últimos 15 minutos. Último error:\n${mailFails[mailFails.length - 1].msg}\n\nAfecta códigos QR, bienvenidas, recuperación de contraseña, seguimientos y comunicados.`, severity: 'critical' });
}
function mailOk() { if (mailFails.length) mailFails = []; if (!inAlertSend && openOf('email_provider')) resolve('email_provider'); }
function mailNotConfigured() {
  if (process.env.NODE_ENV === 'production' && !openOf('email_provider')) raise('email_provider', { title: 'El correo no está configurado', detail: 'Falta RESEND_API_KEY en Railway: ningún correo de la plataforma se está enviando.', severity: 'critical' });
}

// ─── Revisiones periódicas ───
function checkBackups() {
  const last = db.prepare("SELECT started_at FROM backup_runs WHERE status IN ('ok', 'partial') ORDER BY id DESC LIMIT 1").get();
  if (!last) return; // aún no hay ninguna copia (instalación nueva): la falla la avisa backup_failed
  const hours = (Date.now() - new Date(`${last.started_at.replace(' ', 'T')}Z`).getTime()) / 3600000;
  if (hours > BACKUP_STALE_HOURS) raise('backup_stale', { title: `Van ${Math.floor(hours)} horas sin una copia de seguridad`, detail: `La última copia buena fue el ${last.started_at} UTC. La copia diaria debería correr cada madrugada: revisa Usuarios → Copias de seguridad y el registro del servidor en Railway.`, severity: hours > 54 ? 'critical' : 'warning' });
  else resolve('backup_stale');
}
function diskUsage() {
  try {
    const s = fs.statfsSync(path.dirname(db.name));
    const total = s.blocks * s.bsize; const free = s.bavail * s.bsize;
    return total > 0 ? { used: 1 - free / total, total, free } : null;
  } catch (e) { return null; }
}
function checkDisk() {
  const d = diskUsage(); if (!d) return;
  const gb = (b) => `${(b / 1073741824).toFixed(2)} GB`;
  if (d.used >= DISK_WARN) raise('disk', { title: `El disco de datos está al ${Math.round(d.used * 100)}%`, detail: `Quedan ${gb(d.free)} libres de ${gb(d.total)}. Si se llena, la plataforma deja de guardar datos. Amplía el volumen en Railway (web-volume → Settings → Size).`, severity: d.used >= DISK_CRIT ? 'critical' : 'warning' });
  else if (d.used < DISK_OK) resolve('disk');
}
async function runChecks() {
  for (const f of [checkBackups, checkDisk, checkErrors]) { try { f(); } catch (e) { console.error('[alertas] revisión:', e.message); } }
  await flush();
}

function startScheduler() {
  setTimeout(() => runChecks().catch((e) => console.error('[alertas]', e.message)), 30 * 1000);
  setInterval(() => runChecks().catch((e) => console.error('[alertas]', e.message)), 5 * 60 * 1000);
}

// Caída por error inesperado: se registra (la base es síncrona) y se avisa al volver a arrancar.
function installCrashHandlers() {
  const onFatal = (label) => (err) => {
    console.error(`[fatal] ${label}:`, err);
    try { raise('crash', { title: 'El servidor se reinició por un error inesperado', detail: `${label}: ${String((err && err.stack) || err).split('\n').slice(0, 4).join('\n')}`, severity: 'critical' }); } catch (e) { /* sigue */ }
    process.exit(1); // mismo comportamiento que sin el manejador: Railway lo vuelve a iniciar
  };
  process.on('uncaughtException', onFatal('Error no controlado'));
  process.on('unhandledRejection', onFatal('Promesa rechazada sin controlar'));
}

function overview() {
  const open = db.prepare('SELECT id, kind, severity, title, detail, count, first_at, last_at, notified_at FROM ops_alerts WHERE resolved_at IS NULL ORDER BY id DESC').all();
  const recent = db.prepare('SELECT id, kind, severity, title, count, first_at, resolved_at FROM ops_alerts ORDER BY id DESC LIMIT 15').all();
  const d = diskUsage();
  const r = recipients();
  return { open, recent, recipients: r.emails, recipients_source: r.source, email_configured: !!process.env.RESEND_API_KEY, disk_used: d ? Math.round(d.used * 1000) / 10 : null, repeat_hours: REPEAT_HOURS };
}

// Alerta de prueba: se avisa al instante para confirmar que los correos llegan.
async function sendTest(actor) {
  raise('test', { title: 'Alerta de prueba', detail: `${actor.full_name || 'El Líder Supremo'} lanzó esta prueba desde el panel. Si la recibes, las alertas funcionan.`, severity: 'warning' });
  if (timer) { clearTimeout(timer); timer = null; }
  await flush();
  const a = db.prepare("SELECT notify_result FROM ops_alerts WHERE kind = 'test' ORDER BY id DESC LIMIT 1").get();
  try { return JSON.parse(a.notify_result); } catch (e) { return null; }
}

module.exports = { raise, resolve, flush, runChecks, startScheduler, installCrashHandlers, recordError, mailFailed, mailOk, mailNotConfigured, overview, sendTest, recipients, KINDS, _cleanPath: cleanPath };

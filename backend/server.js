require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');

const security = require('./utils/security');
security.checkConfig(); // sin JWT_SECRET propio el servidor no arranca en producción

const app = express();
app.disable('x-powered-by');
// Detrás del proxy de Railway/Vercel: sin esto todas las personas parecen venir de la misma IP y los límites de intentos no sirven.
app.set('trust proxy', 1);
app.set('query parser', 'simple'); // sin el analizador extendido (qs): menos superficie para peticiones malformadas
app.use(security.securityHeaders);

// CORS: acepta uno o varios orígenes separados por coma en FRONTEND_URL.
// Si no se configura, permite cualquier origen (útil en local).
const allowedOrigins = (process.env.FRONTEND_URL || '*').split(',').map((s) => s.trim());
app.use(cors({
  origin(origin, cb) {
    if (!origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('No permitido por CORS: ' + origin));
  },
  credentials: false,
}));
// rawBody: copia del cuerpo exacto recibido; el webhook de Resend lo necesita para verificar la firma.
app.use(express.json({ limit: '256kb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

app.use('/landing', express.static(path.join(__dirname, '..', 'landing')));
app.use('/dashboard', express.static(path.join(__dirname, '..', 'dashboard')));
app.use('/scanner', express.static(path.join(__dirname, '..', 'scanner')));

// Salud: también confirma que la base responde (lo usan Railway en cada deploy y el monitor externo de caídas).
app.get('/health', (req, res) => {
  try { require('./db').prepare('SELECT 1').get(); } catch (e) { return res.status(503).json({ ok: false, error: 'db' }); }
  res.json({ ok: true, ts: new Date().toISOString() });
});

// Alertas de operación: errores 500 en ráfaga avisan al Líder Supremo (ver utils/ops_alerts.js).
app.use((req, res, next) => {
  res.on('finish', () => { if (res.statusCode >= 500) { try { require('./utils/ops_alerts').recordError(req.method, req.originalUrl || req.path, res.locals.errorMessage); } catch (e) { /* secundario */ } } });
  next();
});
app.use('/api', security.apiLimiter);

// Gate de onboarding: si el cliente trae un token válido pero el usuario
// no completó el perfil o debe cambiar la pwd, bloqueamos las rutas no exentas.
// Rutas exentas: /api/auth/* (login, me, complete-profile, change-password).
// El gate NO autentica; solo verifica el token si está presente.
const jwt = require('jsonwebtoken');
const db0 = require('./db');
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/') || req.path.startsWith('/api/auth/')) return next();
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(); // sin token: el handler decidirá (requireAuth o público)
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    const u = db0.prepare(
      'SELECT profile_completed, password_must_change FROM users WHERE id = ?'
    ).get(payload.id);
    if (u && (!u.profile_completed || u.password_must_change)) {
      return res.status(428).json({
        error: 'Debes completar tu perfil antes de continuar',
        profile_completed: !!u.profile_completed,
        password_must_change: !!u.password_must_change,
      });
    }
  } catch (_e) { /* token inválido: dejar que el handler responda 401 */ }
  next();
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api/modules', require('./routes/modules'));
app.use('/api/users', require('./routes/users'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/guests', require('./routes/guests'));
app.use('/api/events', require('./routes/events'));
app.use('/api/wg', require('./routes/wg'));
app.use('/api/stats', require('./routes/stats'));
app.use('/api/alerts', require('./routes/alerts'));
app.use('/api/team', require('./routes/team'));
app.use('/api/activity', require('./routes/activity'));
app.use('/api/gamification', require('./routes/gamification'));
app.use('/api/plan', require('./routes/plan'));
app.use('/api/rankings', require('./routes/rankings'));
app.use('/api/systems', require('./routes/systems'));
app.use('/api/promotions', require('./routes/promotions'));
app.use('/api/seguimiento', require('./routes/seguimiento'));
app.use('/api/push', require('./routes/push'));
app.use('/api/sysadmin', require('./routes/sysadmin'));
app.use('/api/genealogy', require('./routes/genealogy'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/distribution', require('./routes/distribution'));
app.use('/api/tour', require('./routes/tour'));
app.use('/api/announcements', require('./routes/announcements'));
app.use('/api/backups', require('./routes/backups'));
app.use('/api/ops', require('./routes/ops'));
app.use('/api/wall', require('./routes/wall'));
require('./utils/usage').backfillOnce();

app.get('/g/:token', security.publicLimiter, (req, res) => {
  const db = require('./db');
  const guest = db.prepare(`SELECT g.full_name, g.current_stage FROM guests g WHERE g.qr_token = ?`).get(req.params.token);
  if (!guest) return res.status(404).send('QR inválido');
  // La marca es la del sistema de quien invitó al book.
  const brandName = require('./utils/brand').brandOfGuestToken(req.params.token).name;
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  res.send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(brandName)}</title>
    <style>body{margin:0;background:#0B1B2B;color:#F5EFE2;font-family:Georgia,serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;}
    .card{border:1px solid #C9A24A;border-radius:14px;padding:40px;max-width:420px;}
    h1{font-weight:400;font-size:30px;margin:0 0 14px;}
    .label{font-size:11px;letter-spacing:6px;color:#C9A24A;text-transform:uppercase;}</style>
    </head><body><div class="card">
    <div class="label">${esc(brandName)}</div>
    <h1>${esc(guest.full_name)}</h1>
    <p style="color:#8FA3B8;">Acceso confirmado</p></div></body></html>`);
});

try {
  const db = require('./db');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
  let needsSeed = !tables;
  if (tables) {
    // Tabla existe pero ¿hay usuarios? Si está vacía, también sembrar.
    const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
    if (userCount === 0) needsSeed = true;
  }
  if (needsSeed) {
    // En producción nunca se siembran cuentas de ejemplo por sorpresa (si el volumen de datos no está montado,
    // el servidor quedaría con usuarios conocidos). Para sembrar a propósito: ALLOW_AUTO_SEED=1.
    if (security.isProd() && process.env.ALLOW_AUTO_SEED !== '1') {
      console.error('[seguridad] La base de datos está vacía y NO se sembró en producción. Revisa DB_PATH / el volumen de datos.');
    } else {
      console.log('Inicializando base de datos (auto-seed)...');
      require('./db/init');
    }
  }
} catch (err) {
  console.error('Error inicializando DB:', err);
}

setInterval(() => {
  try { require('./utils/blocking').refreshAllUserBlocks(); }
  catch (e) { console.error('[block-refresh]', e.message); }
}, 15 * 60 * 1000);

// Scheduler de colores: cada hora revisa si cambió el día o el mes.
// runDailyColorRefresh es idempotente; correrla varias veces al día no hace daño.
const colorState = { lastDay: null, lastMonth: null };
function runColorScheduler() {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  try {
    const colors = require('./utils/colors');
    if (colorState.lastMonth !== month) {
      const blacked = colors.applyMonthlyBlackTransition(now);
      if (blacked) console.log(`[colors] ${blacked} firmados pasados marcados NEGRO`);
      colorState.lastMonth = month;
    }
    if (colorState.lastDay !== today) {
      const changed = colors.runDailyColorRefresh(now);
      if (changed) console.log(`[colors] refresh diario: ${changed} cambios`);
      colorState.lastDay = today;
    }
  } catch (e) { console.error('[color-scheduler]', e.message); }
}
runColorScheduler();
setInterval(runColorScheduler, 60 * 60 * 1000);

// Seguimiento: envía cada minuto los toques programados que ya vencieron.
try { require('./utils/seguimiento').startScheduler(); }
catch (e) { console.error('[seguimiento] no pudo iniciar el scheduler:', e.message); }

// Comunicados del Líder Supremo: envío en segundo plano a todos los usuarios (retoma los que quedaron a medias).
try { require('./utils/announcements').startScheduler(); }
catch (e) { console.error('[comunicados] no pudo iniciar el envío:', e.message); }

// Distribución: envía por correo los toques del protocolo (día 1, 3, 7, 14, 21 y 28) de los clientes con correo.
try { require('./utils/distribution_mail').startScheduler(); }
catch (e) { console.error('[distribución] no pudo iniciar el envío de correos:', e.message); }

// Copia de seguridad diaria de la base (local + cifrada fuera del servidor si está configurada).
try { require('./utils/backup').startScheduler(); }
catch (e) { console.error('[copia] no pudo iniciar la copia diaria:', e.message); }

// Alertas de operación: revisa copias, disco y errores cada 5 minutos y avisa al Líder Supremo.
try { const ops = require('./utils/ops_alerts'); ops.installCrashHandlers(); ops.startScheduler(); }
catch (e) { console.error('[alertas] no pudo iniciar:', e.message); }

// Juego: recordatorios de racha, avisos de liga y cierre semanal de ligas.
try { require('./utils/gam_push').startScheduler(); }
catch (e) { console.error('[avisos] no pudo iniciar el programador:', e.message); }

// Muro: limpia cada hora las fotos que se subieron y nunca se publicaron.
try { require('./utils/wall').startScheduler(); }
catch (e) { console.error('[muro] no pudo iniciar la limpieza:', e.message); }

// Errores: nunca se devuelve la traza ni detalles internos al cliente.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (res.headersSent) return next(err);
  if (err && /CORS/.test(err.message || '')) return res.status(403).json({ error: 'Origen no permitido' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'La solicitud es demasiado grande' });
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) return res.status(400).json({ error: 'Solicitud no válida' });
  console.error('[error]', req.method, req.path, err && err.message);
  res.locals.errorMessage = err && err.message;
  return res.status(500).json({ error: 'Error interno' });
});

// Solo lectura: avisa en el registro si quedan cuentas con una contraseña por defecto conocida.
setTimeout(() => { try { security.reportKnownDefaultPasswords(); } catch (e) { /* informativo */ } }, 5000);

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`✦ Metanoia API corriendo en http://localhost:${PORT}`);
});

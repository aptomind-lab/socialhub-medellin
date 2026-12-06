// Seguridad de la plataforma: configuración segura, cabeceras, límites contra fuerza bruta, política de contraseñas,
// invalidación de sesiones y limpieza de contraseñas por defecto conocidas.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');

const isProd = () => process.env.NODE_ENV === 'production';

// ─────── Esquema ───────
// Versión de sesión por usuario, en una tabla NUEVA (no se toca ninguna tabla existente ni ningún dato): al cambiar o
// restablecer la contraseña se sube y los tokens anteriores dejan de valer. Sin fila = versión 0 (las sesiones actuales siguen valiendo).
db.exec('CREATE TABLE IF NOT EXISTS auth_versions (user_id INTEGER PRIMARY KEY, version INTEGER NOT NULL DEFAULT 0)');
const versionOf = (userId) => { const r = db.prepare('SELECT version FROM auth_versions WHERE user_id = ?').get(userId); return r ? r.version : 0; };
const bumpTokenVersion = (userId) => db.prepare('INSERT INTO auth_versions (user_id, version) VALUES (?, 1) ON CONFLICT(user_id) DO UPDATE SET version = version + 1').run(userId);

// ─────── Configuración ───────
const PLACEHOLDER_SECRETS = ['cambia-este-secreto-en-produccion', 'changeme', 'secret', 'dev', 'test'];
// Se llama al arrancar: sin un secreto propio cualquiera podría fabricar sesiones de cualquier usuario.
function checkConfig() {
  const s = process.env.JWT_SECRET || '';
  if (!s) throw new Error('Falta JWT_SECRET: configúralo en el servidor (openssl rand -hex 32).');
  const placeholder = PLACEHOLDER_SECRETS.includes(s.toLowerCase());
  if (isProd() && placeholder) throw new Error('JWT_SECRET es el valor de ejemplo: cámbialo por uno aleatorio (openssl rand -hex 32).');
  if (s.length < 32) console.warn('[seguridad] JWT_SECRET tiene menos de 32 caracteres: usa uno aleatorio más largo (openssl rand -hex 32).');
  if (isProd() && !process.env.RESEND_WEBHOOK_SECRET) console.warn('[seguridad] RESEND_WEBHOOK_SECRET no está configurado: los avisos de correo no se pueden verificar.');
  if (isProd() && (process.env.FRONTEND_URL || '*').split(',').map((x) => x.trim()).includes('*')) {
    console.warn('[seguridad] FRONTEND_URL no está definida: CORS acepta cualquier origen. Define FRONTEND_URL con tu dominio.');
  }
}

// ─────── Cabeceras de seguridad ───────
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdn.jsdelivr.net/npm/chart.js@4.4.4/",   // sin scripts en línea: frena la inyección de código
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store'); // las respuestas con datos nunca se guardan en caché
  if (isProd()) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// ─────── Límites contra fuerza bruta y abuso ───────
const tooMany = (msg) => ({ error: msg });
const codeKey = (req) => String((req.body && req.body.distributor_code) || '').toUpperCase().trim().slice(0, 40) || 'sin-codigo';
// Solo cuentan los intentos fallidos: entrar bien no gasta el cupo.
const loginIpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: tooMany('Demasiados intentos. Espera unos minutos e inténtalo de nuevo.') });
const loginAccountLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 12, skipSuccessfulRequests: true, keyGenerator: (req) => `acct:${codeKey(req)}`, validate: false, standardHeaders: true, legacyHeaders: false, message: tooMany('Demasiados intentos con este ID. Espera unos minutos e inténtalo de nuevo.') });
const tokenLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, message: tooMany('Demasiados intentos. Espera unos minutos.') });
const forgotIpLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 8, standardHeaders: true, legacyHeaders: false, message: tooMany('Demasiadas solicitudes. Inténtalo más tarde.') });
const forgotAccountLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 3, keyGenerator: (req) => `acct:${codeKey(req)}`, validate: false, standardHeaders: true, legacyHeaders: false, message: tooMany('Ya enviamos varias solicitudes para este ID. Revisa tu correo o inténtalo más tarde.') });
// Las fotos del muro tienen su propio límite (una página del muro pide muchas y en la oficina todos comparten IP).
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false, skip: (req) => req.path.startsWith('/wall/media/') || req.path.startsWith('/wall/avatar/'), message: tooMany('Demasiadas peticiones, espera un momento.') });
const publicLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: tooMany('Demasiadas peticiones, espera un momento.') });

// ─────── Contraseñas ───────
const KNOWN_DEFAULTS = ['Sh2026!'];
const COMMON = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwertyui', 'qwerty123', 'abc12345', 'iloveyou', 'metanoia', 'metanoia1', 'socialhub', 'contrasena', 'contraseña', '11111111', '00000000', 'sh2026!', 'sh2026']);
// Devuelve null si la contraseña es aceptable, o el mensaje para mostrar.
function passwordProblem(pw, { code } = {}) {
  const s = String(pw == null ? '' : pw);
  if (s.length < 8) return 'La contraseña debe tener al menos 8 caracteres';
  if (s.length > 128) return 'La contraseña es demasiado larga (máximo 128 caracteres)';
  if (COMMON.has(s.toLowerCase()) || KNOWN_DEFAULTS.some((d) => d.toLowerCase() === s.toLowerCase())) return 'Esa contraseña es demasiado común. Elige otra más difícil de adivinar';
  if (code && s.toUpperCase() === String(code).toUpperCase()) return 'La contraseña no puede ser igual a tu ID';
  if (/^(.)\1+$/.test(s)) return 'La contraseña no puede ser un solo carácter repetido';
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) return 'Usa al menos una letra y un número en tu contraseña';
  return null;
}
const hashPassword = (pw) => bcrypt.hashSync(pw, 11);
// Hash ficticio para igualar el tiempo de respuesta cuando el ID no existe (no revela qué IDs existen).
const DUMMY_HASH = bcrypt.hashSync('no-existe', 10);

// ─────── Tokens de un solo uso (restablecer, entrar desde el correo) ───────
// En la base se guarda solo el hash: si alguien lee la base no puede usar los enlaces pendientes.
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
// Enlaces antiguos (guardados tal cual, 48 caracteres) siguen valiendo hasta que expiren. Un valor de 64 caracteres es un hash:
// nunca se acepta como si fuera el enlace (si alguien leyera la base de datos, no podría usar los hashes guardados).
const legacyToken = (t) => (/^[a-f0-9]{64}$/i.test(String(t)) ? '\u0000' : String(t));

// SOLO LECTURA: cuenta cuántas cuentas siguen con una contraseña por defecto conocida y lo deja en el registro del servidor.
// No cambia nada: decidir qué hacer con esas cuentas queda en manos del administrador.
function reportKnownDefaultPasswords() {
  const defaults = [...KNOWN_DEFAULTS];
  if (process.env.DEFAULT_USER_PASSWORD) defaults.push(process.env.DEFAULT_USER_PASSWORD);
  let n = 0;
  db.prepare('SELECT id, password_hash FROM users WHERE password_hash IS NOT NULL').all().forEach((u) => {
    if (defaults.some((d) => { try { return bcrypt.compareSync(d, u.password_hash); } catch (e) { return false; } })) n += 1;
  });
  if (n) console.warn(`[seguridad] ${n} cuenta(s) todavía usan una contraseña por defecto conocida. Pídeles que la cambien (no se modificó nada).`);
  return n;
}

module.exports = {
  isProd, checkConfig, securityHeaders, CSP,
  loginIpLimiter, loginAccountLimiter, tokenLimiter, forgotIpLimiter, forgotAccountLimiter, apiLimiter, publicLimiter,
  passwordProblem, hashPassword, DUMMY_HASH, hashToken, legacyToken, versionOf, bumpTokenVersion, reportKnownDefaultPasswords, KNOWN_DEFAULTS,
};

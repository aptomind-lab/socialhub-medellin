const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db');
const { signToken, requireAuth } = require('../middleware/auth');
const { ROLE_LABELS } = require('../utils/stages');
const { sendPasswordResetEmail, verifySmtp } = require('../utils/email');
const { brandOfSystem } = require('../utils/brand');
const security = require('../utils/security');

const router = express.Router();

router.post('/login', security.loginIpLimiter, security.loginAccountLimiter, (req, res) => {
  const { distributor_code, password } = req.body || {};
  if (!distributor_code || !password || typeof distributor_code !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Código y contraseña son requeridos' });
  }
  if (password.length > 128 || distributor_code.length > 40) return res.status(401).json({ error: 'Credenciales inválidas' });

  const user = db.prepare('SELECT * FROM users WHERE distributor_code = ?')
    .get(distributor_code.toUpperCase().trim());
  // Siempre se hace una comparación de contraseña (aunque el ID no exista) para que el tiempo de respuesta no delate qué IDs existen.
  const ok = bcrypt.compareSync(password, (user && user.password_hash) || security.DUMMY_HASH);
  if (!user || !user.password_hash || !ok) {
    console.warn(`[seguridad] login fallido: ${String(distributor_code).toUpperCase().slice(0, 12)} desde ${req.ip}`);
    return res.status(401).json({ error: 'Credenciales inválidas' });
  }
  // active=0 ya no rechaza el login: el dashboard recibe el flag y muestra
  // overlay rojo que bloquea toda la UI mientras permite ver el contenido.

  res.json({
    token: signToken(user),
    user: publicUser(user),
  });
});

// Auto-login de un solo uso: consume el token del link "Ingresar a la
// plataforma" del correo de bienvenida y devuelve una sesión normal, igual
// que /login. El propio boot() del frontend ya redirige a onboarding cuando
// profile_completed=0 — no hace falta lógica especial más allá de autenticar.
router.post('/token-login', security.tokenLimiter, (req, res) => {
  const { token } = req.body || {};
  if (!token || typeof token !== 'string' || token.length > 200) return res.status(400).json({ error: 'Token requerido' });

  // Los enlaces nuevos se guardan como hash; los que ya estaban pendientes (guardados tal cual) siguen funcionando.
  const rec = db.prepare('SELECT * FROM login_tokens WHERE token = ? OR token = ?').get(security.hashToken(token), security.legacyToken(token));
  if (!rec) return res.status(400).json({ error: 'Link inválido o ya usado' });
  if (rec.used_at) return res.status(400).json({ error: 'Este link ya fue usado' });
  if (new Date(rec.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Este link expiró' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(rec.user_id);
  if (!user) return res.status(404).json({ error: 'Usuario no encontrado' });

  db.prepare(`UPDATE login_tokens SET used_at = datetime('now') WHERE id = ?`).run(rec.id);

  res.json({
    token: signToken(user),
    user: publicUser(user),
  });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: publicUser(user) });
});

// Completa el perfil inicial. Se llama en el primer login y requiere
// nombre, celular y nueva contraseña. Tras ejecutarse, deja al usuario operativo.
router.post('/complete-profile', requireAuth, (req, res) => {
  const { full_name, phone, new_password } = req.body || {};
  // Solo sirve para el primer ingreso: con la sesión ya completa no permite cambiar la contraseña sin saber la actual.
  if (req.user.profile_completed && !req.user.password_must_change) {
    return res.status(403).json({ error: 'Tu perfil ya está completo. Cambia la contraseña desde Mi perfil.' });
  }
  if (!full_name || !phone || !new_password || typeof full_name !== 'string' || typeof phone !== 'string') {
    return res.status(400).json({ error: 'Nombre, celular y nueva contraseña son obligatorios' });
  }
  const problem = security.passwordProblem(new_password, { code: req.user.distributor_code });
  if (problem) return res.status(400).json({ error: problem });
  const hash = security.hashPassword(new_password);
  db.prepare(`
    UPDATE users SET full_name = ?, phone = ?, password_hash = ?,
                     password_must_change = 0, profile_completed = 1
     WHERE id = ?
  `).run(String(full_name).trim().slice(0, 120), String(phone).trim().slice(0, 30), hash, req.user.id);
  security.bumpTokenVersion(req.user.id); // cierra las demás sesiones abiertas con la contraseña anterior
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, user: publicUser(user), token: signToken(user) });
});

// Cambio de contraseña desde el perfil (requiere actual).
router.post('/change-password', requireAuth, (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Contraseña actual y nueva son requeridas' });
  }
  if (typeof current_password !== 'string' || typeof new_password !== 'string' || current_password.length > 128) {
    return res.status(400).json({ error: 'Datos no válidos' });
  }
  const problem = security.passwordProblem(new_password, { code: req.user.distributor_code });
  if (problem) return res.status(400).json({ error: problem });
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!u || !bcrypt.compareSync(current_password, u.password_hash)) {
    return res.status(401).json({ error: 'Contraseña actual incorrecta' });
  }
  const hash = security.hashPassword(new_password);
  db.prepare(`
    UPDATE users SET password_hash = ?, password_must_change = 0 WHERE id = ?
  `).run(hash, req.user.id);
  security.bumpTokenVersion(req.user.id); // cierra las demás sesiones abiertas con la contraseña anterior
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, token: signToken(fresh) });
});

// ─── RECUPERACIÓN DE CONTRASEÑA ───
// 1) El usuario ingresa su ID. Generamos token de 24h y lo enviamos al correo registrado.
//    Respuesta siempre 200 para no exponer si existe o no.
router.post('/forgot-password', security.forgotIpLimiter, security.forgotAccountLimiter, async (req, res) => {
  const { distributor_code } = req.body || {};
  if (!distributor_code || typeof distributor_code !== 'string' || distributor_code.length > 40) return res.status(400).json({ error: 'ID requerido' });
  const code = String(distributor_code).toUpperCase().trim();
  const user = db.prepare('SELECT id, full_name, email, system_id FROM users WHERE distributor_code = ?').get(code);

  if (user && user.email) {
    const token = crypto.randomBytes(24).toString('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // el enlace dura 1 hora
    db.prepare(`
      INSERT INTO password_resets (user_id, token, expires_at) VALUES (?, ?, ?)
    `).run(user.id, security.hashToken(token), expires); // en la base solo queda el hash
    const baseUrl = process.env.PUBLIC_BASE_URL || 'http://localhost:4000';
    const resetUrl = `${baseUrl}/dashboard/index.html#reset=${token}`;
    try {
      await sendPasswordResetEmail({ to: user.email, resetUrl, name: user.full_name, brand: brandOfSystem(user.system_id).name });
    } catch (e) { console.error('[forgot-password]', e.message); }
  }
  res.json({ ok: true, message: 'Si el ID está registrado, recibirás un correo con instrucciones.' });
});

// 2) El usuario abre el link y envía token + nueva contraseña.
router.post('/reset-password', security.tokenLimiter, (req, res) => {
  const { token, new_password } = req.body || {};
  if (!token || !new_password || typeof token !== 'string' || typeof new_password !== 'string' || token.length > 200) return res.status(400).json({ error: 'Token y nueva contraseña requeridos' });
  const problem = security.passwordProblem(new_password);
  if (problem) return res.status(400).json({ error: problem });

  // Los enlaces nuevos se guardan como hash; los que ya estaban pendientes (guardados tal cual) siguen funcionando.
  const rec = db.prepare('SELECT * FROM password_resets WHERE token = ? OR token = ?').get(security.hashToken(token), security.legacyToken(token));
  if (!rec) return res.status(400).json({ error: 'Token inválido' });
  if (rec.used_at) return res.status(400).json({ error: 'Este token ya fue usado' });
  if (new Date(rec.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Token expirado' });
  }

  const hash = security.hashPassword(new_password);
  db.transaction(() => {
    db.prepare(`
      UPDATE users SET password_hash = ?, password_must_change = 0, profile_completed = 1
       WHERE id = ?
    `).run(hash, rec.user_id);
    db.prepare(`UPDATE password_resets SET used_at = datetime('now') WHERE id = ?`).run(rec.id);
  })();
  security.bumpTokenVersion(rec.user_id); // cierra todas las sesiones abiertas: si alguien tenía acceso, lo pierde
  res.json({ ok: true });
});

// Diagnóstico SMTP — solo Líder de Sistema. Verifica conexión sin enviar correo real.
router.get('/smtp-test', requireAuth, (req, res) => {
  if (req.user.role !== 'system_leader') {
    return res.status(403).json({ error: 'Solo Líder de Sistema' });
  }
  verifySmtp().then((result) => res.json(result));
});

function publicUser(u) {
  if (!u) return null;
  const moduleNumber = u.module_id
    ? db.prepare('SELECT number FROM modules WHERE id = ?').get(u.module_id)?.number
    : null;
  const systemName = u.system_id
    ? db.prepare('SELECT nombre FROM systems WHERE id = ?').get(u.system_id)?.nombre
    : null;
  let teamLeaderName = null;
  if (u.productive_leader_id) {
    const tl = db.prepare('SELECT full_name FROM users WHERE id = ?').get(u.productive_leader_id);
    teamLeaderName = tl?.full_name || null;
  }
  return {
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    phone: u.phone,
    distributor_code: u.distributor_code,
    role: u.role,
    role_label: ROLE_LABELS[u.role],
    bhip_rank: u.bhip_rank,
    system_id: u.system_id,
    system_name: systemName,
    module_id: u.module_id,
    module_number: moduleNumber,
    productive_leader_id: u.productive_leader_id,
    team_leader_name: teamLeaderName,
    active: u.active === undefined ? 1 : (u.active ? 1 : 0),
    password_must_change: !!u.password_must_change,
    profile_completed: !!u.profile_completed,
  };
}

module.exports = router;

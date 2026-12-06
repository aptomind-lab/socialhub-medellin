const express = require('express');
const rateLimit = require('express-rate-limit');
const { customAlphabet } = require('nanoid');
const db = require('../db');
const { requireAuth, requireRole, scopeUsersClause } = require('../middleware/auth');
const { refreshUserBlock, isContactorUsable, CONTACTOR_ROLES } = require('../utils/blocking');
const { STAGES, MESA_OWNER_ROLES } = require('../utils/stages');
const { generateQrDataUrl, generateQrBuffer } = require('../utils/qrcode');
const { sendQrEmail } = require('../utils/email');
const { brandOfSystem } = require('../utils/brand');
const { checkEmail } = require('../utils/email_check');
const colors = require('../utils/colors');
const { nextDistributorCode } = require('../utils/usercode');
const { nextOccurrenceForWeeklyEvent } = require('../utils/calendar');
const { localDate } = require('../utils/tz');
const gam = require('../utils/gamification');
const bcrypt = require('bcryptjs');

const security = require('../utils/security');
const { generateInitialPassword } = require('../utils/password');

// Roles que trabajan con invitados desde el escáner / la firma. Cualquier otro usuario no puede consultar, escanear ni firmar a nadie.
const FIELD_ROLES = ['lider_supremo', 'system_leader', 'module_leader', 'productive_leader'];
const requireFieldRole = requireRole(...FIELD_ROLES);
// Un líder solo trabaja con invitados de su propio sistema o sin sistema (el Líder Supremo, con todos).
// Los invitados de quien no tiene sistema (p. ej. el Líder Supremo) los pueden escanear los líderes de cualquier sistema.
const sameSystem = (actor, ownerSystemId) => actor.role === 'lider_supremo' || ownerSystemId == null || ownerSystemId === actor.system_id;
// ¿El invitado está en el alcance de quien consulta (mismo criterio que la lista de invitados)?
function guestVisible(actor, guestId) {
  const scope = scopeUsersClause(actor, 'u');
  return !!db.prepare(`SELECT 1 FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ? ${scope.sql}`).get(guestId, ...scope.params);
}

const router = express.Router();
const tokenGen = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 24);

const registerLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas peticiones, espera un momento' },
});

// PÚBLICO — usado por la landing
router.post('/register', registerLimiter, async (req, res) => {
  let { full_name, email, phone, access_code } = req.body || {};
  const { bom_date } = req.body || {};
  if (!full_name || !email || !phone || !access_code) {
    return res.status(400).json({ error: 'Todos los campos son obligatorios' });
  }
  if ([full_name, email, phone, access_code].some((v) => typeof v !== 'string')) return res.status(400).json({ error: 'Datos no válidos' });
  // Se limpian los caracteres invisibles que el celular agrega al copiar o autocompletar (marcas de dirección, espacios de ancho
  // cero, saltos de línea…): no se rechaza a nadie por eso, simplemente se quitan.
  const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
  const tidy = (v) => String(v).normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  full_name = tidy(full_name); email = tidy(email).replace(/\s+/g, ''); access_code = tidy(access_code);
  phone = tidy(phone).replace(/[^0-9+()\-.\s]/g, '').trim();   // del teléfono solo se conservan dígitos y los signos de siempre
  if (full_name.length > 120 || email.length > 120 || access_code.length > 40) return res.status(400).json({ error: 'Alguno de los datos es demasiado largo' });
  if (!full_name) return res.status(400).json({ error: 'Escribe tu nombre completo' });
  // Frena la inyección de código en el panel (además de que el panel escapa todo lo que muestra).
  if (/[<>`{}\\]/.test(full_name)) return res.status(400).json({ error: 'Tu nombre tiene símbolos no permitidos (< > { } `). Quítalos e inténtalo de nuevo.' });
  const digits = phone.replace(/\D/g, '').length;
  if (digits < 7 || digits > 15 || phone.length > 30) return res.status(400).json({ error: 'Revisa tu teléfono: escribe solo números (con el código de país si vives fuera de Colombia).' });
  // Un mismo correo no puede registrarse una y otra vez (evita usar el formulario para llenar de correos a otra persona).
  const recent = db.prepare("SELECT COUNT(*) AS c FROM guests WHERE email = ? AND created_at >= datetime('now', '-1 day')").get(email.toLowerCase().trim()).c;
  if (recent >= 3) return res.status(429).json({ error: 'Este correo ya se registró varias veces hoy. Inténtalo mañana.' });

  // Verificación previa del correo (formato, errores de escritura, desechables, dominio inexistente):
  // evita rebotes al enviar el QR. Si el DNS falla por red, se acepta el correo.
  const emailCheck = await checkEmail(email);
  if (!emailCheck.ok) {
    return res.status(400).json({ error: emailCheck.error, suggestion: emailCheck.suggestion || null });
  }

  // Opción B: aceptamos los 4 roles como contactadores (distributor, PL, ML, SL).
  // El campo distributor_id en guests es el "id del contactador" — no requiere que sea distributor.
  const contactor = db.prepare('SELECT * FROM users WHERE distributor_code = ?')
    .get(String(access_code).toUpperCase().trim());
  if (!contactor || !CONTACTOR_ROLES.includes(contactor.role)) {
    return res.status(400).json({ error: 'Código de acceso inválido' });
  }

  refreshUserBlock(contactor.id);
  const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(contactor.id);
  const usable = isContactorUsable(fresh);
  if (!usable.ok) {
    return res.status(403).json({
      error: 'Este código de acceso no se encuentra disponible en este momento. Contacta a tu invitador.',
    });
  }

  // Próximo B.O.M activo — se asigna automáticamente al invitado. Prioriza el
  // B.O.M del sistema del contactador (igual que /api/events/next-bom-public);
  // cae a un B.O.M global si no hay uno propio. Sin scope, un B.O.M mal
  // configurado en otro sistema podía asignarse a cualquier invitado.
  //
  // Si el link trae bom_date (el invitador ya eligió fecha puntual desde Mi
  // Perfil), se usa esa en vez de calcular "la próxima" — pero solo si de
  // verdad corresponde a un B.O.M activo de este sistema en ese día de la
  // semana; si no, se ignora y cae al cálculo automático de siempre (nunca
  // se confía en una fecha arbitraria enviada por el cliente).
  let bomDate = null;
  try {
    if (bom_date && /^\d{4}-\d{2}-\d{2}$/.test(bom_date)) {
      const DAYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
      const dayKey = DAYS[new Date(bom_date + 'T00:00:00Z').getUTCDay()];
      const candidates = contactor.system_id
        ? db.prepare(`
            SELECT recurrence_days FROM events
             WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
               AND (system_id = ? OR system_id IS NULL)
          `).all(contactor.system_id)
        : db.prepare(`
            SELECT recurrence_days FROM events
             WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
          `).all();
      const valid = candidates.some((c) =>
        c.recurrence_days && c.recurrence_days.split(',').map((s) => s.trim().toLowerCase()).includes(dayKey)
      );
      if (valid) bomDate = bom_date;
    }
    if (!bomDate) {
      const bomEv = contactor.system_id
        ? db.prepare(`
            SELECT recurrence_days FROM events
             WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
               AND (system_id = ? OR system_id IS NULL)
             ORDER BY (system_id IS NULL) ASC, id ASC
             LIMIT 1
          `).get(contactor.system_id)
        : db.prepare(`
            SELECT recurrence_days FROM events
             WHERE stage_target = 'BOM' AND active = 1 AND recurrence_type = 'weekly'
             ORDER BY (system_id IS NULL) DESC, id ASC
             LIMIT 1
          `).get();
      if (bomEv && bomEv.recurrence_days) bomDate = nextOccurrenceForWeeklyEvent(bomEv.recurrence_days);
    }
  } catch (e) { /* sin BOM configurado, OK */ }

  const token = tokenGen();
  const info = db.prepare(`
    INSERT INTO guests (full_name, email, phone, distributor_id, qr_token, current_stage, bom_assigned_date)
    VALUES (?, ?, ?, ?, ?, 'REGISTRO', ?)
  `).run(full_name.trim(), email.toLowerCase().trim(), phone.trim(), contactor.id, token, bomDate);

  db.prepare(`
    INSERT INTO stage_history (guest_id, from_stage, to_stage, notes)
    VALUES (?, NULL, 'REGISTRO', 'Registro inicial vía landing')
  `).run(info.lastInsertRowid);

  // Generamos el QR UNA sola vez (buffer) y de ahí derivamos el data URL.
  // Antes se generaba 2 veces (buffer para email + dataUrl para respuesta).
  const qrPayload = `${process.env.PUBLIC_BASE_URL || ''}/g/${token}`;
  let qrBuffer, qrDataUrl;
  try {
    qrBuffer = await generateQrBuffer(qrPayload);
    qrDataUrl = `data:image/png;base64,${qrBuffer.toString('base64')}`;
  } catch (err) {
    console.error('[guests/register] qr generation error:', err.message);
    // Fallback al método antiguo si el buffer falla
    qrDataUrl = await generateQrDataUrl(qrPayload);
  }

  // Módulo del contactador (el invitado hereda su módulo) — se muestra en el
  // pase de entrada del landing. Null si el contactador no tiene módulo propio
  // (ej. lider_supremo / system_leader).
  const contactorModule = contactor.module_id
    ? db.prepare('SELECT number FROM modules WHERE id = ?').get(contactor.module_id)
    : null;

  // Respondemos YA — sin esperar al SMTP. Si email falla/timea no afecta UX del registro.
  res.status(201).json({
    ok: true,
    guest_id: info.lastInsertRowid,
    qr_data_url: qrDataUrl,
    email_sent: 'pending', // el cliente sabe que el envío va aparte
    module_number: contactorModule ? contactorModule.number : null,
  });

  // Fire-and-forget: enviamos el email después de responder.
  // Errores quedan en el log de Railway, no afectan al usuario.
  // Si ese correo ya rebotó de forma definitiva antes, no se le vuelve a escribir (el QR igual se ve en pantalla).
  let knownBounce = false;
  try {
    knownBounce = !!db.prepare("SELECT 1 FROM seguimiento_bajas WHERE email = ? AND reason = 'rebote'").get(String(email).toLowerCase().trim());
  } catch (e) { /* tabla aún no creada: se envía normal */ }
  if (knownBounce) console.warn(`[register/email] no se envía QR a ${email}: rebotó antes`);
  if (qrBuffer && !knownBounce) {
    setImmediate(() => {
      sendQrEmail({ to: email, guestName: full_name, qrBuffer, brand: brandOfSystem(contactor.system_id).name })
        .then((result) => {
          if (result.skipped) console.warn('[register/email] SMTP no configurado');
          else console.log(`[register/email] enviado a ${email}: ${result.messageId}`);
        })
        .catch((err) => {
          console.error(`[register/email] FALLO a ${email}:`, err.code || '', err.message);
          if (err.response) console.error('  SMTP response:', err.response);
        });
    });
  }
});

// LISTA — filtrada por jerarquía. Joins contra users (distributor) para aplicar scope
router.get('/', requireAuth, (req, res) => {
  const { module_id, system_id, stage, distributor_id, from, to, q, color, scan_from, scan_to, boleto_sub, bom_date } = req.query;
  const scope = scopeUsersClause(req.user, 'u');
  let sql = `
    SELECT g.*, u.full_name AS distributor_name, u.distributor_code,
           m.number AS module_number, m.name AS module_name,
           pl.full_name AS productive_leader_name,
           CASE WHEN g.bit_date IS NOT NULL AND g.current_stage != 'FIRMADO'
                THEN CAST(julianday('now') - julianday(g.bit_date) AS INTEGER) END AS days_since_bit,
           (SELECT MAX(scanned_at) FROM stage_history sh WHERE sh.guest_id = g.id) AS last_scan_at,
           -- Último scan de cualquier sub-estado BOLETO + monto si fue Abonado.
           (SELECT to_stage FROM stage_history sh
              WHERE sh.guest_id = g.id
                AND sh.to_stage IN ('BOLETO_PAGO','BOLETO_ABONADO','BOLETO_NO_PAGO','BOLETO_NO_INTERESADO')
              ORDER BY sh.scanned_at DESC LIMIT 1) AS boleto_sub_stage,
           (SELECT amount FROM stage_history sh
              WHERE sh.guest_id = g.id AND sh.to_stage = 'BOLETO_ABONADO'
              ORDER BY sh.scanned_at DESC LIMIT 1) AS boleto_amount
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    LEFT JOIN modules m ON m.id = u.module_id
    LEFT JOIN users pl ON pl.id = u.productive_leader_id
    WHERE 1=1 ${scope.sql}
  `;
  const params = [...scope.params];
  // Filtro módulo: valida que pertenezca al sistema del actor (excepto lider_supremo).
  if (module_id) {
    const m = db.prepare('SELECT system_id FROM modules WHERE id = ?').get(module_id);
    const allowed =
      req.user.role === 'lider_supremo' ||
      (req.user.role === 'system_leader' && m && m.system_id === req.user.system_id) ||
      parseInt(module_id, 10) === req.user.module_id;
    if (allowed) { sql += ' AND u.module_id = ?'; params.push(module_id); }
  }
  // Filtro system_id: solo lider_supremo (resto ya está acotado por scope).
  if (system_id && req.user.role === 'lider_supremo') {
    sql += ' AND u.system_id = ?'; params.push(system_id);
  }
  if (color)          { sql += ' AND g.color = ?'; params.push(color); }
  if (bom_date)       { sql += ' AND g.bom_assigned_date = ?'; params.push(bom_date); }
  if (distributor_id) { sql += ' AND g.distributor_id = ?'; params.push(distributor_id); }
  if (from)           { sql += ' AND date(g.created_at) >= ?'; params.push(from); }
  if (to)             { sql += ' AND date(g.created_at) <= ?'; params.push(to); }
  // Etapa registrada en un escaneo: filtra guests que tienen stage_history.to_stage = stage
  // dentro del rango scan_from/scan_to (o cualquier momento si no hay rango).
  if (stage) {
    sql += ` AND EXISTS (
      SELECT 1 FROM stage_history sh
      WHERE sh.guest_id = g.id AND sh.to_stage = ?
        ${scan_from ? "AND date(sh.scanned_at, '-5 hours') >= ?" : ''}
        ${scan_to   ? "AND date(sh.scanned_at, '-5 hours') <= ?" : ''}
    )`;
    params.push(stage);
    if (scan_from) params.push(scan_from);
    if (scan_to)   params.push(scan_to);
  } else {
    // Sin filtro de etapa: scan_from/scan_to aplica al último escaneo del guest.
    if (scan_from) { sql += " AND date((SELECT MAX(scanned_at) FROM stage_history sh WHERE sh.guest_id = g.id), '-5 hours') >= ?"; params.push(scan_from); }
    if (scan_to)   { sql += " AND date((SELECT MAX(scanned_at) FROM stage_history sh WHERE sh.guest_id = g.id), '-5 hours') <= ?"; params.push(scan_to); }
  }
  if (q) {
    sql += ' AND (g.full_name LIKE ? OR g.email LIKE ? OR g.phone LIKE ?)';
    const like = `%${q}%`; params.push(like, like, like);
  }
  // Filtro por sub-estado de boleto: aplica sobre el último scan boleto del guest.
  if (boleto_sub) {
    sql += ` AND (SELECT to_stage FROM stage_history sh
                   WHERE sh.guest_id = g.id
                     AND sh.to_stage IN ('BOLETO_PAGO','BOLETO_ABONADO','BOLETO_NO_PAGO','BOLETO_NO_INTERESADO')
                   ORDER BY sh.scanned_at DESC LIMIT 1) = ?`;
    params.push(boleto_sub);
  }
  // LIMIT existe desde el commit inicial de la plataforma. Con ~25k invitados
  // y varios cientos de registros/escaneos por día, 500 alcanzaba a cubrir
  // apenas el día en curso — todo lo más viejo quedaba fuera de la vista sin
  // filtrar. Se sube a 5000 para restaurar visibilidad histórica; la
  // solución correcta a largo plazo es paginación real en vez de un LIMIT
  // fijo, pendiente como mejora aparte.
  sql += ' ORDER BY last_scan_at DESC NULLS LAST, g.created_at DESC LIMIT 5000';
  res.json({ guests: db.prepare(sql).all(...params) });
});

// Lookup por correo (fallback del scanner cuando el invitado no trae el QR).
// Devuelve la coincidencia más reciente NO firmada — incluye el qr_token para
// que el frontend pueda enviarlo al endpoint /api/events/scan al confirmar.
router.get('/by-email/:email', requireAuth, requireFieldRole, (req, res) => {
  const email = String(req.params.email).toLowerCase().trim();
  if (!email) return res.status(400).json({ error: 'Correo requerido' });
  const row = db.prepare(`
    SELECT g.id, g.full_name, g.email, g.qr_token, g.current_stage, g.color, g.color_manual,
           g.bit_date, g.power_talk_date, g.signed_at,
           u.id AS distributor_id, u.full_name AS distributor_name, u.distributor_code,
           u.system_id AS owner_system_id, m.number AS module_number
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    LEFT JOIN modules m ON m.id = u.module_id
    WHERE g.email = ?
    ORDER BY g.signed_at IS NULL DESC, g.created_at DESC
    LIMIT 1
  `).get(email);
  if (!row || !sameSystem(req.user, row.owner_system_id)) return res.status(404).json({ error: 'No se encontró un seguimiento con ese correo' });
  delete row.owner_system_id;
  if (row.signed_at) return res.json({ guest: row, warning: 'Este invitado ya fue firmado — el QR del proceso queda inactivo.' });
  res.json({ guest: row });
});

// Lookup por token (preview del scanner — NO registra asistencia).
// Devuelve solo lo necesario para mostrar al líder antes de confirmar el scan.
router.get('/by-token/:token', requireAuth, requireFieldRole, (req, res) => {
  const cleanedToken = String(req.params.token).trim().split('/').pop();
  const g = db.prepare(`
    SELECT g.id, g.full_name, g.email, g.current_stage, g.color, g.color_manual,
           g.bit_date, g.power_talk_date, g.signed_at,
           u.id AS distributor_id, u.full_name AS distributor_name, u.distributor_code,
           u.system_id AS owner_system_id, m.number AS module_number
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    LEFT JOIN modules m ON m.id = u.module_id
    WHERE g.qr_token = ?
  `).get(cleanedToken);
  if (!g || !sameSystem(req.user, g.owner_system_id)) return res.status(404).json({ error: 'QR no encontrado' });
  delete g.owner_system_id;
  if (g.signed_at) return res.json({ guest: g, warning: 'Este invitado ya fue firmado — el QR del proceso queda inactivo.' });
  res.json({ guest: g });
});

router.get('/:id', requireAuth, (req, res) => {
  // Mismo scope que la lista (GET /) — evita que se pueda ver el detalle de un
  // invitado fuera de sistema/módulo/mesa adivinando su id.
  const scope = scopeUsersClause(req.user, 'u');
  const guest = db.prepare(`
    SELECT g.*, u.full_name AS distributor_name, u.distributor_code, u.module_id,
           m.number AS module_number
    FROM guests g
    JOIN users u ON u.id = g.distributor_id
    LEFT JOIN modules m ON m.id = u.module_id
    WHERE g.id = ? ${scope.sql}
  `).get(req.params.id, ...scope.params);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });

  const history = db.prepare(`
    SELECT h.id, h.from_stage, h.to_stage, h.scanned_at, h.notes, h.event_id,
           u.full_name AS scanned_by_name,
           e.name AS event_name, e.stage_target AS event_stage
    FROM stage_history h
    LEFT JOIN users u ON u.id = h.scanned_by
    LEFT JOIN events e ON e.id = h.event_id
    WHERE h.guest_id = ? ORDER BY h.scanned_at DESC
  `).all(guest.id);
  res.json({ guest, history });
});

// Retirado por seguridad: permitía a cualquier usuario mover a cualquier invitado a cualquier etapa. La edición de etapa
// (PATCH /:id/stage) y los escaneos ya cubren este uso, con permisos y alcance.
router.post('/:id/advance', requireAuth, (req, res) => res.status(410).json({ error: 'Este endpoint ya no está disponible' }));
// Devuelve el "dueño de mesa" (id de mesa → su fila de usuario) para poder
// heredar module_id/system_id cuando la mesa es de un lider_modulo/sistema/supremo.
function resolveMesaOwner(plId) {
  if (!plId) return null;
  return db.prepare('SELECT id, role, module_id, system_id FROM users WHERE id = ?').get(plId);
}

// Defaults sugeridos para el formulario de conversión (firma).
// Mesa por defecto: la del contactador (o él mismo si es dueño de mesa — PL,
// lider_modulo, lider_sistema o lider_supremo, todos tienen mesa propia).
// Módulo/sistema por defecto: los de esa mesa; si no aplica (p.ej. lider_supremo
// no tiene módulo fijo), cae al líder que convierte y luego al contactador.
// Código sugerido: siguiente secuencial del módulo — editable en el formulario.
router.get('/:id/sign-info', requireAuth, requireFieldRole, (req, res) => {
  if (!guestVisible(req.user, req.params.id)) return res.status(404).json({ error: 'Invitado no encontrado' });
  const guest = db.prepare(`
    SELECT g.id, g.full_name, g.email, g.current_stage,
           u.id AS contactor_id, u.role AS contactor_role, u.full_name AS contactor_name,
           u.productive_leader_id AS contactor_pl_id, u.module_id AS contactor_module_id,
           u.system_id AS contactor_system_id
    FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ?
  `).get(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });

  const defaultPlId = MESA_OWNER_ROLES.includes(guest.contactor_role)
    ? guest.contactor_id
    : guest.contactor_pl_id;
  const mesaOwner = resolveMesaOwner(defaultPlId);
  const defaultModuleId = (mesaOwner && mesaOwner.module_id) || req.user.module_id || guest.contactor_module_id || null;

  let suggestedCode = '';
  if (defaultModuleId) {
    const m = db.prepare('SELECT number FROM modules WHERE id = ?').get(defaultModuleId);
    if (m) suggestedCode = nextDistributorCode(m.number);
  }

  res.json({
    guest_name: guest.full_name,
    already_signed: guest.current_stage === 'FIRMADO',
    contactor_name: guest.contactor_name,
    contactor_role: guest.contactor_role,
    default_module_id: defaultModuleId,
    default_productive_leader_id: defaultPlId || null,
    suggested_code: suggestedCode,
  });
});

// Firma un guest: avanza a FIRMADO, sella signed_month, crea el users row.
// El nuevo profesional hereda system_id/module_id de su mesa (si es la de un
// lider_modulo/sistema/supremo, trae su propio module/system fijo); si la mesa
// no fija ninguno (p.ej. lider_supremo), cae al líder que convierte y luego al
// contactador. El formulario permite ajustar código de distribuidor, módulo y mesa.
router.post('/:id/sign', requireAuth, requireFieldRole, (req, res) => {
  const { notes, password, distributor_code, module_id, productive_leader_id } = req.body || {};
  if (!guestVisible(req.user, req.params.id)) return res.status(404).json({ error: 'Invitado no encontrado' });
  const guest = db.prepare(`
    SELECT g.*, u.id AS contactor_id, u.role AS contactor_role,
           u.productive_leader_id AS contactor_pl_id, u.module_id AS contactor_module_id,
           u.system_id AS contactor_system_id, u.full_name AS contactor_name
    FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ?
  `).get(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });
  if (guest.current_stage === 'FIRMADO') {
    return res.status(409).json({ error: 'El invitado ya está firmado' });
  }

  // Email único: si ya existe, fallar con mensaje claro
  const existing = db.prepare('SELECT id, distributor_code FROM users WHERE email = ?').get(guest.email);
  if (existing) {
    return res.status(409).json({
      error: 'Ya existe un usuario con este correo',
      existing_user_id: existing.id,
      existing_code: existing.distributor_code,
    });
  }

  // Mesa: la enviada en el formulario, o por defecto la del contactador (o él
  // mismo si es dueño de mesa — PL, lider_modulo, lider_sistema o lider_supremo).
  const finalPlId = productive_leader_id
    ? parseInt(productive_leader_id, 10)
    : (MESA_OWNER_ROLES.includes(guest.contactor_role) ? guest.contactor_id : guest.contactor_pl_id);
  const mesaOwner = resolveMesaOwner(finalPlId);

  // Módulo: el enviado en el formulario, o por defecto el de la mesa (si es de un
  // lider_modulo, ya trae su módulo fijo), o el del líder que convierte, o el del contactador.
  const finalModuleId = module_id
    ? parseInt(module_id, 10)
    : ((mesaOwner && mesaOwner.module_id) || req.user.module_id || guest.contactor_module_id);
  if (!finalModuleId) {
    return res.status(400).json({ error: 'Falta el módulo — asígnalo en el formulario de conversión' });
  }
  const moduleRow = db.prepare('SELECT id, number, system_id FROM modules WHERE id = ?').get(finalModuleId);
  if (!moduleRow) return res.status(400).json({ error: 'Módulo inválido' });
  // La persona firmada solo puede quedar en el sistema de quien firma (el Líder Supremo puede elegir cualquiera).
  if (req.user.role !== 'lider_supremo' && moduleRow.system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Ese módulo es de otro sistema' });
  }
  if (finalPlId && (!mesaOwner || (req.user.role !== 'lider_supremo' && mesaOwner.role !== 'lider_supremo' && mesaOwner.system_id !== req.user.system_id))) {
    return res.status(400).json({ error: 'Esa mesa no es válida' });
  }

  // Sistema: hereda de la mesa (lider_sistema/lider_modulo traen su system_id fijo);
  // si no aplica (p.ej. lider_supremo), usa el del líder que convierte, luego el
  // del módulo elegido, y en último caso el del contactador.
  const finalSystemId = (mesaOwner && mesaOwner.system_id) || req.user.system_id || moduleRow.system_id || guest.contactor_system_id || null;

  // Código de distribuidor: el editado en el formulario (validando unicidad),
  // o el siguiente secuencial del módulo si no se envía.
  let providedCode = null;
  if (distributor_code && String(distributor_code).trim()) {
    providedCode = String(distributor_code).toUpperCase().trim();
    const clash = db.prepare('SELECT id FROM users WHERE distributor_code = ?').get(providedCode);
    if (clash) return res.status(409).json({ error: 'El ID de distribuidor ya está en uso' });
  }

  const today = localDate(); // hora de Colombia
  const month = today.slice(0, 7);
  // Contraseña inicial: nunca una contraseña fija conocida. Si el líder escribe una, debe ser segura; si no, se genera una al azar.
  // La persona firmada tiene que completar su perfil y elegir su propia contraseña en el primer ingreso.
  if (password) {
    const problem = security.passwordProblem(password);
    if (problem) return res.status(400).json({ error: problem });
  }
  const defaultPwd = password || generateInitialPassword(10);
  const hash = security.hashPassword(defaultPwd);

  const tx = db.transaction(() => {
    const code = providedCode || nextDistributorCode(moduleRow.number);
    const info = db.prepare(`
      INSERT INTO users (full_name, email, phone, distributor_code, password_hash,
                         role, system_id, module_id, productive_leader_id, firmado_por,
                         password_must_change, profile_completed)
      VALUES (?, ?, ?, ?, ?, 'distributor', ?, ?, ?, ?, 1, 0)
    `).run(
      guest.full_name, guest.email, guest.phone, code, hash,
      finalSystemId, finalModuleId, finalPlId || null, guest.contactor_id
    );

    db.prepare(`
      UPDATE guests SET current_stage = 'FIRMADO', signed_at = datetime('now'),
        signed_month = ?, updated_at = datetime('now') WHERE id = ?
    `).run(month, guest.id);

    db.prepare(`
      INSERT INTO stage_history (guest_id, from_stage, to_stage, scanned_by, notes)
      VALUES (?, ?, 'FIRMADO', ?, ?)
    `).run(guest.id, guest.current_stage, req.user.id,
           `Firma — nuevo código ${code}${notes ? ' · ' + notes : ''}`);

    return { newUserId: info.lastInsertRowid, code };
  });

  const { newUserId, code } = tx();
  try { colors.refreshColor(guest.id); } catch (e) { /* no critical */ }
  try { gam.onFirmado(guest.contactor_id, guest.id); } catch (e) { console.error('[sign/gamification]', e.message); }
  try { require('../utils/wall').onNewProfessional(newUserId, guest.contactor_id || guest.distributor_id); } catch (e) { console.error('[sign/muro]', e.message); }

  const newUser = db.prepare(`
    SELECT u.*, pl.full_name AS productive_leader_name, sp.full_name AS firmado_por_name,
           m.number AS module_number
    FROM users u
    LEFT JOIN users pl ON pl.id = u.productive_leader_id
    LEFT JOIN users sp ON sp.id = u.firmado_por
    LEFT JOIN modules m ON m.id = u.module_id
    WHERE u.id = ?
  `).get(newUserId);

  res.status(201).json({
    ok: true,
    new_user: newUser,
    distributor_code: code,
    default_password: defaultPwd,
    assignment_rule: newUser.productive_leader_name
      ? `Asignado a la mesa de ${newUser.productive_leader_name}`
      : 'Sin mesa productiva asignada',
  });
});

// Edición manual de etapa — líderes (supremo/sistema/módulo) pueden setear la etapa
// de un invitado y se registra en stage_history como un escaneo más.
// FIRMADO queda fuera: ese flujo requiere crear cuenta de usuario (POST /:id/sign).
router.patch('/:id/stage', requireAuth, requireRole('lider_supremo', 'system_leader', 'module_leader'),
(req, res) => {
  const { to_stage, notes } = req.body || {};
  if (!to_stage || !STAGES.includes(to_stage)) {
    return res.status(400).json({ error: 'Etapa inválida' });
  }
  if (to_stage === 'FIRMADO') {
    return res.status(400).json({ error: 'Usa el flujo de firma — no se permite editar a FIRMADO manualmente' });
  }
  const guest = db.prepare(`
    SELECT g.*, u.module_id AS owner_module_id, u.system_id AS owner_system_id
    FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ?
  `).get(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });

  // Scope: lider_supremo todo; system_leader su sistema; module_leader su módulo.
  if (req.user.role === 'module_leader' && guest.owner_module_id !== req.user.module_id) {
    return res.status(403).json({ error: 'Fuera de tu módulo' });
  }
  if (req.user.role === 'system_leader' && guest.owner_system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Fuera de tu sistema' });
  }
  if (guest.current_stage === 'FIRMADO') {
    return res.status(409).json({ error: 'Invitado ya firmado — no se puede revertir aquí' });
  }

  const today = localDate(); // hora de Colombia
  const prev = guest.current_stage;

  db.prepare(`
    UPDATE guests SET current_stage = ?, updated_at = datetime('now'),
      bit_date        = CASE WHEN ? = 'BIT'        AND bit_date IS NULL        THEN ? ELSE bit_date END,
      power_talk_date = CASE WHEN ? = 'POWER_TALK' AND power_talk_date IS NULL THEN ? ELSE power_talk_date END
    WHERE id = ?
  `).run(to_stage, to_stage, today, to_stage, today, guest.id);

  db.prepare(`
    INSERT INTO stage_history (guest_id, from_stage, to_stage, scanned_by, notes)
    VALUES (?, ?, ?, ?, ?)
  `).run(guest.id, prev, to_stage, req.user.id,
         `Edición manual${notes ? ' · ' + notes : ''}`);

  try { colors.refreshColor(guest.id); } catch (e) { console.error('[stage-edit/color]', e.message); }
  res.json({ ok: true, previous_stage: prev, new_stage: to_stage,
             guest: db.prepare('SELECT * FROM guests WHERE id = ?').get(guest.id) });
});

// Eliminar invitado — mismos roles y scope que la edición manual de etapa.
// FIRMADO queda bloqueado porque ya tiene cuenta de usuario asociada.
// stage_history tiene ON DELETE CASCADE, así que se borra automáticamente.
router.delete('/:id', requireAuth, requireRole('lider_supremo', 'system_leader', 'module_leader'),
(req, res) => {
  const guest = db.prepare(`
    SELECT g.*, u.module_id AS owner_module_id, u.system_id AS owner_system_id
    FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ?
  `).get(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });
  if (req.user.role === 'module_leader' && guest.owner_module_id !== req.user.module_id) {
    return res.status(403).json({ error: 'Fuera de tu módulo' });
  }
  if (req.user.role === 'system_leader' && guest.owner_system_id !== req.user.system_id) {
    return res.status(403).json({ error: 'Fuera de tu sistema' });
  }
  if (guest.current_stage === 'FIRMADO') {
    return res.status(409).json({ error: 'Invitado firmado — su cuenta de usuario quedaría huérfana. No se puede eliminar.' });
  }
  db.prepare('DELETE FROM guests WHERE id = ?').run(guest.id);
  res.json({ ok: true, deleted_id: guest.id });
});

// Override manual de color — SOLO Líder de Sistema o Líder de Módulo (de su módulo)
router.patch('/:id/color', requireAuth, requireRole('system_leader', 'module_leader'), (req, res) => {
  const { color, notes } = req.body || {};
  if (!colors.VALID_COLORS.includes(color)) {
    return res.status(400).json({ error: 'Color inválido', valid: colors.VALID_COLORS });
  }
  const guest = db.prepare(`
    SELECT g.*, u.module_id AS owner_module_id FROM guests g
    JOIN users u ON u.id = g.distributor_id WHERE g.id = ?
  `).get(req.params.id);
  if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });

  // Líder de Módulo solo puede modificar guests de su propio módulo
  if (req.user.role === 'module_leader' && guest.owner_module_id !== req.user.module_id) {
    return res.status(403).json({ error: 'Fuera de tu módulo' });
  }

  const prev = guest.color;
  colors.applyColor(guest.id, color, { setByUserId: req.user.id, isManual: true });
  db.prepare(`
    INSERT INTO stage_history (guest_id, from_stage, to_stage, scanned_by, notes)
    VALUES (?, ?, ?, ?, ?)
  `).run(guest.id, guest.current_stage, guest.current_stage, req.user.id,
         `Color manual: ${prev} → ${color}${notes ? ' · ' + notes : ''}`);

  res.json({ ok: true, previous: prev, current: color, manual: true });
});

module.exports = router;

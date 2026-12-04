// Correo de los toques de Distribución: cada toque del protocolo (día 1, 3, 7, 14, 21 y 28) puede enviarse al cliente por
// correo, a mano desde «Hoy» (con el texto editable) o de forma automática el día que toca (si el cliente tiene correo y el
// distribuidor no desactivó el envío). Reglas:
//   · Solo se envía de 9:00 a 19:00 (hora del país de quien registró al cliente) y solo el día del toque o hasta 2 días después.
//   · Un correo por cliente al día; hasta 3 intentos por toque si el envío falla.
//   · El envío automático cierra el toque (queda como «enviado por correo»); la persona puede deshacerlo.
//   · Cada correo lleva enlace de baja (se suprime en todos los toques) y respeta rebotes y quejas (seguimiento_bajas).
//   · Sale con el nombre del sistema como remitente, firmado por quien registró al cliente, que recibe las respuestas.
const db = require('../db');
const B = require('./brand');
const { sendViaResend } = require('./email');
const S = require('./seguimiento');
const D = require('./distribution');
const M = require('./distribution_messages');
const { localDate, localTime } = require('./tz');

const SEND_FROM_HOUR = 9;
const SEND_TO_HOUR = 19;
const LATE_DAYS = 2;
const MAX_ATTEMPTS = 3;
const SEND_GAP_MS = 600; // Resend permite ~2 req/s
const FOOTER = 'Los productos no están destinados a diagnosticar, tratar, curar ni prevenir ninguna enfermedad. Ante cualquier duda de salud, consulta a tu profesional de salud.';

const unsubUrl = (token) => `${S.baseUrl()}/api/distribution/baja/${token}`;
const cleanSubject = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 150);

function loadTouch(touchId, ownerId = null) {
  const t = db.prepare('SELECT * FROM dist_touches WHERE id = ?').get(touchId);
  if (!t || (ownerId != null && t.owner_id !== ownerId)) return null;
  const c = db.prepare('SELECT * FROM dist_customers WHERE id = ?').get(t.customer_id);
  const owner = db.prepare('SELECT id, full_name, email, active, blocked FROM users WHERE id = ?').get(t.owner_id);
  if (!c || !owner) return null;
  const items = t.order_id ? D.orderItems(t.order_id, c.market) : [];
  return { t, c, owner, items };
}

// Texto del correo de un toque (el del protocolo, o el mensaje del toque propio).
function draft(ctx) {
  const { t, c, owner, items } = ctx;
  if (t.day_offset != null) {
    const m = D.composeFor(D.ownerCtx(owner.id), t.day_offset, c.full_name, items);
    return { subject: m.subject, body: m.body };
  }
  const first = M.firstName(c.full_name);
  const yo = M.firstName(owner.full_name);
  return { subject: `${first}, un mensaje de ${yo}`, body: `Hola ${first}, ${t.note || '¿cómo estás? Quería saber cómo te va con tu pedido.'}${yo ? `\n\n— ${yo}` : ''}` };
}

// Por qué no se puede enviar (null si se puede).
function blocker(ctx) {
  const { c } = ctx;
  if (c.archived) return 'Este cliente está archivado.';
  if (!D.validEmail(c.email)) return 'Este cliente no tiene un correo válido.';
  if (D.isSuppressed(c.email)) return 'Este cliente pidió no recibir correos (o su correo rebotó).';
  return null;
}

function preview(touchId, ownerId) {
  const ctx = loadTouch(touchId, ownerId);
  if (!ctx) return { error: 'Toque no encontrado.', status: 404 };
  const why = blocker(ctx);
  return { ...draft(ctx), to: ctx.c.email, can_send: !why, reason: why, already_sent: !!ctx.t.emailed_at };
}

async function sendTouchEmail(touchId, { ownerId = null, subject, body } = {}) {
  const ctx = loadTouch(touchId, ownerId);
  if (!ctx) return { error: 'Toque no encontrado.', status: 404 };
  const why = blocker(ctx);
  if (why) return { error: why };
  const base = draft(ctx);
  const subj = cleanSubject(subject != null ? subject : base.subject);
  const text = String(body != null ? body : base.body).replace(/\r\n/g, '\n').trim().slice(0, 4000);
  if (!subj || !text) return { error: 'El asunto y el mensaje no pueden estar vacíos.' };
  const brand = B.brandOfUser(ctx.t.owner_id);
  const url = unsubUrl(ctx.c.unsub_token);
  const ownerMail = D.validEmail(ctx.owner.email) ? ctx.owner.email : null;
  let messageId = null;
  try {
    const r = await sendViaResend({
      to: ctx.c.email, from: brand.from, subject: subj, replyTo: ownerMail || undefined,
      html: S.buildHtml(text, { unsubUrl: url, brandName: brand.name, footerNote: FOOTER }),
      text: `${text}\n\n—\nSi no quieres recibir más mensajes: ${url}\n${FOOTER}`,
    });
    if (r && r.skipped) throw new Error('El correo no está configurado en el servidor.');
    messageId = (r && r.messageId) || null;
  } catch (err) {
    db.prepare('UPDATE dist_touches SET email_attempts = email_attempts + 1, email_error = ? WHERE id = ?').run(String(err.message || err).slice(0, 300), touchId);
    return { error: 'No se pudo enviar el correo. Inténtalo de nuevo en unos minutos.', detail: String(err.message || err) };
  }
  // El correo cierra el toque, salvo que ya estuviera hecho por otro canal. Se guarda el id de Resend para seguir
  // entregado / abierto / clic / rebote (al reenviar, se sigue el correo nuevo).
  db.prepare(`UPDATE dist_touches SET emailed_at = datetime('now'), email_error = NULL, resend_id = ?,
    delivered_at = NULL, opened_at = NULL, open_count = 0, clicked_at = NULL, click_count = 0, bounced_at = NULL, bounce_type = NULL, complained_at = NULL, warm_seen_at = NULL,
    done_via = CASE WHEN done_at IS NULL THEN 'email' ELSE done_via END, done_at = COALESCE(done_at, datetime('now')) WHERE id = ?`).run(messageId, touchId);
  return { ok: true };
}

// Envío automático: toques del protocolo que vencen hoy (o hace hasta 2 días), dentro del horario del país.
let running = false;
async function processDueEmails(now = new Date()) {
  if (running) return { sent: 0 };
  running = true;
  let sent = 0;
  try {
    const rows = db.prepare(`
      SELECT t.id, t.owner_id, t.customer_id, t.due_on FROM dist_touches t
      JOIN dist_customers c ON c.id = t.customer_id
      JOIN users u ON u.id = t.owner_id
      WHERE t.done_at IS NULL AND t.emailed_at IS NULL AND t.day_offset IS NOT NULL AND t.email_attempts < ?
        AND c.archived = 0 AND c.email_touches = 1 AND c.email IS NOT NULL AND u.active = 1 AND u.blocked = 0
        AND t.due_on <= date('now', '+1 day')
      ORDER BY t.due_on, t.id LIMIT 200`).all(MAX_ATTEMPTS);
    const sentToday = new Set();
    for (const r of rows) {
      const tz = B.brandOfUser(r.owner_id).tz;
      const today = localDate(now, tz);
      const hour = parseInt(localTime(now, tz).slice(0, 2), 10);
      if (r.due_on > today || r.due_on < D.ymdAdd(today, -LATE_DAYS) || hour < SEND_FROM_HOUR || hour >= SEND_TO_HOUR) continue;
      // Un correo por cliente al día (p. ej. si compró dos veces y coinciden los toques).
      const key = `${r.customer_id}|${today}`;
      const already = sentToday.has(key) || db.prepare("SELECT 1 FROM dist_touches WHERE customer_id = ? AND emailed_at IS NOT NULL AND date(emailed_at, ?) = ?").get(r.customer_id, `${tz} hours`, today);
      if (already) continue;
      const res = await sendTouchEmail(r.id);
      if (res.ok) { sent += 1; sentToday.add(key); }
      await new Promise((ok) => setTimeout(ok, SEND_GAP_MS));
    }
  } catch (e) { console.error('[distribución] correos:', e.message); } finally { running = false; }
  if (sent) console.log(`[distribución] ${sent} correo(s) de toques enviados`);
  return { sent };
}

function startScheduler() {
  setInterval(processDueEmails, 10 * 60 * 1000);
}

module.exports = { preview, sendTouchEmail, processDueEmails, startScheduler, SEND_FROM_HOUR, SEND_TO_HOUR };

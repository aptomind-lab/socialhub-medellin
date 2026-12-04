// Webhook de Resend para Seguimiento.
//
// Resend firma cada aviso con Svix (cabeceras svix-id, svix-timestamp, svix-signature).
// Aquí se verifica esa firma, se guarda el evento y se actualiza el estado del envío:
//   email.delivered  → entregado
//   email.bounced    → rebotó (si es permanente, el correo se suprime de todos los toques)
//   email.complained → marcó spam (se suprime siempre)
//   email.opened     → abrió (cuenta aperturas)
//   email.clicked    → hizo clic (cuenta clics)
// Variable requerida: RESEND_WEBHOOK_SECRET (el "Signing secret" que muestra Resend, empieza con whsec_).
const crypto = require('crypto');
const db = require('../db');

const TOLERANCE_SECONDS = 5 * 60; // rechaza avisos con más de 5 minutos de diferencia (anti-repetición)

function secretBytes() {
  const secret = process.env.RESEND_WEBHOOK_SECRET || '';
  if (!secret) return null;
  return Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
}

// Verifica la firma Svix. `rawBody` es el cuerpo EXACTO recibido (Buffer o string).
// Devuelve { ok: true } o { ok: false, reason }.
function verifySignature(rawBody, headers, now = Date.now()) {
  const key = secretBytes();
  if (!key) return { ok: false, reason: 'secret_missing' };
  const id = headers['svix-id'];
  const ts = headers['svix-timestamp'];
  const sigHeader = headers['svix-signature'];
  if (!id || !ts || !sigHeader) return { ok: false, reason: 'missing_headers' };
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(now / 1000 - tsNum) > TOLERANCE_SECONDS) return { ok: false, reason: 'timestamp' };

  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest();
  // El encabezado puede traer varias firmas: "v1,<base64> v1,<base64>"
  const candidates = String(sigHeader).split(' ').map((s) => s.trim()).filter(Boolean);
  for (const c of candidates) {
    const [version, sig] = c.split(',');
    if (version !== 'v1' || !sig) continue;
    let given;
    try { given = Buffer.from(sig, 'base64'); } catch (e) { continue; }
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return { ok: true };
  }
  return { ok: false, reason: 'bad_signature' };
}

// Suprime un correo de todos los toques (rebote permanente, queja o baja).
function suppress(email, reason) {
  if (!email) return;
  db.prepare(`
    INSERT INTO seguimiento_bajas (email, reason) VALUES (?, ?)
    ON CONFLICT(email) DO UPDATE SET reason = COALESCE(seguimiento_bajas.reason, excluded.reason)
  `).run(String(email).toLowerCase(), reason);
}

// Procesa un aviso ya verificado. Es idempotente: el mismo svix-id no se aplica dos veces.
function processEvent(svixId, evt) {
  const type = String((evt && evt.type) || '');
  const data = (evt && evt.data) || {};
  const resendId = data.email_id || null;
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  const email = to ? String(to).toLowerCase() : null;

  if (svixId && db.prepare('SELECT 1 FROM seguimiento_eventos WHERE svix_id = ?').get(svixId)) {
    return { duplicate: true };
  }
  const envio = resendId
    ? db.prepare('SELECT id FROM seguimiento_envios WHERE resend_id = ?').get(resendId)
    : null;

  let detail = null;
  const now = "datetime('now')";
  if (envio) {
    switch (type) {
      case 'email.delivered':
        db.prepare(`UPDATE seguimiento_envios SET delivered_at = COALESCE(delivered_at, ${now}) WHERE id = ?`).run(envio.id);
        break;
      case 'email.bounced': {
        const b = data.bounce || {};
        detail = JSON.stringify({ type: b.type, subType: b.subType, message: b.message });
        db.prepare(`UPDATE seguimiento_envios SET bounced_at = COALESCE(bounced_at, ${now}), bounce_type = ? WHERE id = ?`)
          .run(b.type || null, envio.id);
        break;
      }
      case 'email.complained':
        db.prepare(`UPDATE seguimiento_envios SET complained_at = COALESCE(complained_at, ${now}) WHERE id = ?`).run(envio.id);
        break;
      case 'email.opened':
        db.prepare(`UPDATE seguimiento_envios SET opened_at = COALESCE(opened_at, ${now}), open_count = open_count + 1 WHERE id = ?`).run(envio.id);
        break;
      case 'email.clicked': {
        const link = data.click && data.click.link;
        detail = link ? JSON.stringify({ link }) : null;
        db.prepare(`UPDATE seguimiento_envios SET clicked_at = COALESCE(clicked_at, ${now}), click_count = click_count + 1 WHERE id = ?`).run(envio.id);
        break;
      }
      default:
        break;
    }
  }

  // Comunicados del Líder Supremo (correo a todos los usuarios): mismo aviso, otra tabla.
  let ann = null;
  try { ann = resendId ? db.prepare('SELECT announcement_id, user_id FROM announcement_sends WHERE resend_id = ?').get(resendId) : null; } catch (e) { /* tabla aún no creada */ }
  if (ann) {
    const where = 'announcement_id = ? AND user_id = ?';
    const a = [ann.announcement_id, ann.user_id];
    switch (type) {
      case 'email.delivered': db.prepare(`UPDATE announcement_sends SET delivered_at = COALESCE(delivered_at, ${now}) WHERE ${where}`).run(...a); break;
      case 'email.bounced': { const b = data.bounce || {}; detail = JSON.stringify({ type: b.type, subType: b.subType, message: b.message }); db.prepare(`UPDATE announcement_sends SET bounced_at = COALESCE(bounced_at, ${now}), bounce_type = ? WHERE ${where}`).run(b.type || null, ...a); break; }
      case 'email.complained': db.prepare(`UPDATE announcement_sends SET complained_at = COALESCE(complained_at, ${now}) WHERE ${where}`).run(...a); break;
      case 'email.opened': db.prepare(`UPDATE announcement_sends SET opened_at = COALESCE(opened_at, ${now}), open_count = open_count + 1, delivered_at = COALESCE(delivered_at, ${now}) WHERE ${where}`).run(...a); break;
      default: break;
    }
  }

  // Toques de Distribución (correo de seguimiento a un cliente): mismo aviso, otra tabla.
  // El clic en el enlace de baja no cuenta como interés.
  let touch = null;
  try { touch = resendId ? db.prepare('SELECT id FROM dist_touches WHERE resend_id = ?').get(resendId) : null; } catch (e) { /* tabla aún no creada */ }
  if (touch) {
    const tid = touch.id;
    switch (type) {
      case 'email.delivered': db.prepare(`UPDATE dist_touches SET delivered_at = COALESCE(delivered_at, ${now}) WHERE id = ?`).run(tid); break;
      case 'email.bounced': { const b = data.bounce || {}; detail = JSON.stringify({ type: b.type, subType: b.subType, message: b.message }); db.prepare(`UPDATE dist_touches SET bounced_at = COALESCE(bounced_at, ${now}), bounce_type = ? WHERE id = ?`).run(b.type || null, tid); break; }
      case 'email.complained': db.prepare(`UPDATE dist_touches SET complained_at = COALESCE(complained_at, ${now}) WHERE id = ?`).run(tid); break;
      case 'email.opened': db.prepare(`UPDATE dist_touches SET opened_at = COALESCE(opened_at, ${now}), open_count = open_count + 1, delivered_at = COALESCE(delivered_at, ${now}) WHERE id = ?`).run(tid); break;
      case 'email.clicked': {
        const link = String((data.click && data.click.link) || '');
        detail = link ? JSON.stringify({ link }) : null;
        if (!/\/api\/distribution\/baja\//.test(link)) db.prepare(`UPDATE dist_touches SET clicked_at = COALESCE(clicked_at, ${now}), click_count = click_count + 1, delivered_at = COALESCE(delivered_at, ${now}) WHERE id = ?`).run(tid);
        break;
      }
      default: break;
    }
  }

  // Supresión: rebote PERMANENTE y quejas dejan de recibir cualquier toque (aunque el aviso no
  // corresponda a un envío de Seguimiento, p.ej. otro correo del mismo remitente).
  if (type === 'email.complained') suppress(email, 'queja');
  if (type === 'email.bounced') {
    const bt = String((data.bounce && data.bounce.type) || '').toLowerCase();
    if (bt === 'permanent') suppress(email, 'rebote');
  }

  db.prepare(`
    INSERT OR IGNORE INTO seguimiento_eventos (svix_id, envio_id, resend_id, type, email, detail)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(svixId || null, envio ? envio.id : null, resendId, type, email, detail);
  return { duplicate: false, matched: !!envio || !!ann || !!touch, type };
}

module.exports = { verifySignature, processEvent, suppress, TOLERANCE_SECONDS };

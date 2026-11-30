// Verificación previa de correos en el registro (evita rebotes antes de enviar el QR).
//
// Qué detecta (sin costo y sin pedir nada extra al invitado):
//   1. Formato inválido.
//   2. Dominios con error de escritura muy comunes (gmial.com, hotmial.com, gmail.con…):
//      se rechaza y se sugiere la dirección corregida.
//   3. Correos temporales / desechables (mailinator, yopmail…).
//   4. Dominios que no existen o no reciben correo (sin registros MX ni A en el DNS).
// Qué NO puede detectar: un buzón inexistente en un dominio válido (ej. inventado@gmail.com).
// Eso solo se sabe al enviar; para esos casos el webhook de Resend suprime el correo tras el rebote.
//
// Ante fallas del propio DNS (timeouts, servidor caído) se ACEPTA el correo: nunca se bloquea
// a un invitado real por un problema de red.
const dns = require('dns').promises;

// Errores de escritura frecuentes → dominio correcto.
const TYPO_DOMAINS = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gnail.com': 'gmail.com',
  'gamil.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com', 'gmail.comm': 'gmail.com', 'gmail.om': 'gmail.com', 'gmail.vom': 'gmail.com',
  'gmailcom': 'gmail.com', 'gmil.com': 'gmail.com', 'gmeil.com': 'gmail.com', 'gimail.com': 'gmail.com',
  'ggmail.com': 'gmail.com', 'gmaul.com': 'gmail.com', 'gemail.com': 'gmail.com', 'gmail.coom': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmil.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.cm': 'hotmail.com', 'homail.com': 'hotmail.com',
  'hotmaill.com': 'hotmail.com', 'hotmailcom': 'hotmail.com', 'hotmeil.com': 'hotmail.com', 'hotamil.com': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outloo.com': 'outlook.com', 'outlook.con': 'outlook.com', 'outlook.co': 'outlook.com',
  'outllook.com': 'outlook.com', 'outlookcom': 'outlook.com', 'otlook.com': 'outlook.com',
  'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yahoo.co': 'yahoo.com',
  'yahoocom': 'yahoo.com', 'yahho.com': 'yahoo.com', 'yhoo.com': 'yahoo.com', 'yahoo.cm': 'yahoo.com',
  'yahoo.es.co': 'yahoo.es',
  'iclod.com': 'icloud.com', 'icloud.con': 'icloud.com', 'icloud.co': 'icloud.com', 'iclould.com': 'icloud.com',
  'icoud.com': 'icloud.com', 'icloudcom': 'icloud.com',
  'live.con': 'live.com', 'live.co': 'live.com',
};

// Servicios de correo temporal: no sirven para recibir un QR que se quiere conservar.
const DISPOSABLE = new Set([
  'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', '10minutemail.com', '10minutemail.net', 'tempmail.com',
  'temp-mail.org', 'yopmail.com', 'yopmail.fr', 'trashmail.com', 'sharklasers.com', 'getnada.com', 'throwawaymail.com',
  'maildrop.cc', 'dispostable.com', 'fakeinbox.com', 'mailnesia.com', 'tempinbox.com', 'mintemail.com', 'emailondeck.com',
  'moakt.com', 'mohmal.com', 'tempail.com', 'burnermail.io', 'mytemp.email',
]);

const FORMAT_RE = /^[^\s@,;<>()[\]\\"]+@[^\s@,;<>()[\]\\"]+\.[^\s@,;<>()[\]\\".]{2,}$/;

function splitEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.lastIndexOf('@');
  return at < 1 ? { local: e, domain: '' } : { local: e.slice(0, at), domain: e.slice(at + 1) };
}

// Revisión local (sin red): formato, errores de escritura y desechables.
// Devuelve { ok: true } o { ok: false, error, suggestion? }.
function checkLocal(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!FORMAT_RE.test(e) || e.length > 254) return { ok: false, error: 'Ingresa un correo electrónico válido.' };
  const { local, domain } = splitEmail(e);
  if (domain.includes('..') || domain.startsWith('.') || domain.startsWith('-')) {
    return { ok: false, error: 'Ingresa un correo electrónico válido.' };
  }
  if (TYPO_DOMAINS[domain]) {
    const suggestion = `${local}@${TYPO_DOMAINS[domain]}`;
    return { ok: false, error: `¿Quisiste decir ${suggestion}? Revisa tu correo: el QR te llega a esa dirección.`, suggestion };
  }
  if (DISPOSABLE.has(domain)) {
    return { ok: false, error: 'Usa tu correo personal (no uno temporal): ahí te llega tu QR de acceso.' };
  }
  return { ok: true };
}

// Consulta DNS con tope de tiempo y caché (los dominios no cambian de un minuto a otro).
const cache = new Map(); // domain → { exists, at }
const CACHE_MS = 60 * 60 * 1000;
const DNS_TIMEOUT_MS = 3000;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), ms))]);
const DEFINITIVE = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

// true = el dominio puede recibir correo · false = definitivamente no · null = no se pudo saber
async function domainReceivesMail(domain) {
  const hit = cache.get(domain);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.exists;
  let result = null;
  try {
    const mx = await withTimeout(dns.resolveMx(domain), DNS_TIMEOUT_MS);
    result = Array.isArray(mx) && mx.length > 0 && !(mx.length === 1 && mx[0].exchange === '') ? true : false;
  } catch (err) {
    if (DEFINITIVE.has(err.code)) {
      // Sin MX: por norma el correo puede ir al registro A del dominio. Se comprueba antes de rechazar.
      try {
        const a = await withTimeout(dns.resolve4(domain), DNS_TIMEOUT_MS);
        result = Array.isArray(a) && a.length > 0;
      } catch (err2) {
        result = DEFINITIVE.has(err2.code) ? false : null;
      }
    } else {
      result = null; // timeout / servidor DNS caído: no bloquear
    }
  }
  if (result !== null) cache.set(domain, { exists: result, at: Date.now() });
  return result;
}

// Revisión completa (con DNS). Úsala en el registro público.
async function checkEmail(email) {
  const local = checkLocal(email);
  if (!local.ok) return local;
  const { domain } = splitEmail(email);
  const receives = await domainReceivesMail(domain);
  if (receives === false) {
    return { ok: false, error: `El dominio "${domain}" no parece existir o no recibe correos. Revisa que tu correo esté bien escrito.` };
  }
  return { ok: true };
}

module.exports = { checkLocal, checkEmail, domainReceivesMail, TYPO_DOMAINS, DISPOSABLE };

// Marca e identidad por sistema.
//
// La plataforma se llama "Metanoia". Cada sistema (Social Hub Medellín, sistemas de México, …) tiene:
//   · nombre  → el nombre con el que está registrado el sistema: es el que llevan sus correos y su QR
//   · country → 'CO' | 'MX': define la hora local (para programar toques) y la moneda (abonos)
// Los correos salen siempre del mismo dominio verificado; solo cambia el nombre visible del remitente.
//
// El esquema se asegura solo al cargar el módulo (las migraciones no corren al arrancar).
const db = require('../db');

const PLATFORM_NAME = 'Metanoia';
const FROM_EMAIL = 'noreply@contacto.trabajaparavivir.com';

// Hora fija por país (Colombia y Ciudad de México no tienen horario de verano).
const COUNTRIES = {
  CO: { code: 'CO', label: 'Colombia', tz: -5, tzName: 'America/Bogota',       currency: 'COP', locale: 'es-CO' },
  MX: { code: 'MX', label: 'México',   tz: -6, tzName: 'America/Mexico_City',  currency: 'MXN', locale: 'es-MX' },
};
const DEFAULT_COUNTRY = 'CO';

function ensureSchema() {
  const cols = db.prepare("PRAGMA table_info('systems')").all().map((c) => c.name);
  if (!cols.includes('country')) db.exec(`ALTER TABLE systems ADD COLUMN country TEXT NOT NULL DEFAULT '${DEFAULT_COUNTRY}'`);
}
ensureSchema();

// Nombre apto para HTML y para el encabezado "From" (sin comillas, <>, & ni saltos de línea).
function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f"<>&\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function brandOfSystem(systemId) {
  const row = systemId ? db.prepare('SELECT nombre, country FROM systems WHERE id = ?').get(systemId) : null;
  const c = COUNTRIES[row && row.country] || COUNTRIES[DEFAULT_COUNTRY];
  const name = cleanName(row && row.nombre) || PLATFORM_NAME;
  return { name, from: `${name} <${FROM_EMAIL}>`, country: c.code, ...c };
}
function brandOfUser(userId) {
  const u = userId ? db.prepare('SELECT system_id FROM users WHERE id = ?').get(userId) : null;
  return brandOfSystem(u && u.system_id);
}
// El invitado hereda el sistema de quien lo invitó (su contactador).
function brandOfGuest(guestId) {
  const g = guestId ? db.prepare('SELECT u.system_id FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.id = ?').get(guestId) : null;
  return brandOfSystem(g && g.system_id);
}
function brandOfGuestToken(token) {
  const g = db.prepare('SELECT u.system_id FROM guests g JOIN users u ON u.id = g.distributor_id WHERE g.qr_token = ?').get(token);
  return brandOfSystem(g && g.system_id);
}

// Formato de dinero según el país del sistema (p. ej. "$ 50.000" COP / "$50,000" MXN).
function formatMoney(n, brand) {
  if (n == null || Number.isNaN(Number(n))) return '';
  const b = brand || COUNTRIES[DEFAULT_COUNTRY];
  return new Intl.NumberFormat(b.locale, { style: 'currency', currency: b.currency, maximumFractionDigits: 0 }).format(Number(n));
}

module.exports = {
  PLATFORM_NAME, FROM_EMAIL, COUNTRIES, DEFAULT_COUNTRY,
  cleanName, brandOfSystem, brandOfUser, brandOfGuest, brandOfGuestToken, formatMoney,
};

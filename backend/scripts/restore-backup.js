#!/usr/bin/env node
// Restaura una copia de seguridad a un archivo .db NUEVO (nunca sobrescribe la base en uso).
//
// Uso:
//   node backend/scripts/restore-backup.js <copia> <salida.db>
//
//   <copia>  puede ser:
//            · una copia local:            socialhub-2026-12-04T08-00-00Z.db.gz
//            · una copia de fuera (R2/S3): socialhub-2026-12-04T08-00-00Z.db.gz.enc
//              (necesita la misma frase con la que se cifró: BACKUP_ENCRYPTION_KEY=... node ...)
//
// Al terminar revisa la integridad y muestra cuántos registros hay en las tablas principales, para confirmar que la
// copia está completa. Para usarla en producción: detener la app, guardar aparte la base actual, poner este archivo en
// su lugar (DB_PATH) y volver a iniciar.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Database = require('better-sqlite3');

function decrypt(buf, passphrase) {
  // Mismo formato que utils/backup.js: SHB1 | sal(16) | iv(12) | datos | tag(16)
  const crypto = require('crypto');
  if (!buf.subarray(0, 4).equals(Buffer.from('SHB1'))) throw new Error('El archivo no es una copia cifrada de la plataforma.');
  const salt = buf.subarray(4, 20); const iv = buf.subarray(20, 32);
  const tryKey = (k) => {
    const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(k, salt, 32), iv);
    d.setAuthTag(buf.subarray(buf.length - 16));
    return Buffer.concat([d.update(buf.subarray(32, buf.length - 16)), d.final()]);
  };
  // Copias anteriores pudieron cifrarse con un salto de línea al final de la frase (pegada así en Railway): se prueban ambas formas.
  const p = String(passphrase).trim();
  let last;
  for (const k of new Set([String(passphrase), p, `${p}\n`, `${p}\r\n`])) { try { return tryKey(k); } catch (e) { last = e; } }
  throw last;
}

function main() {
  const [src, out] = process.argv.slice(2);
  if (!src || !out) { console.error('Uso: node backend/scripts/restore-backup.js <copia> <salida.db>'); process.exit(1); }
  if (fs.existsSync(out)) { console.error(`Ya existe ${out}. Elige otro nombre: este script nunca sobrescribe una base.`); process.exit(1); }
  if (!fs.existsSync(src)) { console.error(`No se encontró el archivo ${src}. Revisa el nombre (al descargar de Cloudflare las «/» se vuelven «_»).`); process.exit(1); }
  let buf = fs.readFileSync(src);
  if (src.endsWith('.enc')) {
    if (!process.env.BACKUP_ENCRYPTION_KEY) { console.error('Esta copia está cifrada: define BACKUP_ENCRYPTION_KEY con la misma frase que usa el servidor.'); process.exit(1); }
    try { buf = decrypt(buf, process.env.BACKUP_ENCRYPTION_KEY); } catch (e) { console.error('No se pudo descifrar: la frase no coincide o el archivo está dañado.'); process.exit(1); }
  }
  if (/\.gz(\.enc)?$/.test(src)) buf = zlib.gunzipSync(buf);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, buf);

  const db = new Database(out, { readonly: true });
  const check = db.pragma('integrity_check', { simple: true });
  const count = (t) => { try { return db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c; } catch (e) { return '—'; } };
  console.log(`Restaurada en ${out} (${(buf.length / 1024).toFixed(0)} KB)`);
  console.log(`Integridad: ${check}`);
  ['users', 'systems', 'guests', 'dist_customers', 'dist_orders', 'sysadmin_payments', 'announcements'].forEach((t) => console.log(`  ${t}: ${count(t)}`));
  db.close();
  if (check !== 'ok') process.exit(2);
}
main();

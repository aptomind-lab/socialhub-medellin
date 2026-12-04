// Copia de seguridad automática diaria de la base de datos.
//
// Dos capas:
//   1) Copia local en el mismo disco del servidor (carpeta «backups» junto a la base), comprimida. Se guardan las
//      últimas KEEP_LOCAL. Protege contra un cambio que salga mal o una base dañada.
//   2) Copia fuera de Railway (Cloudflare R2 o cualquier almacenamiento compatible con S3), cifrada con AES-256-GCM.
//      Protege contra perder el servidor o su disco. Se activa sola cuando existen las variables BACKUP_S3_*.
//
// Cómo se hace: la API de copia en línea de SQLite (no detiene la app ni bloquea escrituras), luego una revisión de
// integridad de la copia (quick_check) antes de comprimirla, cifrarla y subirla. Corre una vez al día después de
// BACKUP_HOUR_UTC (por defecto 08:00 UTC = 3:00 a. m. en Colombia) y se puede lanzar a mano desde el panel del Líder Supremo.
// Cada intento queda registrado en backup_runs (fecha, tamaño, dónde quedó y si falló).
//
// Variables (en Railway):
//   BACKUP_S3_ENDPOINT          p. ej. https://<id-de-cuenta>.r2.cloudflarestorage.com
//   BACKUP_S3_BUCKET            nombre del bucket
//   BACKUP_S3_ACCESS_KEY_ID     llave de acceso (solo permiso de escritura en ese bucket)
//   BACKUP_S3_SECRET_ACCESS_KEY
//   BACKUP_S3_REGION            opcional (R2 usa «auto»)
//   BACKUP_ENCRYPTION_KEY       frase larga y secreta para cifrar; sin ella no se sube nada (los datos son personales)
//   BACKUP_HOUR_UTC             opcional, hora del día (UTC) a partir de la cual corre la copia diaria
//
// Restaurar: node backend/scripts/restore-backup.js <archivo> <salida.db>   (ver ese archivo)
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const Database = require('better-sqlite3');
const db = require('../db');

const KEEP_LOCAL = 7;
const OPS = (fn, ...args) => { try { require('./ops_alerts')[fn](...args); } catch (e) { /* las alertas son secundarias */ } };
const MAGIC = Buffer.from('SHB1');        // formato del archivo cifrado: SHB1 | sal(16) | iv(12) | datos | tag(16)
const HOUR_UTC = Number.isInteger(parseInt(process.env.BACKUP_HOUR_UTC, 10)) ? parseInt(process.env.BACKUP_HOUR_UTC, 10) : 8;

db.exec(`CREATE TABLE IF NOT EXISTS backup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL DEFAULT (datetime('now')), finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running', trigger TEXT NOT NULL DEFAULT 'auto',
  size_bytes INTEGER, local_file TEXT, remote_key TEXT, remote_error TEXT, users INTEGER, error TEXT)`);

const dbFile = () => db.name;
const backupDir = () => process.env.BACKUP_DIR ? path.resolve(process.env.BACKUP_DIR) : path.join(path.dirname(dbFile()), 'backups');
const stamp = (d = new Date()) => d.toISOString().replace(/[:]/g, '-').replace(/\..+$/, 'Z'); // 2026-12-04T08-00-00Z

function remoteConfig() {
  const e = process.env;
  const t = (v) => (typeof v === 'string' ? v.trim() : v) || undefined; // un espacio o salto de línea al pegar en Railway no debe cambiar la llave
  const cfg = { endpoint: t(e.BACKUP_S3_ENDPOINT), bucket: t(e.BACKUP_S3_BUCKET), accessKeyId: t(e.BACKUP_S3_ACCESS_KEY_ID), secretAccessKey: t(e.BACKUP_S3_SECRET_ACCESS_KEY), region: t(e.BACKUP_S3_REGION) || 'auto', key: t(e.BACKUP_ENCRYPTION_KEY) };
  const missing = ['endpoint', 'bucket', 'accessKeyId', 'secretAccessKey', 'key'].filter((k) => !cfg[k]);
  return { ...cfg, ready: missing.length === 0, missing };
}

// ─── Cifrado (AES-256-GCM, llave derivada de la frase con scrypt y una sal aleatoria por archivo) ───
function encrypt(buf, passphrase) {
  const salt = crypto.randomBytes(16); const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(String(passphrase), salt, 32);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, body, c.getAuthTag()]);
}
function decryptWith(buf, passphrase) {
  const salt = buf.subarray(4, 20); const iv = buf.subarray(20, 32);
  const tag = buf.subarray(buf.length - 16); const body = buf.subarray(32, buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(String(passphrase), salt, 32), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]); // falla si la llave es otra o el archivo se alteró
}
// Las copias hechas antes de limpiar la frase pudieron cifrarse con un salto de línea al final: se prueban ambas formas.
const keyVariants = (p) => [...new Set([String(p), String(p).trim(), `${String(p).trim()}\n`, `${String(p).trim()}\r\n`])];
function decrypt(buf, passphrase) {
  if (!buf.subarray(0, 4).equals(MAGIC)) throw new Error('El archivo no es una copia cifrada de la plataforma.');
  let last;
  for (const k of keyVariants(passphrase)) { try { return decryptWith(buf, k); } catch (e) { last = e; } }
  throw last;
}

async function upload(cfg, keyName, body) {
  const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
  const client = new S3Client({ region: cfg.region, endpoint: cfg.endpoint, forcePathStyle: true, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } });
  await client.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: keyName, Body: body, ContentType: 'application/octet-stream' }));
}

function pruneLocal(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^socialhub-.*\.db\.gz$/.test(f)).sort();
  files.slice(0, Math.max(0, files.length - KEEP_LOCAL)).forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* sigue */ } });
}

let running = false;
// Hace una copia completa. trigger = 'auto' | 'manual'. Devuelve el registro de backup_runs.
async function runBackup(trigger = 'auto') {
  if (running) return { error: 'Ya hay una copia en curso.' };
  running = true;
  const id = db.prepare('INSERT INTO backup_runs (trigger) VALUES (?)').run(trigger).lastInsertRowid;
  const dir = backupDir();
  const name = `socialhub-${stamp()}`;
  const raw = path.join(dir, `${name}.db.tmp`);
  const gz = path.join(dir, `${name}.db.gz`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    await db.backup(raw); // copia en línea: la app sigue funcionando
    // La copia debe abrir y estar sana antes de guardarla.
    const check = new Database(raw, { readonly: true });
    const ok = check.pragma('quick_check', { simple: true });
    const users = check.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    check.close();
    if (ok !== 'ok') throw new Error(`La copia no pasó la revisión de integridad: ${ok}`);
    await pipeline(fs.createReadStream(raw), zlib.createGzip({ level: 9 }), fs.createWriteStream(gz));
    fs.unlinkSync(raw);
    const size = fs.statSync(gz).size;
    db.prepare('UPDATE backup_runs SET local_file = ?, size_bytes = ?, users = ? WHERE id = ?').run(path.basename(gz), size, users, id);
    pruneLocal(dir);

    // Copia fuera del servidor (si está configurada). Un fallo aquí no borra la copia local.
    const cfg = remoteConfig();
    if (cfg.ready) {
      const keyName = `socialhub/${new Date().toISOString().slice(0, 10)}/${name}.db.gz.enc`;
      try {
        await upload(cfg, keyName, encrypt(fs.readFileSync(gz), cfg.key));
        db.prepare('UPDATE backup_runs SET remote_key = ? WHERE id = ?').run(keyName, id);
      } catch (e) {
        db.prepare('UPDATE backup_runs SET remote_error = ? WHERE id = ?').run(String(e.message || e).slice(0, 300), id);
        console.error('[copia] no se pudo subir fuera del servidor:', e.message);
      }
    }
    const after = db.prepare('SELECT remote_key, remote_error FROM backup_runs WHERE id = ?').get(id);
    const remoteFailed = cfg.ready && !after.remote_key;
    db.prepare("UPDATE backup_runs SET status = ?, finished_at = datetime('now') WHERE id = ?").run(remoteFailed ? 'partial' : 'ok', id);
    OPS('resolve', 'backup_failed'); OPS('resolve', 'backup_stale');
    if (remoteFailed) OPS('raise', 'backup_remote', { title: 'La copia de hoy no se pudo subir fuera del servidor', detail: `La copia quedó guardada en el servidor, pero no en Cloudflare R2. Error:\n${after.remote_error || 'desconocido'}\n\nRevisa las variables BACKUP_S3_* en Railway y el token de R2.` });
    else if (cfg.ready) OPS('resolve', 'backup_remote');
    console.log(`[copia] ${path.basename(gz)} · ${(size / 1024).toFixed(0)} KB · ${users} usuarios${cfg.ready ? (remoteFailed ? ' · NO se subió' : ' · subida fuera del servidor') : ' · solo local'}`);
  } catch (e) {
    try { if (fs.existsSync(raw)) fs.unlinkSync(raw); } catch (er) { /* sigue */ }
    db.prepare("UPDATE backup_runs SET status = 'failed', error = ?, finished_at = datetime('now') WHERE id = ?").run(String(e.message || e).slice(0, 300), id);
    console.error('[copia] falló:', e.message);
    OPS('raise', 'backup_failed', { title: 'La copia de seguridad falló', detail: `Intento ${trigger === 'manual' ? 'manual' : 'automático'} del ${new Date().toISOString().replace('T', ' ').slice(0, 16)} UTC.\nError: ${String(e.message || e).slice(0, 300)}\n\nSe reintenta sola (hasta 3 veces al día). Si sigue fallando, revisa el registro del servidor en Railway.`, severity: 'critical' });
  } finally { running = false; }
  return db.prepare('SELECT * FROM backup_runs WHERE id = ?').get(id);
}

// Una vez al día: si hoy (UTC) no hay una copia exitosa y ya pasó la hora, la hace.
async function tick(now = new Date()) {
  if (now.getUTCHours() < HOUR_UTC) return;
  const today = now.toISOString().slice(0, 10);
  const done = db.prepare("SELECT 1 FROM backup_runs WHERE trigger = 'auto' AND status IN ('ok', 'partial') AND date(started_at) = ?").get(today);
  const tries = db.prepare("SELECT COUNT(*) AS c FROM backup_runs WHERE trigger = 'auto' AND date(started_at) = ?").get(today).c;
  if (!done && tries < 3) await runBackup('auto'); // hasta 3 intentos al día si falla
}
function startScheduler() {
  setTimeout(() => tick().catch((e) => console.error('[copia]', e.message)), 60 * 1000);
  setInterval(() => tick().catch((e) => console.error('[copia]', e.message)), 15 * 60 * 1000);
}

// Estado para el panel del Líder Supremo (sin rutas internas del servidor ni secretos).
function status() {
  const cfg = remoteConfig();
  const runs = db.prepare('SELECT id, started_at, finished_at, status, trigger, size_bytes, remote_key IS NOT NULL AS remote, remote_error, users, error FROM backup_runs ORDER BY id DESC LIMIT 10').all();
  const lastOk = db.prepare("SELECT started_at FROM backup_runs WHERE status IN ('ok', 'partial') ORDER BY id DESC LIMIT 1").get();
  const lastRemote = db.prepare('SELECT started_at FROM backup_runs WHERE remote_key IS NOT NULL ORDER BY id DESC LIMIT 1').get();
  let local = [];
  try { local = fs.readdirSync(backupDir()).filter((f) => /\.db\.gz$/.test(f)).sort().reverse(); } catch (e) { /* aún no hay carpeta */ }
  return {
    remote_ready: cfg.ready, remote_missing: cfg.missing.map((k) => ({ endpoint: 'BACKUP_S3_ENDPOINT', bucket: 'BACKUP_S3_BUCKET', accessKeyId: 'BACKUP_S3_ACCESS_KEY_ID', secretAccessKey: 'BACKUP_S3_SECRET_ACCESS_KEY', key: 'BACKUP_ENCRYPTION_KEY' }[k])),
    hour_utc: HOUR_UTC, keep_local: KEEP_LOCAL, local_count: local.length,
    last_ok_at: lastOk ? lastOk.started_at : null, last_remote_at: lastRemote ? lastRemote.started_at : null, running, runs,
  };
}

module.exports = { runBackup, tick, startScheduler, status, encrypt, decrypt, backupDir, KEEP_LOCAL };

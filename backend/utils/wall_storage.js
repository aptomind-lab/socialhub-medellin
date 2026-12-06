// Fotos del muro: dónde se guardan.
//   · Cloudflare R2 (privado) si están las 4 variables WALL_S3_* → es lo recomendado: no ocupa el disco del servidor
//     y no se pierde si el servidor se reinstala.
//   · Si no, en el disco del servidor (carpeta wall-media junto a la base de datos, en el volumen de Railway).
// Las fotos nunca son públicas: se entregan por /api/wall/media/... con un enlace firmado que vence (ver wall.js).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const t = (v) => (typeof v === 'string' ? v.trim() : v) || undefined;
function remoteConfig() {
  const c = {
    endpoint: t(process.env.WALL_S3_ENDPOINT), bucket: t(process.env.WALL_S3_BUCKET),
    accessKeyId: t(process.env.WALL_S3_ACCESS_KEY_ID), secretAccessKey: t(process.env.WALL_S3_SECRET_ACCESS_KEY),
    region: t(process.env.WALL_S3_REGION) || 'auto',
  };
  return c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey ? c : null;
}

let client = null; let clientKey = '';
function s3() {
  const c = remoteConfig(); if (!c) return null;
  const k = `${c.endpoint}|${c.bucket}|${c.accessKeyId}`;
  if (!client || clientKey !== k) {
    const { S3Client } = require('@aws-sdk/client-s3');
    client = new S3Client({ region: c.region, endpoint: c.endpoint, forcePathStyle: true, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } });
    clientKey = k;
  }
  return { client, bucket: c.bucket };
}

function localDir() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'db', 'socialhub.db');
  return path.join(path.dirname(path.resolve(dbPath)), 'wall-media');
}
// La llave la genera el servidor (nunca viene del usuario): wall/2026/12/<aleatorio>.jpg
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
function newKey(mime) {
  const d = new Date();
  return `wall/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomBytes(16).toString('hex')}.${EXT[mime] || 'bin'}`;
}
const SAFE_KEY = /^wall\/\d{4}\/\d{2}\/[a-f0-9]{32}\.(jpg|png|webp)$/;
function localPath(key) {
  if (!SAFE_KEY.test(key)) throw new Error('llave inválida');
  return path.join(localDir(), key);
}

const backend = () => (remoteConfig() ? 'r2' : 'disk');

async function put(key, buf, mime) {
  const r = s3();
  if (r) {
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await r.client.send(new PutObjectCommand({ Bucket: r.bucket, Key: key, Body: buf, ContentType: mime }));
    return 'r2';
  }
  const p = localPath(key);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, buf, { flag: 'wx' });
  return 'disk';
}

// Devuelve un stream legible con la foto (o null si no existe).
async function get(key, where) {
  if (where === 'r2') {
    const r = s3(); if (!r) return null;
    const { GetObjectCommand } = require('@aws-sdk/client-s3');
    try { const o = await r.client.send(new GetObjectCommand({ Bucket: r.bucket, Key: key })); return o.Body; }
    catch (e) { if (e && (e.name === 'NoSuchKey' || (e.$metadata && e.$metadata.httpStatusCode === 404))) return null; throw e; }
  }
  const p = localPath(key);
  return fs.existsSync(p) ? fs.createReadStream(p) : null;
}

async function remove(key, where) {
  if (where === 'r2') {
    const r = s3(); if (!r) return;
    const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
    await r.client.send(new DeleteObjectCommand({ Bucket: r.bucket, Key: key }));
    return;
  }
  try { fs.unlinkSync(localPath(key)); } catch (e) { /* ya no estaba */ }
}

module.exports = { backend, newKey, put, get, remove, remoteConfig, localDir, EXT };

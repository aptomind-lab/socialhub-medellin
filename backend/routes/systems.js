const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const B = require('../utils/brand');

const router = express.Router();

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT id, nombre, country, active, created_at,
      (SELECT COUNT(*) FROM users u WHERE u.system_id = s.id) AS user_count,
      (SELECT COUNT(*) FROM modules m WHERE m.system_id = s.id) AS module_count
    FROM systems s ORDER BY id
  `).all();
  res.json({
    systems: rows.map((r) => ({ ...r, brand_name: B.cleanName(r.nombre) || B.PLATFORM_NAME })),
    countries: Object.values(B.COUNTRIES).map((c) => ({ code: c.code, label: c.label, currency: c.currency, tz_name: c.tzName })),
    platform_name: B.PLATFORM_NAME,
  });
});

// Crear un sistema nuevo — solo Líder Supremo. Solo agrega una fila: no toca usuarios, módulos ni eventos existentes.
router.post('/', requireAuth, requireRole('lider_supremo'), (req, res) => {
  const b = req.body || {};
  const nombre = B.cleanName(b.nombre);
  if (nombre.length < 2) return res.status(400).json({ error: 'Escribe el nombre del sistema (mínimo 2 caracteres)' });
  const country = b.country === undefined || b.country === '' ? B.DEFAULT_COUNTRY : String(b.country);
  if (!B.COUNTRIES[country]) return res.status(400).json({ error: 'País no válido' });
  const dup = db.prepare('SELECT id FROM systems WHERE LOWER(nombre) = LOWER(?)').get(nombre);
  if (dup) return res.status(409).json({ error: `Ya existe un sistema llamado «${nombre}»` });
  const info = db.prepare('INSERT INTO systems (nombre, country) VALUES (?, ?)').run(nombre, country);
  const row = db.prepare('SELECT id, nombre, country, active, created_at FROM systems WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ok: true, system: { ...row, user_count: 0, module_count: 0, brand_name: B.cleanName(row.nombre) || B.PLATFORM_NAME } });
});

// País del sistema (define la hora de sus toques y la moneda de los abonos). El nombre con el que
// salen sus correos y su QR es el nombre del sistema. Solo Líder Supremo, o el Líder de ese sistema.
router.patch('/:id', requireAuth, requireRole('lider_supremo', 'system_leader'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sys = db.prepare('SELECT id, nombre FROM systems WHERE id = ?').get(id);
  if (!sys) return res.status(404).json({ error: 'Sistema no encontrado' });
  if (req.user.role === 'system_leader' && req.user.system_id !== id) {
    return res.status(403).json({ error: 'Solo puedes editar tu propio sistema' });
  }
  const b = req.body || {};
  const fields = [];
  const values = [];
  if (b.country !== undefined) {
    if (!B.COUNTRIES[b.country]) return res.status(400).json({ error: 'País no válido' });
    fields.push('country = ?'); values.push(b.country);
  }
  if (!fields.length) return res.status(400).json({ error: 'Nada que actualizar' });
  db.prepare(`UPDATE systems SET ${fields.join(', ')} WHERE id = ?`).run(...values, id);
  const row = db.prepare('SELECT id, nombre, country FROM systems WHERE id = ?').get(id);
  res.json({ ok: true, system: { ...row, brand_name: B.cleanName(row.nombre) || B.PLATFORM_NAME } });
});

// Eliminar sistema — solo lider_supremo.
// Las FKs (users/modules/events.system_id) son ON DELETE SET NULL, así que los
// registros vinculados quedan huérfanos (system_id=NULL) en lugar de borrarse.
router.delete('/:id', requireAuth, requireRole('lider_supremo'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sys = db.prepare('SELECT id, nombre FROM systems WHERE id = ?').get(id);
  if (!sys) return res.status(404).json({ error: 'Sistema no encontrado' });
  const orphaned = {
    users:   db.prepare('SELECT COUNT(*) AS c FROM users WHERE system_id = ?').get(id).c,
    modules: db.prepare('SELECT COUNT(*) AS c FROM modules WHERE system_id = ?').get(id).c,
    events:  db.prepare('SELECT COUNT(*) AS c FROM events WHERE system_id = ?').get(id).c,
  };
  db.prepare('DELETE FROM systems WHERE id = ?').run(id);
  res.json({ ok: true, deleted: sys.nombre, orphaned });
});

module.exports = router;

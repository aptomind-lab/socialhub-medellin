// Migración 027 — event_hidden_for_system.
// Los eventos globales (events.system_id IS NULL) son visibles por defecto
// para TODOS los sistemas. Un lider_sistema puede "eliminar" uno de esos
// eventos globales de su propia vista — eso NO borra el evento ni lo oculta
// para otros sistemas, solo registra que ESE sistema ya no quiere verlo.
// No toca events ni ningún otro dato existente.
require('dotenv').config();
const db = require('../index');

function tableExists(name) {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

console.log('► Migración 027: event_hidden_for_system');

db.transaction(() => {
  if (!tableExists('event_hidden_for_system')) {
    db.exec(`
      CREATE TABLE event_hidden_for_system (
        event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        system_id  INTEGER NOT NULL REFERENCES systems(id) ON DELETE CASCADE,
        hidden_by  INTEGER REFERENCES users(id),
        hidden_at  TEXT DEFAULT (datetime('now')),
        PRIMARY KEY (event_id, system_id)
      )
    `);
    console.log('  + tabla event_hidden_for_system creada');
  } else {
    console.log('  · tabla event_hidden_for_system ya existía');
  }
})();

db.pragma('wal_checkpoint(TRUNCATE)');
console.log('✓ Migración 027 completada');
if (require.main === module) process.exit(0);

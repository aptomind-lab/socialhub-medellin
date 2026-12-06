// Genealogía: cada persona dibuja su árbol binario del Backoffice de BHIP (equipo izquierdo y equipo derecho).
//
//   · Árbol binario: cada persona tiene como máximo UN hijo a la izquierda y UNO a la derecha.
//   · Se identifica a cada persona con su ID BHIP. Si ya es usuario de la plataforma, se le envía una SOLICITUD:
//     solo cuando acepta, quien la agregó ve sus datos (books, shows, boletos…). Sin aceptar no se ve nada.
//   · Los árboles se componen solos: si agregas a Ronald y él ya armó su propio árbol, ese árbol aparece debajo de
//     él. Lo que cuelga de Ronald lo edita Ronald; tú solo lo ves.
//   · Seguimientos: personas que ya pasaron el B.I.T y el Power Talk y aún no firman. Se pueden colocar en el árbol SOLO debajo
//     de quien las invitó (colocarlas en el equipo de otra persona sería cross line).
//   · Con la conversión real del sistema se estima cuántos pros darían los books y cuántos faltan para la meta.
const db = require('../db');
const B = require('./brand');
const N = require('./notifications');
const { localDate } = require('./tz');
const { ROLE_LABELS, STAGE_LABELS } = require('./stages');

const MAX_NODES = 3000;          // personas que cada quien puede dibujar
const MAX_DISPLAY = 8000;        // tope de personas en un árbol compuesto
const KINDS = ['profesional', 'lider_productivo'];
const KIND_LABEL = { profesional: 'Profesional', lider_productivo: 'Líder productivo' };
const LEADER_ROLES = ['productive_leader', 'module_leader', 'system_leader', 'lider_supremo'];
const PERIODS = ['month', 'prev_month', 'd90', 'all'];
const MIN_BOOKS_FOR_RATE = 100;
const REINVITE_HOURS = 24;

function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info('${table}')`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
function ensureSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS geneal_nodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      parent_id INTEGER REFERENCES geneal_nodes(id) ON DELETE CASCADE,
      side TEXT NOT NULL CHECK (side IN ('L', 'R')),
      full_name TEXT NOT NULL, bhip_id TEXT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK (kind IN ('profesional', 'lider_productivo')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE UNIQUE INDEX IF NOT EXISTS ux_geneal_pos ON geneal_nodes(owner_id, IFNULL(parent_id, 0), side);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_geneal_bhip ON geneal_nodes(owner_id, bhip_id) WHERE bhip_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_geneal_owner ON geneal_nodes(owner_id);
    CREATE INDEX IF NOT EXISTS idx_geneal_user ON geneal_nodes(user_id);
    CREATE TABLE IF NOT EXISTS geneal_goals (
      owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      goal_left INTEGER, goal_right INTEGER, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS geneal_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
      parent_node_id INTEGER REFERENCES geneal_nodes(id) ON DELETE CASCADE,
      side TEXT NOT NULL CHECK (side IN ('L', 'R')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (owner_id, guest_id));
    CREATE UNIQUE INDEX IF NOT EXISTS ux_geneal_plan_slot ON geneal_plans(owner_id, IFNULL(parent_node_id, 0), side);
    -- Seguimientos que el dueño del árbol marcó como "No sigue": salen de su lista y de su árbol (se pueden restaurar).
    CREATE TABLE IF NOT EXISTS geneal_dismissed (
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      guest_id INTEGER NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (owner_id, guest_id));
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS geneal_profile (
      owner_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      sponsor_name TEXT, sponsor_bhip TEXT, sponsor_none INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  `);
  addColumn('geneal_nodes', 'is_direct', 'INTEGER'); // 1 = lo firmó el dueño del árbol, 0 = spillover (lo firmó otra persona), NULL = no se sabe
  addColumn('geneal_nodes', 'enroller_name', 'TEXT'); // quién lo firmó cuando es spillover (opcional)
  addColumn('geneal_nodes', 'link_status', "TEXT NOT NULL DEFAULT 'none'"); // none | pending | accepted | rejected
  addColumn('geneal_nodes', 'requested_at', 'TEXT');
  addColumn('geneal_nodes', 'responded_at', 'TEXT');
}
ensureSchema();

// ─────── Personas ───────
const cleanBhip = (v) => String(v || '').toUpperCase().replace(/\s+/g, '').replace(/[^A-Z0-9_-]/g, '').slice(0, 30) || null;
const cleanName = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 120);
const kindFromRole = (role) => (LEADER_ROLES.includes(role) ? 'lider_productivo' : 'profesional');
const userByBhip = (bhip) => (bhip ? db.prepare('SELECT id, full_name, role, distributor_code, system_id, module_id FROM users WHERE distributor_code = ?').get(bhip) : null);
const nodeOf = (id) => db.prepare('SELECT * FROM geneal_nodes WHERE id = ?').get(id);
const nodesOf = (ownerId) => db.prepare('SELECT * FROM geneal_nodes WHERE owner_id = ? ORDER BY id').all(ownerId);
const nowIso = () => new Date().toISOString().slice(0, 19).replace('T', ' ');

// Para verificar que es quien crees: nombre, rol, sistema y módulo del ID BHIP escrito.
function lookup(bhipRaw, ownerId = null) {
  const bhip = cleanBhip(bhipRaw);
  const u = userByBhip(bhip);
  if (!u) return { found: false, bhip_id: bhip };
  const sys = u.system_id ? db.prepare('SELECT nombre FROM systems WHERE id = ?').get(u.system_id) : null;
  const mod = u.module_id ? db.prepare('SELECT number FROM modules WHERE id = ?').get(u.module_id) : null;
  const inTree = ownerId ? db.prepare('SELECT id FROM geneal_nodes WHERE owner_id = ? AND user_id = ?').get(ownerId, u.id) : null;
  return {
    found: true, bhip_id: bhip, full_name: u.full_name, role_label: ROLE_LABELS[u.role] || u.role, kind: kindFromRole(u.role),
    system_name: sys ? sys.nombre : null, module_number: mod ? mod.number : null, is_you: ownerId === u.id, already_in_tree: !!inTree,
  };
}

// Solicitud de "te agregué a mi árbol": llega a la campana del dashboard y, si tiene avisos activados, al celular.
function sendRequest(owner, node) {
  const ownerRow = db.prepare('SELECT full_name FROM users WHERE id = ?').get(owner);
  N.create(node.user_id, {
    type: 'genealogy_request', title: 'Te agregaron a un árbol genealógico',
    body: `${ownerRow.full_name} te agregó a su árbol genealógico. Si aceptas, podrá ver tus books, shows y boletos pagos.`,
    data: { node_id: node.id, owner_id: owner },
  });
  db.prepare("UPDATE geneal_nodes SET link_status = 'pending', requested_at = ?, responded_at = NULL WHERE id = ?").run(nowIso(), node.id);
  try {
    require('./push').sendToUser(node.user_id,
      { title: 'Te agregaron a un árbol genealógico', body: `${ownerRow.full_name} quiere verte en su genealogía. Acepta o rechaza en Genealogía.`, url: '/dashboard/#genealogia', tag: `gen-${node.id}` },
      'genealogy_request', require('./gamification').todayFor(node.user_id)).catch(() => {});
  } catch (e) { /* los avisos push nunca bloquean la solicitud */ }
}

// Si alguien se registró en la plataforma después de ser agregado al árbol, se vincula y se le envía la solicitud.
function relink(ownerId) {
  db.prepare('SELECT id, bhip_id FROM geneal_nodes WHERE owner_id = ? AND user_id IS NULL AND bhip_id IS NOT NULL').all(ownerId).forEach((r) => {
    const u = userByBhip(r.bhip_id);
    if (u && u.id !== ownerId) { db.prepare('UPDATE geneal_nodes SET user_id = ? WHERE id = ?').run(u.id, r.id); sendRequest(ownerId, { ...nodeOf(r.id) }); }
  });
}

// Valida y normaliza los datos de una persona. Devuelve { error } o { value }.
function personFields(ownerId, input, current = null) {
  const bhip = input.bhip_id !== undefined ? cleanBhip(input.bhip_id) : (current ? current.bhip_id : null);
  const owner = db.prepare('SELECT id, distributor_code FROM users WHERE id = ?').get(ownerId);
  const linked = userByBhip(bhip);
  if ((linked && linked.id === ownerId) || (bhip && owner && bhip === owner.distributor_code)) return { error: 'Ese es tu propio ID BHIP: tú eres la raíz de tu genealogía.' };
  let name = input.full_name !== undefined ? cleanName(input.full_name) : (current ? current.full_name : '');
  if (!name && linked) name = linked.full_name;
  if (!name) return { error: 'Escribe el nombre de la persona.' };
  let kind = input.kind !== undefined ? input.kind : (current ? current.kind : null);
  if (!kind) kind = linked ? kindFromRole(linked.role) : 'profesional';
  if (!KINDS.includes(kind)) return { error: 'Elige si es profesional o líder productivo.' };
  const dup = bhip && db.prepare('SELECT id, full_name FROM geneal_nodes WHERE owner_id = ? AND bhip_id = ? AND id != ?').get(ownerId, bhip, current ? current.id : 0);
  if (dup) return { error: `Ese ID BHIP ya está en tu genealogía (${dup.full_name}).` };
  let isDirect = current ? current.is_direct : null;
  if (input.is_direct !== undefined) isDirect = input.is_direct === 'yes' || input.is_direct === 1 || input.is_direct === true ? 1 : (input.is_direct === 'no' || input.is_direct === 0 || input.is_direct === false ? 0 : null);
  let enroller = input.enroller_name !== undefined ? (cleanName(input.enroller_name) || null) : (current ? current.enroller_name : null);
  if (isDirect !== 0) enroller = null; // solo tiene sentido cuando lo firmó otra persona
  return { value: { full_name: name, bhip_id: bhip, kind, user_id: linked ? linked.id : null, is_direct: isDirect, enroller_name: enroller } };
}

// ─────── Árbol compuesto ───────
// Árbol que ve `viewerId`: sus propias personas + el árbol de cada persona que ACEPTÓ, debajo de ella.
// Cada nodo trae a qué equipo pertenece, su nivel, quién lo puede editar y si sus datos son visibles.
function compose(viewerId) {
  const cache = {};
  const idx = (owner) => {
    if (!cache[owner]) {
      const rows = nodesOf(owner); const slot = {};
      rows.forEach((r) => { slot[`${r.parent_id || 0}:${r.side}`] = r; });
      cache[owner] = { rows, slot };
    }
    return cache[owner];
  };
  const nodes = [];
  const visited = new Set([viewerId]);
  let truncated = false;
  const stack = [{ parentKey: 'root', sources: [{ owner: viewerId, parentId: null }], depth: 1, team: null }];
  while (stack.length) {
    const f = stack.pop();
    const found = [];
    ['L', 'R'].forEach((side) => {
      for (const src of f.sources) {
        const child = idx(src.owner).slot[`${src.parentId || 0}:${side}`];
        if (child) { found.push(child); break; }
      }
    });
    const frames = [];
    for (const c of found) {
      if (nodes.length >= MAX_DISPLAY) { truncated = true; break; }
      const team = f.team || c.side;
      const accepted = !!c.user_id && c.link_status === 'accepted';
      const dup = accepted && visited.has(c.user_id);
      const d = {
        key: `n${c.id}`, id: c.id, parent_key: f.parentKey, side: c.side, depth: f.depth, team,
        tree_owner: c.owner_id, editable: c.owner_id === viewerId, full_name: c.full_name, bhip_id: c.bhip_id, kind: c.kind,
        user_id: c.user_id, link_status: c.user_id ? c.link_status : 'none', accepted: accepted && !dup,
        is_direct: c.is_direct, enroller_name: c.enroller_name, dup,
      };
      nodes.push(d);
      const sources = [{ owner: c.owner_id, parentId: c.id }];
      if (accepted && !dup) {
        visited.add(c.user_id);
        d.has_own_tree = idx(c.user_id).rows.length > 0;
        sources.unshift({ owner: c.user_id, parentId: null }); // su árbol manda sobre lo que otros dibujaron debajo de él
      }
      frames.push({ parentKey: d.key, sources, depth: f.depth + 1, team });
    }
    for (let i = frames.length - 1; i >= 0; i -= 1) stack.push(frames[i]); // izquierda primero
  }
  return { nodes, truncated };
}
const childAt = (nodes, parentKey, side) => nodes.find((n) => n.parent_key === parentKey && n.side === side);
const keyOfNode = (id) => (id ? `n${id}` : 'root');
function isUnder(nodes, key, ancestorKey) { // ¿`key` cuelga de `ancestorKey` (o es él)?
  const by = Object.fromEntries(nodes.map((n) => [n.key, n])); let k = key;
  while (k && k !== 'root') { if (k === ancestorKey) return true; k = by[k] ? by[k].parent_key : null; }
  return ancestorKey === 'root' || k === ancestorKey;
}

// ─────── Agregar, editar, mover, quitar ───────
function slotCheck(ownerId, parentNodeId, side, ignoreKey = null) {
  if (side !== 'L' && side !== 'R') return { error: 'Elige si va a la izquierda o a la derecha.' };
  const key = keyOfNode(parentNodeId);
  const comp = compose(ownerId);
  if (parentNodeId && !comp.nodes.some((n) => n.key === key)) return { error: 'Esa persona no aparece en tu árbol.', status: 404 };
  const occupant = childAt(comp.nodes, key, side);
  if (occupant && occupant.key !== ignoreKey) {
    return { error: occupant.editable ? `Ese lugar ya está ocupado (${side === 'L' ? 'izquierda' : 'derecha'}).` : `Ese lugar lo ocupa el árbol de ${occupant.full_name}.` };
  }
  return { comp, key };
}

function addNode(ownerId, input) {
  const side = input.side === 'R' ? 'R' : (input.side === 'L' ? 'L' : null);
  if (!side) return { error: 'Elige si va a la izquierda o a la derecha.' };
  let parentId = null;
  if (input.parent_id != null && input.parent_id !== '') {
    const p = nodeOf(parseInt(input.parent_id, 10));
    if (!p || p.owner_id !== ownerId) return { error: 'Solo puedes agregar debajo de personas de tu propio árbol.', status: 404 };
    parentId = p.id;
  }
  const chk = slotCheck(ownerId, parentId, side);
  if (chk.error) return chk;
  if (db.prepare('SELECT COUNT(*) AS c FROM geneal_nodes WHERE owner_id = ?').get(ownerId).c >= MAX_NODES) return { error: `Llegaste al máximo de ${MAX_NODES} personas.` };
  const f = personFields(ownerId, input);
  if (f.error) return f;
  const v = f.value;
  let id;
  db.transaction(() => {
    // Si ahí había un seguimiento colocado, la persona real lo reemplaza.
    db.prepare('DELETE FROM geneal_plans WHERE owner_id = ? AND IFNULL(parent_node_id, 0) = ? AND side = ?').run(ownerId, parentId || 0, side);
    id = db.prepare('INSERT INTO geneal_nodes (owner_id, parent_id, side, full_name, bhip_id, user_id, kind, is_direct, enroller_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(ownerId, parentId, side, v.full_name, v.bhip_id, v.user_id, v.kind, v.is_direct, v.enroller_name).lastInsertRowid;
  })();
  if (v.user_id) sendRequest(ownerId, nodeOf(id));
  return { node: nodeOf(id) };
}

function updateNode(ownerId, id, input) {
  const n = nodeOf(id);
  if (!n || n.owner_id !== ownerId) return { error: 'Persona no encontrada.', status: 404 };
  const f = personFields(ownerId, input, n);
  if (f.error) return f;
  const v = f.value;
  const changedUser = v.user_id !== n.user_id;
  db.prepare("UPDATE geneal_nodes SET full_name = ?, bhip_id = ?, user_id = ?, kind = ?, is_direct = ?, enroller_name = ?, updated_at = datetime('now'), link_status = ? WHERE id = ?")
    .run(v.full_name, v.bhip_id, v.user_id, v.kind, v.is_direct, v.enroller_name, changedUser ? 'none' : n.link_status, id);
  if (v.user_id && changedUser) sendRequest(ownerId, nodeOf(id)); // otra persona: se pide su aceptación de nuevo
  return { node: nodeOf(id) };
}

function subtreeIds(ownerId, id) { // ids propios que cuelgan de `id` (incluido)
  const kids = {}; nodesOf(ownerId).forEach((x) => { (kids[x.parent_id || 0] = kids[x.parent_id || 0] || []).push(x.id); });
  const out = []; const st = [id];
  while (st.length) { const c = st.pop(); out.push(c); (kids[c] || []).forEach((k) => st.push(k)); }
  return out;
}

// Mueve a una persona (con todo lo que cuelga de ella) a otro lugar vacío de TU árbol.
function moveNode(ownerId, id, input) {
  const n = nodeOf(id);
  if (!n || n.owner_id !== ownerId) return { error: 'Persona no encontrada.', status: 404 };
  const side = input.side === 'R' ? 'R' : (input.side === 'L' ? 'L' : null);
  if (!side) return { error: 'Elige si va a la izquierda o a la derecha.' };
  let parentId = null;
  if (input.parent_id != null && input.parent_id !== '') {
    const p = nodeOf(parseInt(input.parent_id, 10));
    if (!p || p.owner_id !== ownerId) return { error: 'Solo puedes mover dentro de tu propio árbol.', status: 404 };
    parentId = p.id;
  }
  if (parentId && subtreeIds(ownerId, id).includes(parentId)) return { error: 'No puedes mover a una persona debajo de su propio equipo.' };
  if (parentId === n.parent_id && side === n.side) return { node: n };
  const chk = slotCheck(ownerId, parentId, side);
  if (chk.error) return chk;
  db.transaction(() => {
    db.prepare('DELETE FROM geneal_plans WHERE owner_id = ? AND IFNULL(parent_node_id, 0) = ? AND side = ?').run(ownerId, parentId || 0, side);
    db.prepare("UPDATE geneal_nodes SET parent_id = ?, side = ?, updated_at = datetime('now') WHERE id = ?").run(parentId, side, id);
  })();
  return { node: nodeOf(id) };
}

// Quita a la persona y a todo lo que cuelga de ella. Devuelve cuántas personas se quitaron.
function removeNode(ownerId, id) {
  const n = nodeOf(id);
  if (!n || n.owner_id !== ownerId) return { error: 'Persona no encontrada.', status: 404 };
  const count = subtreeIds(ownerId, id).length;
  db.prepare('DELETE FROM geneal_nodes WHERE id = ?').run(id); // los hijos y los seguimientos colocados debajo caen en cascada
  return { ok: true, removed: count };
}

// ─────── Solicitudes: aceptar, rechazar, dejar de compartir, volver a invitar ───────
function requestsOf(userId) {
  const incoming = db.prepare(`
    SELECT n.id AS node_id, n.link_status AS status, n.requested_at, n.responded_at, u.id AS owner_id, u.full_name AS owner_name, u.role AS owner_role
    FROM geneal_nodes n JOIN users u ON u.id = n.owner_id
    WHERE n.user_id = ? AND n.link_status IN ('pending', 'accepted', 'rejected') ORDER BY n.id DESC`).all(userId)
    .map((r) => ({ ...r, owner_role_label: ROLE_LABELS[r.owner_role] || r.owner_role }));
  return { incoming, pending: incoming.filter((r) => r.status === 'pending').length };
}
function respond(userId, nodeId, action) {
  const n = nodeOf(nodeId);
  if (!n || n.user_id !== userId) return { error: 'Solicitud no encontrada.', status: 404 };
  const me = db.prepare('SELECT full_name FROM users WHERE id = ?').get(userId);
  let status;
  if (action === 'accept') { if (n.link_status !== 'pending') return { error: 'Esa solicitud ya no está pendiente.', status: 409 }; status = 'accepted'; }
  else if (action === 'reject') { if (n.link_status !== 'pending') return { error: 'Esa solicitud ya no está pendiente.', status: 409 }; status = 'rejected'; }
  else if (action === 'revoke') { if (n.link_status !== 'accepted') return { error: 'No estás compartiendo tus datos con esta persona.', status: 409 }; status = 'rejected'; }
  else return { error: 'Acción no válida.', status: 400 };
  db.prepare('UPDATE geneal_nodes SET link_status = ?, responded_at = ? WHERE id = ?').run(status, nowIso(), nodeId);
  N.markRequestRead(userId, nodeId);
  N.create(n.owner_id, {
    type: 'genealogy_response',
    title: status === 'accepted' ? 'Aceptaron estar en tu árbol' : (action === 'revoke' ? 'Dejaron de compartir contigo' : 'Rechazaron estar en tu árbol'),
    body: status === 'accepted' ? `${me.full_name} aceptó. Ya puedes ver sus books, shows y boletos en tu Genealogía.`
      : (action === 'revoke' ? `${me.full_name} dejó de compartir sus datos contigo.` : `${me.full_name} rechazó estar en tu árbol: no verás sus datos.`),
    data: { node_id: nodeId },
  });
  return { ok: true, status };
}
// El dueño del árbol vuelve a mandar la solicitud (máximo una cada 24 horas).
function reinvite(ownerId, nodeId) {
  const n = nodeOf(nodeId);
  if (!n || n.owner_id !== ownerId) return { error: 'Persona no encontrada.', status: 404 };
  if (!n.user_id) return { error: 'Esa persona aún no está en la plataforma.', status: 400 };
  if (n.link_status === 'accepted') return { error: 'Esa persona ya aceptó.', status: 409 };
  if (n.requested_at && (Date.now() - Date.parse(`${n.requested_at.replace(' ', 'T')}Z`)) / 3600000 < REINVITE_HOURS) {
    return { error: 'Ya le enviaste la solicitud hoy. Puedes reenviarla pasadas 24 horas.', status: 429 };
  }
  sendRequest(ownerId, n);
  return { ok: true };
}

// ─────── Metas ───────
const goalsOf = (ownerId) => db.prepare('SELECT goal_left, goal_right FROM geneal_goals WHERE owner_id = ?').get(ownerId) || { goal_left: null, goal_right: null };
function setGoals(ownerId, input) {
  const norm = (v) => { if (v === '' || v == null) return null; const x = parseInt(v, 10); return Number.isInteger(x) && x >= 0 && x <= 100000 ? x : NaN; };
  const l = norm(input.goal_left); const r = norm(input.goal_right);
  if (Number.isNaN(l) || Number.isNaN(r)) return { error: 'La meta debe ser un número entero (0 o más).' };
  db.prepare(`INSERT INTO geneal_goals (owner_id, goal_left, goal_right) VALUES (?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET goal_left = excluded.goal_left, goal_right = excluded.goal_right, updated_at = datetime('now')`).run(ownerId, l, r);
  return { goals: goalsOf(ownerId) };
}

// ─────── Periodos y actividad (mismas definiciones del Embudo) ───────
function periodRange(period, tz, now = new Date()) {
  const today = localDate(now, tz);
  const [y, m] = today.split('-').map(Number);
  const pad = (x) => String(x).padStart(2, '0');
  if (period === 'prev_month') {
    const d = new Date(Date.UTC(y, m - 2, 1)); const last = new Date(Date.UTC(y, m - 1, 0));
    return { from: d.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10), label: 'Mes pasado' };
  }
  if (period === 'd90') { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 89); return { from: d.toISOString().slice(0, 10), to: today, label: 'Últimos 90 días' }; }
  if (period === 'all') return { from: '2000-01-01', to: today, label: 'Todo el tiempo' };
  return { from: `${y}-${pad(m)}-01`, to: today, label: 'Este mes' };
}
const intIds = (list) => [...new Set(list)].filter((x) => Number.isInteger(x));
// Books = REGISTRO · Shows = B.O.M · B.I.T · Firmados · Boletos = último estado de boleto del periodo.
function activityByUser(userIds, range, tz) {
  const ids = intIds(userIds); const out = {};
  ids.forEach((id) => { out[id] = { books: 0, shows: 0, boletos_pago: 0, boletos: 0, bit: 0, firmados: 0 }; });
  if (!ids.length) return out;
  const IN = ids.join(','); const off = `${tz} hours`;
  db.prepare(`
    SELECT g.distributor_id AS uid, h.to_stage AS stage, COUNT(DISTINCT h.guest_id) AS c
    FROM stage_history h JOIN guests g ON g.id = h.guest_id
    WHERE g.distributor_id IN (${IN}) AND h.to_stage IN ('REGISTRO', 'BOM', 'BIT', 'FIRMADO') AND date(h.scanned_at, ?) BETWEEN ? AND ?
    GROUP BY g.distributor_id, h.to_stage`).all(off, range.from, range.to).forEach((r) => {
    out[r.uid][{ REGISTRO: 'books', BOM: 'shows', BIT: 'bit', FIRMADO: 'firmados' }[r.stage]] = r.c;
  });
  db.prepare(`
    SELECT g.distributor_id AS uid, h.to_stage AS sub, COUNT(DISTINCT h.guest_id) AS c
    FROM stage_history h JOIN guests g ON g.id = h.guest_id
    WHERE g.distributor_id IN (${IN}) AND h.to_stage IN ('BOLETO_PAGO', 'BOLETO_ABONADO', 'BOLETO_NO_PAGO') AND date(h.scanned_at, ?) BETWEEN ? AND ?
      AND h.scanned_at = (SELECT MAX(h2.scanned_at) FROM stage_history h2 WHERE h2.guest_id = h.guest_id
        AND h2.to_stage IN ('BOLETO_PAGO', 'BOLETO_ABONADO', 'BOLETO_NO_PAGO', 'BOLETO_NO_INTERESADO') AND date(h2.scanned_at, ?) BETWEEN ? AND ?)
    GROUP BY g.distributor_id, h.to_stage`).all(off, range.from, range.to, off, range.from, range.to).forEach((r) => {
    out[r.uid].boletos += r.c; if (r.sub === 'BOLETO_PAGO') out[r.uid].boletos_pago += r.c;
  });
  return out;
}
const sumActivity = (list) => list.reduce((t, a) => ({
  books: t.books + a.books, shows: t.shows + a.shows, boletos_pago: t.boletos_pago + a.boletos_pago,
  boletos: t.boletos + a.boletos, bit: t.bit + a.bit, firmados: t.firmados + a.firmados,
}), { books: 0, shows: 0, boletos_pago: 0, boletos: 0, bit: 0, firmados: 0 });

// Conversión real: de cada book, cuántos terminan firmados (últimos 90 días del sistema; con pocos datos, de toda la plataforma).
function conversion(systemId, now = new Date()) {
  const tz = B.brandOfSystem(systemId).tz;
  const range = periodRange('d90', tz, now); const off = `${tz} hours`;
  const q = (stage, scoped) => db.prepare(`
    SELECT COUNT(DISTINCT h.guest_id) AS c FROM stage_history h JOIN guests g ON g.id = h.guest_id JOIN users u ON u.id = g.distributor_id
    WHERE h.to_stage = ? AND date(h.scanned_at, ?) BETWEEN ? AND ? ${scoped ? 'AND u.system_id = ?' : ''}`)
    .get(...[stage, off, range.from, range.to, ...(scoped ? [systemId] : [])]).c;
  let scope = 'system'; let books = systemId ? q('REGISTRO', true) : 0; let firmados = systemId ? q('FIRMADO', true) : 0;
  if (books < MIN_BOOKS_FOR_RATE) { scope = 'global'; books = q('REGISTRO', false); firmados = q('FIRMADO', false); }
  return { rate: books > 0 && firmados > 0 ? firmados / books : null, books, firmados, scope, window: 'últimos 90 días' };
}

// ─────── Seguimientos (pasaron el B.I.T y el Power Talk, aún no firman) ───────
// Cuenta quien HOY está en Power Talk o Plan de trabajo: si llegó al Power Talk ya pasó el B.I.T, aunque a ese
// no lo hayan escaneado (o lo hayan subido a mano). Quien firma deja de ser seguimiento; si un líder lo regresó
// a una etapa anterior, tampoco cuenta. Fecha (para el periodo): cuando llegó al Power Talk o Plan de trabajo.
const FOLLOW_STAGES = ['POWER_TALK', 'PLAN_TRABAJO'];
const FOLLOW_STAGES_LABEL = { POWER_TALK: 'Pasó Power Talk', PLAN_TRABAJO: 'Plan de trabajo' };
function followupsOf(members, range, tz) {
  const ids = intIds(members); if (!ids.length) return [];
  const inStages = FOLLOW_STAGES.map((x) => `'${x}'`).join(',');
  return db.prepare(`
    SELECT g.id AS guest_id, g.full_name, g.current_stage AS stage, g.distributor_id AS inviter_id,
           COALESCE(MIN(h.scanned_at), g.updated_at, g.created_at) AS pt_at
    FROM guests g LEFT JOIN stage_history h ON h.guest_id = g.id AND h.to_stage IN (${inStages})
    WHERE g.distributor_id IN (${ids.join(',')}) AND g.current_stage IN (${inStages})
    GROUP BY g.id
    HAVING date(pt_at, ?) BETWEEN ? AND ?
    ORDER BY pt_at DESC`).all(`${tz} hours`, range.from, range.to);
}

// ─────── Resumen completo ───────
function overview(ownerId, period = 'month', now = new Date()) {
  if (!PERIODS.includes(period)) period = 'month';
  relink(ownerId);
  const owner = db.prepare('SELECT id, full_name, role, system_id, distributor_code FROM users WHERE id = ?').get(ownerId);
  const tz = B.brandOfUser(ownerId).tz;
  const range = periodRange(period, tz, now);
  const comp = compose(ownerId);
  const nodes = comp.nodes;
  const byKey = Object.fromEntries(nodes.map((n) => [n.key, n]));

  // Seguimientos: invitados de las personas visibles (yo y quienes aceptaron) que están en Power Talk o Plan de trabajo sin firmar.
  const memberKeys = { [ownerId]: 'root' };
  nodes.filter((n) => n.accepted).forEach((n) => { memberKeys[n.user_id] = n.key; });
  // "No sigue": salen de la lista y del árbol de este dueño (solo para él).
  const dismissedRows = db.prepare(`
    SELECT d.guest_id, d.created_at, g.full_name, g.current_stage, g.distributor_id
    FROM geneal_dismissed d JOIN guests g ON g.id = d.guest_id WHERE d.owner_id = ? ORDER BY d.created_at DESC`).all(ownerId);
  const dismissedSet = new Set(dismissedRows.map((x) => x.guest_id));
  const follow = followupsOf(Object.keys(memberKeys).map(Number), range, tz).filter((f) => !dismissedSet.has(f.guest_id));
  const plans = db.prepare('SELECT * FROM geneal_plans WHERE owner_id = ?').all(ownerId).filter((p) => !dismissedSet.has(p.guest_id));
  const planByGuest = Object.fromEntries(plans.map((p) => [p.guest_id, p]));
  const inviterName = (id) => (db.prepare('SELECT full_name FROM users WHERE id = ?').get(id) || {}).full_name || '';

  // Colocados en el árbol (fantasmas): se muestran aunque ya no cumplan el filtro del periodo.
  const ghosts = [];
  plans.forEach((p) => {
    const g = db.prepare('SELECT id, full_name, current_stage, distributor_id FROM guests WHERE id = ?').get(p.guest_id);
    if (!g) return;
    const parentKey = keyOfNode(p.parent_node_id);
    const parent = parentKey === 'root' ? { key: 'root', depth: 0, team: null } : byKey[parentKey];
    if (!parent || childAt(nodes, parentKey, p.side)) return; // el lugar ya no existe o lo ocupó una persona real
    ghosts.push({
      key: `p${p.id}`, plan_id: p.id, guest_id: g.id, parent_key: parentKey, side: p.side, depth: (parent.depth || 0) + 1, team: parent.team || p.side,
      full_name: g.full_name, ghost: true, kind: 'seguimiento', stage: g.current_stage, stage_label: FOLLOW_STAGES_LABEL[g.current_stage] || STAGE_LABELS[g.current_stage] || g.current_stage,
      signed: g.current_stage === 'FIRMADO', inviter_name: inviterName(g.distributor_id), editable: true,
    });
  });
  const ghostGuests = new Set(ghosts.map((g) => g.guest_id));
  const followList = follow.map((f) => {
    const invKey = memberKeys[f.inviter_id];
    const inv = invKey === 'root' ? null : byKey[invKey];
    const team = invKey === 'root' ? 'self' : (inv ? inv.team : null);
    return {
      guest_id: f.guest_id, full_name: f.full_name, stage: f.stage, stage_label: FOLLOW_STAGES_LABEL[f.stage] || STAGE_LABELS[f.stage] || f.stage,
      inviter_id: f.inviter_id, inviter_name: inviterName(f.inviter_id), inviter_key: invKey, team,
      date: localDate(new Date(`${String(f.pt_at).replace(' ', 'T')}Z`), tz), placed: ghostGuests.has(f.guest_id) || !!planByGuest[f.guest_id],
    };
  });

  const act = activityByUser([ownerId, ...nodes.filter((n) => n.accepted).map((n) => n.user_id)], range, tz);
  const conv = conversion(owner.system_id, now);
  const goals = goalsOf(ownerId);
  const cur = B.brandOfUser(ownerId);
  const display = [...nodes, ...ghosts];
  ghosts.forEach((g) => { /* sin datos de actividad */ });

  const teamStats = (side) => {
    const members = nodes.filter((n) => n.team === side && !n.dup && n.link_status !== 'rejected');
    const accepted = members.filter((n) => n.accepted);
    const a = sumActivity(accepted.map((n) => act[n.user_id]));
    const people = members.length;
    const leaders = members.filter((n) => n.kind === 'lider_productivo').length;
    const goal = side === 'L' ? goals.goal_left : goals.goal_right;
    const rate = conv.rate; const expected = rate ? a.books * rate : null;
    const gap = goal != null ? Math.max(0, goal - people) : null;
    const fl = followList.filter((f) => f.team === side);
    return {
      side, people, pros: people, leaders, professionals: people - leaders,
      verified: accepted.length, pending: members.filter((n) => n.link_status === 'pending').length,
      unlinked: members.filter((n) => !n.user_id).length, rejected: nodes.filter((n) => n.team === side && n.link_status === 'rejected').length,
      activity: a, goal, gap,
      followups: { total: fl.length, placed: fl.filter((f) => f.placed).length, unplaced: fl.filter((f) => !f.placed).length },
      projection: goal == null ? null : {
        expected_from_books: expected == null ? null : Math.round(expected * 10) / 10,
        books_for_gap: rate && gap != null ? Math.ceil(gap / rate) : null,
        books_missing: rate && gap != null ? Math.ceil(Math.max(0, gap - a.books * rate) / rate) : null,
        reaches_goal: expected != null && gap != null ? expected >= gap : null,
      },
    };
  };
  const left = teamStats('L'); const right = teamStats('R');
  const selfFollow = followList.filter((f) => f.team === 'self');
  const total = {
    people: left.people + right.people, leaders: left.leaders + right.leaders, professionals: left.professionals + right.professionals,
    activity: sumActivity([left.activity, right.activity, act[ownerId]]),
    followups: { total: followList.length, placed: followList.filter((f) => f.placed).length, unplaced: followList.filter((f) => !f.placed).length, own: selfFollow.length },
  };
  const nodeOut = display.map((n) => ({
    ...n, activity: n.accepted ? act[n.user_id] : null, linked: n.accepted,
  }));
  const incoming = requestsOf(ownerId);
  return {
    owner: { id: owner.id, full_name: owner.full_name, role_label: ROLE_LABELS[owner.role] || owner.role, bhip_id: owner.distributor_code },
    period, period_label: range.label, range, currency: { code: cur.currency, locale: cur.locale },
    nodes: nodeOut, truncated: comp.truncated, left, right, total, self: act[ownerId],
    followups: followList, requests: incoming,
    dismissed: dismissedRows.map((x) => ({
      guest_id: x.guest_id, full_name: x.full_name, inviter_name: inviterName(x.distributor_id),
      stage_label: FOLLOW_STAGES_LABEL[x.current_stage] || STAGE_LABELS[x.current_stage] || x.current_stage,
      date: localDate(new Date(`${String(x.created_at).replace(' ', 'T')}Z`), tz),
    })),
    shorter: left.people === right.people ? null : (left.people < right.people ? 'L' : 'R'),
    conversion: conv, kind_labels: KIND_LABEL, max_nodes: MAX_NODES,
  };
}

// ─────── Colocar seguimientos (solo debajo de quien los invitó) ───────
function placeFollowup(ownerId, guestId, parentNodeId, sideRaw, now = new Date()) {
  const side = sideRaw === 'R' ? 'R' : (sideRaw === 'L' ? 'L' : null);
  if (!side) return { error: 'Elige si va a la izquierda o a la derecha.' };
  const ov = overview(ownerId, 'all', now);
  const f = ov.followups.find((x) => x.guest_id === guestId);
  if (!f) return { error: 'Ese seguimiento no está en tu equipo.', status: 404 };
  const parentKey = keyOfNode(parentNodeId ? parseInt(parentNodeId, 10) : null);
  const nodes = ov.nodes.filter((n) => !n.ghost);
  if (parentKey !== 'root' && !nodes.some((n) => n.key === parentKey)) return { error: 'Ese lugar no existe en tu árbol.', status: 404 };
  // Regla del negocio: solo debajo de quien lo invitó (o de alguien de su propio equipo hacia abajo).
  if (!isUnder(nodes, parentKey, f.inviter_key)) return { error: `Solo puedes colocarlo debajo de ${f.inviter_name}, que fue quien lo invitó. Colocarlo en el equipo de otra persona sería cross line.` };
  if (ov.nodes.some((n) => n.parent_key === parentKey && n.side === side && !(n.ghost && n.guest_id === guestId))) return { error: 'Ese lugar ya está ocupado.' };
  db.prepare('DELETE FROM geneal_plans WHERE owner_id = ? AND guest_id = ?').run(ownerId, guestId);
  db.prepare('INSERT INTO geneal_plans (owner_id, guest_id, parent_node_id, side) VALUES (?, ?, ?, ?)').run(ownerId, guestId, parentKey === 'root' ? null : parseInt(parentKey.slice(1), 10), side);
  return { ok: true };
}
function unplaceFollowup(ownerId, guestId) {
  db.prepare('DELETE FROM geneal_plans WHERE owner_id = ? AND guest_id = ?').run(ownerId, guestId);
  return { ok: true };
}
// "No sigue": lo saca de la lista de seguimientos y, si estaba colocado, del árbol. Solo afecta el árbol de este dueño.
function dismissFollowup(ownerId, guestId, now = new Date()) {
  const ov = overview(ownerId, 'all', now);
  const inList = ov.followups.some((x) => x.guest_id === guestId) || ov.nodes.some((n) => n.ghost && n.guest_id === guestId);
  if (!inList) return { error: 'Ese seguimiento no está en tu lista.', status: 404 };
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO geneal_dismissed (owner_id, guest_id) VALUES (?, ?)').run(ownerId, guestId);
    db.prepare('DELETE FROM geneal_plans WHERE owner_id = ? AND guest_id = ?').run(ownerId, guestId);
  })();
  return { ok: true };
}
function restoreFollowup(ownerId, guestId) {
  const r = db.prepare('DELETE FROM geneal_dismissed WHERE owner_id = ? AND guest_id = ?').run(ownerId, guestId);
  if (!r.changes) return { error: 'Esa persona no está en "No siguen".', status: 404 };
  return { ok: true };
}

// Personas (de mi alcance) que ya armaron su genealogía: para que los líderes elijan a quién ver.
function peopleWithTrees(visibleIds, exceptId) {
  const ids = intIds(visibleIds).filter((x) => x !== exceptId);
  if (!ids.length) return [];
  return db.prepare(`
    SELECT u.id, u.full_name, COUNT(n.id) AS people FROM geneal_nodes n JOIN users u ON u.id = n.owner_id
    WHERE n.owner_id IN (${ids.join(',')}) GROUP BY u.id ORDER BY u.full_name`).all();
}

// ─────── Quién te firmó (patrocinador) ───────
const profileOf = (ownerId) => db.prepare('SELECT * FROM geneal_profile WHERE owner_id = ?').get(ownerId) || {};
function sponsorOf(ownerId) {
  const p = profileOf(ownerId);
  if (p.sponsor_none) return { none: true, name: null, bhip_id: null, in_platform: false };
  if (!p.sponsor_name) return null;
  const u = userByBhip(p.sponsor_bhip);
  return { none: false, name: p.sponsor_name, bhip_id: p.sponsor_bhip || null, in_platform: !!u };
}
function setSponsor(ownerId, input) {
  const none = input.none === true || input.none === 'true';
  let name = null; let bhip = null;
  if (!none) {
    bhip = cleanBhip(input.bhip_id);
    const linked = userByBhip(bhip);
    const owner = db.prepare('SELECT distributor_code FROM users WHERE id = ?').get(ownerId);
    if ((linked && linked.id === ownerId) || (bhip && owner && bhip === owner.distributor_code)) return { error: 'Ese es tu propio ID BHIP.' };
    name = cleanName(input.full_name) || (linked ? linked.full_name : '');
    if (!name) return { error: 'Escribe el nombre de quien te firmó.' };
  }
  db.prepare(`INSERT INTO geneal_profile (owner_id, sponsor_name, sponsor_bhip, sponsor_none, updated_at) VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(owner_id) DO UPDATE SET sponsor_name = excluded.sponsor_name, sponsor_bhip = excluded.sponsor_bhip, sponsor_none = excluded.sponsor_none, updated_at = datetime('now')`)
    .run(ownerId, name, bhip, none ? 1 : 0);
  return { sponsor: sponsorOf(ownerId) };
}

// Líder Supremo: TODOS los árboles que se están llenando (estén o no conectados entre sí), del más reciente al más antiguo.
function allTrees(now = new Date()) {
  const rows = db.prepare('SELECT owner_id, id, parent_id, side, link_status, user_id, created_at, updated_at FROM geneal_nodes').all();
  const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const dayAgo = new Date(now.getTime() - 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const byOwner = new Map();
  rows.forEach((r) => { if (!byOwner.has(r.owner_id)) byOwner.set(r.owner_id, []); byOwner.get(r.owner_id).push(r); });
  const users = new Map(db.prepare(`
    SELECT u.id, u.full_name, u.role, u.distributor_code, s.nombre AS system_name, m.number AS module_number
    FROM users u LEFT JOIN systems s ON s.id = u.system_id LEFT JOIN modules m ON m.id = u.module_id`).all().map((u) => [u.id, u]));
  const trees = [];
  byOwner.forEach((list, ownerId) => {
    const u = users.get(ownerId);
    if (!u) return;
    const byId = new Map(list.map((n) => [n.id, n]));
    const sideOf = (n, guard = 0) => { // lado de la raíz del que cuelga
      if (guard > 5000) return null;
      if (!n.parent_id) return n.side;
      const p = byId.get(n.parent_id);
      return p ? sideOf(p, guard + 1) : null;
    };
    const t = {
      owner_id: ownerId, full_name: u.full_name, role_label: ROLE_LABELS[u.role] || u.role, bhip_id: u.distributor_code,
      system_name: u.system_name || null, module_number: u.module_number || null,
      people: list.length, left: 0, right: 0, accepted: 0, pending: 0, unlinked: 0, added_24h: 0, added_7d: 0, started: null, last_activity: null,
    };
    list.forEach((n) => {
      const s = sideOf(n); if (s === 'L') t.left += 1; else if (s === 'R') t.right += 1;
      if (n.user_id) { if (n.link_status === 'accepted') t.accepted += 1; else if (n.link_status === 'pending') t.pending += 1; } else t.unlinked += 1;
      if (n.created_at > dayAgo) t.added_24h += 1;
      if (n.created_at > weekAgo) t.added_7d += 1;
      if (!t.started || n.created_at < t.started) t.started = n.created_at;
      const last = n.updated_at > n.created_at ? n.updated_at : n.created_at;
      if (!t.last_activity || last > t.last_activity) t.last_activity = last;
    });
    trees.push(t);
  });
  trees.sort((a, b) => (b.last_activity || '').localeCompare(a.last_activity || '') || b.people - a.people);
  return {
    trees,
    totals: { trees: trees.length, people: trees.reduce((s, t) => s + t.people, 0), added_7d: trees.reduce((s, t) => s + t.added_7d, 0), added_24h: trees.reduce((s, t) => s + t.added_24h, 0) },
  };
}

module.exports = {
  sponsorOf, setSponsor,
  allTrees,
  KINDS, KIND_LABEL, PERIODS, MAX_NODES, MIN_BOOKS_FOR_RATE,
  cleanBhip, lookup, nodesOf, compose, addNode, updateNode, moveNode, removeNode,
  requestsOf, respond, reinvite, goalsOf, setGoals, periodRange, activityByUser, conversion,
  overview, placeFollowup, unplaceFollowup, dismissFollowup, restoreFollowup, peopleWithTrees,
};

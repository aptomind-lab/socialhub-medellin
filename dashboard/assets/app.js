(function () {
  const API = window.SOCIALHUB_API || 'https://web-production-5c3eb.up.railway.app';
  const STORAGE_TOKEN = 'sh_dashboard_token';

  const $ = (id) => document.getElementById(id);
  const $$ = (sel, ctx = document) => Array.from(ctx.querySelectorAll(sel));

  // lider_modulo/lider_sistema/lider_supremo también tienen mesa propia — deben
  // poder aparecer como "mesa" en los selects de asignación, igual que un PL.
  const MESA_OWNER_ROLES = ['productive_leader', 'module_leader', 'system_leader', 'lider_supremo'];
  // Roles múltiples: un usuario con rol adicional (p.ej. distributor con rol
  // extra productive_leader) también cuenta como dueño de mesa.
  const isMesaOwner = (u) => (u.roles || [u.role]).some((r) => MESA_OWNER_ROLES.includes(r));
  const MESA_OWNER_ROLE_TAG = { module_leader: 'Líder Módulo', system_leader: 'Líder Sistema', lider_supremo: 'Líder Supremo' };
  function mesaOwnerLabel(p) {
    // Si el rol principal no trae tag (p.ej. distributor), pero tiene un rol
    // adicional de líder, se usa ese para no dejar el selector sin contexto.
    const tagRole = MESA_OWNER_ROLE_TAG[p.role] ? p.role : (p.roles || []).find((r) => MESA_OWNER_ROLE_TAG[r]);
    const tag = MESA_OWNER_ROLE_TAG[tagRole];
    const modTag = p.module_number ? ' · M' + p.module_number : '';
    return tag ? `${escHtml(p.full_name)} — ${tag}${modTag}` : `${escHtml(p.full_name)}${modTag}`;
  }

  let token = localStorage.getItem(STORAGE_TOKEN);
  let me = null;
  let cachedModules = [];
  let cachedDistributors = [];
  let cachedProductiveLeaders = [];
  let cachedUsersList = []; // última respuesta de /api/users, para filtrar por nombre sin re-consultar
  let stageLabels = {};
  let scannableStages = [];
  let charts = {};

  // Todo texto que viene del servidor (nombres, correos, notas…) se escapa antes de ponerlo en el HTML: así nadie puede inyectar código.
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Fecha/hora de pared del navegador como un Date cuyos campos UTC son la hora local. Con `new Date()` en UTC,
  // pasadas las 7 p.m. en Colombia ya es "mañana" (y a fin de mes, el mes siguiente).
  const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000);

  // ============ API ============
  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${API}${path}`, { ...opts, headers });
    const text = await resp.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (e) {}
    if (!resp.ok) {
      // Se adjuntan status y cuerpo para que quien llama pueda reaccionar a
      // respuestas con semántica propia (ej. 409 duplicate en promociones).
      const err = new Error(data.error || `Error ${resp.status}`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // Puente para racha.js ("Mi racha", la pantalla de inicio).
  window.MX = {
    api: (path, opts) => api(path, opts),
    me: () => me,
    openModal: (title, html) => openModal(title, html),
    closeModal: () => closeModal(),
    go: (view) => { const el = document.querySelector(`.nav-item[data-view="${view}"]`); if (el) el.click(); },
  };

  // ============ AUTH ============
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('login-error');
    errEl.hidden = true;
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          distributor_code: $('login-code').value.toUpperCase(),
          password: $('login-password').value,
        }),
      });
      token = data.token; me = data.user;
      localStorage.setItem(STORAGE_TOKEN, token);
      await boot();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });

  $('login-code').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase();
  });

  $('logout-btn').addEventListener('click', logout);
  if ($('inactive-logout')) $('inactive-logout').addEventListener('click', logout);
  function logout() {
    localStorage.removeItem(STORAGE_TOKEN); token = null; me = null;
    document.body.classList.remove('inactive-user');
    showScreen('login');
  }
  function showScreen(name) {
    ['login','app','onboarding','forgot','reset'].forEach((n) => {
      const el = $(n + '-screen');
      if (el) el.classList.toggle('active', name === n);
    });
  }

  // ============ FORGOT / RESET PASSWORD ============
  const forgotLink = $('forgot-link'), fgBack = $('fg-back');
  if (forgotLink) forgotLink.addEventListener('click', (e) => { e.preventDefault(); showScreen('forgot'); });
  if (fgBack)    fgBack.addEventListener('click', (e) => { e.preventDefault(); showScreen('login'); });
  if ($('forgot-form')) {
    $('forgot-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fb = $('fg-feedback'); fb.hidden = true;
      try {
        await api('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ distributor_code: $('fg-code').value.trim().toUpperCase() }),
        });
        fb.textContent = '✓ Si el ID está registrado, recibirás un correo en breve.';
        fb.hidden = false;
        $('fg-code').value = '';
      } catch (err) {
        fb.textContent = err.message; fb.hidden = false;
      }
    });
  }
  if ($('reset-form')) {
    $('reset-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('rs-error'); err.hidden = true;
      const p1 = $('rs-pwd').value, p2 = $('rs-pwd2').value;
      if (p1 !== p2) { err.textContent = 'Las contraseñas no coinciden'; err.hidden = false; return; }
      const token = (location.hash.match(/#reset=([^&]+)/) || [])[1];
      if (!token) { err.textContent = 'Token no encontrado en URL'; err.hidden = false; return; }
      try {
        await api('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token, new_password: p1 }),
        });
        location.hash = '';
        alert('✓ Contraseña actualizada. Ingresa con tus nuevas credenciales.');
        showScreen('login');
      } catch (e2) { err.textContent = e2.message; err.hidden = false; }
    });
  }

  // ============ ONBOARDING (primer login) ============
  const BHIP_RANKS = [
    'Profesional', 'Bronce', 'Plata', 'Oro', 'Platino', 'Zafiro',
    'Rubí', 'Esmeralda', 'Diamante', 'Diamante Azul', 'Diamante Negro',
  ];

  if ($('onboarding-form')) {
    $('onboarding-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('onb-error'); err.hidden = true;
      const p1 = $('onb-pwd').value, p2 = $('onb-pwd2').value;
      if (p1 !== p2) {
        err.textContent = 'Las contraseñas no coinciden';
        err.hidden = false; return;
      }
      try {
        const cp = await api('/api/auth/complete-profile', {
          method: 'POST',
          body: JSON.stringify({
            full_name: $('onb-name').value.trim(),
            phone: $('onb-phone').value.trim(),
            new_password: p1,
          }),
        });
        if (cp.token) { token = cp.token; localStorage.setItem(STORAGE_TOKEN, token); } // el servidor cierra las otras sesiones
        await boot(); // reentra al flujo normal
      } catch (e) {
        err.textContent = e.message; err.hidden = false;
      }
    });
  }

  // ============ NAV ============
  $$('.nav-item').forEach((el) => {
    el.addEventListener('click', () => {
      const view = el.dataset.view;
      $$('.nav-item').forEach((n) => n.classList.toggle('active', n === el));
      $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === view));
      loadView(view);
      document.body.classList.remove('menu-open'); // cerrar drawer al navegar
    });
  });

  // Hamburger (mobile)
  const menuToggle = $('menu-toggle');
  if (menuToggle) {
    menuToggle.addEventListener('click', () => document.body.classList.toggle('menu-open'));
    document.addEventListener('click', (e) => {
      if (!document.body.classList.contains('menu-open')) return;
      const sidebar = document.querySelector('.sidebar');
      if (!sidebar.contains(e.target) && e.target !== menuToggle) {
        document.body.classList.remove('menu-open');
      }
    });
  }

  function loadView(v) {
    if (v === 'overview')   loadOverview();
    if (v === 'comparison') loadComparison();
    if (v === 'funnel')     loadFunnel();
    if (v === 'team')       loadTeam();
    if (v === 'modules')    loadModules();
    if (v === 'users')      loadUsers();
    if (v === 'guests')     loadGuests();
    if (v === 'messages')   loadMessages();
    if (v === 'events')     loadEvents();
    if (v === 'seguimiento') loadSeguimiento();
    if (v === 'profile')    loadProfile();
    if (v === 'scanner')    loadScanner();
    if (v !== 'scanner')    stopScanning();
    if (v === 'racha')      { if (window.MXRacha) window.MXRacha.load(); }
    if (v === 'sysadmin')   { if (window.MXAdmin) window.MXAdmin.load(); }
    if (v === 'genealogia') { if (window.MXGen) window.MXGen.load(); }
    if (v === 'muro')       { if (window.MXMuro) window.MXMuro.load(); }
    if (v === 'distribucion') { if (window.MXDist) window.MXDist.load(); }
    if (v === 'promociones') loadPromotions();
  }

  // ============ PROMOCIONES ============
  async function loadPromotions() {
    try {
      const data = await api('/api/promotions');
      const cycleEl = $('promo-cycle-range');
      if (!data.cycle) {
        if (cycleEl) cycleEl.textContent = 'Sin promoción vigente';
        $('promo-top').innerHTML = '<tr><td colspan="7" class="muted">Sin promoción vigente.</td></tr>';
        return;
      }
      if (cycleEl) cycleEl.textContent = `Periodo: ${data.cycle.start_date} → ${data.cycle.end_date}`;
      const nameEl = $('promo-name');
      if (nameEl && data.cycle.name) nameEl.textContent = data.cycle.name;
      const dateInput = $('promo-date');
      if (dateInput) {
        dateInput.min = data.cycle.start_date;
        dateInput.max = data.cycle.end_date;
        if (!dateInput.value) {
          const todayCO = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
          const clamped = todayCO < data.cycle.start_date ? data.cycle.start_date
                         : (todayCO > data.cycle.end_date ? data.cycle.end_date : todayCO);
          dateInput.value = clamped;
        }
      }

      const rows = data.top || [];
      const canViewHistory = ['module_leader', 'system_leader', 'lider_supremo'].includes(me.role);
      // Corte de calificación: BV del puesto 20. Del 21 en adelante se muestra
      // cuánto BV falta para alcanzarlo.
      const slots  = data.qualify_slots || 20;
      const cutoff = data.qualify_cutoff;
      $('promo-top').innerHTML = rows.length
        ? rows.map((r, i) => {
            const rank = i + 1;
            const qualified = rank <= slots;
            const tag = qualified ? '<span class="tag calificado">Calificado</span>' : '';
            const missing = (!qualified && cutoff != null) ? Math.max(0, cutoff - r.bv_personal) : null;
            const gapCell = (qualified || missing == null)
              ? '<span class="muted">—</span>'
              : (missing === 0
                  ? '<span class="promo-gap">empate con el puesto 20</span>'
                  : `<span class="promo-gap">faltan <strong>${missing}</strong> BV</span>`);
            const isMe = r.user_id === me.id;
            const bvCell = canViewHistory
              ? `<strong class="promo-bv-link" data-user-id="${r.user_id}" data-name="${escHtml(r.full_name)}" title="Ver historial de registros" style="color:var(--gold-400);cursor:pointer;text-decoration:underline dotted;">${r.bv_personal}</strong>`
              : `<strong style="color:var(--gold-400);">${escHtml(r.bv_personal)}</strong>`;
            return `<tr${isMe ? ' style="background:rgba(201,162,74,0.08);"' : ''}>
              <td><strong>${rank}</strong></td>
              <td>${tag}</td>
              <td>${escHtml(r.full_name)}${isMe ? ' <span class="muted" style="font-size:11px;">(yo)</span>' : ''}</td>
              <td>${escHtml(r.orders_count)}</td>
              <td>${bvCell}</td>
              <td>${gapCell}</td>
              <td class="muted" style="font-size:12px;">${escHtml(r.last_date || '—')}</td>
            </tr>`;
          }).join('')
        : '<tr><td colspan="7" class="muted">Sin registros en esta promoción. ¡Sé el primero!</td></tr>';
      $('promo-top').querySelectorAll('.promo-bv-link').forEach((el) => {
        el.addEventListener('click', () => openPromoHistoryModal(el.dataset.userId, el.dataset.name));
      });

      const mine = data.my || [];
      if (mine.length) {
        const totalBV = mine.reduce((s, r) => s + (r.bv_personal || 0), 0);
        $('promo-mine').textContent = `Ya registraste ${mine.length} orden(es) en esta promoción · Total BV: ${totalBV}.`;
      } else {
        $('promo-mine').textContent = '';
      }
    } catch (err) { handleErr(err); }
  }

  // lider_supremo: gestiona cualquier usuario. system_leader: solo los de su propio sistema.
  function canManagePromoRecords(userSystemId) {
    if (me.role === 'lider_supremo') return true;
    if (me.role === 'system_leader') return userSystemId === me.system_id;
    return false;
  }

  // Eliminar es más amplio que editar: el líder de módulo también puede borrar
  // registros de BV de los usuarios de SU módulo.
  function canDeletePromoRecords(user) {
    if (canManagePromoRecords(user?.system_id)) return true;
    if (me.role === 'module_leader') {
      return me.module_id != null && user?.module_id === me.module_id;
    }
    return false;
  }

  // Envía un registro de BV. Si el backend responde 409 duplicate (mismo
  // valor que el registro anterior), pide confirmación y reintenta.
  async function submitPromoRecord(payload) {
    try {
      return await api('/api/promotions', { method: 'POST', body: JSON.stringify(payload) });
    } catch (err) {
      if (err.status === 409 && err.data && err.data.duplicate) {
        if (!confirm(err.message)) return null;
        return api('/api/promotions', {
          method: 'POST',
          body: JSON.stringify({ ...payload, confirm_duplicate: true }),
        });
      }
      throw err;
    }
  }

  // Un solo formulario puede cargar BV general y BV Personal a la vez, para
  // la misma orden/fecha — se guardan como dos registros independientes
  // (bv_type distinto), cada uno con su propia validación de duplicado.
  // Al menos uno de los dos montos debe venir > 0.
  async function submitPromoEntries({ user_id, bvGeneral, bvPersonal, order_number, date }) {
    if (!(bvGeneral > 0) && !(bvPersonal > 0)) {
      alert('Ingresa un valor en BV o en BV Personal.');
      return false;
    }
    let savedAny = false;
    if (bvGeneral > 0) {
      const saved = await submitPromoRecord({ user_id, bv_personal: bvGeneral, bv_type: 'general', order_number, date });
      if (saved) savedAny = true;
    }
    if (bvPersonal > 0) {
      const saved = await submitPromoRecord({ user_id, bv_personal: bvPersonal, bv_type: 'personal', order_number, date });
      if (saved) savedAny = true;
    }
    return savedAny;
  }

  async function openPromoHistoryModal(userId, userName) {
    openModal(`Historial · ${userName}`, '<div class="muted">Cargando…</div>');
    try {
      const r = await api(`/api/promotions/user/${userId}`);
      const canManage = canManagePromoRecords(r.user?.system_id);
      const canDelete = canDeletePromoRecords(r.user);
      const cycleFrom = r.cycle?.start_date || '';
      const cycleTo = r.cycle?.end_date || '';

      const hasActions = canManage || canDelete;

      const addFormHtml = canManage ? `
        <form id="promo-add-form" class="form-row form-row--penta" style="margin-bottom:16px;">
          <div class="field"><label>BV</label><input type="number" min="0" id="pa-bv" placeholder="0" /></div>
          <div class="field"><label>BV Personal</label><input type="number" min="0" id="pa-bv-personal" placeholder="0" /></div>
          <div class="field"><label># de Orden</label><input type="text" id="pa-order" required placeholder="Ej. 12345" /></div>
          <div class="field"><label>Fecha</label><input type="date" id="pa-date" min="${cycleFrom}" max="${cycleTo}" required /></div>
          <button class="primary sm" type="submit">Agregar</button>
        </form>
      ` : '';

      const summaryHtml = r.cycle ? `
        <div style="margin-bottom:12px;">
          <div class="muted" style="font-size:12px;">${escHtml(r.cycle.name || 'Promoción')} · ${cycleFrom} → ${cycleTo}</div>
          <div style="margin-top:4px;">Total BV: <strong style="color:var(--gold-400);">${escHtml(r.total)}</strong> · ${escHtml(r.records.length)} orden(es)</div>
        </div>` : '';

      const rowsHtml = (r.records || []).map((rec) => `
        <tr>
          <td>${escHtml(rec.date)}</td>
          <td>${escHtml(rec.order_number)}</td>
          <td><strong style="color:var(--gold-400);">${escHtml(rec.bv_personal)}</strong></td>
          <td>${rec.bv_type === 'personal' ? '<span class="tag personal">BV Personal</span>' : '<span class="tag gray">General</span>'}</td>
          <td class="muted" style="font-size:11px;">${fmtLocal(rec.created_at)}</td>
          ${hasActions ? `<td style="white-space:nowrap;">
            ${canManage ? `<button class="ghost-btn sm" data-action="edit-promo" data-id="${escHtml(rec.id)}">Editar</button>` : ''}
            ${canDelete ? `<button class="ghost-btn sm" style="${canManage ? 'margin-left:6px;' : ''}color:var(--red-1);border-color:rgba(220,90,100,0.3);" data-action="delete-promo" data-id="${escHtml(rec.id)}">Eliminar</button>` : ''}
          </td>` : ''}
        </tr>
      `).join('');

      const tableHtml = (r.records && r.records.length)
        ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>Fecha</th><th># Orden</th><th>BV</th><th>Tipo</th><th>Registrado</th>${hasActions ? '<th></th>' : ''}</tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table></div>`
        : '<div class="muted">Sin registros en esta promoción.</div>';

      $('modal-body').innerHTML = `<div class="modal-body" style="max-height:70vh;overflow:auto;">
        ${addFormHtml}${summaryHtml}${tableHtml}
      </div>`;

      if (canManage) {
        const addForm = $('promo-add-form');
        if (addForm) {
          const dateInput = $('pa-date');
          if (dateInput && r.cycle) {
            const todayCO = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
            dateInput.value = todayCO < cycleFrom ? cycleFrom : (todayCO > cycleTo ? cycleTo : todayCO);
          }
          addForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
              const saved = await submitPromoEntries({
                user_id: userId,
                bvGeneral: parseInt($('pa-bv').value, 10) || 0,
                bvPersonal: parseInt($('pa-bv-personal').value, 10) || 0,
                order_number: $('pa-order').value.trim(),
                date: $('pa-date').value,
              });
              if (!saved) return;
              openPromoHistoryModal(userId, userName);
              loadPromotions();
              invalidateSorteo();
            } catch (err) { alert(err.message); }
          });
        }
        $('modal-body').querySelectorAll('[data-action=edit-promo]').forEach((b) => {
          b.addEventListener('click', () => {
            const rec = r.records.find((x) => String(x.id) === b.dataset.id);
            openPromoRecordEditor(rec, userId, userName);
          });
        });
      }

      if (canDelete) {
        $('modal-body').querySelectorAll('[data-action=delete-promo]').forEach((b) => {
          b.addEventListener('click', async () => {
            if (!confirm('¿Eliminar este registro de BV?')) return;
            try {
              await api(`/api/promotions/${b.dataset.id}`, { method: 'DELETE' });
              openPromoHistoryModal(userId, userName);
              loadPromotions();
              invalidateSorteo();
            } catch (err) { alert(err.message); }
          });
        });
      }
    } catch (err) {
      $('modal-body').innerHTML = `<div class="modal-body"><div class="error">${escHtml(err.message)}</div></div>`;
    }
  }

  function openPromoRecordEditor(rec, userId, userName) {
    const type = rec.bv_type === 'personal' ? 'personal' : 'general';
    openModal('Editar registro de BV', `
      <div class="field"><label>BV</label><input type="number" min="0" id="pe-bv" value="${escHtml(rec.bv_personal)}" required /></div>
      <div class="field"><label>Tipo</label>
        <select id="pe-type">
          <option value="general" ${type === 'general' ? 'selected' : ''}>General</option>
          <option value="personal" ${type === 'personal' ? 'selected' : ''}>BV Personal</option>
        </select>
      </div>
      <div class="field"><label># de Orden</label><input type="text" id="pe-order" value="${String(rec.order_number).replace(/"/g, '&quot;')}" required /></div>
      <div class="field"><label>Fecha</label><input type="date" id="pe-date" value="${escHtml(rec.date)}" required /></div>
      <div style="display:flex;gap:10px;margin-top:14px;">
        <button class="ghost-btn" id="promo-edit-cancel" style="flex:1;">Cancelar</button>
        <button class="primary" id="promo-edit-save" style="flex:1;">Guardar cambios</button>
      </div>
    `);
    $('promo-edit-cancel').addEventListener('click', () => openPromoHistoryModal(userId, userName));
    $('promo-edit-save').addEventListener('click', async () => {
      try {
        await api(`/api/promotions/${rec.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            bv_personal: parseInt($('pe-bv').value, 10),
            bv_type: $('pe-type').value,
            order_number: $('pe-order').value.trim(),
            date: $('pe-date').value,
          }),
        });
        openPromoHistoryModal(userId, userName);
        loadPromotions();
        invalidateSorteo();
      } catch (err) { alert(err.message); }
    });
  }

  if ($('promo-form')) {
    $('promo-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const saved = await submitPromoEntries({
          bvGeneral: parseInt($('promo-bv').value, 10) || 0,
          bvPersonal: parseInt($('promo-bv-personal').value, 10) || 0,
          order_number: $('promo-order').value.trim(),
          date: $('promo-date').value,
        });
        if (!saved) return;
        $('promo-bv').value = '';
        $('promo-bv-personal').value = '';
        $('promo-order').value = '';
        loadPromotions();
        invalidateSorteo();
      } catch (err) { alert(err.message); }
    });
  }

  // ============ PROMOCIONES — pestaña "100 BV Sorteo" ============
  // Mismo pool de registros que el Top 80 (misma tabla, mismo cycle_id) —
  // acá solo se reagrupan por mes calendario. Un mes califica al sorteo si
  // el usuario acumuló >= 100 BV en ese mes. Participan TODOS los usuarios,
  // no solo el Top 80.
  const MONTH_LABELS = { '01':'Ene','02':'Feb','03':'Mar','04':'Abr','05':'May','06':'Jun','07':'Jul','08':'Ago','09':'Sep','10':'Oct','11':'Nov','12':'Dic' };
  let sorteoData = null;

  // Un registro de BV nuevo/editado/borrado puede cambiar la calificación
  // mensual de un usuario. Si la pestaña sorteo está visible, refresca de
  // una vez; si no, solo invalida el cache para que recargue al abrirla.
  function invalidateSorteo() {
    sorteoData = null;
    const panel = document.querySelector('.promo-tab-panel[data-promo-panel="sorteo"]');
    if (panel && !panel.hidden) loadPromoSorteo();
  }

  function monthShortLabel(ym) {
    const [, m] = ym.split('-');
    return MONTH_LABELS[m] || ym;
  }

  function renderPromoSorteo(filterText) {
    if (!sorteoData) return;
    const { months, users } = sorteoData;
    const head = $('promo-sorteo-head');
    if (head) {
      head.innerHTML = `<th>Nombre</th>${months.map((ym) => `<th class="sorteo-month-th">${monthShortLabel(ym)}</th>`).join('')}<th>Calificados</th>`;
    }
    const q = (filterText || '').trim().toLowerCase();
    const rows = q ? users.filter((u) => u.full_name.toLowerCase().includes(q)) : users;
    const canViewHistory = ['module_leader', 'system_leader', 'lider_supremo'].includes(me.role);

    $('promo-sorteo-body').innerHTML = rows.length
      ? rows.map((u) => {
          const isMe = u.user_id === me.id;
          const nameCell = canViewHistory
            ? `<span class="promo-bv-link" data-user-id="${u.user_id}" data-name="${escHtml(u.full_name)}" title="Ver historial de registros" style="cursor:pointer;text-decoration:underline dotted;">${u.full_name}</span>`
            : escHtml(u.full_name);
          const checks = u.months.map((m) =>
            `<td style="text-align:center;"><span class="sorteo-check${m.qualified ? ' qualified' : ''}" title="${monthShortLabel(m.ym)}: ${escHtml(m.bv)} BV">${m.qualified ? '✓' : ''}</span></td>`
          ).join('');
          return `<tr${isMe ? ' style="background:rgba(201,162,74,0.08);"' : ''}>
            <td>${nameCell}${isMe ? ' <span class="muted" style="font-size:11px;">(yo)</span>' : ''}</td>
            ${checks}
            <td class="sorteo-count"><strong>${escHtml(u.qualified_count)}</strong>/${escHtml(months.length)}</td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="${months.length + 2}" class="muted">Sin usuarios que coincidan.</td></tr>`;

    $('promo-sorteo-body').querySelectorAll('.promo-bv-link').forEach((el) => {
      el.addEventListener('click', () => openPromoHistoryModal(el.dataset.userId, el.dataset.name));
    });
  }

  async function loadPromoSorteo() {
    try {
      sorteoData = await api('/api/promotions/sorteo');
      const hint = $('promo-sorteo-hint');
      if (hint && sorteoData.qualify_bv != null) {
        hint.textContent = `Alcanza ${sorteoData.qualify_bv} BV en un mes calendario para calificar ese mes.`;
      }
      renderPromoSorteo($('promo-sorteo-search') ? $('promo-sorteo-search').value : '');
    } catch (err) { handleErr(err); }
  }

  if ($('promo-sorteo-search')) {
    $('promo-sorteo-search').addEventListener('input', (e) => renderPromoSorteo(e.target.value));
  }

  document.querySelectorAll('.tab-btn[data-promo-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.promoTab;
      document.querySelectorAll('.tab-btn[data-promo-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.promo-tab-panel').forEach((p) => { p.hidden = p.dataset.promoPanel !== tab; });
      if (tab === 'sorteo' && !sorteoData) loadPromoSorteo();
    });
  });

  // ============ TOP 10 LATAM ============
  // "Mi racha" (racha, liga, logros, Top LATAM) vive en racha.js; aquí solo se refresca la insignia de la barra superior.
  function refreshStreakBadge() { if (window.MXRacha) window.MXRacha.refreshBadge(); if (window.MXGen) window.MXGen.refreshBell(); }

  function loadProfile() {
    const rows = [
      ['ID BHIP', me.distributor_code],
      ['Nombre', me.full_name],
      ['Correo', me.email || '—'],
      ['Celular', me.phone || '—'],
      ['Rol', me.role_label],
      ['Rango BHIP', me.bhip_rank || '—'],
      ['Sistema', me.system_name || '—'],
      ['Módulo', me.module_number ? `Módulo ${escHtml(me.module_number)}` : '—'],
      ['Mesa', me.team_leader_name || '—'],
    ];
    $('profile-info').innerHTML = rows.map(([k, v]) => `
      <div class="profile-row">
        <span class="profile-label">${k}</span>
        <span class="profile-value">${escHtml(v)}</span>
      </div>
    `).join('');
    // Foto de perfil (la misma del muro, con la insignia del rango).
    if (window.MXMuro) window.MXMuro.renderProfilePhoto($('profile-photo'));

    // Mi link de registro — el dropdown de B.O.M es opcional y aditivo: sin
    // seleccionar nada, el link queda exactamente igual que siempre (?ref=...).
    const refInput = $('ref-link');
    let refBaseLink = '';
    if (refInput && me.distributor_code) {
      const landingBase = 'https://socialhub-medellin.vercel.app/landing/';
      refBaseLink = `${landingBase}?ref=${encodeURIComponent(me.distributor_code)}`;
      refInput.value = refBaseLink;
    }
    loadRefBomOptions(refBaseLink);

    // Calendario de actividad — mes actual por defecto
    const monthInput = $('cal-month');
    if (monthInput && !monthInput.value) {
      const now = new Date();
      monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    loadActivityCalendar();
  }

  // "19:00" -> "7:00 PM". Sin hora configurada, no se inventa ninguna.
  function format12h(hhmm) {
    if (!hhmm) return null;
    const [h, m] = hhmm.split(':').map(Number);
    const period = h >= 12 ? 'PM' : 'AM';
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${period}`;
  }

  const MONTHS_SHORT_ES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];

  // Dropdown de B.O.M en "Mi link de registro" — puramente opcional y aditivo.
  // Si no hay B.O.M próximos o falla la carga, el select queda oculto y el
  // link se comporta exactamente igual que siempre.
  async function loadRefBomOptions(refBaseLink) {
    const wrap = $('ref-bom-wrap');
    const sel = $('ref-bom-select');
    if (!wrap || !sel || !refBaseLink) return;
    try {
      const { dates } = await api('/api/events/next-bom-dates?count=3');
      if (!dates || !dates.length) { wrap.hidden = true; return; }
      sel.innerHTML = '<option value="">Sin fecha específica</option>' + dates.map((d) => {
        const dd = new Date(d.date + 'T00:00:00Z');
        const label = `${escHtml(d.day_label)} ${dd.getUTCDate()} ${MONTHS_SHORT_ES[dd.getUTCMonth()]}`;
        const timeLabel = format12h(d.event_time);
        return `<option value="${escHtml(d.date)}">${label}${timeLabel ? ' · ' + timeLabel : ''}</option>`;
      }).join('');
      wrap.hidden = false;
      sel.onchange = () => {
        $('ref-link').value = sel.value ? `${refBaseLink}&bom=${encodeURIComponent(sel.value)}` : refBaseLink;
      };
    } catch (err) {
      wrap.hidden = true; // silencioso — el link normal sigue funcionando igual
    }
  }

  async function loadActivityCalendar() {
    const month = $('cal-month').value;
    if (!month) return;
    try {
      const d = await api(`/api/activity/calendar?month=${encodeURIComponent(month)}`);
      $('cal-summary').innerHTML = `
        <span><strong>${escHtml(d.totals.active_days)}</strong>/${escHtml(d.days.length)} días activos</span>
        <span style="margin-left:18px;color:var(--muted);">Consistencia: <strong style="color:var(--gold-400);">${escHtml(d.consistency_pct)}%</strong></span>
        <span style="margin-left:18px;color:var(--muted);">Prom. msgs/día: <strong>${escHtml(d.averages.messages)}</strong></span>
        <span style="margin-left:14px;color:var(--muted);">Prom. books/día: <strong>${escHtml(d.averages.books)}</strong></span>
      `;
      $('cal-grid').innerHTML = d.days.map(renderCalDay).join('');
    } catch (err) { handleErr(err); }
  }

  function renderCalDay(d) {
    const total = d.messages + d.books * 10 + d.tiktok_minutes / 5 + d.tiktok_leads * 8;
    let cls = 'cal-zero';
    if (total > 0 && total < 30) cls = 'cal-low';
    else if (total >= 30 && total < 100) cls = 'cal-mid';
    else if (total >= 100) cls = 'cal-high';
    const tooltip = `${escHtml(d.date)} · ${escHtml(d.messages)} msgs · ${escHtml(d.books)} books · ${escHtml(d.tiktok_minutes)}min TT · ${escHtml(d.tiktok_leads)} leads`;
    return `<div class="cal-day-cell ${cls}" title="${tooltip}"><span class="cal-day-num">${escHtml(d.day)}</span></div>`;
  }

  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'cal-month') loadActivityCalendar();
  });

  if ($('copy-ref-link')) {
    $('copy-ref-link').addEventListener('click', async () => {
      const fb = $('ref-link-feedback');
      const link = $('ref-link').value;
      try {
        await navigator.clipboard.writeText(link);
        fb.textContent = '✓ Link copiado al portapapeles';
        fb.hidden = false;
      } catch (e) {
        // Fallback para navegadores viejos / contextos no seguros
        $('ref-link').select();
        document.execCommand('copy');
        fb.textContent = '✓ Link copiado';
        fb.hidden = false;
      }
      setTimeout(() => { fb.hidden = true; }, 2500);
    });
  }

  if ($('pwd-form')) {
    $('pwd-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fb = $('pwd-feedback');
      fb.hidden = true; fb.style.borderColor = ''; fb.style.color = '';
      const n1 = $('pwd-new').value, n2 = $('pwd-new2').value;
      if (n1 !== n2) {
        fb.textContent = 'Las contraseñas nuevas no coinciden.';
        fb.hidden = false; fb.style.color = 'var(--red-2)';
        return;
      }
      try {
        const cpw = await api('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({
            current_password: $('pwd-current').value,
            new_password: n1,
          }),
        });
        if (cpw.token) { token = cpw.token; localStorage.setItem(STORAGE_TOKEN, token); } // el servidor cierra las otras sesiones
        fb.textContent = '✓ Contraseña actualizada.';
        fb.hidden = false;
        $('pwd-form').reset();
      } catch (e) {
        fb.textContent = e.message; fb.hidden = false;
        fb.style.color = 'var(--red-2)';
      }
    });
  }

  // ============ COLOR HELPERS ============
  const COLOR_LABELS = {
    none: 'Sin color', light_green: 'Verde claro', strong_green: 'Verde fuerte',
    yellow: 'Amarillo', orange: 'Naranja', red: 'Rojo', black: 'Negro',
  };
  function colorChip(color, locked) {
    const c = color || 'none';
    return `<span class="color-chip ${c} ${locked ? 'locked' : ''}" title="${locked ? 'Manual (Líder de Módulo)' : 'Automático'}">${COLOR_LABELS[c]}</span>`;
  }
  function canEditColor() {
    return me && (me.role === 'system_leader' || me.role === 'module_leader');
  }
  function canEditStage() {
    return me && (me.role === 'lider_supremo' || me.role === 'system_leader' || me.role === 'module_leader');
  }
  // SQLite guarda datetime('now') en UTC sin marcador de zona ('YYYY-MM-DD HH:MM:SS').
  // Lo parseamos como UTC y mostramos en hora local del navegador.
  function fmtLocal(s) {
    if (!s) return '—';
    const iso = String(s).includes('T') ? String(s) : String(s).replace(' ', 'T');
    const withZ = iso.endsWith('Z') ? iso : iso + 'Z';
    const d = new Date(withZ);
    if (isNaN(d.getTime())) return String(s).slice(0, 16);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function bitCell(g) {
    if (!g.bit_date) return '<span class="muted" style="font-size:11px;">—</span>';
    const days = g.days_since_bit;
    if (g.current_stage === 'FIRMADO') return `<span class="muted" style="font-size:11px;">${escHtml(g.bit_date)}</span>`;
    if (days == null) return `<span class="muted" style="font-size:11px;">${escHtml(g.bit_date)}</span>`;
    const cls = days >= 14 ? 'red' : (days >= 11 ? 'gold' : 'gray');
    return `<span class="tag ${cls}" title="${escHtml(g.bit_date)}">${days}d</span>`;
  }

  // Mantengo hook global por si algún select dispara recarga (ej. filtro módulo)
  { const fm = document.getElementById('filter-module'); if (fm) fm.addEventListener('change', () => { if (window._shApplyFilters) window._shApplyFilters(); }); }
  window._shApplyFilters = function () {
    const active = $$('.view.active')[0];
    if (active) loadView(active.dataset.view);
  };

  function getFilters() {
    return {
      module_id: $('filter-module').value || undefined,
    };
  }
  function qs(params) {
    const e = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
    return e.length ? '?' + e.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '';
  }

  // ============ OVERVIEW ============
  async function loadOverview() {
    const f = getFilters();
    try {
      const [kpis, monthly, byMod] = await Promise.all([
        api('/api/stats/kpis' + qs(f)),
        api('/api/stats/monthly' + qs({ module_id: f.module_id })),
        me.role === 'system_leader' ? api('/api/stats/by-module' + qs({ month: f.month })) : Promise.resolve({ modules: [] }),
      ]);
      $('kpi-active').textContent = kpis.kpis.active_partners;
      $('kpi-msgs').textContent = kpis.kpis.messages_per_active ?? kpis.kpis.messages_per_signed ?? '—';
      $('kpi-conv').textContent = (kpis.kpis.bit_to_signed_pct ?? 0) + '%';
      drawMonthly(monthly.monthly);
      loadAlerts();
      if (me.role === 'system_leader') {
        $('modules-panel').hidden = false;
        drawByModule(byMod.modules);
      } else {
        $('modules-panel').hidden = true;
      }
    } catch (err) { handleErr(err); }
  }

  function drawMonthly(rows) {
    const ctx = $('chart-monthly').getContext('2d');
    if (charts.monthly) charts.monthly.destroy();
    charts.monthly = new Chart(ctx, {
      type: 'line',
      data: {
        labels: rows.map((r) => (r.day || r.month || '').slice(8) || (r.day || r.month)),
        datasets: [
          { label: 'Invitados', data: rows.map((r) => r.guests), borderColor: '#46B0A8', backgroundColor: 'rgba(70, 176, 168, 0.08)', tension: 0.2, fill: true, borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 4 },
          { label: 'Firmados', data: rows.map((r) => r.signed), borderColor: '#D9B871', backgroundColor: 'rgba(217, 184, 113, 0.08)', tension: 0.2, fill: true, borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 4 },
        ],
      },
      options: chartOpts(),
    });
  }
  function drawByModule(rows) {
    const ctx = $('chart-modules').getContext('2d');
    if (charts.byModule) charts.byModule.destroy();
    charts.byModule = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: rows.map((r) => `M${escHtml(r.number)}`),
        datasets: [
          { label: 'Invitados', data: rows.map((r) => r.total_guests), backgroundColor: 'rgba(70, 176, 168, 0.7)', borderRadius: 2 },
          { label: 'Firmados', data: rows.map((r) => r.total_signed), backgroundColor: 'rgba(217, 184, 113, 0.85)', borderRadius: 2 },
        ],
      },
      options: chartOpts(),
    });
  }
  function chartOpts() {
    // Colores según el tema (modo día oscuro / modo noche claro).
    const light = document.documentElement.dataset.theme === 'light';
    const legend = light ? '#2A2F3A' : '#E8DFC9'; const tick = light ? '#5B6474' : '#8FA3B8';
    const grid = light ? 'rgba(20,28,44,0.07)' : 'rgba(245,239,226,0.04)'; const axis = light ? 'rgba(20,28,44,0.2)' : 'rgba(245,239,226,0.14)';
    return {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { color: legend, font: { family: 'Geist', size: 12 }, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'rectRot' } } },
      scales: {
        x: { ticks: { color: tick, font: { family: 'Geist Mono', size: 11 } }, grid: { color: grid }, border: { color: axis } },
        y: { ticks: { color: tick, font: { family: 'Geist Mono', size: 11 } }, grid: { color: grid }, border: { display: false }, beginAtZero: true },
      },
    };
  }

  // Botón de tema junto a la campana: luna = modo noche (claro, letras negras y oro); sol = volver a modo día.
  function applyTheme(light) {
    const root = document.documentElement;
    if (light) root.dataset.theme = 'light'; else delete root.dataset.theme;
    try { localStorage.setItem('mx_theme', light ? 'light' : 'dark'); } catch (e) { /* sin almacenamiento */ }
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', light ? '#F7F3EA' : '#0B1B2B');
    const btn = $('theme-toggle');
    if (btn) { btn.setAttribute('aria-pressed', String(light)); btn.setAttribute('aria-label', light ? 'Volver a modo día' : 'Activar modo noche'); btn.title = light ? 'Modo día' : 'Modo noche'; }
    Object.values(charts).forEach((c) => { if (c && c.options) { c.options = chartOpts(); c.update('none'); } });
  }
  applyTheme(document.documentElement.dataset.theme === 'light');
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#theme-toggle')) applyTheme(document.documentElement.dataset.theme !== 'light'); });

  // ============ COMPARACIÓN ============
  // Cada periodo contra el mismo tramo del anterior; "Yo" o "Mi equipo" según quién la mira.
  let cmpScope = null;
  async function loadComparison() {
    const f = getFilters();
    const data = await api('/api/stats/comparison' + qs({ module_id: f.module_id, scope: cmpScope || undefined }));
    cmpScope = data.scope;
    const pick = $('cmp-scope');
    pick.hidden = !data.has_team;
    pick.innerHTML = data.has_team
      ? [['me', 'Yo'], ['team', 'Mi equipo']].map(([k, l]) => `<button type="button" class="seg-btn${data.scope === k ? ' on' : ''}" data-cmp-scope="${k}" aria-pressed="${data.scope === k}">${l}</button>`).join('')
      : '';
    const who = data.scope === 'me' ? 'tuyo' : 'de tu equipo';
    $('cmp-weekly').innerHTML = renderComparison(data.weekly, 'la semana pasada', 'de la semana pasada', who);
    $('cmp-monthly').innerHTML = renderComparison(data.monthly, 'el mes pasado', 'del mes pasado', who);
    $('cmp-weekly-sub').textContent = `Día ${data.weekly.day} de ${data.weekly.of}`;
    $('cmp-monthly-sub').textContent = `Día ${data.monthly.day} de ${data.monthly.of}`;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmp-scope]');
    if (b) { cmpScope = b.dataset.cmpScope; loadComparison().catch(handleErr); }
  });
  function renderComparison(group, prevLabel, prevOf, who) {
    const metrics = [
      ['messages', 'Mensajes enviados'],
      ['books', 'Books'],
      ['bom', 'Asistencia B.O.M'],
      ['bit', 'Asistencia B.I.T'],
      ['signed', 'Firmados'],
    ];
    const all = metrics.reduce((t, [k]) => t + group.current[k] + group.previous[k] + group.previous_full[k], 0);
    if (!all) return `<p class="muted">Todavía no hay actividad ${who} para comparar. Registra tu día en Mensajes y aquí verás tu avance.</p>`;
    return metrics.map(([key, label]) => {
      const cur = group.current[key], prev = group.previous[key], full = group.previous_full[key];
      let delta;
      if (prev === 0) delta = cur > 0 ? 'Nuevo' : '—';
      else { const pct = Math.round(((cur - prev) / prev) * 100); delta = `${pct > 0 ? '+' : ''}${pct}%`; }
      const dir = cur > prev ? 'up' : (cur < prev ? 'down' : 'flat');
      const arrow = delta === '—' ? '' : (dir === 'up' ? '↑ ' : (dir === 'down' ? '↓ ' : '→ '));
      const max = Math.max(cur, prev, 1);
      return `
        <div class="cmp-stat">
          <div class="cmp-top">
            <div class="cmp-label">${label}</div>
            <div class="cmp-vals"><span class="cmp-current">${cur}</span><span class="cmp-delta ${dir}">${arrow}${delta}</span></div>
          </div>
          <div class="cmp-bars" aria-hidden="true">
            <i class="cmp-bar cur" style="width:${Math.round((cur / max) * 100)}%"></i>
            <i class="cmp-bar prev" style="width:${Math.round((prev / max) * 100)}%"></i>
          </div>
          <div class="cmp-note">Mismo tramo ${prevOf}: <strong>${prev}</strong> · ${prevLabel.charAt(0).toUpperCase() + prevLabel.slice(1)} cerró en <strong>${full}</strong></div>
        </div>`;
    }).join('');
  }

  // ============ FUNNEL ============
  async function loadFunnel() {
    const mode = $('funnel-mode') ? $('funnel-mode').value : 'month';
    const fFrom = $('funnel-from'), fTo = $('funnel-to');
    const rangeWrap = $('funnel-date-range');
    const bitSel = $('funnel-bit-date');
    const bomSel = $('funnel-bom-date');
    const fmt = (d) => d.toISOString().slice(0, 10);

    // Toggle controles: en Ciclo B.I.T / Ciclo B.O.M se usa el selector por fecha, no un rango.
    if (rangeWrap) rangeWrap.style.display = (mode === 'bit_cycle' || mode === 'bom_cycle') ? 'none' : '';
    if (bitSel)    bitSel.style.display    = mode === 'bit_cycle' ? '' : 'none';
    if (bomSel)    bomSel.style.display    = mode === 'bom_cycle' ? '' : 'none';

    if (mode === 'bit_cycle') {
      return loadBitCycleMode();
    }
    if (mode === 'bom_cycle') {
      return loadBomCycleMode();
    }

    // Auto-rellenar fechas según modo (a menos que sea 'custom').
    if (mode !== 'custom') {
      const now = localNow();
      if (mode === 'week') {
        const dow = now.getUTCDay(); // 0=Dom
        const monday = new Date(now); monday.setUTCDate(now.getUTCDate() - ((dow + 6) % 7));
        const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6);
        fFrom.value = fmt(monday); fTo.value = fmt(sunday);
      } else {
        // month: usamos el mes actual como base
        const y = now.getUTCFullYear(), m = now.getUTCMonth();
        fFrom.value = fmt(new Date(Date.UTC(y, m, 1)));
        fTo.value   = fmt(new Date(Date.UTC(y, m + 1, 0)));
      }
    } else if (!fFrom.value || !fTo.value) {
      const now = localNow();
      const y = now.getUTCFullYear(), m = now.getUTCMonth();
      fFrom.value = fmt(new Date(Date.UTC(y, m, 1)));
      fTo.value   = fmt(new Date(Date.UTC(y, m + 1, 0)));
    }

    const rangeParams = { from: fFrom.value, to: fTo.value };
    window._shFunnelRange = rangeParams;

    const data = await api('/api/stats/funnel' + qs({ ...getFilters(), ...rangeParams }));
    const max = Math.max(...data.funnel.map((s) => s.count), 1);

    // Inputs: mensajes y TikTok leads → books (rama de entrada al embudo).
    const inp = data.inputs || {};
    const inputsHtml = inp.messages || inp.tiktok_leads ? `
      <div class="funnel-inputs">
        <div class="overline">Entradas al embudo</div>
        <div class="funnel-inputs-grid">
          <div class="funnel-input-card">
            <div class="funnel-input-label">Mensajes (Tipo A)</div>
            <div class="funnel-input-count">${inp.messages?.count ?? 0}</div>
            <div class="funnel-input-conv">→ <strong>${inp.messages?.books ?? 0} books</strong></div>
            <div class="funnel-convo ${(inp.messages?.to_books_pct || 0) >= 5 ? 'good' : (inp.messages?.to_books_pct || 0) >= 1 ? 'mid' : 'low'}">${inp.messages?.to_books_pct ?? 0}%</div>
          </div>
          <div class="funnel-input-card tiktok">
            <div class="funnel-input-label">TikTok leads (Tipo B)</div>
            <div class="funnel-input-count">${inp.tiktok_leads?.count ?? 0}</div>
            <div class="funnel-input-conv">→ <strong>${inp.tiktok_leads?.books ?? 0} books</strong></div>
            <div class="funnel-convo ${(inp.tiktok_leads?.to_books_pct || 0) >= 25 ? 'good' : (inp.tiktok_leads?.to_books_pct || 0) >= 10 ? 'mid' : 'low'}">${inp.tiktok_leads?.to_books_pct ?? 0}%</div>
          </div>
        </div>
      </div>
    ` : '';

    const funnelHtml = data.funnel.map((s) => {
      const convo = s.conversion_from_previous_pct;
      const convoHtml = convo == null ? ''
        : `<div class="funnel-convo ${convo >= 50 ? 'good' : convo >= 25 ? 'mid' : 'low'}" title="Conversión desde la etapa anterior">${convo}%</div>`;
      const widthPct = (s.count / max) * 100;
      // BOLETOS: barra segmentada en 3 sub-stages (excluye NoInteresado del visual).
      let barHtml;
      if (s.stage === 'BOLETOS' && s.breakdown) {
        const total = (s.breakdown.BOLETO_PAGO || 0) + (s.breakdown.BOLETO_ABONADO || 0) + (s.breakdown.BOLETO_NO_PAGO || 0);
        const segPago    = total ? (s.breakdown.BOLETO_PAGO / total) * 100 : 0;
        const segAbon    = total ? (s.breakdown.BOLETO_ABONADO / total) * 100 : 0;
        const segNoPago  = total ? (s.breakdown.BOLETO_NO_PAGO / total) * 100 : 0;
        const ni = s.breakdown.BOLETO_NO_INTERESADO || 0;
        barHtml = `<div class="funnel-bar" style="display:flex;overflow:hidden;width:${widthPct}%;">
          <div title="Pago: ${s.breakdown.BOLETO_PAGO || 0}" style="background:#4FE3A0;width:${segPago}%;"></div>
          <div title="Abonado: ${s.breakdown.BOLETO_ABONADO || 0}" style="background:var(--gold-500);width:${segAbon}%;"></div>
          <div title="No Pago: ${s.breakdown.BOLETO_NO_PAGO || 0}" style="background:var(--red-1);width:${segNoPago}%;"></div>
        </div>`;
        const niTag = ni ? `<span class="muted" style="margin-left:8px;font-size:11px;">+${ni} No Interesado</span>` : '';
        return `
          <div class="funnel-row" data-stage="BOLETOS" style="cursor:pointer;">
            <div class="funnel-label">${escHtml(s.label)}${niTag}</div>
            ${barHtml}
            <div class="funnel-count">${escHtml(s.count)}</div>
            ${convoHtml}
          </div>
        `;
      }
      return `
        <div class="funnel-row" data-stage="${escHtml(s.stage)}" style="cursor:pointer;">
          <div class="funnel-label">${escHtml(s.label)}</div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${widthPct}%"></div></div>
          <div class="funnel-count">${escHtml(s.count)}</div>
          ${convoHtml}
        </div>
      `;
    }).join('');

    // WG sessions: 9 barras (WG1..WG9). WG1 incluye PT del día (via wg_session=1).
    const wgs = data.wg_sessions || {};
    const wgMax = Math.max(...Object.values(wgs), 1);
    const wgHtml = `
      <div class="overline" style="margin-top:18px;">Working Group · sesiones consecutivas</div>
      ${[1,2,3,4,5,6,7,8,9].map((n) => {
        const c = wgs[`WG${n}`] || 0;
        const w = (c / wgMax) * 100;
        return `<div class="funnel-row" data-stage="WG${n}" style="cursor:pointer;">
          <div class="funnel-label">WG${n}${n === 1 ? ' <span class="muted" style="font-size:10px;">+ PT</span>' : ''}</div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${w}%;background:linear-gradient(90deg,#7AC1FF,#4FE3A0);"></div></div>
          <div class="funnel-count">${c}</div>
        </div>`;
      }).join('')}`;

    $('funnel-list').innerHTML = inputsHtml + funnelHtml + wgHtml;

    // Click en cualquier barra → modal con la lista de invitados de esa etapa en el rango.
    $('funnel-list').querySelectorAll('.funnel-row[data-stage]').forEach((row) => {
      row.addEventListener('click', () => openFunnelStageModal(row.dataset.stage));
    });
  }

  const STAGE_LABEL_FRONT = {
    REGISTRO:'Book', BOM:'Show B.O.M', BOLETOS:'Boletos', BIT:'B.I.T',
    POWER_TALK:'Power Talk', PLAN_TRABAJO:'Plan de Trabajo', FIRMADO:'Profesional Firmado',
    BOLETO_PAGO:'Pago', BOLETO_ABONADO:'Abonado', BOLETO_NO_PAGO:'No Pago', BOLETO_NO_INTERESADO:'No Interesado',
    WG1:'Working Group · Sesión 1', WG2:'Working Group · Sesión 2', WG3:'Working Group · Sesión 3',
    WG4:'Working Group · Sesión 4', WG5:'Working Group · Sesión 5', WG6:'Working Group · Sesión 6',
    WG7:'Working Group · Sesión 7', WG8:'Working Group · Sesión 8', WG9:'Working Group · Sesión 9',
  };

  async function openFunnelStageModal(stage) {
    const range = window._shFunnelRange || {};
    if (!range.from || !range.to) return alert('Rango de fechas no definido.');
    openModal(`${STAGE_LABEL_FRONT[stage] || stage} · ${escHtml(range.from)} → ${escHtml(range.to)}`, '<div class="muted">Cargando...</div>');
    try {
      // Pasamos los mismos filtros activos del embudo para que la lista sea consistente.
      const filters = getFilters();
      const qsParams = qs({ stage, from: range.from, to: range.to, ...filters });
      const r = await api(`/api/stats/funnel/guests${qsParams}`);
      window._shFunnelModal = { stage, guests: r.guests || [], range };
      renderFunnelStageModal();
    } catch (e) {
      $('modal-body').innerHTML = `<div class="modal-body"><div class="error">${escHtml(e.message)}</div></div>`;
    }
  }

  // Renderiza el modal aplicando el filtro de sub-estado actual.
  // Estado en window._shFunnelModal: { stage, guests, range, subFilter }.
  function renderFunnelStageModal() {
    const st = window._shFunnelModal;
    if (!st) return;
    const isBoletos = st.stage === 'BOLETOS';
    const sub = st.subFilter || 'ALL';
    const filtered = isBoletos && sub !== 'ALL'
      ? st.guests.filter((g) => g.scan_stage === sub)
      : st.guests;

    const chips = isBoletos ? (() => {
      const counts = { ALL: st.guests.length, BOLETO_PAGO: 0, BOLETO_ABONADO: 0, BOLETO_NO_PAGO: 0, BOLETO_NO_INTERESADO: 0 };
      st.guests.forEach((g) => { counts[g.scan_stage] = (counts[g.scan_stage] || 0) + 1; });
      const opts = [
        ['ALL', 'Todos', 'gray'],
        ['BOLETO_PAGO', 'Pago', 'green'],
        ['BOLETO_ABONADO', 'Abonado', 'gold'],
        ['BOLETO_NO_PAGO', 'No Pago', 'red'],
        ['BOLETO_NO_INTERESADO', 'No Interesado', 'gray'],
      ];
      return `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;">
        ${opts.map(([key, label]) =>
          `<button class="ghost-btn fm-chip" data-sub="${key}" style="${sub === key ? 'background:var(--gold-500);color:var(--navy-900);' : ''}font-size:11px;padding:4px 10px;">${label} <strong>${counts[key] || 0}</strong></button>`
        ).join('')}
      </div>`;
    })() : '';

    const rows = filtered.map((g) => {
      const subTag = isBoletos
        ? `<span class="tag ${g.scan_stage === 'BOLETO_PAGO' ? 'green' : g.scan_stage === 'BOLETO_ABONADO' ? 'gold' : g.scan_stage === 'BOLETO_NO_PAGO' ? 'red' : 'gray'}">${STAGE_LABEL_FRONT[g.scan_stage] || g.scan_stage}</span>` : '';
      const amt = (g.scan_stage === 'BOLETO_ABONADO' && g.amount != null) ? `<strong style="color:var(--gold-400);">$${escHtml(g.amount)}</strong>` : '';
      return `<tr>
        <td><strong>${escHtml(g.full_name)}</strong><div class="muted" style="font-size:11px;">${escHtml(g.email || '')}</div></td>
        <td class="muted" style="font-size:12px;">${escHtml(g.phone || '—')}</td>
        <td>${escHtml(g.distributor_name || '—')}</td>
        <td>${subTag}</td>
        <td>${amt}</td>
        <td class="muted" style="font-size:11px;">${fmtLocal(g.scanned_at)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" class="muted">Sin invitados.</td></tr>';

    $('modal-body').innerHTML = `<div class="modal-body" style="max-height:70vh;overflow:auto;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:10px;flex-wrap:wrap;">
        <div class="muted" style="font-size:12px;">${escHtml(filtered.length)} de ${escHtml(st.guests.length)} invitado(s)</div>
        <button class="ghost-btn" id="fm-export" style="font-size:11px;">Exportar CSV</button>
      </div>
      ${chips}
      <div class="table-wrap" style="overflow-x:auto;max-width:100%;"><table class="table">
        <thead><tr><th>Invitado</th><th>Teléfono</th><th>Distribuidor</th><th>Sub-etapa</th><th>Monto</th><th>Escaneado</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>`;

    $('modal-body').querySelectorAll('.fm-chip').forEach((b) => {
      b.addEventListener('click', () => {
        window._shFunnelModal.subFilter = b.dataset.sub;
        renderFunnelStageModal();
      });
    });
    const exportBtn = $('fm-export');
    if (exportBtn) exportBtn.addEventListener('click', () => exportFunnelModalCsv(filtered, st.stage));
  }

  // ============ CICLO B.I.T ============
  // Selector de B.I.T específico por fecha. Popula el dropdown y delega en loadBitCycle
  // con el mismo día como rango (from=to=fecha elegida) para acotar el cohort exactamente
  // a los invitados de ese B.I.T.
  function formatBitDateLabel(iso) {
    const [y, m, d] = String(iso).split('-').map((n) => parseInt(n, 10));
    const monthShort = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'][m - 1] || '';
    return `${String(d).padStart(2, '0')} ${monthShort} ${y}`;
  }

  async function loadBitCycleMode() {
    const bitSel = $('funnel-bit-date');
    if (!bitSel) return;
    // Recarga la lista de fechas B.I.T disponibles (respetando el filtro de módulo del topbar).
    let dates = [];
    try {
      const r = await api('/api/stats/funnel/bit-dates' + qs(getFilters()));
      dates = r.dates || [];
    } catch (e) {
      $('funnel-list').innerHTML = `<div class="error">${escHtml(e.message)}</div>`;
      return;
    }
    if (!dates.length) {
      bitSel.innerHTML = '<option value="">Sin B.I.T disponibles</option>';
      $('funnel-list').innerHTML = '<div class="muted">No hay B.I.T registrados en tu scope.</div>';
      return;
    }
    // Preservar la selección previa si sigue vigente, sino elegir el B.I.T más reciente.
    const prev = bitSel.value;
    bitSel.innerHTML = dates
      .map((d) => `<option value="${escHtml(d.date)}">B.I.T — ${formatBitDateLabel(d.date)} (${escHtml(d.count)})</option>`)
      .join('');
    if (prev && dates.some((d) => d.date === prev)) bitSel.value = prev;
    const chosen = bitSel.value;
    const range = { from: chosen, to: chosen };
    window._shFunnelRange = range;
    return loadBitCycle(range);
  }

  // Cohort: invitados que llegaron a BIT dentro del rango. Traza recorrido hasta Firmado o inactivo.
  async function loadBitCycle(range) {
    const STAGE_LBL = { REGISTRO:'Book', BOM:'Show B.O.M', BIT:'B.I.T', POWER_TALK:'Power Talk',
      PLAN_TRABAJO:'Plan de Trabajo', FIRMADO:'Firmado',
      BOLETO_PAGO:'Boleto Pago', BOLETO_ABONADO:'Boleto Abonado', BOLETO_NO_PAGO:'Boleto No Pago',
      BOLETO_NO_INTERESADO:'Boleto No Interesado' };
    $('funnel-list').innerHTML = '<div class="muted">Cargando ciclo B.I.T...</div>';
    try {
      const data = await api('/api/stats/funnel/bit-cycle' + qs({ ...getFilters(), ...range }));
      const pct = data.stage_pct || {};
      const sc = data.stage_counts || {};
      const stuck = data.stuck_counts || {};
      const total = data.total || 0;

      // Barras de cohort: cuántos de los asignados a este B.I.T continuaron.
      const rangeTxt = range.from === range.to
        ? `al B.I.T del ${formatBitDateLabel(range.from)}`
        : `cuyo B.I.T asignado cae entre ${escHtml(range.from)} y ${escHtml(range.to)}`;
      const cohortBars = `
        <div class="overline">Ciclo B.I.T · ${total} invitado(s)</div>
        <div class="hint" style="margin-bottom:10px;">Cohorte: invitados asignados ${rangeTxt}. Inactivo = 3 días hábiles sin escaneo y no firmado.</div>
        ${['BIT','POWER_TALK','PLAN_TRABAJO','FIRMADO'].map((s) => {
          const c = sc[s] || 0;
          const p = pct[s] || 0;
          const w = total ? (c / total) * 100 : 0;
          return `<div class="funnel-row">
            <div class="funnel-label">${STAGE_LBL[s]}</div>
            <div class="funnel-bar"><div class="funnel-fill" style="width:${w}%"></div></div>
            <div class="funnel-count">${c}</div>
            <div class="funnel-convo ${p >= 50 ? 'good' : p >= 25 ? 'mid' : 'low'}">${p}%</div>
          </div>`;
        }).join('')}
        <div class="funnel-row" style="border-top:1px solid var(--line);margin-top:8px;padding-top:8px;">
          <div class="funnel-label" style="color:var(--red-1);">Inactivos</div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${total ? (sc.INACTIVE/total)*100 : 0}%;background:var(--red-1);"></div></div>
          <div class="funnel-count">${sc.INACTIVE || 0}</div>
          <div class="funnel-convo low">${pct.INACTIVE || 0}%</div>
        </div>
      `;

      // Tabla de cohort
      const rows = (data.cohort || []).map((g) => {
        const lastScan = fmtLocal(g.last_scan_at);
        const statusTag = g.current_stage === 'FIRMADO'
          ? '<span class="tag green">✦ Firmado</span>'
          : g.inactive
            ? `<span class="tag red">Inactivo · ${STAGE_LBL[g.stuck_at] || g.stuck_at || '—'}</span>`
            : `<span class="tag gold">En curso · ${STAGE_LBL[g.current_stage] || g.current_stage}</span>`;
        return `<tr>
          <td><strong>${escHtml(g.full_name)}</strong><div class="muted" style="font-size:11px;">${escHtml(g.email || '')}</div></td>
          <td>${escHtml(g.distributor_name || '—')}</td>
          <td>${g.module_number ? `M${escHtml(g.module_number)}` : '—'}</td>
          <td class="muted" style="font-size:11px;">${escHtml(g.bit_date || '—')}</td>
          <td class="muted" style="font-size:11px;">${escHtml(g.power_talk_date || '—')}</td>
          <td class="muted" style="font-size:11px;">${escHtml(g.plan_trabajo_date || '—')}</td>
          <td class="muted" style="font-size:11px;">${g.signed_at ? String(g.signed_at).slice(0,10) : '—'}</td>
          <td class="muted" style="font-size:11px;">${lastScan}</td>
          <td>${statusTag}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="9" class="muted">Sin invitados en este ciclo.</td></tr>';

      // Resumen de "se quedaron en"
      const stuckEntries = Object.entries(stuck).sort((a, b) => b[1] - a[1]);
      const stuckHtml = stuckEntries.length ? `
        <div class="overline" style="margin-top:18px;">Inactivos · etapa donde se quedaron</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${stuckEntries.map(([s, c]) => `<span class="tag red">${STAGE_LBL[s] || s}: <strong>${c}</strong></span>`).join('')}
        </div>` : '';

      $('funnel-list').innerHTML = `
        ${cohortBars}
        ${stuckHtml}
        <div class="table-wrap" style="margin-top:18px;overflow-x:auto;"><table class="table">
          <thead><tr><th>Invitado</th><th>Distribuidor</th><th>Mód</th><th>B.I.T</th><th>P.Talk</th><th>P.Trabajo</th><th>Firmado</th><th>Último escaneo</th><th>Estado</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      `;
    } catch (e) {
      $('funnel-list').innerHTML = `<div class="error">${escHtml(e.message)}</div>`;
    }
  }

  // ============ CICLO B.O.M ============
  // Selector de B.O.M específico por fecha. Popula el dropdown y delega en loadBomCycle
  // con el mismo día como rango (from=to=fecha elegida) para acotar a los invitados
  // asignados exactamente a ese B.O.M.
  async function loadBomCycleMode() {
    const bomSel = $('funnel-bom-date');
    if (!bomSel) return;
    // Recarga la lista de fechas B.O.M disponibles (respetando el filtro de módulo del topbar).
    let dates = [];
    try {
      const r = await api('/api/stats/funnel/bom-dates' + qs(getFilters()));
      dates = r.dates || [];
    } catch (e) {
      $('funnel-list').innerHTML = `<div class="error">${escHtml(e.message)}</div>`;
      return;
    }
    if (!dates.length) {
      bomSel.innerHTML = '<option value="">Sin B.O.M disponibles</option>';
      $('funnel-list').innerHTML = '<div class="muted">No hay B.O.M registrados en tu scope.</div>';
      return;
    }
    // Preservar la selección previa si sigue vigente, sino elegir el B.O.M más reciente.
    const prev = bomSel.value;
    bomSel.innerHTML = dates
      .map((d) => `<option value="${escHtml(d.date)}">B.O.M — ${formatBitDateLabel(d.date)} (${escHtml(d.count)})</option>`)
      .join('');
    if (prev && dates.some((d) => d.date === prev)) bomSel.value = prev;
    const chosen = bomSel.value;
    const range = { from: chosen, to: chosen };
    window._shFunnelRange = range;
    return loadBomCycle(range);
  }

  // Cohort: invitados asignados a un B.O.M dentro del rango. Book = asignado, Show = llegó a BOM.
  async function loadBomCycle(range) {
    $('funnel-list').innerHTML = '<div class="muted">Cargando ciclo B.O.M...</div>';
    try {
      const data = await api('/api/stats/funnel/bom-cycle' + qs({ ...getFilters(), ...range }));
      const total = data.total || 0;
      const shows = data.shows || 0;
      const showPct = total ? Math.round((shows / total) * 1000) / 10 : 0;

      const rangeTxt = range.from === range.to
        ? `del B.O.M del ${formatBitDateLabel(range.from)}`
        : `cuyo B.O.M ocurrió entre ${escHtml(range.from)} y ${escHtml(range.to)}`;

      const bars = `
        <div class="overline">Ciclo B.O.M · ${total} invitado(s)</div>
        <div class="hint" style="margin-bottom:10px;">Cohorte: invitados asignados ${rangeTxt}.</div>
        <div class="funnel-row">
          <div class="funnel-label">Book</div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:100%"></div></div>
          <div class="funnel-count">${total}</div>
        </div>
        <div class="funnel-row">
          <div class="funnel-label">Show B.O.M</div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${total ? (shows / total) * 100 : 0}%"></div></div>
          <div class="funnel-count">${shows}</div>
          <div class="funnel-convo ${showPct >= 50 ? 'good' : showPct >= 25 ? 'mid' : 'low'}">${showPct}%</div>
        </div>
      `;

      const rows = (data.guests || []).map((g) => {
        const lastScan = fmtLocal(g.last_scan_at);
        const statusTag = g.is_show
          ? '<span class="tag green">✦ Show</span>'
          : '<span class="tag gold">Book</span>';
        return `<tr>
          <td><strong>${escHtml(g.full_name)}</strong><div class="muted" style="font-size:11px;">${escHtml(g.email || '')}</div></td>
          <td>${escHtml(g.distributor_name || '—')}</td>
          <td>${g.module_number ? `M${escHtml(g.module_number)}` : '—'}</td>
          <td class="muted" style="font-size:11px;">${escHtml(g.bom_assigned_date || '—')}</td>
          <td class="muted" style="font-size:11px;">${lastScan}</td>
          <td>${statusTag}</td>
        </tr>`;
      }).join('') || '<tr><td colspan="6" class="muted">Sin invitados en este ciclo.</td></tr>';

      $('funnel-list').innerHTML = `
        ${bars}
        <div class="table-wrap" style="margin-top:18px;overflow-x:auto;"><table class="table">
          <thead><tr><th>Invitado</th><th>Distribuidor</th><th>Mód</th><th>B.O.M</th><th>Último escaneo</th><th>Estado</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      `;
    } catch (e) {
      $('funnel-list').innerHTML = `<div class="error">${escHtml(e.message)}</div>`;
    }
  }

  function exportFunnelModalCsv(rows, stage) {
    const header = ['Invitado','Email','Telefono','Distribuidor','SubEtapa','Monto','Escaneado'];
    const data = rows.map((g) => [
      g.full_name, g.email || '', g.phone || '', g.distributor_name || '',
      STAGE_LABEL_FRONT[g.scan_stage] || g.scan_stage || '',
      (g.scan_stage === 'BOLETO_ABONADO' && g.amount != null) ? g.amount : '',
      fmtLocal(g.scanned_at),
    ]);
    const esc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = [header, ...data].map((r) => r.map(esc).join(',')).join('\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `embudo-${stage}-${localNow().toISOString().slice(0,10)}.csv`;
    a.click();
  }

  // ============ TEAM (vista detallada por rol) ============
  async function loadTeam() {
    try {
      const data = await api('/api/team/role-breakdown');
      const root = $('team-content');
      $('team-title').textContent = ({
        systems:            'Comparación entre sistemas',
        modules:            'Comparación entre módulos',
        productive_leaders: `Líderes Productivos · Módulo ${escHtml(me.module_number)}`,
        mesa:               `Mi mesa · ${me.full_name}`,
        self:               'Mi actividad',
      })[data.kind] || 'Mi equipo';

      if (data.kind === 'self') {
        root.innerHTML = renderSelfView(data);
        return;
      }
      root.innerHTML = renderBreakdownView(data);
      if (me.role === 'lider_supremo') await renderUserStats(root, 'prepend');
    } catch (err) { handleErr(err); }
  }

  function renderBreakdownView(data) {
    const totals = data.totals;
    const kpisHtml = totals ? `
      <div class="kpi-grid">
        <article class="kpi"><div class="overline">Mensajes semana</div><div class="kpi-label">Total mesa</div><div class="kpi-value">${escHtml(totals.messages_week)}</div></article>
        <article class="kpi"><div class="overline">Books semana</div><div class="kpi-label">Total mesa</div><div class="kpi-value">${escHtml(totals.books_week)}</div></article>
        <article class="kpi"><div class="overline">B.I.T semana</div><div class="kpi-label">Boletos B.I.T</div><div class="kpi-value">${escHtml(totals.bit_week)}</div></article>
        <article class="kpi" style="border-color:var(--gold-500);">
          <div class="overline">★ Show → B.I.T</div>
          <div class="kpi-label">% conversión clave</div>
          <div class="kpi-value">${escHtml(totals.shows_to_bit_pct)}%</div>
        </article>
      </div>
    ` : '';

    const headers = ({
      systems:            ['Sistema', 'Mensajes mes', 'Books mes', 'B.I.T mes', 'Firmados', '% B.I.T → Firma', ''],
      modules:            ['Módulo', 'Mensajes mes', 'Books mes', 'B.I.T mes', 'Firmados', '% B.I.T → Firma'],
      productive_leaders: ['Líder Productivo', 'Hoy', 'Semana', 'Mes', 'Books mes', 'B.I.T sem', 'Firmados', '% Conv.'],
      mesa:               ['Profesional', 'Hoy', 'Sem', 'Mes', 'Books sem', 'Shows sem', 'B.I.T sem', '% Conv.', 'Estado'],
    })[data.kind];

    const rowHtml = data.rows.map((r) => {
      if (data.kind === 'systems' || data.kind === 'modules') {
        const deleteCell = data.kind === 'systems' && me.role === 'lider_supremo'
          ? `<td><button class="ghost-btn" data-action="edit-system" data-id="${escHtml(r.id)}">País</button> <button class="ghost-btn" data-action="delete-system" data-id="${escHtml(r.id)}" data-name="${r.label.replace(/"/g,'&quot;')}" style="color:var(--red-1);border-color:rgba(220,90,100,0.3);">Eliminar</button></td>`
          : (data.kind === 'systems' ? '<td></td>' : '');
        return `<tr>
          <td><strong>${escHtml(r.label)}</strong><div class="muted" style="font-size:11px;">${escHtml(r.sublabel)}</div></td>
          <td>${escHtml(r.messages_month)}</td>
          <td>${escHtml(r.books_month)}</td>
          <td>${escHtml(r.bit_month)}</td>
          <td><strong>${escHtml(r.signed_month)}</strong></td>
          <td><span class="funnel-convo ${r.conversion_pct >= 50 ? 'good' : r.conversion_pct >= 25 ? 'mid' : 'low'}">${escHtml(r.conversion_pct)}%</span></td>
          ${deleteCell}
        </tr>`;
      }
      if (data.kind === 'productive_leaders') {
        return `<tr>
          <td><strong>${escHtml(r.label)}</strong><div class="muted" style="font-size:11px;">${escHtml(r.sublabel)}</div></td>
          <td>${escHtml(r.messages_today)}</td>
          <td>${escHtml(r.messages_week)}</td>
          <td>${escHtml(r.messages_month)}</td>
          <td>${escHtml(r.books_month)}</td>
          <td>${escHtml(r.bit_week)}</td>
          <td><strong>${escHtml(r.signed_month)}</strong></td>
          <td><span class="funnel-convo ${r.conversion_pct >= 50 ? 'good' : r.conversion_pct >= 25 ? 'mid' : 'low'}">${escHtml(r.conversion_pct)}%</span></td>
        </tr>`;
      }
      // mesa
      const status = r.alert_no_messages_48h
        ? '<span class="tag red">⚠ 48h+</span>'
        : '<span class="tag green">Activo</span>';
      return `<tr>
        <td><strong>${escHtml(r.label)}</strong><div class="muted" style="font-size:11px;">${escHtml(r.sublabel)}</div></td>
        <td>${escHtml(r.messages_today)}</td>
        <td>${escHtml(r.messages_week)}</td>
        <td>${escHtml(r.messages_month)}</td>
        <td>${escHtml(r.books_week)}</td>
        <td>${escHtml(r.shows_week)}</td>
        <td><strong>${escHtml(r.bit_week)}</strong></td>
        <td><span class="funnel-convo ${r.conversion_pct >= 50 ? 'good' : r.conversion_pct >= 25 ? 'mid' : 'low'}">${escHtml(r.conversion_pct)}%</span></td>
        <td>${status}</td>
      </tr>`;
    }).join('') || `<tr><td colspan="${escHtml(headers.length)}" class="muted">Sin datos.</td></tr>`;

    return `
      ${kpisHtml}
      <article class="panel">
        <header class="panel-head"><h3>Detalle</h3></header>
        <div class="table-wrap"><table class="table">
          <thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
          <tbody>${rowHtml}</tbody>
        </table></div>
      </article>
    `;
  }

  function renderSelfView(data) {
    const s = data.self;
    return `
      <div class="kpi-grid">
        <article class="kpi"><div class="overline">Mensajes hoy</div><div class="kpi-label">Tu actividad</div><div class="kpi-value">${escHtml(s.messages_today)}</div></article>
        <article class="kpi"><div class="overline">Mensajes semana</div><div class="kpi-label">Últimos 7 días</div><div class="kpi-value">${escHtml(s.messages_week)}</div></article>
        <article class="kpi"><div class="overline">Books mes</div><div class="kpi-label">Total mes</div><div class="kpi-value">${escHtml(s.books_month)}</div></article>
        <article class="kpi" style="border-color:var(--gold-500);">
          <div class="overline">★ Msgs → Book</div>
          <div class="kpi-label">% conversión personal</div>
          <div class="kpi-value">${escHtml(s.books_to_message_pct)}%</div>
        </article>
      </div>
      <article class="panel">
        <header class="panel-head"><h3>Mis seguimientos</h3></header>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Invitado</th><th>Etapa</th><th>Color</th><th>B.I.T</th></tr></thead>
          <tbody>${(data.guests || []).map((g) => `
            <tr>
              <td><strong>${escHtml(g.full_name)}</strong></td>
              <td><span class="tag gold">${stageLabels[g.current_stage] || g.current_stage}</span></td>
              <td>${colorChip(g.color)}</td>
              <td>${escHtml(g.bit_date || '<span class="muted">—</span>')}</td>
            </tr>
          `).join('') || '<tr><td colspan="4" class="muted">Sin seguimientos.</td></tr>'}</tbody>
        </table></div>
      </article>
    `;
  }

  // ============ WORKING GROUP (insignia en la tabla de invitados) ============
  const WG_BADGE = {
    green:  { icon: '🟢', label: 'Sólido',          tag: 'green' },
    yellow: { icon: '🟡', label: 'En riesgo',       tag: 'gold' },
    red:    { icon: '🔴', label: 'Abandonó',        tag: 'red' },
    none:   { icon: '⚪', label: 'No ha asistido', tag: 'gray' },
  };

  // ============ MODULES ============
  async function loadModules() {
    const data = await api('/api/modules');
    cachedModules = data.modules;
    populateModuleFilter();
    const canManage = me.role === 'lider_supremo' || me.role === 'system_leader';
    const showSystemCol = me.role === 'lider_supremo';
    const sysTh = $('modules-sys-th'); if (sysTh) sysTh.hidden = !showSystemCol;
    // Filtro topbar: si hay módulo seleccionado, mostrar solo ese módulo en la tabla.
    const topbarModule = getFilters().module_id;
    const visibleModules = topbarModule
      ? data.modules.filter((m) => String(m.id) === String(topbarModule))
      : data.modules;
    $('modules-tbody').innerHTML = visibleModules.map((m) => {
      const sysCell = showSystemCol ? `<td><span class="muted" style="font-size:12px;">${escHtml(m.system_name || '—')}</span></td>` : '';
      const editBtn = me.role === 'lider_supremo'
        ? `<button class="ghost-btn" data-action="edit-mod" data-id="${m.id}" data-number="${m.number}" data-name="${escHtml(m.name)}" data-system-id="${m.system_id || ''}">Editar</button>`
        : '';
      const actions = canManage ? `
        ${editBtn}
        <button class="ghost-btn" data-action="toggle-mod" data-id="${escHtml(m.id)}" data-active="${escHtml(m.active)}" style="margin-left:6px;">${m.active ? 'Desactivar' : 'Reactivar'}</button>
        <button class="ghost-btn" data-action="delete-mod" data-id="${m.id}" data-name="${escHtml(m.name)}" style="margin-left:6px;color:var(--red-1);border-color:rgba(220,90,100,0.3);">Eliminar</button>
      ` : '';
      return `
        <tr>
          <td><strong style="color:var(--gold-400);">M${escHtml(m.number)}</strong></td>
          <td>${escHtml(m.name)}</td>
          ${sysCell}
          <td>${escHtml(m.member_count)}</td>
          <td><span class="tag ${m.active ? 'green' : 'gray'}">${m.active ? 'Activo' : 'Inactivo'}</span></td>
          <td>${actions}</td>
        </tr>
      `;
    }).join('');
    $('modules-tbody').querySelectorAll('[data-action=toggle-mod]').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await api(`/api/modules/${b.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ active: b.dataset.active !== '1' }) });
          loadModules();
        } catch (e) { alert(e.message); }
      });
    });
    $('modules-tbody').querySelectorAll('[data-action=edit-mod]').forEach((b) => {
      b.addEventListener('click', () => openEditModuleModal(b.dataset));
    });
    $('modules-tbody').querySelectorAll('[data-action=delete-mod]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`¿Eliminar el módulo "${b.dataset.name}"? Esta acción no se puede deshacer.`)) return;
        try {
          await api(`/api/modules/${b.dataset.id}`, { method: 'DELETE' });
          loadModules();
        } catch (e) { alert(e.message); }
      });
    });
  }

  function populateModuleFilter() {
    const sel = $('filter-module');
    const cur = sel.value;
    sel.innerHTML = '<option value="">Todos los módulos</option>' +
      cachedModules.map((m) => `<option value="${escHtml(m.id)}">M${escHtml(m.number)} — ${escHtml(m.name)}</option>`).join('');
    if (cur) sel.value = cur;
    // Si no es system_leader, ocultar el filtro (siempre filtra a su módulo)
    $('filter-module-wrap').style.display = me.role === 'system_leader' ? '' : 'none';
  }

  $('new-module').addEventListener('click', async () => {
    let systemPicker = '';
    if (me.role === 'lider_supremo') {
      await fetchSystems();
      systemPicker = `<div class="field"><label>Sistema</label><select id="new-mod-system">${systemsOptions()}</select></div>`;
    }
    openModal('Nuevo módulo', `
      <div class="field"><label>Número</label><input type="number" inputmode="numeric" id="new-mod-number" /></div>
      <div class="field"><label>Nombre</label><input type="text" id="new-mod-name" /></div>
      ${systemPicker}
      <button class="primary" id="save-module">Crear</button>
    `);
    $('save-module').addEventListener('click', async () => {
      try {
        const body = {
          number: parseInt($('new-mod-number').value, 10),
          name: $('new-mod-name').value,
        };
        if (me.role === 'lider_supremo' && $('new-mod-system')) {
          body.system_id = parseInt($('new-mod-system').value, 10) || null;
        }
        await api('/api/modules', { method: 'POST', body: JSON.stringify(body) });
        closeModal(); loadModules();
      } catch (err) { alert(err.message); }
    });
  });

  // ============ EDICIÓN MANUAL (lider_supremo) ============
  // Carga TODOS los sistemas (no solo los que ya tienen módulos).
  let cachedSystems = [];
  async function fetchSystems() {
    try { const r = await api('/api/systems'); cachedSystems = r.systems || []; }
    catch (e) { cachedSystems = []; }
    return cachedSystems;
  }
  function systemsOptions(selectedId) {
    return cachedSystems.map((s) =>
      `<option value="${escHtml(s.id)}" ${String(s.id) === String(selectedId) ? 'selected' : ''}>${escHtml(s.nombre)}</option>`
    ).join('');
  }

  async function openEditModuleModal(d) {
    await fetchSystems();
    const sysOpts = systemsOptions(d.systemId);
    openModal(`Editar módulo M${escHtml(d.number)}`, `
      <div class="field"><label>Nombre</label><input type="text" id="em-name" value="${escHtml(d.name)}" /></div>
      <div class="field"><label>Sistema</label><select id="em-system">${sysOpts}</select></div>
      <p class="hint" style="margin: 0 0 14px;">Cambiar el sistema mueve este módulo a otra oficina. Los usuarios del módulo se quedan donde están.</p>
      <button class="primary" id="em-save">Guardar cambios</button>
    `);
    $('em-save').addEventListener('click', async () => {
      try {
        await api(`/api/modules/${d.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: $('em-name').value.trim(),
            system_id: parseInt($('em-system').value, 10) || null,
          }),
        });
        closeModal(); loadModules();
      } catch (e) { alert(e.message); }
    });
  }

  async function openEditUserModal(u) {
    await fetchSystems();
    const ROLES_FOR_EDIT = ['lider_supremo','system_leader','module_leader','productive_leader','distributor'];
    const ROLE_LABEL = { lider_supremo:'Líder Supremo', system_leader:'Líder de Sistema', module_leader:'Líder de Módulo', productive_leader:'Líder Productivo', distributor:'Profesional Activo' };
    const roleOpts = ROLES_FOR_EDIT.map((r) => `<option value="${r}" ${r === u.role ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('');
    const sysOpts = systemsOptions(u.system_id);
    const modOpts = cachedModules.map((m) =>
      `<option value="${escHtml(m.id)}" ${m.id === u.module_id ? 'selected' : ''}>M${escHtml(m.number)} — ${escHtml(m.name)}${m.system_name ? ' · ' + m.system_name : ''}</option>`
    ).join('');
    const plOpts = cachedProductiveLeaders.map((p) =>
      `<option value="${escHtml(p.id)}" ${p.id === u.productive_leader_id ? 'selected' : ''}>${mesaOwnerLabel(p)}</option>`
    ).join('');

    // Roles múltiples: lider_supremo puede agregar/quitar cualquier rol
    // adicional; system_leader solo los que puede asignar como principal
    // (module_leader/productive_leader/distributor) — misma matriz que el
    // cambio de rol. El rol principal actual nunca aparece aquí como "extra".
    const EXTRA_ROLE_OPTS = me.role === 'lider_supremo'
      ? ROLES_FOR_EDIT
      : ['module_leader', 'productive_leader', 'distributor'];
    const originalExtraRoles = (u.roles || []).filter((r) => r !== u.role);
    const extraRolesHtml = EXTRA_ROLE_OPTS.filter((r) => r !== u.role).map((r) => `
      <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ivory-soft);text-transform:none;letter-spacing:normal;margin:4px 0;">
        <input type="checkbox" class="eu-extra-role-cb" value="${r}" ${originalExtraRoles.includes(r) ? 'checked' : ''} style="width:auto;margin:0;" />
        ${ROLE_LABEL[r]}
      </label>
    `).join('');

    openModal(`Editar usuario — ${u.full_name}`, `
      <div class="field"><label>Nombre completo</label><input type="text" id="eu-name" value="${escHtml(u.full_name || '')}" /></div>
      <div class="field"><label>Correo</label><input type="email" id="eu-email" value="${escHtml(u.email || '')}" /></div>
      <div class="field"><label>Celular</label><input type="text" id="eu-phone" value="${escHtml(u.phone || '')}" /></div>
      <div class="field"><label>Rol</label><select id="eu-role">${roleOpts}</select></div>
      <div class="field" id="eu-system-wrap"><label>Sistema</label><select id="eu-system"><option value="">(ninguno — cross-system)</option>${sysOpts}</select></div>
      <div class="field"><label>Módulo</label><select id="eu-module"><option value="">(ninguno)</option>${modOpts}</select></div>
      <div class="field"><label>Líder Productivo (mesa)</label><select id="eu-pl"><option value="">(ninguno)</option>${plOpts}</select></div>
      ${u.pending_productive_leader_name ? `<div class="hint hint--positive" style="margin: -8px 0 14px;">⌛ El usuario escribió a mano: <strong>${escHtml(u.pending_productive_leader_name)}</strong> — todavía no está registrado. Asignalo arriba cuando lo esté; se limpia solo.</div>` : ''}
      <div class="field" id="eu-extra-roles-wrap">
        <label>Roles adicionales (además del principal)</label>
        <div style="display:flex;flex-wrap:wrap;gap:10px;">${extraRolesHtml}</div>
        <p class="hint" style="margin-top:6px;">Mantiene los permisos del rol principal, pero además aparece en listas y selectores de estos roles (p.ej. como líder productivo de su mesa). Si agregas Líder de Módulo o Líder Productivo y el usuario no tiene módulo, se usa el que esté seleccionado arriba en "Módulo".</p>
      </div>
      <p class="hint" style="margin: 0 0 14px;">Cambios manuales — usa con cuidado. Mover entre sistemas/módulos rompe relaciones con su downline.</p>
      <button class="primary" id="eu-save">Guardar cambios</button>
    `);
    // Mover entre sistemas es solo de lider_supremo (el backend ya lo exige);
    // para system_leader el campo no serviría de nada — se oculta para no
    // sugerir una acción que el backend va a ignorar en silencio.
    if (me.role !== 'lider_supremo') $('eu-system-wrap').style.display = 'none';
    // Blindaje: si el admin no toca un select, NO se manda ese campo en el
    // PATCH — evita borrar en silencio system_id/module_id/productive_leader_id
    // cuando el <option> correcto no estaba en la lista al abrir el modal (fue
    // la causa raíz sospechada de que ~675 usuarios quedaran sin módulo).
    // El backend ya trata "campo ausente" como "no tocar" — el bug era que el
    // frontend mandaba los tres siempre, incluso sin interacción real.
    const touched = { module: false, system: false, pl: false };
    $('eu-module').addEventListener('change', () => { touched.module = true; });
    $('eu-system').addEventListener('change', () => { touched.system = true; });
    $('eu-pl').addEventListener('change', () => { touched.pl = true; });
    $('eu-save').addEventListener('click', async () => {
      try {
        const body = {
          full_name: $('eu-name').value.trim(),
          email: $('eu-email').value.trim() || null,
          phone: $('eu-phone').value.trim() || null,
          role: $('eu-role').value,
        };
        if (touched.system) body.system_id = parseInt($('eu-system').value, 10) || null;
        if (touched.module) body.module_id = parseInt($('eu-module').value, 10) || null;
        if (touched.pl)     body.productive_leader_id = parseInt($('eu-pl').value, 10) || null;
        await api(`/api/users/${u.id}`, { method: 'PATCH', body: JSON.stringify(body) });

        // Roles adicionales: se sincronizan DESPUÉS del PATCH principal, para
        // que si se acaba de asignar un módulo en este mismo guardado ya esté
        // disponible al agregar un rol module_leader/productive_leader nuevo.
        const checkedRoles = $$('.eu-extra-role-cb', document)
          .filter((cb) => cb.checked).map((cb) => cb.value).filter((r) => r !== body.role);
        const toAdd = checkedRoles.filter((r) => !originalExtraRoles.includes(r));
        const toRemove = originalExtraRoles.filter((r) => !checkedRoles.includes(r) && r !== body.role);
        for (const r of toAdd) {
          const payload = { role: r };
          const modVal = parseInt($('eu-module').value, 10);
          if ((r === 'module_leader' || r === 'productive_leader') && modVal) payload.module_id = modVal;
          await api(`/api/users/${u.id}/roles`, { method: 'POST', body: JSON.stringify(payload) });
        }
        for (const r of toRemove) {
          await api(`/api/users/${u.id}/roles/${encodeURIComponent(r)}`, { method: 'DELETE' });
        }

        closeModal(); loadUsers();
      } catch (e) { alert(e.message); }
    });
  }

  // ============ USERS ============
  async function loadCachedUsers() {
    const all = await api('/api/users');
    const users = all.users;
    cachedDistributors = users.filter((u) => u.role === 'distributor');
    cachedProductiveLeaders = users.filter(isMesaOwner);
  }

  const ROLE_LABEL = {
    lider_supremo: 'Líder Supremo',
    system_leader: 'Líder de Sistema',
    module_leader: 'Líder de Módulo',
    productive_leader: 'Líder Productivo',
    distributor: 'Profesional',
  };
  // Roles múltiples: badges pequeños junto al rol principal para los roles
  // adicionales que un usuario tenga asignados (p.ej. "+ Líder Productivo").
  function extraRoleBadges(u) {
    const extra = (u.roles || []).filter((r) => r !== u.role);
    if (!extra.length) return '';
    return extra.map((r) =>
      `<span class="tag" style="margin-left:4px;background:rgba(70,176,168,0.14);color:var(--teal-400);border-color:rgba(70,176,168,0.3);" title="Rol adicional">+ ${ROLE_LABEL[r] || r}</span>`
    ).join('');
  }
  function canEditRoleOf(target) {
    if (!me || target.id === me.id) return false;
    if (me.role === 'lider_supremo') return true;
    if (me.role === 'system_leader') {
      if (target.role === 'lider_supremo') return false;
      return target.system_id === me.system_id;
    }
    return false;
  }
  function assignableRoles() {
    if (me?.role === 'lider_supremo') {
      return ['lider_supremo','system_leader','module_leader','productive_leader','distributor'];
    }
    if (me?.role === 'system_leader') {
      return ['module_leader','productive_leader','distributor'];
    }
    return [];
  }
  // Edición del ID/código de distribuidor — Líder de Módulo hacia arriba.
  function openCodeEditModal(userId, currentCode, userName) {
    openModal('Editar ID de distribuidor', `
      <div class="field"><label>Profesional</label><input type="text" value="${userName || ''}" disabled /></div>
      <div class="field"><label>ID / código de distribuidor</label><input type="text" id="ce-code" autocapitalize="characters" style="text-transform:uppercase;letter-spacing:2px;" value="${currentCode || ''}" placeholder="Ej. M3DS03" /></div>
      <p class="hint" style="margin: 0 0 14px;">El código debe ser único. Cambiarlo afecta el enlace de invitación del profesional.</p>
      <button class="primary" id="ce-save">Guardar</button>
    `);
    $('ce-save').addEventListener('click', async () => {
      const code = $('ce-code').value.trim().toUpperCase();
      if (!code) return alert('El ID no puede estar vacío');
      if (code === (currentCode || '').toUpperCase()) return closeModal();
      try {
        await api(`/api/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ distributor_code: code }),
        });
        closeModal();
        loadUsers();
      } catch (err) { alert(err.message); }
    });
  }

  function openRoleEditor(span) {
    const id = span.dataset.id;
    const current = span.dataset.role;
    const moduleId = span.dataset.moduleId || '';
    const userName = span.dataset.name || '';
    const opts = assignableRoles()
      .map((r) => `<option value="${r}"${r === current ? ' selected' : ''}>${ROLE_LABEL[r]}</option>`)
      .join('');
    const sel = document.createElement('select');
    sel.className = 'role-inline-select';
    sel.innerHTML = opts;
    span.replaceWith(sel);
    sel.focus();
    let done = false;
    const finish = async (commit) => {
      if (done) return; done = true;
      if (commit && sel.value !== current) {
        const newRole = sel.value;
        // Profesional requiere un segundo paso: elegir líder de mesa.
        if (newRole === 'distributor') {
          await openLeaderPickerForDistributor(id, userName, moduleId);
          return;
        }
        try {
          await api(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify({ role: newRole }) });
        } catch (err) { alert(err.message); }
      }
      loadUsers();
    };
    sel.addEventListener('change', () => finish(true));
    sel.addEventListener('blur', () => finish(false));
    sel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); finish(false); } });
  }

  // Segundo paso del cambio de rol a Profesional: pedir líder de mesa.
  // Si el target tiene módulo, se filtran PLs de ese módulo; si no, se listan
  // todos los visibles para el actor (scope ya aplicado por el backend).
  async function openLeaderPickerForDistributor(userId, userName, moduleId) {
    let pls;
    try {
      const params = { role: 'productive_leader' };
      if (moduleId) params.module_id = moduleId;
      pls = (await api('/api/users' + qs(params))).users;
    } catch (err) { alert(err.message); return loadUsers(); }

    if (!pls.length) {
      alert('No hay Líderes Productivos disponibles' + (moduleId ? ' en el módulo del usuario.' : '.'));
      return loadUsers();
    }

    const opts = pls.map((pl) => {
      const modTag = pl.module_number ? ' · M' + pl.module_number : '';
      return `<option value="${escHtml(pl.id)}" data-module="${escHtml(pl.module_id || '')}">${escHtml(pl.full_name)}${modTag}</option>`;
    }).join('');

    openModal('Asignar líder de mesa', `
      <div class="field"><label>Profesional</label><div class="muted">${userName || '—'}</div></div>
      <div class="field"><label>¿Quién es su líder de mesa?</label><select id="rd-pl">${opts}</select></div>
      <div style="display:flex;gap:8px;margin-top:8px;">
        <button class="primary" id="save-leader" style="flex:1;">Guardar</button>
        <button class="ghost-btn" id="cancel-leader" type="button">Cancelar</button>
      </div>
    `);

    $('save-leader').addEventListener('click', async () => {
      const plSel = $('rd-pl');
      const plId = parseInt(plSel.value, 10) || null;
      if (!plId) return alert('Selecciona un líder de mesa');
      const plModuleId = plSel.selectedOptions[0]?.dataset.module
        ? parseInt(plSel.selectedOptions[0].dataset.module, 10)
        : null;
      const body = { role: 'distributor', productive_leader_id: plId };
      // Sincroniza el módulo del usuario con el del PL elegido para mantener
      // la jerarquía consistente (un Profesional pertenece al módulo de su mesa).
      if (plModuleId) body.module_id = plModuleId;
      try {
        await api(`/api/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        closeModal();
        loadUsers();
      } catch (err) { alert(err.message); }
    });
    $('cancel-leader').addEventListener('click', () => { closeModal(); loadUsers(); });
  }

  async function loadUsers() {
    if (!cachedModules.length) await loadModules();
    const role = $('users-role-filter').value;
    const data = await api('/api/users' + qs({ role, module_id: getFilters().module_id }));
    cachedDistributors = data.users.filter((u) => u.role === 'distributor');
    cachedProductiveLeaders = data.users.filter(isMesaOwner);
    cachedUsersList = data.users;
    renderUsersTable();
    if (me.role === 'lider_supremo') { renderUserStats($('users-stats')); loadAnnouncements(); loadBackups(); loadOps(); }
  }

  // ============ Líder Supremo: cifras de usuarios y correo a todos ============
  const fmtDay = (d) => { const [y, m, dd] = String(d).split('-'); return `${parseInt(dd, 10)} ${MONTHS_SHORT_ES[parseInt(m, 10) - 1].toLowerCase()} ${y}`; };
  function userStatsHtml(st) {
    const monthName = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'][parseInt(st.month.slice(5), 10) - 1];
    return `<div class="kpi-grid kpi-grid--2">
        <article class="kpi"><div class="overline">Registrados</div><div class="kpi-label">Usuarios en la plataforma</div><div class="kpi-value">${escHtml(st.registered)}</div><div class="kpi-sub">${escHtml(st.active_accounts)} con la cuenta activa</div></article>
        <article class="kpi"><div class="overline">Uso de ${monthName}</div><div class="kpi-label">Entraron al menos una vez este mes</div><div class="kpi-value">${escHtml(st.used_month)}</div><div class="kpi-sub">${escHtml(st.used_pct)}% de los registrados</div></article>
      </div>
      <p class="hint stats-note">Cuenta a quien entró a la plataforma al menos un día del mes.${st.tracking_since ? ` El registro de entradas empezó el ${fmtDay(st.tracking_since)}; los días anteriores se calculan con la actividad que dejó cada persona (mensajes, XP y escaneos).` : ''}</p>`;
  }
  async function renderUserStats(box, mode = 'replace') {
    if (!box) return;
    try {
      const st = await api('/api/users/stats');
      if (mode === 'prepend') box.insertAdjacentHTML('afterbegin', `<div class="user-stats">${userStatsHtml(st)}</div>`);
      else { box.innerHTML = userStatsHtml(st); box.hidden = false; }
    } catch (e) { /* las cifras son un extra: si fallan, la pantalla sigue */ }
  }

  // Correos a todos: siempre visible (aunque no haya envíos). Entregados/abiertos/rebotados llegan por el aviso de Resend.
  function renderMailStats(t) {
    const box = $('users-mail-stats'); if (!box || !t) return;
    box.hidden = false;
    const k = (over, label, n, sub) => `<article class="kpi"><div class="overline">${over}</div><div class="kpi-label">${label}</div><div class="kpi-value">${n}</div><div class="kpi-sub">${sub}</div></article>`;
    box.innerHTML = `<div class="kpi-grid kpi-grid--4">
        ${k('Correos', 'Enviados a usuarios', t.sent, t.failed ? `${escHtml(t.failed)} no se pudieron enviar` : 'Todos los comunicados')}
        ${k('Entregados', 'Llegaron a la bandeja', t.delivered, t.sent ? `${escHtml(t.delivered_pct)}% de los enviados` : '—')}
        ${k('Abiertos', 'Los abrieron', t.opened, t.delivered || t.sent ? `${escHtml(t.opened_pct)}% de los entregados` : '—')}
        ${k('Rebotados', 'No llegaron (correo inválido)', t.bounced, t.sent ? `${escHtml(t.bounced_pct)}% de los enviados${t.complained ? ` · ${escHtml(t.complained)} como spam` : ''}` : '—')}
      </div>${t.sent && !t.tracking ? '<p class="hint stats-note">Entregados, abiertos y rebotados aparecen cuando el servicio de correo avisa a la plataforma (webhook de Resend). Aún no ha llegado ningún aviso.</p>' : '<p class="hint stats-note">Las aperturas son aproximadas: algunos programas de correo las ocultan o las cuentan sin que la persona abra el mensaje.</p>'}`;
  }

  // ─── Copias de seguridad (solo Líder Supremo) ───
  const fmtUtc = (v) => { if (!v) return '—'; const d = new Date(`${String(v).replace(' ', 'T')}Z`); return Number.isNaN(d.getTime()) ? v : d.toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', ''); };
  const fmtSize = (b) => (b == null ? '—' : b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  function renderBackups(d) {
    $('backup-panel').hidden = false;
    const stale = !d.last_ok_at || (Date.now() - new Date(`${String(d.last_ok_at).replace(' ', 'T')}Z`).getTime()) > 36 * 3600 * 1000;
    const remote = d.remote_ready
      ? `<span class="tag green">Activa</span> Cada copia se guarda cifrada fuera del servidor. Última: ${escHtml(fmtUtc(d.last_remote_at))}.`
      : `<span class="tag gold">Falta configurar</span> Hoy las copias solo quedan en el servidor. Para guardarlas fuera, agrega en Railway: ${d.remote_missing.map((k) => `<code>${escHtml(k)}</code>`).join(', ')}.`;
    const st = { ok: '<span class="tag green">Lista</span>', partial: '<span class="tag gold">Solo local</span>', failed: '<span class="tag red">Falló</span>', running: '<span class="tag gray">En curso…</span>' };
    $('backup-body').innerHTML = `<p class="hint" style="margin-top:0;">Todos los días (después de las ${escHtml(d.hour_utc)}:00 UTC) se hace una copia completa de la base: usuarios, pagos, clientes, genealogía. Se guardan las últimas ${escHtml(d.keep_local)} en el servidor.</p>
      <p style="font-size:14px;">${stale ? '<span class="tag red">Atención</span> No hay una copia exitosa en las últimas 36 horas.' : `<span class="tag green">Al día</span> Última copia: <strong>${escHtml(fmtUtc(d.last_ok_at))}</strong> · ${escHtml(d.local_count)} en el servidor.`}</p>
      <p style="font-size:14px;">Copia fuera del servidor: ${remote}</p>
      ${d.runs.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Fecha</th><th>Tipo</th><th>Estado</th><th>Tamaño</th><th>Usuarios</th><th>Fuera del servidor</th></tr></thead><tbody>${d.runs.map((r) => `<tr><td>${escHtml(fmtUtc(r.started_at))}</td><td>${r.trigger === 'manual' ? 'Manual' : 'Diaria'}</td><td>${st[r.status] || escHtml(r.status)}${r.error ? `<div class="muted" style="font-size:12px;">${escHtml(r.error)}</div>` : ''}</td><td>${escHtml(fmtSize(r.size_bytes))}</td><td>${escHtml(r.users ?? '—')}</td><td>${r.remote ? 'Sí' : (r.remote_error ? `<span class="muted" title="${escHtml(r.remote_error)}">No se pudo subir</span>` : '—')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">Aún no hay copias: la primera se hace sola en el próximo horario, o usa «Hacer una copia ahora».</p>'}`;
  }
  async function loadBackups() { try { renderBackups(await api('/api/backups')); } catch (e) { /* silencioso */ } }
  document.addEventListener('click', async (e) => {
    if (e.target.id !== 'backup-run') return;
    const b = e.target; b.disabled = true; const t = b.textContent; b.textContent = 'Haciendo la copia…';
    try { const r = await api('/api/backups/run', { method: 'POST' }); renderBackups(r); alert(r.run.status === 'failed' ? `La copia falló: ${r.run.error || ''}` : `Copia lista (${fmtSize(r.run.size_bytes)}, ${r.run.users} usuarios)${r.run.remote ? ' y guardada fuera del servidor.' : (r.run.remote_error ? '. No se pudo subir fuera del servidor: revisa la configuración.' : '. Quedó en el servidor.')}`); }
    catch (err) { alert(err.message); }
    b.disabled = false; b.textContent = t;
  });

  // ─── Alertas del sistema (solo Líder Supremo) ───
  const OPS_SEV = { critical: '<span class="tag red">Crítica</span>', warning: '<span class="tag gold">Aviso</span>' };
  function renderOps(d) {
    $('ops-panel').hidden = false;
    const to = d.recipients.length
      ? `Llegan por correo a <strong>${d.recipients.map(escHtml).join(', ')}</strong>${d.recipients_source === 'env' ? ' (variable ALERT_EMAILS)' : ''}, a la campana de notificaciones y como aviso en tu celular si lo tienes activado.`
      : '<span class="tag red">Sin correo</span> Ningún Líder Supremo tiene correo registrado: las alertas solo llegan a la campana. Agrega tu correo en tu perfil o define ALERT_EMAILS en Railway.';
    const open = d.open.length
      ? `<div class="ops-list">${d.open.map((a) => `<div class="ops-item">${OPS_SEV[a.severity] || OPS_SEV.warning} <strong>${escHtml(a.title)}</strong> <span class="muted">· desde ${escHtml(fmtUtc(a.first_at))}${a.count > 1 ? ` · ${a.count} veces` : ''}</span>${a.detail ? `<div class="ops-detail">${escHtml(a.detail)}</div>` : ''}</div>`).join('')}</div>`
      : '<p style="font-size:14px;"><span class="tag green">Todo en orden</span> No hay problemas abiertos.</p>';
    const hist = d.recent.length ? `<details class="ops-hist"><summary>Últimas alertas</summary><div class="table-wrap"><table class="table"><thead><tr><th>Fecha</th><th>Alerta</th><th>Estado</th></tr></thead><tbody>${d.recent.map((a) => `<tr><td>${escHtml(fmtUtc(a.first_at))}</td><td>${escHtml(a.title)}${a.count > 1 ? ` <span class="muted">(${a.count})</span>` : ''}</td><td>${['test', 'crash'].includes(a.kind) ? '<span class="tag gray">Avisada</span>' : a.resolved_at ? '<span class="tag gray">Resuelta</span>' : '<span class="tag gold">Abierta</span>'}</td></tr>`).join('')}</tbody></table></div></details>` : '';
    $('ops-body').innerHTML = `<p class="hint" style="margin-top:0;">La plataforma se revisa sola cada 5 minutos y te avisa si falla la copia de seguridad, si el disco se está llenando, si hay errores internos seguidos, si los correos dejan de enviarse o si el servidor se reinicia por un error. Cuando el problema se resuelve, también te avisa.</p>
      <p style="font-size:14px;">${to}</p>
      ${open}
      ${d.disk_used != null ? `<p class="muted" style="font-size:13px;">Disco de datos: ${escHtml(d.disk_used)}% usado.</p>` : ''}
      ${hist}`;
  }
  async function loadOps() { try { renderOps(await api('/api/ops')); } catch (e) { /* silencioso */ } }
  document.addEventListener('click', async (e) => {
    if (e.target.id !== 'ops-test') return;
    const b = e.target; b.disabled = true; const t = b.textContent; b.textContent = 'Enviando…';
    try {
      const r = await api('/api/ops/test', { method: 'POST' }); renderOps(r);
      const x = r.result || {};
      alert(x.email === 'enviado' ? `Alerta de prueba enviada a ${r.recipients.join(', ')}. Revisa tu correo (y la carpeta de spam) y la campana.` : `La alerta llegó a la campana, pero el correo no se envió: ${x.email || 'desconocido'}.`);
    } catch (err) { alert(err.message); }
    b.disabled = false; b.textContent = t;
  });

  let announceTimer = null;
  async function loadAnnouncements() {
    clearTimeout(announceTimer);
    try {
      const d = await api('/api/announcements');
      renderMailStats(d.totals);
      $('announce-panel').hidden = !d.announcements.length;
      $('announce-list').innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Asunto</th><th>Para</th><th>Fecha</th><th>Estado</th><th>Enviados</th><th>Entregados</th><th>Abiertos</th><th>Rebotados</th><th>Fallidos</th></tr></thead><tbody>${d.announcements.map((a) => `<tr>
        <td>${escHtml(a.subject)}</td><td>${a.system_id ? `<span class="tag gray">Sistema</span> ${escHtml(a.system_name || '')}<div class="muted" style="font-size:12px;">${escHtml(a.created_by_name || '')}</div>` : (a.roles ? a.roles.split(',').map((r) => (ROLE_OPTIONS.find((o) => o[0] === r) || [r, r])[1]).join(', ') : 'Todos')}</td><td>${escHtml(String(a.created_at).slice(0, 16))}</td>
        <td>${a.status === 'sending' ? '<span class="tag gold">Enviando…</span>' : '<span class="tag green">Terminado</span>'}</td>
        <td>${escHtml(a.sent)} de ${escHtml(a.total)}${a.skipped ? ` <span class="muted">(${escHtml(a.skipped)} omitidos)</span>` : ''}</td><td>${escHtml(a.delivered)}</td><td>${escHtml(a.opened)}</td><td>${escHtml(a.bounced || '—')}</td><td>${escHtml(a.failed || '—')}</td></tr>`).join('')}</tbody></table></div>`;
      if (d.announcements.some((a) => a.status === 'sending') && document.querySelector('.view.active[data-view="users"]')) announceTimer = setTimeout(loadAnnouncements, 4000);
    } catch (e) { /* silencioso */ }
  }
  async function openAnnounce() {
    openModal('Enviar correo a todos los usuarios', `<form id="announce-form" novalidate>
      <p class="hint">Escríbelo a mano: sale con el nombre y la identidad de la plataforma. Usa <code>{nombre}</code> para poner el primer nombre de cada persona. Cada correo trae un enlace para dejar de recibir comunicados y las respuestas te llegan a ti.</p>
      <details class="hint"><summary>Cómo darle formato (el correo sale con el diseño de la marca)</summary>
        <div style="margin-top:6px;line-height:1.7;"><code># Título</code> · <code>## Subtítulo</code> · <code>&gt; destacado</code> · <code>- lista</code> · <code>1. pasos</code> · <code>+ 36 a 1 | explicación del dato</code> · <code>[boton: Texto](https://enlace)</code> · <code>**negrita**</code> · <code>---</code> separador · <code>previa: texto</code> (se ve junto al asunto en la bandeja). Una línea en blanco separa párrafos.</div></details>
      <div class="field"><label for="an-subject">Asunto</label><input id="an-subject" maxlength="150" placeholder="Ej. Novedades en tu plataforma" /></div>
      <div class="field"><label for="an-body">Mensaje</label><textarea id="an-body" rows="8" maxlength="8000" placeholder="Hola {nombre},"></textarea></div>
      <fieldset class="an-roles"><legend>¿A quiénes?</legend><div id="an-roles-list">${ROLE_OPTIONS.map(([k, l]) => `<label class="an-check"><input type="checkbox" class="an-role" value="${k}" checked /><span>${l} <span class="muted" data-an-count="${k}"></span></span></label>`).join('')}</div></fieldset>
      <label class="an-check"><input type="checkbox" id="an-inactive" checked /><span>Incluir usuarios con la cuenta desactivada</span></label>
      <p class="hint" id="an-count">Calculando destinatarios…</p>
      <div id="an-msg" class="error" hidden></div>
      <div class="an-actions"><button type="button" class="ghost-btn" id="an-test">Enviarme una prueba</button><button type="submit" class="primary" id="an-send">Enviar a todos</button></div>
    </form>`);
    refreshAnnounceCount();
  }
  const ROLE_OPTIONS = [['lider_supremo', 'Líder Supremo'], ['system_leader', 'Líderes de Sistema'], ['module_leader', 'Líderes de Módulo'], ['productive_leader', 'Líderes Productivos'], ['distributor', 'Profesionales Activos']];
  const announceRoles = () => [...document.querySelectorAll('.an-role:checked')].map((c) => c.value);
  let announceCount = 0;
  async function refreshAnnounceCount() {
    const el = $('an-count'); if (!el) return;
    try {
      const p = await api('/api/announcements/preview' + qs({ include_inactive: $('an-inactive').checked ? '1' : '0', roles: announceRoles().join(',') }));
      announceCount = p.recipients;
      Object.entries(p.by_role || {}).forEach(([k, n]) => { const el = document.querySelector(`[data-an-count="${k}"]`); if (el) el.textContent = `(${n})`; });
      if (p.error) { el.textContent = p.error; return; }
      const sk = p.skipped; const bounced = sk.bounced || 0; const skipped = sk.invalid + sk.suppressed + bounced + sk.optout + sk.duplicate;
      el.innerHTML = `Se enviará a <strong>${escHtml(p.recipients)}</strong> de ${escHtml(p.users)} usuarios${skipped ? ` <span class="muted">(se omiten ${skipped}: sin correo válido, repetidos, rebotados o dados de baja${bounced ? ` · ${bounced} con correo que no existe (rebote permanente)` : ''})</span>` : ''}.`;
    } catch (e) { el.textContent = 'No se pudo calcular los destinatarios.'; }
  }
  function announceBody() { return { subject: $('an-subject').value, body: $('an-body').value, include_inactive: $('an-inactive').checked, roles: announceRoles() }; }
  function announceMsg(text, ok) { const m = $('an-msg'); m.textContent = text; m.hidden = !text; m.classList.toggle('ok', !!ok); }
  document.addEventListener('change', (e) => { if (e.target.id === 'an-inactive' || (e.target.classList && e.target.classList.contains('an-role'))) refreshAnnounceCount(); });
  document.addEventListener('click', async (e) => {
    if (e.target.id === 'announce-btn') return openAnnounce();
    if (e.target.id === 'an-test') {
      e.target.disabled = true; announceMsg('');
      try { const r = await api('/api/announcements/test', { method: 'POST', body: JSON.stringify(announceBody()) }); announceMsg(`Te enviamos una prueba a ${r.to}.`, true); }
      catch (err) { announceMsg(err.message); }
      e.target.disabled = false;
    }
  });
  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'announce-form') return;
    e.preventDefault(); announceMsg('');
    const btn = $('an-send');
    const b = announceBody();
    if (!b.subject.trim() || !b.body.trim()) return announceMsg('Escribe el asunto y el mensaje.');
    if (!b.roles.length) return announceMsg('Elige al menos un rol.');
    if (!confirm(`Se enviará a ${announceCount} usuarios y no se puede deshacer. ¿Enviar ahora?\n\nTip: usa «Enviarme una prueba» para ver cómo se ve.`)) return;
    btn.disabled = true;
    try { const r = await api('/api/announcements', { method: 'POST', body: JSON.stringify(b) }); closeModal(); alert(`Listo: se está enviando a ${r.total} usuarios. Verás el avance en «Correos enviados a todos».`); loadAnnouncements(); }
    catch (err) { announceMsg(err.message); btn.disabled = false; }
  });

  // Pinta la tabla de Usuarios a partir de cachedUsersList (ya traída del
  // backend con los filtros de rol/módulo), aplicando además el filtro de
  // nombre en tiempo real — puramente en el cliente, sin volver a consultar.
  function renderUsersTable() {
    const term = ($('users-name-search')?.value || '').trim().toLowerCase();
    const filtered = term
      ? cachedUsersList.filter((u) => (u.full_name || '').toLowerCase().includes(term))
      : cachedUsersList;

    $('users-tbody').innerHTML = filtered.map((u) => {
      const blocked = u.blocked;
      const last = u.last_message_at ? hoursSince(u.last_message_at) : null;
      const lastTxt = u.role === 'distributor'
        ? (last == null ? 'Sin registros' : `hace ${formatHours(last)}`)
        : '—';
      const pendingTag = !u.profile_completed
        ? '<span class="tag gold" title="Aún no ha completado su perfil">⌛ Pendiente</span>'
        : (!u.active
            ? '<span class="tag" style="background:rgba(255,59,77,0.18);color:var(--red-3);border-color:rgba(255,59,77,0.4);">⏸ Desactivado</span>'
            : (blocked ? '<span class="tag red">Bloqueado</span>'
                : '<span class="tag green">Activo</span>'));
      return `
        <tr>
          <td><strong>${escHtml(u.full_name)}</strong>${u.email ? `<div class="muted" style="font-size:12px;">${escHtml(u.email)}</div>` : ''}</td>
          <td>${canEditRoleOf(u)
            ? `<span class="tag gold role-edit" data-id="${u.id}" data-role="${u.role}" data-module-id="${u.module_id || ''}" data-system-id="${u.system_id || ''}" data-name="${escHtml(u.full_name)}" title="Click para cambiar el rol" style="cursor:pointer;">${u.role_label} ▾</span>`
            : `<span class="tag gold">${escHtml(u.role_label)}</span>`}${extraRoleBadges(u)}</td>
          <td>${u.bhip_rank ? `<span class="tag" style="background:rgba(46,139,139,0.18);color:var(--teal-400);border-color:rgba(70,176,168,0.3);">${escHtml(u.bhip_rank)}</span>` : '—'}</td>
          <td>${u.module_number ? `M${escHtml(u.module_number)}` : '—'}</td>
          <td>${u.productive_leader_name
            ? u.productive_leader_name
            : (u.pending_productive_leader_name
                ? `<span class="tag gold" title="Escrito a mano, todavía no está registrado en el sistema">⌛ ${escHtml(u.pending_productive_leader_name)}</span>`
                : '—')}</td>
          <td>${(me.role === 'lider_supremo' || me.role === 'system_leader' || me.role === 'module_leader')
            ? `<span class="code-pill code-edit" data-id="${u.id}" data-code="${u.distributor_code}" data-name="${escHtml(u.full_name)}" title="Click para editar el ID de distribuidor" style="cursor:pointer;">${u.distributor_code} ✎</span>`
            : `<span class="code-pill">${escHtml(u.distributor_code)}</span>`}</td>
          <td><span class="${blocked ? 'tag red' : ''}">${lastTxt}</span></td>
          <td>${pendingTag}</td>
          <td>${(me.role === 'lider_supremo' || me.role === 'system_leader') ? `<button class="ghost-btn" data-action="edit-user" data-id="${escHtml(u.id)}" style="margin-right:6px;">Editar</button>` : ''}${(me.role === 'lider_supremo' || me.role === 'system_leader' || me.role === 'module_leader')
            ? `<button class="ghost-btn" data-action="edit-rank" data-id="${escHtml(u.id)}" data-rank="${escHtml(u.bhip_rank || '')}">Rango</button>
               <button class="ghost-btn" data-action="reset-pwd" data-id="${u.id}" data-name="${escHtml(u.full_name)}" data-email="${u.email || ''}" style="margin-left:6px;">Reset pwd</button>
               ${(me.role === 'lider_supremo' || me.role === 'system_leader') && u.id !== me.id && u.role !== 'lider_supremo' ? `<button class="ghost-btn" data-action="toggle-active" data-id="${u.id}" data-active="${u.active ? 1 : 0}" data-name="${escHtml(u.full_name)}" style="margin-left:6px;${u.active ? 'color:var(--amber);border-color:rgba(255,179,71,0.35);' : 'color:var(--teal-400);border-color:rgba(70,176,168,0.35);'}">${u.active ? 'Desactivar' : 'Activar'}</button>` : ''}
               ${(me.role === 'lider_supremo' || me.role === 'system_leader') && u.id !== me.id ? `<button class="ghost-btn" data-action="delete-user" data-id="${u.id}" data-name="${escHtml(u.full_name)}" style="margin-left:6px;color:var(--red-1);border-color:rgba(220,90,100,0.3);">Eliminar</button>` : ''}`
            : ''}</td>
        </tr>
      `;
    }).join('');
    $('users-tbody').querySelectorAll('.role-edit').forEach((s) => {
      s.addEventListener('click', () => openRoleEditor(s));
    });
    $('users-tbody').querySelectorAll('[data-action=edit-user]').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = await api(`/api/users/${b.dataset.id}`);
        openEditUserModal(r.user);
      });
    });
    $('users-tbody').querySelectorAll('.code-edit').forEach((s) => {
      s.addEventListener('click', () => openCodeEditModal(s.dataset.id, s.dataset.code, s.dataset.name));
    });
    $('users-tbody').querySelectorAll('[data-action=edit-rank]').forEach((b) => {
      b.addEventListener('click', () => openRankModal(b.dataset.id, b.dataset.rank));
    });
    $('users-tbody').querySelectorAll('[data-action=reset-pwd]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!b.dataset.email) return alert('Este usuario no tiene correo registrado.');
        if (!confirm(`Restablecer la contraseña de ${b.dataset.name}? Se enviará una contraseña temporal a ${b.dataset.email} y se le obligará a cambiarla en su próximo login.`)) return;
        try {
          const r = await api(`/api/users/${b.dataset.id}/reset-password`, { method: 'POST' });
          if (r.email_sent) alert(`✓ Correo enviado a ${b.dataset.email}`);
          else alert(`⚠ SMTP no configurado. Contraseña temporal: ${r.temporary_password}`);
        } catch (err) { alert(err.message); }
      });
    });
    $('users-tbody').querySelectorAll('[data-action=delete-user]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`¿Eliminar PERMANENTEMENTE a ${b.dataset.name}? Esta acción no se puede deshacer.`)) return;
        try {
          await api(`/api/users/${b.dataset.id}`, { method: 'DELETE' });
          loadUsers();
        } catch (err) { alert(err.message); }
      });
    });
    $('users-tbody').querySelectorAll('[data-action=toggle-active]').forEach((b) => {
      b.addEventListener('click', async () => {
        const isActive = b.dataset.active === '1';
        const msg = isActive
          ? `¿Desactivar temporalmente a ${b.dataset.name}? Podrá ver el dashboard pero no interactuar con él hasta que lo reactives.`
          : `¿Reactivar a ${b.dataset.name}?`;
        if (!confirm(msg)) return;
        try {
          await api(`/api/users/${b.dataset.id}/toggle-active`, { method: 'PATCH' });
          loadUsers();
        } catch (err) { alert(err.message); }
      });
    });
    $('users-tbody').querySelectorAll('[data-action=regen-code]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('¿Regenerar el código? El código actual dejará de funcionar.')) return;
        const r = await api(`/api/users/${b.dataset.id}/regenerate-code`, { method: 'POST' });
        alert(`Nuevo código: ${r.distributor_code}`);
        loadUsers();
      });
    });
  }

  $('users-role-filter').addEventListener('change', loadUsers);

  // Desactivación masiva (solo Líder de Sistema): desactiva a todos los usuarios
  // de su sistema para reactivarlos manualmente cuando paguen la membresía.
  $('deactivate-all-users').addEventListener('click', async () => {
    if (!confirm('¿Desactivar a TODOS los usuarios de tu sistema?\n\nNo se elimina a nadie: podrán ver el dashboard pero no interactuar hasta que los reactives uno por uno (botón "Activar"). Tú y los demás Líderes de Sistema no se verán afectados.')) return;
    try {
      const r = await api('/api/users/deactivate-all', { method: 'POST' });
      alert(`Listo: ${r.deactivated} usuario(s) desactivado(s).`);
      loadUsers();
    } catch (err) { alert(err.message); }
  });
  // Búsqueda por nombre: filtra en tiempo real sobre los datos ya cargados,
  // sin volver a consultar el backend en cada tecla.
  $('users-name-search').addEventListener('input', renderUsersTable);

  // Crear un sistema nuevo (solo Líder Supremo; el servidor también lo exige).
  $('new-system').addEventListener('click', async () => {
    if (me.role !== 'lider_supremo') return;
    let countries = [];
    try { countries = (await api('/api/systems')).countries || []; } catch (e) { return alert(e.message); }
    const countryOpts = countries.map((c) => `<option value="${escHtml(c.code)}">${escHtml(c.label)} · ${escHtml(c.currency)}</option>`).join('');
    openModal('Nuevo sistema', `
      <div class="field"><label>Nombre del sistema (oficina)</label><input id="ns-name" type="text" maxlength="60" placeholder="Ej. SocialHub Bogotá" /></div>
      <div class="field"><label>País</label><select id="ns-country">${countryOpts}</select>
        <p class="hint" style="margin-top:8px;">Define la hora en que se envían los toques y la moneda de los abonos. Los correos y el QR de este sistema salen con su nombre.</p></div>
      <button class="primary" id="ns-save" style="width:100%;">Crear sistema</button>`);
    $('ns-save').addEventListener('click', async () => {
      const btn = $('ns-save');
      btn.disabled = true;
      try {
        const r = await api('/api/systems', { method: 'POST', body: JSON.stringify({ nombre: $('ns-name').value, country: $('ns-country').value }) });
        closeModal();
        cachedSystems = [];
        alert(`✓ Sistema «${r.system.nombre}» creado.\n\nYa puedes crear su Líder de Sistema desde «+ Nuevo usuario» (rol Líder de Sistema, escribiendo este mismo nombre) o asignarlo en cualquier usuario.`);
      } catch (err) { alert(err.message); btn.disabled = false; }
    });
  });

  $('new-user').addEventListener('click', async () => {
    if (!cachedModules.length) await loadModules();
    if (!cachedProductiveLeaders.length) await loadCachedUsers();

    const allowedRoles = ({
      lider_supremo: ['lider_supremo', 'system_leader', 'module_leader', 'productive_leader', 'distributor'],
      system_leader: ['module_leader', 'productive_leader', 'distributor'],
      module_leader: ['productive_leader', 'distributor'],
    })[me.role] || [];
    if (!allowedRoles.length) return alert('No tienes permiso para crear usuarios.');

    const ROLE_LABELS_MAP = { lider_supremo:'Líder Supremo', system_leader:'Líder de Sistema', module_leader:'Líder de Módulo', productive_leader:'Líder Productivo', distributor:'Profesional Activo' };
    const roleOpts = allowedRoles.map((r) => `<option value="${r}">${ROLE_LABELS_MAP[r]}</option>`).join('');
    const rankOpts = BHIP_RANKS.map((r) => `<option value="${r}" ${r==='Profesional'?'selected':''}>${r}</option>`).join('');
    const moduleOpts = cachedModules.map((m) => `<option value="${escHtml(m.id)}">M${escHtml(m.number)} — ${escHtml(m.name)}</option>`).join('');

    openModal('Nuevo usuario', `
      <div class="field"><label>ID de Distribuidor BHIP</label><input id="nu-code" type="text" autocapitalize="characters" style="text-transform:uppercase;letter-spacing:2px;" placeholder="Ej. 1340" required /></div>
      <div class="field"><label>Correo electrónico</label><input id="nu-email" type="email" placeholder="correo@dominio.com" required /></div>
      <div class="field"><label>Rol</label><select id="nu-role">${roleOpts}</select></div>
      <div class="field"><label>Rango BHIP</label><select id="nu-rank">${rankOpts}</select></div>
      <div class="field" id="nu-system-name-wrap" style="display:none;">
        <label>Nombre del sistema (oficina)</label>
        <input id="nu-system-name" type="text" placeholder="Ej. SocialHub Medellín" />
        <div class="hint">Si el sistema ya existe, se reutiliza. Si no, se crea uno nuevo.</div>
      </div>
      <div class="field" id="nu-module-wrap"><label>Módulo</label><select id="nu-module">${moduleOpts}</select></div>
      <div class="field" id="nu-pl-wrap" style="display:none;"><label>Mesa (Líder Productivo)</label><select id="nu-pl"></select></div>
      <p class="hint" style="margin: 0 0 14px;">El sistema generará una contraseña temporal y enviará al usuario un correo con sus credenciales. En su primer ingreso deberá completar nombre, celular y elegir su contraseña personal.</p>
      <button class="primary" id="save-user">Crear y enviar invitación</button>
    `);

    function refreshFields() {
      const role = $('nu-role').value;
      const modId = $('nu-module').value;
      $('nu-pl-wrap').style.display = role === 'distributor' ? '' : 'none';
      const pls = cachedProductiveLeaders.filter((p) => !modId || p.module_id == modId || !p.module_id);
      $('nu-pl').innerHTML = pls.length ? pls.map((p) => `<option value="${escHtml(p.id)}">${mesaOwnerLabel(p)}</option>`).join('') : '<option value="">— sin líder productivo —</option>';
      $('nu-module-wrap').style.display = (role === 'system_leader' || role === 'lider_supremo') ? 'none' : '';
      // Campo "nombre del sistema" solo si actor es lider_supremo creando un SL
      const ssWrap = $('nu-system-name-wrap');
      if (ssWrap) ssWrap.style.display = (me.role === 'lider_supremo' && role === 'system_leader') ? '' : 'none';
    }
    refreshFields();
    $('nu-role').addEventListener('change', refreshFields);
    $('nu-module').addEventListener('change', refreshFields);

    $('save-user').addEventListener('click', async () => {
      try {
        const role = $('nu-role').value;
        const body = {
          distributor_code: $('nu-code').value.trim(),
          email: $('nu-email').value.trim(),
          role,
          bhip_rank: $('nu-rank').value,
          module_id: (role === 'system_leader' || role === 'lider_supremo') ? null : ($('nu-module').value || null),
          productive_leader_id: role === 'distributor' ? ($('nu-pl').value || null) : null,
        };
        // system_name solo cuando lider_supremo crea un SL
        if (me.role === 'lider_supremo' && role === 'system_leader') {
          const sn = ($('nu-system-name') || {}).value || '';
          if (sn.trim()) body.system_name = sn.trim();
        }
        const r = await api('/api/users', { method: 'POST', body: JSON.stringify(body) });
        closeModal();
        const warn = (r.warnings || []).length ? `\n\n⚠ ${r.warnings.join('\n')}` : '';
        if (r.email_sent) {
          alert(`✓ Usuario creado.\n\nID: ${r.user.distributor_code}\nRol: ${r.user.role_label}\nRango: ${r.user.bhip_rank}\n\nSe envió correo de bienvenida con la contraseña temporal a ${r.user.email}.${warn}`);
        } else {
          alert(`✓ Usuario creado.\n\nID: ${r.user.distributor_code}\nRol: ${r.user.role_label}\nRango: ${r.user.bhip_rank}\n\n⚠ No se pudo enviar el correo — entrega esto manualmente:\nContraseña temporal: ${r.initial_password}\nLink de acceso directo: ${r.login_url}${warn}`);
        }
        loadUsers();
      } catch (err) { alert(err.message); }
    });
  });

  function openRankModal(userId, currentRank) {
    const opts = BHIP_RANKS.map((r) => `<option value="${r}" ${r === currentRank ? 'selected' : ''}>${r}</option>`).join('');
    openModal('Cambiar rango BHIP', `
      <div class="field"><label>Rango actual</label><div class="muted">${currentRank || '—'}</div></div>
      <div class="field"><label>Nuevo rango</label><select id="rk-new">${opts}</select></div>
      <button class="primary" id="save-rank">Guardar</button>
    `);
    $('save-rank').addEventListener('click', async () => {
      try {
        await api(`/api/users/${userId}`, {
          method: 'PATCH',
          body: JSON.stringify({ bhip_rank: $('rk-new').value }),
        });
        closeModal(); loadUsers();
      } catch (err) { alert(err.message); }
    });
  }

  function hoursSince(s) { return (Date.now() - new Date(String(s).replace(' ', 'T') + 'Z').getTime()) / 36e5; }
  function formatHours(h) {
    if (h < 1) return `${Math.round(h * 60)} min`;
    if (h < 24) return `${Math.round(h)} h`;
    return `${Math.round(h / 24)} d`;
  }

  // ============ GUESTS ============
  // Inyecta botón "Exportar CSV" en el panel de invitados (una sola vez).
  function ensureGuestsExportButton() {
    if (document.getElementById('guests-export-btn')) return;
    const search = document.getElementById('guest-search');
    if (!search) return;
    const btn = document.createElement('button');
    btn.id = 'guests-export-btn';
    btn.className = 'primary sm';
    btn.type = 'button';
    btn.textContent = '⬇ Exportar CSV';
    btn.style.marginLeft = '10px';
    btn.addEventListener('click', exportGuestsCsv);
    search.parentNode.insertBefore(btn, search.nextSibling);
  }

  function csvEscape(v) {
    if (v == null) return '';
    const s = String(v).replace(/"/g, '""');
    return /[",\n;]/.test(s) ? `"${s}"` : s;
  }

  function exportGuestsCsv() {
    const guests = window._shGuestsSnapshot || [];
    if (!guests.length) { alert('Sin invitados que exportar.'); return; }
    const headers = ['Invitado','Correo','Teléfono','Distribuidor','Código distribuidor','Módulo','Etapa','Color','B.I.T','Power Talk','Firmado mes','Registrado','Último escaneo'];
    const rows = guests.map((g) => [
      g.full_name, g.email, g.phone, g.distributor_name, g.distributor_code,
      g.module_number ? `M${escHtml(g.module_number)}` : '',
      stageLabels[g.current_stage] || g.current_stage,
      g.color || '',
      g.bit_date || '',
      g.power_talk_date || '',
      g.signed_month || '',
      (g.created_at || '').slice(0, 10),
      fmtLocal(g.last_scan_at),
    ]);
    const csv = [headers, ...rows].map((r) => r.map(csvEscape).join(',')).join('\n');
    // BOM para que Excel reconozca UTF-8.
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = localNow().toISOString().slice(0, 10);
    a.href = url; a.download = `invitados-${ts}.csv`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function weekRangeISO() {
    const now = localNow();
    const dow = (now.getUTCDay() + 6) % 7; // L=0
    const mon = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow));
    const sun = new Date(mon); sun.setUTCDate(mon.getUTCDate() + 6);
    return { from: mon.toISOString().slice(0,10), to: sun.toISOString().slice(0,10) };
  }

  let _guestsFiltersPrepared = false;
  async function prepareGuestsFilters() {
    if (_guestsFiltersPrepared) return;
    const sysSel = $('guests-system-filter');
    const modSel = $('guests-module-filter');
    if (me.role === 'lider_supremo') {
      if (sysSel) {
        try {
          const r = await api('/api/systems');
          sysSel.innerHTML = '<option value="">Todos los sistemas</option>' +
            (r.systems || []).map((s) => `<option value="${escHtml(s.id)}">${escHtml(s.nombre)}</option>`).join('');
          sysSel.style.display = '';
        } catch (e) { /* silent */ }
      }
    }
    if (me.role === 'lider_supremo' || me.role === 'system_leader') {
      if (modSel) {
        try {
          const r = await api('/api/modules');
          modSel.innerHTML = '<option value="">Todos los módulos</option>' +
            (r.modules || []).map((m) => `<option value="${escHtml(m.id)}">M${escHtml(m.number)} — ${escHtml(m.name)}${m.system_name ? ' · ' + m.system_name : ''}</option>`).join('');
          modSel.style.display = '';
        } catch (e) { /* silent */ }
      }
    }
    _guestsFiltersPrepared = true;
  }

  // Popula el dropdown "Ciclo B.O.M" de Invitados con las fechas B.O.M disponibles
  // en el scope del actor, preservando la selección previa si sigue vigente.
  async function loadBomFilterOptions() {
    const sel = $('guests-bom-filter');
    if (!sel) return;
    try {
      const r = await api('/api/stats/funnel/bom-dates' + qs(getFilters()));
      const dates = r.dates || [];
      const prev = sel.value;
      sel.innerHTML = '<option value="">Todos los Ciclos B.O.M</option>' +
        dates.map((d) => `<option value="${escHtml(d.date)}">B.O.M — ${formatBitDateLabel(d.date)} (${escHtml(d.count)})</option>`).join('');
      if (prev && dates.some((d) => d.date === prev)) sel.value = prev;
    } catch (e) { /* silent */ }
  }

  async function loadGuests(query = '') {
    await prepareGuestsFilters();
    await loadBomFilterOptions();
    const f = getFilters();
    const colorFilter = $('guests-color-filter') ? $('guests-color-filter').value : '';
    const stageFilter = $('guests-stage-filter') ? $('guests-stage-filter').value : '';
    const sysFilter   = $('guests-system-filter') ? $('guests-system-filter').value : '';
    const modFilter   = $('guests-module-filter') ? $('guests-module-filter').value : '';
    const bomFilter   = $('guests-bom-filter') ? $('guests-bom-filter').value : '';
    // Defaults de filtros fecha: semana actual si los inputs están vacíos.
    const sf = $('guests-scan-from'), st = $('guests-scan-to');
    if (sf && st && !sf.value && !st.value) {
      const w = weekRangeISO(); sf.value = w.from; st.value = w.to;
    }
    const scanFrom = sf ? sf.value : '';
    const scanTo   = st ? st.value : '';
    const boletoSub = $('guests-boleto-filter') ? $('guests-boleto-filter').value : '';
    // Filtro de módulo: el dropdown propio de la sección (si está) gana sobre el topbar.
    const effectiveModule = modFilter || f.module_id || undefined;
    const [data, wgList] = await Promise.all([
      api('/api/guests' + qs({ ...f, q: query, color: colorFilter || undefined, stage: stageFilter || undefined, scan_from: scanFrom || undefined, scan_to: scanTo || undefined, system_id: sysFilter || undefined, module_id: effectiveModule, boleto_sub: boletoSub || undefined, bom_date: bomFilter || undefined })),
      api('/api/wg/guests'),
    ]);
    const wgByGuest = {};
    wgList.guests.forEach((wg) => { wgByGuest[wg.id] = wg.wg; });

    // Guardamos snapshot para exportar CSV con los datos visibles.
    window._shGuestsSnapshot = data.guests;
    ensureGuestsExportButton();

    $('guests-tbody').innerHTML = data.guests.length ? data.guests.map((g) => {
      const isSigned = g.current_stage === 'FIRMADO';
      const editable = !isSigned && canEditStage();
      const stageInner = isSigned
        ? `<span class="tag green">✦ ${stageLabels[g.current_stage] || g.current_stage}</span>`
        : `<span class="tag gold" ${editable ? 'style="cursor:pointer;text-decoration:underline dotted;" title="Click para cambiar etapa"' : ''}>${stageLabels[g.current_stage] || g.current_stage}</span>`;
      const stageTag = editable
        ? `<span data-action="edit-stage" data-id="${g.id}" data-name="${escHtml(g.full_name)}" data-stage="${g.current_stage}">${stageInner}</span>`
        : stageInner;
      const wgInfo = wgByGuest[g.id] || { status: 'none' };
      const wgBadge = WG_BADGE[wgInfo.status] || WG_BADGE.none;
      const wgCell = (!wgInfo.status || wgInfo.status === 'none')
        ? `<span class="muted" style="font-size:11px;">—</span>`
        : `<span class="tag ${escHtml(wgBadge.tag)}" title="${wgInfo.total_weeks || 0} sem · máx consec: ${wgInfo.max_consecutive_weeks || 0}">${escHtml(wgBadge.icon)} ${escHtml(wgBadge.label)}</span>`;

      let actions = '';
      if (isSigned) {
        actions = `<span class="muted" style="font-size:11px;">Ya firmado</span>`;
      } else {
        actions = `<button class="ghost-btn" data-action="mark-signed" data-id="${g.id}" data-name="${escHtml(g.full_name)}">Firmar</button>`;
      }
      if (canEditColor()) {
        actions += ` <button class="ghost-btn" data-action="edit-color" data-id="${g.id}" data-name="${escHtml(g.full_name)}" data-color="${g.color || 'none'}" style="margin-left:6px;">Color</button>`;
      }

      const lastScan = fmtLocal(g.last_scan_at);
      // Celda Boleto: sub-estado + monto si Abonado.
      const BOLETO_CLS = { BOLETO_PAGO:'green', BOLETO_ABONADO:'gold', BOLETO_NO_PAGO:'red', BOLETO_NO_INTERESADO:'gray' };
      const BOLETO_TXT = { BOLETO_PAGO:'Pago', BOLETO_ABONADO:'Abonado', BOLETO_NO_PAGO:'No Pago', BOLETO_NO_INTERESADO:'No Interesado' };
      const boletoCell = g.boleto_sub_stage
        ? `<span class="tag ${BOLETO_CLS[g.boleto_sub_stage] || 'gray'}" style="font-size:10px;">${BOLETO_TXT[g.boleto_sub_stage] || '—'}</span>${g.boleto_sub_stage === 'BOLETO_ABONADO' && g.boleto_amount != null ? ` <strong style="font-size:11px;color:var(--gold-400);">$${escHtml(g.boleto_amount)}</strong>` : ''}`
        : `<span class="muted" style="font-size:11px;">—</span>`;
      return `
        <tr data-action="show-history" data-id="${g.id}" data-name="${escHtml(g.full_name)}" style="cursor:pointer;">
          <td><strong>${escHtml(g.full_name)}</strong><div class="muted" style="font-size:12px;">${escHtml(g.email || '—')}</div></td>
          <td><span class="muted" style="font-size:12px;">${escHtml(g.phone || '—')}</span></td>
          <td>${escHtml(g.distributor_name)}</td>
          <td>${g.module_number ? `M${escHtml(g.module_number)}` : '—'}</td>
          <td data-stop-stage="1">${stageTag}</td>
          <td>${boletoCell}</td>
          <td>${colorChip(g.color, g.color_manual)}</td>
          <td class="muted" style="font-size:12px;">${(g.created_at || '').slice(0, 10)}</td>
          <td class="muted" style="font-size:12px;">${lastScan}</td>
          <td>${bitCell(g)}</td>
          <td>${wgCell}</td>
          <td data-stop="1">${actions}</td>
        </tr>
      `;
    }).join('') : '<tr><td colspan="12" class="muted">Sin invitados en el rango seleccionado.</td></tr>';

    $('guests-tbody').querySelectorAll('[data-action=mark-signed]').forEach((b) => {
      b.addEventListener('click', () => openSignModal(b.dataset.id, b.dataset.name));
    });
    $('guests-tbody').querySelectorAll('[data-action=edit-color]').forEach((b) => {
      b.addEventListener('click', () => openColorModal(b.dataset.id, b.dataset.name, b.dataset.color));
    });
    // Estas celdas no abren el historial al tocarlas (antes lo hacía un atributo en línea, que la política de seguridad no permite).
    $('guests-tbody').querySelectorAll('td[data-stop]').forEach((td) => td.addEventListener('click', (ev) => ev.stopPropagation()));
    $('guests-tbody').querySelectorAll('td[data-stop-stage]').forEach((td) => td.addEventListener('click', (ev) => { if (ev.target.closest('[data-action=edit-stage]')) ev.stopPropagation(); }));
    $('guests-tbody').querySelectorAll('[data-action=show-history]').forEach((tr) => {
      tr.addEventListener('click', () => openGuestHistoryModal(tr.dataset.id, tr.dataset.name));
    });
    $('guests-tbody').querySelectorAll('[data-action=edit-stage]').forEach((el) => {
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openEditStageModal(el.dataset.id, el.dataset.name, el.dataset.stage);
      });
    });
  }

  // Modal de edición manual de etapa (lider_supremo / system_leader / module_leader).
  function openEditStageModal(guestId, guestName, currentStage) {
    const EDITABLE = ['REGISTRO','BOM','BOLETO_PAGO','BOLETO_ABONADO','BOLETO_NO_PAGO','BOLETO_NO_INTERESADO','BIT','POWER_TALK','PLAN_TRABAJO'];
    const opts = EDITABLE.map((s) => `<option value="${s}" ${s===currentStage?'selected':''}>${stageLabels[s] || s}</option>`).join('');
    openModal('Cambiar etapa', `
      <div class="field"><label>Invitado</label><input type="text" value="${escHtml(guestName)}" disabled /></div>
      <div class="field"><label>Nueva etapa</label><select id="es-stage">${opts}</select></div>
      <div class="field"><label>Notas (opcional)</label><input type="text" id="es-notes" placeholder="Motivo del cambio" /></div>
      <p class="hint" style="margin:0 0 18px;">Este cambio se registra en el historial como un escaneo manual con la fecha/hora actual.</p>
      <div style="display:flex;gap:10px;align-items:center;">
        <button class="primary" id="confirm-edit-stage">Guardar etapa</button>
        <button class="ghost-btn" id="confirm-delete-guest" style="color:var(--red-1);border-color:var(--red-1);">Eliminar invitado</button>
      </div>
    `);
    $('confirm-edit-stage').addEventListener('click', async () => {
      try {
        await api(`/api/guests/${guestId}/stage`, {
          method: 'PATCH',
          body: JSON.stringify({ to_stage: $('es-stage').value, notes: $('es-notes').value || null }),
        });
        closeModal();
        loadGuests($('guest-search').value);
      } catch (e) {
        alert('Error: ' + e.message);
      }
    });
    $('confirm-delete-guest').addEventListener('click', async () => {
      if (!confirm(`¿Eliminar a "${guestName}"? Se borrará el invitado y todo su historial de escaneos. Esta acción no se puede deshacer.`)) return;
      try {
        await api(`/api/guests/${guestId}`, { method: 'DELETE' });
        closeModal();
        loadGuests($('guest-search').value);
      } catch (e) {
        alert('Error: ' + e.message);
      }
    });
  }

  // Modal con historial de escaneos del invitado.
  async function openGuestHistoryModal(guestId, guestName) {
    openModal(`Historial de ${guestName}`, '<div class="muted">Cargando...</div>');
    try {
      const r = await api(`/api/guests/${guestId}`);
      const rows = (r.history || []).map((h) => {
        const date = fmtLocal(h.scanned_at);
        const event = h.event_name || (h.notes || '—');
        const from = stageLabels[h.from_stage] || h.from_stage || '—';
        const to   = stageLabels[h.to_stage]   || h.to_stage   || '—';
        const arrow = h.from_stage && h.from_stage !== h.to_stage ? ` <span class="muted">${from} →</span> ` : ' ';
        return `<tr>
          <td class="muted" style="font-size:12px;">${date}</td>
          <td>${event}</td>
          <td>${arrow}<strong>${to}</strong></td>
        </tr>`;
      }).join('') || '<tr><td colspan="3" class="muted">Sin escaneos registrados.</td></tr>';
      $('modal-body').innerHTML = `<div class="modal-body">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Fecha</th><th>Evento</th><th>Etapa</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>`;
    } catch (e) {
      $('modal-body').innerHTML = `<div class="modal-body"><div class="error">${escHtml(e.message)}</div></div>`;
    }
  }

  async function openSignModal(guestId, guestName) {
    // Cargamos módulos y líderes productivos visibles para poblar los selects.
    if (!cachedModules.length) await loadModules();
    if (!cachedProductiveLeaders.length) await loadCachedUsers();

    // Defaults sugeridos por el backend (código secuencial, módulo del líder, mesa del contactador).
    let info = {};
    try {
      info = await api(`/api/guests/${guestId}/sign-info`);
    } catch (err) { return alert(err.message); }

    const moduleOpts = cachedModules.map((m) =>
      `<option value="${escHtml(m.id)}" ${m.id === info.default_module_id ? 'selected' : ''}>M${escHtml(m.number)} — ${escHtml(m.name)}</option>`
    ).join('');

    openModal('Convertir a Profesional', `
      <div class="field"><label>Invitado</label><input type="text" value="${escHtml(guestName)}" disabled /></div>
      <div class="field"><label>ID / código de distribuidor</label><input type="text" id="sign-code" autocapitalize="characters" style="text-transform:uppercase;letter-spacing:2px;" value="${escHtml(info.suggested_code || '')}" placeholder="Ej. M3DS03" /></div>
      <div class="field"><label>Módulo al que pertenece</label><select id="sign-module">${moduleOpts || '<option value="">— sin módulos —</option>'}</select></div>
      <div class="field"><label>Mesa productiva (Líder Productivo)</label><select id="sign-pl"></select></div>
      <div class="field"><label>Contraseña inicial (opcional)</label><input type="text" id="sign-password" placeholder="Por defecto: Sh2026!" /></div>
      <div class="field"><label>Notas (opcional)</label><input type="text" id="sign-notes" placeholder="Ej. Inversión $1,825 USD confirmada" /></div>
      <p class="hint" style="margin: 0 0 18px;">Esto crea el usuario del nuevo profesional y lo hace visible de inmediato en la sección Usuarios. El ID de distribuidor es editable.</p>
      <button class="primary" id="confirm-sign">Confirmar conversión</button>
    `);

    function refreshPl() {
      const modId = $('sign-module').value;
      const pls = cachedProductiveLeaders.filter((p) => !modId || p.module_id == modId || !p.module_id);
      $('sign-pl').innerHTML = (pls.length ? pls : cachedProductiveLeaders)
        .map((p) => {
          const sel = p.id === info.default_productive_leader_id ? ' selected' : '';
          return `<option value="${escHtml(p.id)}"${sel}>${mesaOwnerLabel(p)}</option>`;
        }).join('') || '<option value="">— sin líder productivo —</option>';
    }
    refreshPl();
    $('sign-module').addEventListener('change', refreshPl);

    $('confirm-sign').addEventListener('click', async () => {
      try {
        const r = await api(`/api/guests/${guestId}/sign`, {
          method: 'POST',
          body: JSON.stringify({
            distributor_code: $('sign-code').value.trim() || null,
            module_id: $('sign-module').value || null,
            productive_leader_id: $('sign-pl').value || null,
            notes: $('sign-notes').value || null,
            password: $('sign-password').value || null,
          }),
        });
        closeModal();
        alert(`✓ ${guestName} convertido a Profesional.\n\nCódigo: ${r.distributor_code}\nContraseña: ${r.default_password}\nMesa: ${r.new_user.productive_leader_name || '—'}\n\n${r.assignment_rule}`);
        loadGuests($('guest-search').value);
        refreshAlertBadge();
      } catch (err) { alert(err.message); }
    });
  }

  function openColorModal(guestId, guestName, currentColor) {
    const opts = ['none', 'light_green', 'strong_green', 'yellow', 'orange', 'red', 'black']
      .map((c) => `<option value="${c}" ${c === currentColor ? 'selected' : ''}>${COLOR_LABELS[c]}</option>`).join('');
    openModal('Cambiar color del seguimiento', `
      <div class="field"><label>Invitado</label><input type="text" value="${escHtml(guestName)}" disabled /></div>
      <div class="field"><label>Color actual</label><div>${colorChip(currentColor, true)}</div></div>
      <div class="field"><label>Nuevo color</label><select id="cc-color">${opts}</select></div>
      <div class="field"><label>Motivo (opcional)</label><input type="text" id="cc-notes" placeholder="Ej. Recuperación tras conversación 1:1" /></div>
      <p class="hint" style="margin: 0 0 18px;">El override manual queda registrado con tu nombre y bloquea recálculos automáticos (excepto la transición a NEGRO por cierre de mes).</p>
      <button class="primary" id="confirm-color">Aplicar color</button>
    `);
    $('confirm-color').addEventListener('click', async () => {
      try {
        await api(`/api/guests/${guestId}/color`, {
          method: 'PATCH',
          body: JSON.stringify({ color: $('cc-color').value, notes: $('cc-notes').value || null }),
        });
        closeModal();
        loadGuests($('guest-search').value);
        refreshAlertBadge();
      } catch (err) { alert(err.message); }
    });
  }

  let searchTimer;
  $('guest-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadGuests(e.target.value), 250);
  });
  // Listeners de filtros de la vista Invitados (color + fechas)
  document.addEventListener('change', (e) => {
    if (!e.target) return;
    if (['guests-color-filter','guests-stage-filter','guests-boleto-filter','guests-bom-filter','guests-scan-from','guests-scan-to','guests-system-filter','guests-module-filter'].includes(e.target.id)) {
      loadGuests($('guest-search').value);
    }
  });
  // Listeners filtros del embudo: modo (semana/mes/ciclo BIT) + fechas custom.
  document.addEventListener('change', (e) => {
    if (!e.target) return;
    if (e.target.id === 'funnel-mode' || e.target.id === 'funnel-from' || e.target.id === 'funnel-to') loadFunnel();
    if (e.target.id === 'funnel-bit-date') loadBitCycleMode();
    if (e.target.id === 'funnel-bom-date') loadBomCycleMode();
  });

  document.addEventListener('click', async (e) => {
    if (!e.target) return;
    // País del sistema (hora y moneda). El nombre en correos y QR es el nombre del sistema.
    if (e.target.dataset && e.target.dataset.action === 'edit-system') {
      try {
        const id = parseInt(e.target.dataset.id, 10);
        const r = await api('/api/systems');
        const sys = (r.systems || []).find((x) => x.id === id);
        if (!sys) return alert('Sistema no encontrado');
        const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const countryOpts = (r.countries || []).map((c) =>
          `<option value="${escHtml(c.code)}" ${c.code === sys.country ? 'selected' : ''}>${esc(c.label)} · ${esc(c.currency)}</option>`).join('');
        openModal(`País · ${sys.nombre}`, `
          <p class="hint" style="margin-top:0;">Los correos y el QR de este sistema salen con su nombre («${esc(sys.nombre)}»); la plataforma en general se llama ${esc(r.platform_name)}.</p>
          <div class="field"><label>País</label>
            <select id="sys-country">${countryOpts}</select>
            <p class="hint" style="margin-top:8px;">Define la hora en que se envían los toques programados por sus líderes y la moneda de los abonos. Los toques ya creados conservan su hora.</p></div>
          <button class="primary" id="sys-save" style="width:100%;">Guardar</button>`);
        $('sys-save').addEventListener('click', async () => {
          try {
            await api(`/api/systems/${id}`, { method: 'PATCH', body: JSON.stringify({ country: $('sys-country').value }) });
            closeModal();
            loadTeam();
          } catch (err) { alert(err.message); }
        });
      } catch (err) { alert(err.message); }
      return;
    }
    // Eliminar sistema desde Mi equipo
    if (e.target.dataset && e.target.dataset.action === 'delete-system') {
      const id = e.target.dataset.id;
      const name = e.target.dataset.name;
      const msg = `¿Eliminar el sistema "${name}"?\n\nLos usuarios, módulos y eventos asignados quedarán SIN sistema (system_id=NULL). Esta acción no se puede deshacer.`;
      if (!confirm(msg)) return;
      try {
        const r = await api(`/api/systems/${id}`, { method: 'DELETE' });
        alert(`✓ Eliminado "${r.deleted}".\nHuérfanos: ${r.orphaned.users} usuarios, ${r.orphaned.modules} módulos, ${r.orphaned.events} eventos.`);
        loadTeam();
      } catch (err) { alert(err.message); }
      return;
    }
    if (e.target.id === 'guests-scan-clear') {
      $('guests-scan-from').value = ''; $('guests-scan-to').value = '';
      loadGuests($('guest-search').value);
    }
  });

  // ============ MESSAGES (registro diario universal) ============
  const ROLE_SHORT = { lider_supremo: 'Líder Supremo', system_leader: 'Líder Sistema', module_leader: 'Líder Módulo', productive_leader: 'Líder Productivo', distributor: 'Profesional Activo' };

  async function loadMessages() {
    // Lista de usuarios visibles para el actor: respeta scope (SL todos, ML su módulo,
    // PL su mesa+sí mismo, distributor solo él). El backend ya aplica scopeUsersClause.
    const usersResp = await api('/api/users');
    const visibleUsers = usersResp.users.filter((u) => u.active);
    visibleUsers.sort((a, b) => {
      if (a.id === me.id) return -1;
      if (b.id === me.id) return 1;
      return a.full_name.localeCompare(b.full_name);
    });

    const sel = $('msg-user');
    sel.innerHTML = visibleUsers.length
      ? visibleUsers.map((u) => {
          const me_tag = u.id === me.id ? ' (yo)' : '';
          const mod = u.module_number ? ` · M${escHtml(u.module_number)}` : '';
          return `<option value="${escHtml(u.id)}">${escHtml(u.full_name)}${me_tag} — ${ROLE_SHORT[u.role] || u.role}${mod}</option>`;
        }).join('')
      : '<option value="">— sin usuarios visibles —</option>';

    // Por defecto: el usuario actual
    sel.value = String(me.id);

    // Fecha por defecto en hora Colombia (UTC-5), no UTC, para que después
    // de las 7pm Colombia no salte al día siguiente.
    $('msg-date').value = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
    await prefillMessageForm();

    const data = await api('/api/messages/totals' + qs(getFilters()));
    $('msg-totals').innerHTML = data.totals.length
      ? data.totals.map((r) => `
          <tr>
            <td>${escHtml(r.full_name)}${r.user_id === me.id ? ' <span class="muted" style="font-size:11px;">(yo)</span>' : ''}</td>
            <td><span class="muted" style="font-size:11px;">${ROLE_SHORT[r.role] || r.role}</span></td>
            <td>${r.module_number ? `M${escHtml(r.module_number)}` : '—'}</td>
            <td><strong>${escHtml(r.total_messages)}</strong></td>
            <td>${r.total_messages_leads || 0}</td>
            <td><strong style="color:var(--teal-400);">${r.total_books || 0}</strong></td>
            <td>${r.total_tiktok_minutes || 0}</td>
            <td>${r.total_tiktok_leads || 0}</td>
            <td><strong style="color:var(--pink);">${r.total_tiktok_books || 0}</strong></td>
            <td>${escHtml(r.days_logged)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="10" class="muted">Sin registros aún.</td></tr>';
  }

  // Resetea inputs y muestra los totales acumulados del usuario+fecha en el hint.
  // Cada submisión es un delta que el backend suma al acumulado del día.
  async function prefillMessageForm() {
    const uid = parseInt($('msg-user').value, 10);
    const date = $('msg-date').value;
    $('msg-count').value = '';
    $('msg-books').value = 0;
    if ($('msg-leads'))  $('msg-leads').value  = 0;
    if ($('tt-minutes')) $('tt-minutes').value = '';
    if ($('tt-leads'))   $('tt-leads').value   = 0;
    if ($('tt-books'))   $('tt-books').value   = 0;
    const msgHint = $('msg-existing');
    const ttHint  = $('tt-existing');
    if (msgHint) msgHint.textContent = '';
    if (ttHint)  ttHint.textContent  = '';
    if (!uid || !date) return;
    try {
      const r = await api(`/api/messages/user/${uid}`);
      const found = (r.messages || []).find((m) => m.date === date);
      if (!found) return;
      if (msgHint) {
        const m = found.messages || found.count || 0;
        const b = found.books || found.books_count || 0;
        const l = found.messages_leads || 0;
        msgHint.textContent = `Ya registrado ese día: ${m} msgs · ${l} leads · ${b} books. Lo que guardes ahora se suma.`;
      }
      if (ttHint) {
        const tm = found.tiktok_minutes || 0;
        const tl = found.tiktok_leads || 0;
        const tb = found.tiktok_books || 0;
        ttHint.textContent = `Ya registrado ese día: ${tm} min · ${tl} leads · ${tb} books. Lo que guardes ahora se suma.`;
      }
    } catch (e) { /* silent */ }
  }
  document.addEventListener('change', (e) => {
    if (e.target && (e.target.id === 'msg-user' || e.target.id === 'msg-date')) prefillMessageForm();
  });

  $('msg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const forUser = parseInt($('msg-user').value, 10);
      const r = await api('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          user_id: forUser,
          date: $('msg-date').value,
          messages: parseInt($('msg-count').value, 10) || 0,
          books: parseInt($('msg-books').value, 10) || 0,
          messages_leads: parseInt(($('msg-leads')||{}).value, 10) || 0,
        }),
      });
      await loadMessages();
      // Si registraste tu propio día, se celebra el avance (racha, XP, logros).
      if (r.gamification && window.MXRacha && forUser === me.id) window.MXRacha.celebrate(r.gamification);
    } catch (err) { alert(err.message); }
  });

  // Form TikTok Live — suma a los campos tiktok_*; mensajes/books quedan intactos.
  if ($('tiktok-form')) {
    $('tiktok-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const forUser = parseInt($('msg-user').value, 10);
        const r = await api('/api/messages', {
          method: 'POST',
          body: JSON.stringify({
            user_id: forUser,
            date: $('msg-date').value,
            tiktok_minutes: parseInt($('tt-minutes').value, 10) || 0,
            tiktok_leads:   parseInt($('tt-leads').value, 10) || 0,
            tiktok_books:   parseInt(($('tt-books')||{}).value, 10) || 0,
          }),
        });
        await loadMessages();
        if (r.gamification && window.MXRacha && forUser === me.id) window.MXRacha.celebrate(r.gamification);
      } catch (err) { alert(err.message); }
    });
  }

  // ============ EVENTS ============
  // ============ SEGUIMIENTO (toques: correos programados por etapa del embudo) ============
  const SEG_DAYS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const SEG_ORDER = [1, 2, 3, 4, 5, 6, 0]; // el picker empieza en lunes
  const segEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const segLocal = (s) => (s ? s.replace('T', ' ') : '—');
  const segDaysLabel = (arr) => arr.slice().sort((a, b) => SEG_ORDER.indexOf(a) - SEG_ORDER.indexOf(b)).map((d) => SEG_DAYS[d]).join(', ');
  const segKey = (t) => `${escHtml(t.audience)}:${escHtml(t.segment || 'upcoming')}`;
  const SEG_HINTS = {
    'bom:upcoming': 'Solo llega a los books asignados al B.O.M que elijas (por su fecha) y que aún no han hecho show. Los registrados para otros B.O.M no reciben nada.',
    'bit_ticket:upcoming': 'Books con boleto (Pago o Abonado) para el próximo B.I.T que aún no hacen show. Se usa la fecha de B.I.T asignada al book; si no tiene, entran los boletos conseguidos desde el B.I.T anterior.',
    'power_talk:upcoming': 'Books que hicieron show al B.I.T desde el Power Talk anterior y aún no pasan al Power Talk.',
    'bom:noshow': 'Books cuyo B.O.M ya pasó y no hicieron show (siguen en Registro). Se les invita al próximo B.O.M; su acceso (QR de registro) sigue activo.',
    'bit_ticket:noshow': 'Books con boleto pagado o abonado cuyo B.I.T ya pasó y no hicieron show. Se les invita al próximo B.I.T.',
    'power_talk:noshow': 'Books que hicieron show al B.I.T pero no llegaron al Power Talk. Se les invita al próximo Power Talk.',
    'bit_ticket:nopago': 'Books que apartaron su boleto del B.I.T pero no lo han pagado. Si ya pagaron y tú actualizaste su etapa, dejan de recibirlo.',
    'bit_ticket:abonado': 'Books que abonaron a su boleto del B.I.T pero aún deben el saldo. Al completar el pago (etapa Boleto Pago) dejan de recibirlo.',
  };
  let cachedToques = [];

  function segToqueStatus(t) {
    if (t.status === 'sending') return ['gold', 'Enviando'];
    if (t.recurring) return t.status === 'scheduled' ? ['green', 'Activo'] : ['gray', 'Detenido'];
    return ({ scheduled: ['gold', 'Programado'], sent: ['green', 'Enviado'], cancelled: ['gray', 'Cancelado'] })[t.status] || ['gray', t.status];
  }
  function segToqueWhen(t) {
    const tiedToBom = t.audience === 'bom' && !t.retarget;
    if (!t.recurring) {
      return `${segLocal(t.send_at_local)}${t.bom_label && tiedToBom ? `<div class="muted" style="font-size:12px;">B.O.M ${segEsc(t.bom_label)}</div>` : ''}`;
    }
    const before = tiedToBom
      ? (t.days_before ? ` · ${escHtml(t.days_before)} día(s) antes del B.O.M` : ' · el mismo día del B.O.M')
      : '';
    const next = t.status === 'scheduled'
      ? `<div class="muted" style="font-size:12px;">Próximo: ${segLocal(t.send_at_local)}${t.bom_label && tiedToBom ? ` (B.O.M ${segEsc(t.bom_label)})` : ''}</div>`
      : '';
    return `Cada ${segDaysLabel(t.weekdays)} a las ${segEsc(t.send_time)}${before}${next}`;
  }
  function segToqueResult(t) {
    if (!t.runs_count) return '—';
    const parts = [`${escHtml(t.sent_count)} correo(s)${t.recurring ? ` en ${escHtml(t.runs_count)} envío(s)` : ''}`];
    if (t.opened_count) parts.push(`${escHtml(t.opened_count)} abrieron`);
    if (t.clicked_count) parts.push(`${escHtml(t.clicked_count)} con clic`);
    let html = parts.join(' · ');
    if (t.failed_count) html += ` · <span style="color:var(--danger-strong);">${escHtml(t.failed_count)} fallido(s)</span>`;
    if (t.problem_count) html += ` · <span style="color:var(--danger-strong);">${escHtml(t.problem_count)} rebote(s)/queja(s)</span>`;
    if (t.skipped_count) html += `<div class="muted" style="font-size:12px;" title="Para no saturar a nadie, a quien ya recibió el máximo de correos en ese lapso se le omite en este envío.">${escHtml(t.skipped_count)} omitido(s) por el tope</div>`;
    return html;
  }

  async function loadSeguimiento() {
    try {
      const { toques } = await api('/api/seguimiento');
      cachedToques = toques;
      $('toques-tbody').innerHTML = toques.length ? toques.map((t) => {
        const [cls, label] = segToqueStatus(t);
        const btn = (a, text) => `<button class="ghost-btn" data-toque-action="${a}" data-id="${escHtml(t.id)}">${text}</button>`;
        const actions = [
          t.status === 'scheduled' ? btn('edit', 'Editar') : '',
          t.status === 'scheduled' ? btn('cancel', t.recurring ? 'Detener' : 'Cancelar') : '',
          t.runs_count ? btn('view', 'Ver envíos') : '',
          t.status === 'cancelled' ? btn('delete', 'Eliminar') : '',
        ].join(' ');
        return `<tr>
          <td><strong>${segEsc(t.name)}</strong><div class="muted" style="font-size:12px;">${segEsc(t.content_label || t.subject)}</div></td>
          <td>${segEsc(t.audience_label)}${t.retarget ? `<div class="muted" style="font-size:12px;">Últimos ${t.window_days || 14} días</div>` : ''}</td>
          <td>${segToqueWhen(t)}</td>
          <td><span class="tag ${cls}">${label}</span></td>
          <td>${segToqueResult(t)}</td>
          <td>${segEsc(t.creator_name)}</td>
          <td>${actions}</td>
        </tr>`;
      }).join('') : '<tr><td colspan="7" class="muted">Aún no hay toques. Crea el primero con "+ Nuevo toque".</td></tr>';
    } catch (err) { handleErr(err); }
    loadSegProblems();
    // Correos a todo el sistema: solo Líder de Sistema (sysmail.js).
    $('sysmail-panel').hidden = me.role !== 'system_leader';
    if (me.role === 'system_leader' && window.MXSysmail) window.MXSysmail.load();
    // Resultados de la prueba A/B y correos suprimidos: solo Líder Supremo.
    const isSupremo = me.role === 'lider_supremo';
    $('seg-ab-panel').hidden = !isSupremo;
    $('seg-supp-panel').hidden = !isSupremo;
    if (isSupremo) { loadSegAnalytics(); loadSegSuppressed(); }
  }

  // ---- Correos con problemas (rebotes y quejas dentro de tu alcance) ----
  async function loadSegProblems() {
    try {
      const { problems } = await api('/api/seguimiento/problems');
      $('seg-problems-panel').hidden = !problems.length;
      $('seg-problems-tbody').innerHTML = problems.map((p) => `<tr>
        <td>${segEsc(p.name)}</td>
        <td>${segEsc(p.email)}</td>
        <td>${segEsc(p.toque_name)}</td>
        <td><span class="tag red">${p.problem === 'spam' ? 'Marcó spam' : 'Rebote'}</span><div class="muted" style="font-size:12px;">${segEsc(p.detail)}</div></td>
        <td>${segLocal(p.at_local)}</td>
        <td>${p.suppressed ? '<span class="tag gray">Ya no recibe toques</span>' : '<span class="muted">Puede reintentarse</span>'}</td>
      </tr>`).join('');
    } catch (err) { $('seg-problems-panel').hidden = true; }
  }

  // ---- Correos suprimidos (Líder Supremo) ----
  const SEG_REASON = { baja: 'Se dio de baja', rebote: 'Correo inválido (rebote)', queja: 'Lo marcó como spam' };
  async function loadSegSuppressed() {
    try {
      const { suppressed } = await api('/api/seguimiento/suppressed');
      $('seg-supp-tbody').innerHTML = suppressed.length ? suppressed.map((s) => `<tr>
        <td>${segEsc(s.email)}</td>
        <td>${segEsc(s.full_name || '—')}</td>
        <td>${segEsc(SEG_REASON[s.reason] || s.reason)}</td>
        <td>${segLocal(s.at_local)}</td>
        <td><button class="ghost-btn" data-reactivate="${segEsc(s.email)}">Reactivar</button></td>
      </tr>`).join('') : '<tr><td colspan="5" class="muted">Ningún correo suprimido.</td></tr>';
    } catch (err) { $('seg-supp-tbody').innerHTML = `<tr><td colspan="5" class="muted">${segEsc(err.message)}</td></tr>`; }
  }
  // Importar rebotes desde el CSV de Resend (Emails → estado «Bounced» → descargar). El archivo se lee aquí en tu navegador:
  // solo se envían los correos rebotados y la fecha, y el servidor decide cuáles se suprimen.
  function parseCsv(text) {
    const rows = []; let row = []; let cell = ''; let q = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else q = false; } else cell += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else if (c !== '\r') cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  $('seg-supp-import').addEventListener('click', () => $('seg-supp-file').click());
  $('seg-supp-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = parseCsv(await file.text()).filter((r) => r.length > 1);
      const head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
      const iTo = head.indexOf('to'); const iEv = head.indexOf('last_event'); const iAt = head.indexOf('created_at');
      if (iTo < 0) return alert('Este archivo no tiene la columna «to». Descarga el CSV desde Resend → Emails (filtro Bounced).');
      const items = rows.filter((r) => iEv < 0 || String(r[iEv] || '').trim().toLowerCase() === 'bounced')
        .map((r) => ({ email: r[iTo], at: iAt >= 0 ? String(r[iAt] || '').trim() : null })).filter((x) => x.email);
      if (!items.length) return alert('No encontré correos rebotados en ese archivo.');
      const post = (dry) => api('/api/seguimiento/suppressed/import', { method: 'POST', body: JSON.stringify({ items, dry_run: dry }) });
      const p = await post(true);
      if (!p.to_suppress) return alert(`No hay nada nuevo que suprimir.\n\nDirecciones en el archivo: ${p.total}\nYa suprimidas: ${p.already}\nRebote temporal (no se suprimen): ${p.temporal}\nYa funcionan después del rebote: ${p.delivered_after}\nNo válidas: ${p.invalid}`);
      if (!confirm(`Se dejarán de enviar correos (toques, comunicados, QR y Distribución) a ${p.to_suppress} direcciones que rebotaron.\n\nDirecciones en el archivo: ${p.total}\nYa suprimidas: ${p.already}\nRebote temporal (se conservan): ${p.temporal}\nYa funcionan después del rebote (se conservan): ${p.delivered_after}\nNo válidas: ${p.invalid}\n\nNo se borra ningún dato. Puedes reactivar cualquiera desde esta lista. ¿Aplicar?`)) return;
      const r = await post(false);
      alert(`Listo: ${r.imported} direcciones suprimidas.`);
      loadSegSuppressed();
    } catch (err) { alert(err.message); }
  });
  $('seg-supp-tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-reactivate]');
    if (!b) return;
    const email = b.dataset.reactivate;
    if (!confirm(`¿Reactivar ${email}? Volverá a recibir toques. Hazlo solo si confirmaste que el correo es válido o la persona lo pidió; si vuelve a rebotar, se suprimirá otra vez.`)) return;
    try {
      await api(`/api/seguimiento/suppressed/${encodeURIComponent(email)}`, { method: 'DELETE' });
      loadSegSuppressed();
      loadSegProblems();
    } catch (err) { alert(err.message); }
  });

  // ---- Resultados de la prueba A/B (Líder Supremo) ----
  async function loadSegAnalytics() {
    try {
      const { presets, stats, min_sample, segments } = await api('/api/seguimiento/analytics');
      const find = (aud, seg, variant, source) => stats.find((s) => s.audience === aud && s.segment === seg && s.variant === variant && s.source === source);
      const pct = (s) => (s && s.rate != null ? `${escHtml(s.rate)}%` : '—');
      const rate = (n, r) => (n ? `${n} <span class="muted">(${r}%)</span>` : '0');
      const note = (s) => {
        if (!s || !s.closed) return '<span class="muted">Sin resultados cerrados</span>';
        if (s.best) return '<span class="tag green">Mejor versión</span>';
        if (!s.reliable) return `<span class="tag gray" title="Se necesitan al menos ${min_sample} envíos cerrados para comparar">Muestra insuficiente (${escHtml(s.closed)}/${min_sample})</span>`;
        return '';
      };
      const reach = (s) => (s ? `<td>${rate(s.opened, s.open_rate)}</td><td>${rate(s.clicked, s.click_rate)}</td>` : '<td></td><td></td>');
      const rows = [];
      Object.keys(segments).forEach((key) => {
        const [aud, seg] = key.split(':');
        const label = segments[key].short;
        presets.filter((p) => p.audience === aud && p.segment === seg).forEach((p) => {
          const ab = find(aud, seg, p.variant, 'ab');
          const manual = find(aud, seg, p.variant, 'manual');
          const state = p.active ? '<span class="tag green">Activa</span>' : '<span class="tag gray">Desactivada</span>';
          rows.push(`<tr${p.active ? '' : ' class="row-inactive"'}>
            <td>${segEsc(label)}</td>
            <td><strong>${segEsc(p.variant)}</strong> · ${segEsc(p.label)}${p.in_ab ? '' : ' <span class="muted">(fuera del A/B)</span>'}</td>
            <td>${p.in_ab ? 'Al azar' : 'Elegida'}</td>
            <td>${ab ? ab.sent : 0}</td><td>${ab ? ab.closed : 0}</td><td>${ab ? ab.shows : 0}</td>
            <td><strong>${pct(ab)}</strong></td>
            ${reach(ab)}
            <td>${note(ab)} ${state}</td>
            <td><button class="ghost-btn" data-preset-toggle="${escHtml(p.id)}" data-active="${p.active ? 1 : 0}">${p.active ? 'Desactivar' : 'Activar'}</button></td>
          </tr>`);
          if (manual) {
            rows.push(`<tr>
              <td>${segEsc(label)}</td>
              <td><strong>${segEsc(p.variant)}</strong> · ${segEsc(p.label)}</td>
              <td>Elegida por el líder <span class="muted">(no cuenta en el A/B)</span></td>
              <td>${escHtml(manual.sent)}</td><td>${escHtml(manual.closed)}</td><td>${escHtml(manual.shows)}</td><td>${pct(manual)}</td>${reach(manual)}<td></td><td></td>
            </tr>`);
          }
        });
        const own = find(aud, seg, 'PROPIO', 'manual');
        if (own) {
          rows.push(`<tr>
            <td>${segEsc(label)}</td><td><strong>Texto propio</strong></td><td>Escrito por el líder</td>
            <td>${escHtml(own.sent)}</td><td>${escHtml(own.closed)}</td><td>${escHtml(own.shows)}</td><td>${pct(own)}</td>${reach(own)}<td></td><td></td>
          </tr>`);
        }
      });
      $('seg-ab-tbody').innerHTML = rows.join('');
    } catch (err) { $('seg-ab-tbody').innerHTML = `<tr><td colspan="11" class="muted">${segEsc(err.message)}</td></tr>`; }
  }

  $('seg-ab-tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-preset-toggle]');
    if (!b) return;
    const turnOn = b.dataset.active !== '1';
    if (!turnOn && !confirm('¿Desactivar esta versión? Dejará de usarse en la prueba A/B y no se podrá elegir; el historial se conserva.')) return;
    try {
      await api(`/api/seguimiento/presets/${b.dataset.presetToggle}`, { method: 'PATCH', body: JSON.stringify({ active: turnOn }) });
      loadSegAnalytics();
    } catch (err) { alert(err.message); }
  });

  $('toques-tbody').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-toque-action]');
    if (!b) return;
    const id = parseInt(b.dataset.id, 10);
    const t = cachedToques.find((x) => x.id === id);
    if (!t) return loadSeguimiento(); // lista desactualizada: recargar
    try {
      if (b.dataset.toqueAction === 'edit') return openToqueModal(t);
      if (b.dataset.toqueAction === 'view') return openToqueDetail(id);
      if (b.dataset.toqueAction === 'cancel') {
        const msg = t.recurring
          ? `¿Detener el toque repetitivo "${escHtml(t.name)}"? No se enviarán más correos.`
          : `¿Cancelar el toque "${escHtml(t.name)}"? No se enviará ningún correo.`;
        if (!confirm(msg)) return;
        await api(`/api/seguimiento/${id}/cancel`, { method: 'POST' });
      }
      if (b.dataset.toqueAction === 'delete') {
        if (!confirm(`¿Eliminar el toque "${t.name}"?`)) return;
        await api(`/api/seguimiento/${id}`, { method: 'DELETE' });
      }
      loadSeguimiento();
    } catch (err) { alert(err.message); loadSeguimiento(); }
  });

  $('new-toque').addEventListener('click', () => openToqueModal(null));

  async function openToqueDetail(id) {
    try {
      const { toque, envios } = await api(`/api/seguimiento/${id}`);
      const yes = (n) => (n ? `<span class="tag green">Sí${n > 1 ? ` (${n})` : ''}</span>` : '<span class="muted">—</span>');
      const rows = envios.length ? envios.map((e) => {
        const state = e.status === 'sent' ? '<span class="tag green">Enviado</span>'
          : e.status === 'failed' ? `<span class="tag red" title="${segEsc(e.error || '')}">Falló</span>`
          : '<span class="tag gray">Pendiente</span>';
        const problem = e.complained_at ? ' <span class="tag red">Marcó spam</span>'
          : e.bounced_at ? ` <span class="tag red">${e.bounce_type === 'Permanent' ? 'Rebote definitivo' : 'Rebote temporal'}</span>` : '';
        return `<tr>
          <td>${segEsc(e.full_name)}<div class="muted" style="font-size:12px;">${segEsc(e.email)}</div></td>
          <td>${segEsc(e.occurrence)}</td>
          <td>${e.variant ? segEsc(e.variant) : '<span class="muted">Propio</span>'}</td>
          <td>${state}${problem}</td>
          <td>${yes(e.delivered_at ? 1 : 0)}</td>
          <td>${yes(e.open_count)}</td>
          <td>${yes(e.click_count)}</td>
        </tr>`;
      }).join('')
        : '<tr><td colspan="7" class="muted">Este toque no ha tenido destinatarios (ningún book en ese grupo dentro de tu alcance).</td></tr>';
      openModal(toque.name, `
        <p class="hint" style="margin-top:0;">${segEsc(toque.audience_label)} · últimos envíos (hasta 500). "Entregado", "Abrió" y "Clic" los reporta el proveedor de correo; las aperturas son orientativas porque algunos programas de correo las ocultan o las simulan.</p>
        <div class="table-wrap"><table class="table"><thead><tr><th>Book</th><th>Fecha</th><th>Versión</th><th>Estado</th><th>Entregado</th><th>Abrió</th><th>Clic</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    } catch (err) { alert(err.message); }
  }

  // Crear (t = null) o editar un toque programado. Al editar, el grupo no cambia.
  async function openToqueModal(t) {
    let meta;
    try { meta = await api('/api/seguimiento/meta'); }
    catch (err) { return alert(err.message); }
    const segOf = (k) => meta.segments.find((s) => s.key === k);
    const presetsOf = (k) => { const s = segOf(k); return meta.presets.filter((p) => p.audience === s.audience && p.segment === s.segment); };
    const abOf = (k) => presetsOf(k).filter((p) => p.in_ab);
    const boms = meta.boms.slice();
    if (t && t.bom_date && !t.recurring && !boms.some((b) => b.bom_date === t.bom_date)) {
      boms.push({ bom_date: t.bom_date, label: t.bom_label, books: 0 });
    }

    const segOption = (s) => {
      if (s.key === 'bom:upcoming') return `<option value="${s.key}">${segEsc(s.label)}</option>`;
      if (!s.event) return `<option value="${s.key}" disabled>${segEsc(s.label)} · (no hay evento activo en Eventos)</option>`;
      const n = s.count != null ? ` · ${escHtml(s.count)} book(s) hoy` : '';
      return `<option value="${s.key}">${segEsc(s.label)}${n}</option>`;
    };
    const segOpts = `
      <optgroup label="Recordatorio del próximo evento">${meta.segments.filter((s) => !s.retarget).map(segOption).join('')}</optgroup>
      <optgroup label="Retargeting (quienes no llegaron o no han pagado)">${meta.segments.filter((s) => s.retarget).map(segOption).join('')}</optgroup>`;
    const bomOpts = boms.length
      ? boms.map((b) => `<option value="${b.bom_date}">${segEsc(b.label)} · ${b.books} book(s)</option>`).join('')
      : '<option value="">— no hay B.O.M con books pendientes —</option>';
    const caps = meta.caps || { reminder: { hours: 48, max: 3 }, retarget: { hours: 24, max: 2 } };
    // Hora según el país del sistema de quien crea el toque (un toque ya creado conserva su hora).
    const tzLabel = meta.brand ? `hora de ${escHtml(meta.brand.country_label)}` : 'hora Colombia';
    // "Responder a": el correo sale desde noreply@, pero si el book responde, le llega al líder.
    const reply = meta.reply || { my_email: null, can_route: false };
    const ownToque = !t || t.created_by === me.id;
    const creatorLabel = ownToque ? `Mi correo${reply.my_email ? ` (${escHtml(reply.my_email)})` : ''}` : 'El correo de quien creó el toque';
    const noEmailWarn = ownToque && !reply.my_email
      ? '<p class="hint" style="margin-top:8px;color:var(--warning-strong);">Tu usuario no tiene correo: agrégalo en Mi Perfil o las respuestas no le llegarán a nadie.</p>' : '';
    const replyField = reply.can_route
      ? `<div class="field"><label for="tq-reply">Si el book responde, la respuesta llega a</label>
          <select id="tq-reply">
            <option value="creator">${creatorLabel}</option>
            <option value="module_leader">El líder de módulo de cada book</option>
          </select>
          <p class="hint" id="tq-reply-hint" style="margin-top:8px;"></p>${noEmailWarn}</div>`
      : `<div class="field"><label>Si el book responde, la respuesta llega a</label>
          <p class="hint" style="margin-top:0;">${creatorLabel}. El correo sale con el nombre de tu sistema; al darle «Responder», le escribe a ese correo.</p>${noEmailWarn}</div>`;

    openModal(t ? 'Editar toque' : 'Nuevo toque', `
      <div class="field"><label>¿A quién va dirigido?</label><select id="tq-audience">${segOpts}</select>
        <p class="hint" id="tq-aud-hint" style="margin-top:8px;"></p></div>

      <div class="field" id="tq-window-wrap" hidden><label>¿Hasta cuántos días atrás?</label>
        <select id="tq-window">${meta.window_options.map((d) => `<option value="${d}">Últimos ${d} días${d === 14 ? ' (recomendado)' : ''}</option>`).join('')}</select>
        <p class="hint" style="margin-top:8px;">Solo entran los books cuyo evento o boleto fue dentro de ese lapso; los más antiguos no reciben nada.</p></div>

      <div class="field"><button class="ghost-btn" id="tq-preview-btn" type="button">Ver destinatarios de hoy</button>
        <div id="tq-recipients" class="preset-preview" hidden style="margin-top:8px;"></div></div>

      <div class="field"><label>¿Cuándo se envía?</label>
        <select id="tq-mode"><option value="once">Una sola vez</option><option value="recurring">Repetir cada semana</option></select></div>

      <div id="tq-once">
        <div class="field" id="tq-bom-wrap"><label>B.O.M al que va dirigido</label><select id="tq-bom">${bomOpts}</select></div>
        <div class="field"><label>Fecha y hora de envío (<span class="tq-tz-label">hora Colombia</span>)</label><input type="datetime-local" id="tq-send" /></div>
      </div>

      <div id="tq-rec" hidden>
        <div class="field"><label>Días de envío</label>
          <div class="day-picker" id="tq-days">${SEG_ORDER.map((d) => `<button type="button" class="day-chip" data-day="${d}">${SEG_DAYS[d]}</button>`).join('')}</div></div>
        <div class="field"><label>Hora de envío (<span class="tq-tz-label">hora Colombia</span>)</label><input type="time" id="tq-time" value="09:00" /></div>
        <div class="field" id="tq-before-wrap"><label>Cuándo, respecto al B.O.M</label>
          <select id="tq-before"><option value="0">El mismo día del B.O.M</option><option value="1">1 día antes</option><option value="2">2 días antes</option><option value="3">3 días antes</option></select></div>
        <p class="hint" id="tq-rec-hint" style="margin-top:0;"></p>
      </div>

      <div class="field"><label>Datos del evento (aparecen en el correo)</label>
        <div class="form-row form-row--duo" style="grid-template-columns:1fr 1fr;gap:8px;">
          <input type="time" id="tq-ev-hora" aria-label="Hora del evento" />
          <input type="text" id="tq-ev-dur" maxlength="60" placeholder="Duración (ej. 2 horas)" aria-label="Duración" />
        </div>
        <input type="text" id="tq-ev-lugar" maxlength="200" placeholder="Lugar o enlace (ej. Auditorio, Cra 43A #1-50)" style="margin-top:8px;" aria-label="Lugar" />
        <p class="hint" id="tq-evdate" style="margin-top:8px;"></p>
      </div>

      <div class="field" id="tq-pago-wrap" hidden><label>Datos de pago (opcional)</label>
        <input type="text" id="tq-ev-pago" maxlength="300" placeholder="Ej. Nequi 300 000 0000 a nombre de tu sistema" aria-label="Datos de pago" />
        <p class="hint" style="margin-top:8px;">Si lo dejas vacío, esa línea no aparece en el correo. El correo siempre aclara: «si ya lo pagaste, ignora este correo».</p></div>

      <div class="field"><label>¿Qué correo envías?</label>
        <select id="tq-content">
          <option value="ab">Prueba A/B: el sistema reparte las versiones al azar (recomendado)</option>
          <option value="preset">Elegir una versión preestablecida</option>
          <option value="custom">Escribir el mío</option>
        </select></div>

      <div id="tq-ab-wrap">
        <p class="hint" style="margin-top:0;">Cada persona recibe una de las versiones, repartidas en partes iguales. Así se mide cuál funciona mejor. Ninguna da a entender que el correo reserva el lugar.</p>
        <details id="tq-ab-details"><summary class="muted" style="cursor:pointer;margin-bottom:8px;">Ver las versiones</summary><div id="tq-ab-list"></div></details>
      </div>
      <div id="tq-preset-wrap" hidden>
        <div class="field"><label>Versión</label><select id="tq-preset"></select></div>
        <div class="preset-preview" id="tq-preview"></div>
      </div>
      <div id="tq-custom-wrap" hidden>
        <div class="field"><label>Asunto</label><input type="text" id="tq-subject" maxlength="200" placeholder="Ej. {nombre}, te esperamos" /></div>
        <div class="field"><label>Texto del correo</label><textarea id="tq-body" rows="6" maxlength="5000" placeholder="Escribe aquí tu mensaje…"></textarea></div>
        <p class="hint" id="tq-vars" style="margin-top:0;"></p>
      </div>

      <p class="hint" id="tq-cap-hint"></p>
      ${replyField}
      <div class="field"><label>Nombre del toque (solo para ti)</label><input type="text" id="tq-name" maxlength="120" placeholder="Ej. Recordatorio B.O.M" /></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
        <button class="primary" id="tq-save" style="flex:1;">${t ? 'Guardar cambios' : 'Guardar toque'}</button>
        <button class="ghost-btn" id="tq-test" type="button">Enviarme una prueba</button>
      </div>`);

    $$('.tq-tz-label').forEach((el) => { el.textContent = tzLabel; });
    const setDays = (arr) => $$('#tq-days .day-chip').forEach((b) => b.classList.toggle('on', arr.includes(parseInt(b.dataset.day, 10))));
    const getDays = () => $$('#tq-days .day-chip.on').map((b) => parseInt(b.dataset.day, 10));
    let lastDefaultHora = '';

    function refresh() {
      const key = $('tq-audience').value;
      const seg = segOf(key);
      const audience = seg.audience;
      const retarget = seg.retarget;
      const tiedToBom = key === 'bom:upcoming';
      const withPayment = seg.segment === 'nopago' || seg.segment === 'abonado';
      const recurring = $('tq-mode').value === 'recurring';
      $('tq-once').hidden = recurring;
      $('tq-rec').hidden = !recurring;
      $('tq-bom-wrap').hidden = !tiedToBom;
      $('tq-before-wrap').hidden = !tiedToBom;
      $('tq-window-wrap').hidden = !retarget;
      $('tq-pago-wrap').hidden = !withPayment;
      $('tq-recipients').hidden = true;
      let audHint = SEG_HINTS[key] || '';
      if (key === 'bit_ticket:abonado') {
        // El correo calcula cuánto le falta a cada persona: precio del boleto del sistema menos lo abonado.
        const priceTxt = meta.ticket_price && meta.brand
          ? new Intl.NumberFormat('es', { style: 'currency', currency: meta.brand.currency, maximumFractionDigits: 0 }).format(meta.ticket_price) : null;
        audHint += priceTxt
          ? ` El correo dirá exactamente cuánto le falta a cada persona (boleto de ${priceTxt} menos lo que ya abonó).`
          : ' Para que el correo diga cuánto le falta a cada persona, el Líder de Sistema debe configurar el precio del boleto en «Administración del sistema»; mientras tanto esa línea se omite.';
      }
      $('tq-aud-hint').textContent = audHint;
      $('tq-rec-hint').textContent = tiedToBom
        ? 'Se enviará por cada B.O.M activo en Eventos que caiga en los días elegidos, solo a los books asignados a ese B.O.M que aún no hayan hecho show. Si un B.O.M no tiene books, no se envía nada.'
        : retarget
          ? 'Cada vez que llegue la hora se enviará a quienes cumplan el grupo en ese momento. Quien ya avanzó (o se recuperó) deja de recibirlo.'
          : 'Cada vez que llegue la hora, se enviará a los books de esa etapa que llegaron desde el evento anterior y siguen sin avanzar. Quien ya avanzó deja de recibirlo.';
      $('tq-cap-hint').textContent = retarget
        ? `Para no saturar: cada persona recibe como máximo ${escHtml(caps.retarget.max)} correos de retargeting cada ${escHtml(caps.retarget.hours)} h, sumando todos tus toques. Si ya llegó al máximo, se le omite en ese envío.`
        : `Para no saturar: cada persona recibe como máximo ${escHtml(caps.reminder.max)} recordatorios cada ${escHtml(caps.reminder.hours)} h, sumando todos los toques. Si ya llegó al máximo, se le omite en ese envío.`;
      // En B.O.M (recordatorio) los días se limitan a los del B.O.M activo en Eventos; sugerimos todos ellos.
      const evDays = tiedToBom ? (meta.event_days.bom || []) : [];
      $$('#tq-days .day-chip').forEach((b) => {
        const off = evDays.length > 0 && !evDays.includes(parseInt(b.dataset.day, 10));
        b.classList.toggle('off', off);
        if (off) b.classList.remove('on');
      });
      if (recurring && tiedToBom && !getDays().length) setDays(evDays.length ? evDays : [2, 4, 6]);

      // Hora y fecha sugeridas del evento (de la sección Eventos).
      const def = meta.event_defaults[audience];
      const hora = $('tq-ev-hora');
      if (def && def.time && (!hora.value || hora.value === lastDefaultHora)) hora.value = def.time;
      lastDefaultHora = (def && def.time) || '';
      $('tq-evdate').textContent = tiedToBom
        ? 'La fecha del B.O.M sale del B.O.M que elijas arriba.'
        : (def ? `Fecha del próximo evento (según Eventos): ${escHtml(def.date_label)}.` : 'No hay un evento activo en Eventos para esta etapa; los correos que usan la fecha no se podrán guardar.');

      // Contenido: A/B solo si hay 2+ versiones activas; "preset" lista las versiones del grupo.
      const abOk = abOf(key).length >= 2;
      const optAb = $('tq-content').querySelector('option[value="ab"]');
      optAb.disabled = !abOk;
      if (!abOk && $('tq-content').value === 'ab') $('tq-content').value = 'preset';
      const mode = $('tq-content').value;
      const sel = $('tq-preset');
      const keep = sel.value;
      sel.innerHTML = presetsOf(key).map((p) =>
        `<option value="${p.id}">Versión ${segEsc(p.variant)} · ${segEsc(p.label)}</option>`).join('');
      // Si la versión del toque se desactivó después de crearlo, se conserva como opción.
      if (t && t.preset_id && segKey(t) === key && !presetsOf(key).some((p) => p.id === t.preset_id)) {
        sel.insertAdjacentHTML('beforeend', `<option value="${t.preset_id}">${segEsc(t.content_label || 'Versión actual')} (desactivada)</option>`);
      }
      if (keep && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
      const chosen = presetsOf(key).find((p) => String(p.id) === sel.value);
      $('tq-preview').textContent = chosen ? `Asunto: ${chosen.subject}\n\n${chosen.body}` : '';
      $('tq-ab-list').innerHTML = abOf(key).map((p) =>
        `<div style="margin-bottom:10px;"><strong>Versión ${segEsc(p.variant)} · ${segEsc(p.label)}</strong>
         <div class="preset-preview">${segEsc(`Asunto: ${p.subject}\n\n${p.body}`)}</div></div>`).join('');
      $('tq-ab-wrap').hidden = mode !== 'ab';
      $('tq-preset-wrap').hidden = mode !== 'preset';
      $('tq-custom-wrap').hidden = mode !== 'custom';
      $('tq-vars').innerHTML = `Puedes usar: ${seg.vars.map((v) => `<code>{${v}}</code>`).join(' ')}. El correo incluye un enlace para darse de baja.`;
    }
    $('tq-audience').addEventListener('change', refresh);
    $('tq-window').addEventListener('change', () => { $('tq-recipients').hidden = true; });
    $('tq-bom').addEventListener('change', () => { $('tq-recipients').hidden = true; });
    $('tq-mode').addEventListener('change', refresh);
    $('tq-content').addEventListener('change', refresh);
    $('tq-preset').addEventListener('change', refresh);
    $('tq-days').addEventListener('click', (e) => {
      const b = e.target.closest('.day-chip');
      if (b && !b.classList.contains('off')) b.classList.toggle('on');
    });

    // Valores iniciales / edición (asignados por JS para no tener que escapar atributos).
    if (t) {
      $('tq-audience').value = segKey(t);
      $('tq-mode').value = t.recurring ? 'recurring' : 'once';
      $('tq-audience').disabled = true;
      $('tq-mode').disabled = true;
      $('tq-window').value = String(t.window_days || 14);
      $('tq-name').value = t.name;
      if ($('tq-reply')) $('tq-reply').value = t.reply_mode || 'creator';
      $('tq-content').value = t.content_mode;
      $('tq-ev-hora').value = t.ev_hora || '';
      $('tq-ev-dur').value = t.ev_duracion || '';
      $('tq-ev-lugar').value = t.ev_lugar || '';
      $('tq-ev-pago').value = t.ev_pago || '';
      $('tq-subject').value = t.content_mode === 'custom' ? t.subject : '';
      $('tq-body').value = t.content_mode === 'custom' ? t.body : '';
      if (t.recurring) {
        setDays(t.weekdays);
        $('tq-time').value = t.send_time;
        $('tq-before').value = String(t.days_before || 0);
      } else {
        if (t.bom_date && segKey(t) === 'bom:upcoming') $('tq-bom').value = t.bom_date;
        $('tq-send').value = t.send_at_local;
      }
      refresh();
      if (t.content_mode === 'preset' && t.preset_id) { $('tq-preset').value = String(t.preset_id); refresh(); }
    } else {
      $('tq-window').value = '14';
      const tomorrow = new Date(Date.now() - 5 * 3600e3 + 24 * 3600e3).toISOString().slice(0, 10);
      $('tq-send').value = `${tomorrow}T09:00`;
      // Primer grupo disponible (el de B.O.M recordatorio por defecto; si no, el primero con evento activo).
      const first = [...$('tq-audience').options].find((o) => !o.disabled);
      if (first) $('tq-audience').value = first.value;
      refresh();
    }

    const replyHint = () => {
      if (!$('tq-reply-hint')) return;
      $('tq-reply-hint').textContent = $('tq-reply').value === 'module_leader'
        ? 'Cada book podrá responderle al líder del módulo de quien lo invitó. Si ese módulo no tiene líder con correo, le llega al líder del sistema.'
        : 'El correo sale con el nombre de tu sistema; al darle «Responder», el book te escribe a ti.';
    };
    if ($('tq-reply')) { $('tq-reply').addEventListener('change', replyHint); replyHint(); }

    const payload = () => {
      const key = $('tq-audience').value;
      const seg = segOf(key);
      const content = $('tq-content').value;
      const p = {
        audience: seg.audience, segment: seg.segment, mode: $('tq-mode').value, name: $('tq-name').value.trim(),
        content_mode: content,
        ev_hora: $('tq-ev-hora').value, ev_lugar: $('tq-ev-lugar').value.trim(), ev_duracion: $('tq-ev-dur').value.trim(),
      };
      if ($('tq-reply')) p.reply_mode = $('tq-reply').value;
      if (seg.retarget) p.window_days = parseInt($('tq-window').value, 10);
      if (seg.segment === 'nopago' || seg.segment === 'abonado') p.ev_pago = $('tq-ev-pago').value.trim();
      if (content === 'custom') { p.subject = $('tq-subject').value.trim(); p.body = $('tq-body').value.trim(); }
      if (content === 'preset') p.preset_id = parseInt($('tq-preset').value, 10);
      if (p.mode === 'once') {
        p.send_at_local = $('tq-send').value;
        if (key === 'bom:upcoming') p.bom_date = $('tq-bom').value;
      } else {
        p.weekdays = getDays();
        p.send_time = $('tq-time').value;
        if (key === 'bom:upcoming') p.days_before = parseInt($('tq-before').value, 10);
      }
      return p;
    };

    $('tq-preview-btn').addEventListener('click', async () => {
      const key = $('tq-audience').value;
      const seg = segOf(key);
      const box = $('tq-recipients');
      box.hidden = false;
      box.textContent = 'Buscando…';
      try {
        const r = await api('/api/seguimiento/preview', {
          method: 'POST',
          body: JSON.stringify({
            audience: seg.audience, segment: seg.segment,
            window_days: seg.retarget ? parseInt($('tq-window').value, 10) : undefined,
            bom_date: key === 'bom:upcoming' ? $('tq-bom').value : undefined,
          }),
        });
        if (!r.total) { box.textContent = 'Hoy no hay ningún book en este grupo dentro de tu alcance. Si el toque es repetitivo, se revisa de nuevo cada vez que llegue la hora.'; return; }
        const lines = r.recipients.map((x) => `• ${escHtml(x.name)}${x.detail ? ` — ${escHtml(x.detail)}` : ''}`);
        box.textContent = `${r.total} book(s) recibirían el correo hoy${r.total > r.recipients.length ? ` (se muestran ${r.recipients.length})` : ''}. La lista final se calcula al momento del envío.\n\n${lines.join('\n')}`;
      } catch (err) { box.textContent = err.message; }
    });

    $('tq-test').addEventListener('click', async () => {
      const p = payload();
      try {
        const r = await api('/api/seguimiento/test', {
          method: 'POST',
          body: JSON.stringify({
            audience: p.audience, segment: p.segment, content_mode: p.content_mode, preset_id: p.preset_id,
            subject: p.subject, body: p.body, bom_date: $('tq-bom').value || '',
            ev_hora: p.ev_hora, ev_lugar: p.ev_lugar, ev_duracion: p.ev_duracion, ev_pago: p.ev_pago,
            window_days: p.window_days,
          }),
        });
        alert(`Prueba enviada a ${r.sent_to}${r.count > 1 ? ` (${r.count} correos, uno por versión)` : ''}.`);
      } catch (err) { alert(err.message); }
    });
    $('tq-save').addEventListener('click', async () => {
      try {
        await api(t ? `/api/seguimiento/${t.id}` : '/api/seguimiento', {
          method: t ? 'PATCH' : 'POST',
          body: JSON.stringify(payload()),
        });
        closeModal();
        loadSeguimiento();
      } catch (err) { alert(err.message); }
    });
  }

async function loadEvents() {
    const data = await api('/api/events');
    stageLabels = data.stage_labels || stageLabels;
    scannableStages = data.scannable_stages || [];
    $('events-tbody').innerHTML = data.events.map((ev) => {
      const recurrence = ev.recurrence_type === 'weekly' && ev.recurrence_days
        ? `<span class="tag gold">↻ ${ev.recurrence_days_label || ev.recurrence_days}</span>`
        : `<span class="tag gray">Una vez · ${escHtml(ev.date)}</span>`;
      return `
        <tr class="${ev.active ? '' : 'row-inactive'}">
          <td><strong>${escHtml(ev.name)}</strong></td>
          <td><span class="tag ${ev.active ? 'gold' : 'gray'}">${stageLabels[ev.stage_target] || ev.stage_target}</span></td>
          <td>${recurrence}</td>
          <td><span class="tag ${ev.active ? 'green' : 'gray'}">${ev.active ? 'Activo' : 'Inactivo'}</span></td>
          <td>
            <button class="ghost-btn" data-action="edit-event" data-id="${escHtml(ev.id)}">Editar</button>
            <button class="ghost-btn" style="margin-left:6px;" data-action="toggle-event" data-id="${escHtml(ev.id)}" data-active="${escHtml(ev.active)}">${ev.active ? 'Desactivar' : 'Reactivar'}</button>
            ${ev.active || me.role !== 'system_leader' ? '' : `<button class="ghost-btn" style="margin-left:6px;color:var(--red-1);border-color:rgba(220,90,100,0.3);" data-action="delete-event" data-id="${ev.id}" data-name="${escHtml(ev.name)}">Eliminar</button>`}
          </td>
        </tr>
      `;
    }).join('');
    $('events-tbody').querySelectorAll('[data-action=toggle-event]').forEach((b) => {
      b.addEventListener('click', async () => {
        await api(`/api/events/${b.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ active: b.dataset.active !== '1' }) });
        loadEvents();
      });
    });
    $('events-tbody').querySelectorAll('[data-action=delete-event]').forEach((b) => {
      b.addEventListener('click', async () => {
        const ev = data.events.find((x) => x.id == b.dataset.id);
        const isGlobal = ev && ev.system_id == null;
        const confirmMsg = isGlobal
          ? `"${b.dataset.name}" es un evento global (compartido con otros sistemas). Se quitará solo de TU vista — no se borra para los demás. ¿Continuar?`
          : `¿Eliminar permanentemente "${b.dataset.name}"?`;
        if (!confirm(confirmMsg)) return;
        const result = await api(`/api/events/${b.dataset.id}`, { method: 'DELETE' });
        if (result && result.hidden_only) alert('Evento quitado de tu vista (sigue existiendo para otros sistemas).');
        loadEvents();
      });
    });
    $('events-tbody').querySelectorAll('[data-action=edit-event]').forEach((b) => {
      b.addEventListener('click', () => openEventEditor(data.events.find((x) => x.id == b.dataset.id)));
    });
  }

  const DAYS_OPTIONS = [
    { val: 'monday', label: 'Lunes' },
    { val: 'tuesday', label: 'Martes' },
    { val: 'wednesday', label: 'Miércoles' },
    { val: 'thursday', label: 'Jueves' },
    { val: 'friday', label: 'Viernes' },
    { val: 'saturday', label: 'Sábado' },
    { val: 'sunday', label: 'Domingo' },
  ];

  function openEventEditor(ev) {
    const isEdit = !!ev;
    const stages = scannableStages.map((s) =>
      `<option value="${s}" ${ev && ev.stage_target === s ? 'selected' : ''}>${stageLabels[s]}</option>`
    ).join('');
    const recDays = ev && ev.recurrence_days ? ev.recurrence_days.split(',') : [];
    const dayCheckboxes = DAYS_OPTIONS.map((d) =>
      `<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ivory-soft);text-transform:none;letter-spacing:normal;margin:4px 0;">
        <input type="checkbox" name="rec-day" value="${escHtml(d.val)}" ${recDays.includes(d.val) ? 'checked' : ''} style="width:auto;margin:0;" /> ${escHtml(d.label)}
      </label>`).join('');

    openModal(isEdit ? 'Editar evento' : 'Nuevo evento', `
      <div class="field"><label>Nombre</label><input id="ne-name" value="${ev ? ev.name.replace(/"/g, '&quot;') : ''}" /></div>
      <div class="field"><label>Etapa objetivo</label><select id="ne-stage">${stages}</select></div>
      <div class="field"><label>Tipo</label>
        <select id="ne-type">
          <option value="weekly" ${!ev || ev.recurrence_type === 'weekly' ? 'selected' : ''}>Recurrente semanal</option>
          <option value="one_time" ${ev && ev.recurrence_type === 'one_time' ? 'selected' : ''}>Una vez</option>
        </select>
      </div>
      <div class="field" id="ne-rec-days-wrap"><label>Días de la semana</label>
        <div style="background:rgba(var(--sunk-rgb), calc(0.4 * var(--sunk-k)));padding:10px 14px;border-radius:8px;border:1px solid var(--line);">${dayCheckboxes}</div>
      </div>
      <div class="field" id="ne-date-wrap"><label>Fecha (referencia)</label><input id="ne-date" type="date" value="${ev ? ev.date : ''}" /></div>
      <div class="field"><label>Hora real (opcional)</label><input id="ne-time" type="time" value="${ev && ev.event_time ? ev.event_time : ''}" />
        <div class="hint" style="margin-top:4px;">Se muestra tal cual a los invitados (ej. en el link de registro de B.O.M). Sin hora, no se puede saber si la ocurrencia de hoy ya pasó.</div>
      </div>
      <div class="field" id="ne-wgs-wrap" style="display:none;"><label>Sesión WG (1-9, opcional)</label>
        <input id="ne-wgs" type="number" min="1" max="9" placeholder="Ej. 1 para PT/WG1, 2 para WG2..." value="${ev && ev.wg_session ? ev.wg_session : ''}" />
        <div class="hint" style="margin-top:4px;">WG1 incluye automáticamente los escaneos de Plan de Trabajo del mismo día.</div>
      </div>
      <p class="hint" style="margin: 0 0 14px;">FIRMADO no aparece — es un cambio manual desde Invitados.</p>
      <button class="primary" id="save-event">${isEdit ? 'Guardar cambios' : 'Crear'}</button>
    `);

    function syncWgsField() {
      const stg = $('ne-stage').value;
      $('ne-wgs-wrap').style.display = (stg === 'WORKING_GROUP' || stg === 'PLAN_TRABAJO') ? '' : 'none';
    }
    syncWgsField();
    $('ne-stage').addEventListener('change', syncWgsField);

    if (!ev) $('ne-date').valueAsDate = new Date();

    function syncTypeFields() {
      const type = $('ne-type').value;
      $('ne-rec-days-wrap').style.display = type === 'weekly' ? '' : 'none';
    }
    syncTypeFields();
    $('ne-type').addEventListener('change', syncTypeFields);

    $('save-event').addEventListener('click', async () => {
      try {
        const days = Array.from(document.querySelectorAll('input[name=rec-day]:checked')).map((c) => c.value);
        const stg = $('ne-stage').value;
        const wgsRaw = $('ne-wgs') ? $('ne-wgs').value : '';
        const body = {
          name: $('ne-name').value,
          stage_target: stg,
          date: $('ne-date').value,
          recurrence_type: $('ne-type').value,
          recurrence_days: $('ne-type').value === 'weekly' ? (days.join(',') || null) : null,
          wg_session: (stg === 'WORKING_GROUP' || stg === 'PLAN_TRABAJO') && wgsRaw ? parseInt(wgsRaw, 10) : null,
          event_time: $('ne-time').value || null,
        };
        if (isEdit) {
          await api(`/api/events/${ev.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        } else {
          await api('/api/events', { method: 'POST', body: JSON.stringify(body) });
        }
        closeModal(); loadEvents();
      } catch (err) { alert(err.message); }
    });
  }

  $('new-event').addEventListener('click', () => openEventEditor(null));

  // ============ ALERTAS (viven dentro de Resumen) ============
  const ALERT_BUCKETS = ['no_messages_48h', 'near_two_weeks_bit', 'two_weeks_wg'];

  async function loadAlerts() {
    try {
      const data = await api('/api/alerts');
      ALERT_BUCKETS.forEach((b) => {
        const items = data.alerts.filter((a) => a.type === b);
        $(`ac-${b}`).textContent = items.length;
        $(`al-${b}`).innerHTML = items.length
          ? items.map(renderAlertItem).join('')
          : '<div class="alert-empty">Sin alertas en este bucket.</div>';
      });
      updateAlertBadge(data.total);
    } catch (err) { handleErr(err); }
  }

  function renderAlertItem(a) {
    const since = a.since
      ? `<span class="alert-since">desde ${String(a.since).slice(0, 16)}</span>`
      : '';
    return `<div class="alert-item">${escHtml(a.message)}${since}</div>`;
  }

  async function refreshAlertBadge() {
    try {
      const data = await api('/api/alerts');
      updateAlertBadge(data.total);
    } catch (e) { /* silent */ }
  }
  function updateAlertBadge(n) {
    const el = $('alerts-badge');
    if (!el) return;
    el.textContent = n;
    el.hidden = !n;
  }

  // ============ SCANNER (integrado al dashboard) ============
  let scCodeReader = null;
  let scActiveStream = null;
  let scLocked = false;
  const scRecent = []; // sesión actual
  let scPending = null; // guest previewed, esperando confirmación

  const DAY_KEYS = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];

  async function loadScanner() {
    try {
      // Todos los eventos activos. Marcamos cuáles ocurren hoy.
      const data = await api('/api/events?active_only=true');
      const events = (data.events || []).filter((e) => e.stage_target !== 'FIRMADO');
      const sel = $('sc-event');
      if (!events.length) {
        sel.innerHTML = '<option value="">— sin eventos activos —</option>';
        $('sc-event-stage').textContent = '—';
        $('sc-event-date').textContent = '';
      } else {
        const todayKey = DAY_KEYS[new Date().getDay()];
        const isToday = (ev) => {
          if (ev.recurrence_type === 'weekly' && ev.recurrence_days) {
            return ev.recurrence_days.split(',').map((s) => s.trim().toLowerCase()).includes(todayKey);
          }
          return ev.date === localNow().toISOString().slice(0, 10);
        };
        // Ordena: primero los de hoy, después el resto
        events.sort((a, b) => Number(isToday(b)) - Number(isToday(a)));
        sel.innerHTML = events.map((ev) => {
          const today = isToday(ev);
          const recurLabel = ev.recurrence_days_label || (ev.recurrence_type === 'one_time' ? ev.date : '');
          const flag = today ? ' · 🟢 HOY' : '';
          return `<option value="${escHtml(ev.id)}" data-stage="${escHtml(ev.stage_target)}" data-recur="${recurLabel}" data-today="${today ? '1' : '0'}">${escHtml(ev.name)} — ${recurLabel}${flag}</option>`;
        }).join('');
        // Selecciona el primero de hoy si lo hay
        const firstToday = events.find(isToday);
        if (firstToday) sel.value = String(firstToday.id);
        updateScannerEventMeta();
      }
      await refreshScannerCount();
      renderRecent();
    } catch (err) { handleErr(err); }
  }

  function updateScannerEventMeta() {
    const sel = $('sc-event');
    const opt = sel.options[sel.selectedIndex];
    if (!opt || !opt.dataset.stage) return;
    $('sc-event-stage').textContent = stageLabels[opt.dataset.stage] || opt.dataset.stage;
    $('sc-event-date').textContent = opt.dataset.today === '1'
      ? `Hoy · ${opt.dataset.recur || ''}`
      : opt.dataset.recur || '';
  }

  async function refreshScannerCount() {
    try {
      const data = await api('/api/events/scan/today-count');
      $('sc-today-count').textContent = data.count;
    } catch (e) { /* silent */ }
  }

  function ensureZXing() {
    return new Promise((resolve, reject) => {
      if (window.ZXingBrowser) return resolve();
      const t0 = Date.now();
      const i = setInterval(() => {
        if (window.ZXingBrowser) { clearInterval(i); resolve(); }
        else if (Date.now() - t0 > 8000) { clearInterval(i); reject(new Error('ZXing no disponible')); }
      }, 100);
    });
  }

  async function startScanning() {
    try {
      await ensureZXing();
    } catch (e) {
      alert('No se pudo cargar el lector de QR. Revisa tu conexión.');
      return;
    }
    if (!$('sc-event').value) {
      alert('Selecciona un evento primero.');
      return;
    }
    $('sc-start').hidden = true;
    $('sc-stop').hidden = false;
    $('sc-hint').textContent = 'Centra el QR del invitado';

    const video = $('sc-video');
    scCodeReader = new ZXingBrowser.BrowserMultiFormatReader();
    try {
      const devices = await ZXingBrowser.BrowserCodeReader.listVideoInputDevices();
      const back = devices.find((d) => /back|trasera|rear|environment/i.test(d.label)) || devices[0];
      scActiveStream = await scCodeReader.decodeFromVideoDevice(back ? back.deviceId : null, video, async (result) => {
        if (result && !scLocked) {
          scLocked = true;
          await previewScan(result.getText());
          setTimeout(() => { scLocked = false; }, 1500);
        }
      });
    } catch (err) {
      console.error(err);
      $('sc-hint').textContent = 'No se pudo acceder a la cámara';
      $('sc-start').hidden = false;
      $('sc-stop').hidden = true;
    }
  }

  function stopScanning() {
    if (scCodeReader) { try { scCodeReader.reset(); } catch (e) {} }
    if (scActiveStream && scActiveStream.stop) scActiveStream.stop();
    scActiveStream = null;
    scCodeReader = null;
    const startBtn = $('sc-start'), stopBtn = $('sc-stop'), hint = $('sc-hint');
    if (startBtn) startBtn.hidden = false;
    if (stopBtn) stopBtn.hidden = true;
    if (hint) hint.textContent = 'Toca "Activar cámara"';
  }

  // PASO 1a: leer el token de un QR escaneado.
  async function previewScan(text) {
    const cleaned = String(text).trim().split('/').pop();
    try {
      const r = await api(`/api/guests/by-token/${encodeURIComponent(cleaned)}`);
      scPending = { token: cleaned, guest: r.guest, warning: r.warning, source: 'qr' };
      renderPreview();
      if (navigator.vibrate) try { navigator.vibrate(50); } catch(e){}
    } catch (err) {
      showScanError('QR inválido', err.message);
    }
  }

  // PASO 1b: fallback — buscar invitado por correo (cuando no trae el QR).
  async function previewByEmail(email) {
    const cleaned = String(email).trim().toLowerCase();
    if (!cleaned || !cleaned.includes('@')) {
      showScanError('Correo inválido', 'Ingresa un correo electrónico completo.');
      return;
    }
    try {
      const r = await api(`/api/guests/by-email/${encodeURIComponent(cleaned)}`);
      scPending = { token: r.guest.qr_token, guest: r.guest, warning: r.warning, source: 'email' };
      renderPreview();
    } catch (err) {
      showScanError('No encontrado', err.message);
    }
  }

  function showScanError(title, msg) {
    scPending = null;
    $('sc-preview').hidden = false;
    $('sc-preview').innerHTML = `<div class="scanner-preview error">
      <div class="scanner-preview-title">${escHtml(title)}</div>
      <div class="muted" style="font-size:13px;">${escHtml(msg)}</div>
    </div>`;
  }

  function renderPreview() {
    if (!scPending) { $('sc-preview').hidden = true; return; }
    const g = scPending.guest;
    const stageLabel = stageLabels[g.current_stage] || g.current_stage;
    $('sc-preview').hidden = false;
    const sourceTag = scPending.source === 'email'
      ? '<span class="tag gold" style="margin-left:8px;font-size:10px;">Buscado por correo</span>' : '';
    // BOLETO_ABONADO: muestra campo de monto inline en el preview.
    const selEv = $('sc-event');
    const optEv = selEv ? selEv.options[selEv.selectedIndex] : null;
    const evStage = optEv ? optEv.dataset.stage : '';
    const amountField = evStage === 'BOLETO_ABONADO' ? `
      <div class="field" style="margin:12px 0;">
        <label for="sc-amount" style="display:block;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:var(--gold-400);margin-bottom:6px;">Monto abonado (COP)</label>
        <input type="number" inputmode="decimal" id="sc-amount" placeholder="Ej. 50000" step="1000" min="1" autocomplete="off" />
      </div>` : '';
    $('sc-preview').innerHTML = `
      <div class="scanner-preview">
        <div class="scanner-preview-title">${escHtml(g.full_name)}${sourceTag}</div>
        <div class="scanner-preview-meta">
          <span><strong>Etapa actual:</strong> ${stageLabel}</span>
          <span><strong>Color:</strong> ${colorChip(g.color, g.color_manual)}</span>
          <span><strong>Contactado por:</strong> ${escHtml(g.distributor_name)} (${escHtml(g.distributor_code)})</span>
          ${g.module_number ? `<span><strong>Módulo:</strong> M${escHtml(g.module_number)}</span>` : ''}
          ${g.bit_date ? `<span><strong>B.I.T:</strong> ${escHtml(g.bit_date)}</span>` : ''}
        </div>
        ${scPending.warning ? `<div class="hint" style="margin:12px 0;">⚠ ${escHtml(scPending.warning)}</div>` : ''}
        ${amountField}
        <div class="scanner-preview-actions">
          <button class="primary" id="sc-confirm">✓ Confirmar asistencia</button>
          <button class="ghost-btn" id="sc-cancel">Cancelar</button>
        </div>
      </div>
    `;
    if (evStage === 'BOLETO_ABONADO') setTimeout(() => { try { $('sc-amount').focus(); } catch(e){} }, 50);
    $('sc-confirm').addEventListener('click', confirmScan);
    $('sc-cancel').addEventListener('click', () => {
      scPending = null;
      $('sc-preview').hidden = true;
    });
  }

  // PASO 2: confirmar — POST /api/events/scan
  async function confirmScan() {
    if (!scPending) return;
    const eventId = $('sc-event').value;
    if (!eventId) { alert('Selecciona un evento primero.'); return; }
    const sel = $('sc-event');
    const opt = sel.options[sel.selectedIndex];
    const evStage = opt ? opt.dataset.stage : '';
    let amount = null;
    if (evStage === 'BOLETO_ABONADO') {
      const raw = ($('sc-amount') || {}).value;
      const parsed = parseFloat(String(raw || '').replace(/[^\d.]/g, ''));
      if (isNaN(parsed) || parsed <= 0) {
        alert('Ingresa el monto abonado antes de confirmar.');
        try { $('sc-amount').focus(); } catch(e){}
        return;
      }
      amount = parsed;
    }
    const btn = $('sc-confirm');
    btn.disabled = true; btn.textContent = 'Guardando…';
    try {
      const result = await api('/api/events/scan', {
        method: 'POST',
        body: JSON.stringify({ event_id: parseInt(eventId, 10), qr_token: scPending.token, amount }),
      });
      scRecent.unshift({
        time: new Date().toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }),
        name: result.guest.full_name,
        event_name: result.event.name,
        advanced: result.advanced,
        wg: !!result.wg,
        from_stage: stageLabels[result.previous_stage] || result.previous_stage,
        to_stage: stageLabels[result.new_stage] || result.new_stage,
      });
      if (scRecent.length > 20) scRecent.length = 20;
      scPending = null;
      $('sc-preview').hidden = true;
      await refreshScannerCount();
      renderRecent();
      refreshAlertBadge();
      if (navigator.vibrate) try { navigator.vibrate(80); } catch(e){}
    } catch (err) {
      alert(err.message);
      btn.disabled = false; btn.textContent = '✓ Confirmar asistencia';
    }
  }

  function renderRecent() {
    const el = $('sc-recent');
    if (!el) return;
    if (!scRecent.length) {
      el.innerHTML = '<div class="muted" style="font-size:13px;padding:14px 0;">Aún no escaneas a nadie en esta sesión.</div>';
      return;
    }
    el.innerHTML = scRecent.map((r) => {
      const transition = r.advanced
        ? `<strong>${escHtml(r.name)}:</strong> ${escHtml(r.from_stage)} → <strong style="color:var(--gold-400);">${escHtml(r.to_stage)}</strong>`
        : r.wg
          ? `<strong>${escHtml(r.name)}</strong> · WG registrado`
          : `<strong>${escHtml(r.name)}</strong>`;
      return `
      <div class="scanner-recent-row">
        <span class="scanner-recent-time">${escHtml(r.time)}</span>
        <div>
          <div>${transition}</div>
          <div class="muted" style="font-size:11px;">${escHtml(r.event_name)}</div>
        </div>
      </div>
    `;
    }).join('');
  }

  // Listeners — usamos delegación porque los elementos existen al cargar
  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'sc-event') updateScannerEventMeta();
  });
  document.addEventListener('click', (e) => {
    if (!e.target) return;
    if (e.target.id === 'sc-start') startScanning();
    if (e.target.id === 'sc-stop')  stopScanning();
    if (e.target.id === 'sc-manual-toggle') $('sc-manual-pane').hidden = !$('sc-manual-pane').hidden;
    if (e.target.id === 'sc-manual-submit') {
      const v = $('sc-manual-input').value.trim();
      if (v) { previewByEmail(v); $('sc-manual-input').value = ''; }
    }
  });

  // ============ MODAL ============
  function openModal(title, html) {
    const modal = $('modal');
    modal.classList.remove('closing');
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = `<div class="modal-body">${html}</div>`;
    modal.hidden = false;
  }
  // Anima la salida (fade + scale, ver .modal.closing en styles.css) antes de
  // ocultar. Sin motion reducido saltamos la espera para no bloquear el click.
  function closeModal() {
    const modal = $('modal');
    if (modal.hidden) return;
    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) { modal.hidden = true; return; }
    modal.classList.add('closing');
    setTimeout(() => {
      modal.hidden = true;
      modal.classList.remove('closing');
    }, 220);
  }
  $('modal-close').addEventListener('click', closeModal);
  $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

  function handleErr(err) {
    if (err.message.toLowerCase().includes('token') || err.message.toLowerCase().includes('autent')) return logout();
    console.error(err);
    alert(err.message);
  }

  // ============ MODAL OBLIGATORIO: completa tu módulo ============
  // Sin botón de cerrar, sin click-fuera-para-cerrar — a propósito. La única
  // salida es completar el form, que llama a boot() de nuevo al terminar.
  async function openModuleGate() {
    document.body.classList.add('module-gate-open');
    // [hidden] tiene display:none !important en el reset global — la clase
    // del body sola no le gana. Hay que sacar el atributo del propio overlay.
    $('module-gate-overlay').hidden = false;
    const modSel = $('mg-module');
    const plBlock = $('mg-pl-block');
    const plSel = $('mg-pl');
    const pendingBlock = $('mg-pending-block');
    const pendingInput = $('mg-pending-name');
    const errEl = $('mg-error');
    errEl.hidden = true;
    modSel.innerHTML = '<option value="">Cargando...</option>';
    plBlock.hidden = true;
    pendingBlock.hidden = true;

    try {
      const { modules } = await api('/api/users/module-gate/options');
      modSel.innerHTML = '<option value="">Selecciona...</option>' +
        modules.map((m) => `<option value="${escHtml(m.id)}">M${escHtml(m.number)} — ${escHtml(m.name)}</option>`).join('');
    } catch (err) {
      errEl.textContent = err.message; errEl.hidden = false;
    }

    modSel.onchange = async () => {
      plBlock.hidden = true;
      pendingBlock.hidden = true;
      plSel.innerHTML = '<option value="">Selecciona...</option>';
      if (!modSel.value) return;
      try {
        const { productive_leaders } = await api(`/api/users/module-gate/leaders?module_id=${modSel.value}`);
        plSel.innerHTML =
          '<option value="">Selecciona...</option>' +
          productive_leaders.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.full_name)}</option>`).join('') +
          '<option value="__self__">Yo soy líder productivo</option>' +
          '<option value="__pending__">Mi líder productivo aún no está en el sistema</option>';
        plBlock.hidden = false;
      } catch (err) {
        errEl.textContent = err.message; errEl.hidden = false;
      }
    };

    plSel.onchange = () => {
      pendingBlock.hidden = plSel.value !== '__pending__';
    };

    $('mg-form').onsubmit = async (e) => {
      e.preventDefault();
      errEl.hidden = true;
      if (!modSel.value) { errEl.textContent = 'Selecciona tu módulo'; errEl.hidden = false; return; }
      if (!plSel.value) { errEl.textContent = 'Selecciona tu líder productivo'; errEl.hidden = false; return; }
      if (plSel.value === '__pending__' && !pendingInput.value.trim()) {
        errEl.textContent = 'Escribe el nombre de tu líder productivo';
        errEl.hidden = false; return;
      }
      const body = { module_id: parseInt(modSel.value, 10) };
      if (plSel.value === '__pending__') {
        body.pending_productive_leader_name = pendingInput.value.trim();
      } else if (plSel.value !== '__self__') {
        body.productive_leader_id = parseInt(plSel.value, 10);
      }
      try {
        await api('/api/users/module-gate/complete', { method: 'POST', body: JSON.stringify(body) });
        document.body.classList.remove('module-gate-open');
        $('module-gate-overlay').hidden = true;
        await boot();
      } catch (err) {
        errEl.textContent = err.message; errEl.hidden = false;
      }
    };
  }

  // ============ BOOT ============
  async function boot() {
    try {
      const meResp = await api('/api/auth/me');
      me = meResp.user;

      // Si el perfil no está completo o se forzó cambio de pwd → onboarding
      if (!me.profile_completed || me.password_must_change) {
        showScreen('onboarding');
        return;
      }

      // Módulo obligatorio: roles que lo requieren no pueden usar el dashboard
      // sin uno. Se muestra el shell detrás (igual que el overlay de cuenta
      // desactivada) pero bloqueado hasta completar el modal.
      const NEEDS_MODULE_ROLES = ['module_leader', 'productive_leader', 'distributor'];
      if (NEEDS_MODULE_ROLES.includes(me.role) && !me.module_id) {
        $('me-name').textContent = me.full_name;
        $('me-role').textContent = me.role_label;
        $('user-code').textContent = me.distributor_code;
        showScreen('app');
        openModuleGate();
        return;
      }

      $('me-name').textContent = me.full_name;
      $('me-role').textContent = me.role_label;
      $('me-scope').textContent = me.module_number
        ? `Módulo ${escHtml(me.module_number)}${me.bhip_rank ? ' · ' + me.bhip_rank : ''}`
        : (me.role === 'system_leader' ? `Vista global${me.bhip_rank ? ' · ' + me.bhip_rank : ''}` : me.bhip_rank || '');
      $('user-code').textContent = me.distributor_code;

      // Desactivación temporal: el usuario puede ver el dashboard pero un
      // overlay rojo bloquea cualquier interacción.
      document.body.classList.toggle('inactive-user', !me.active);

      // Mostrar nav-items según rol
      $$('.nav-item[data-roles]').forEach((el) => {
        const allowed = el.dataset.roles.split(',');
        el.classList.toggle('visible', allowed.includes(me.role));
      });
      // Botón de desactivación masiva: solo para Líder de Sistema.
      $('deactivate-all-users').hidden = me.role !== 'system_leader';
      $('announce-btn').hidden = me.role !== 'lider_supremo';
      $('new-system').hidden = me.role !== 'lider_supremo';

      // Si el rol no es productive_leader/module_leader/system_leader, quitar la vista de team
      // pero distributor no llega aquí (no tiene login normalmente)

      const eventsData = await api('/api/events');
      stageLabels = eventsData.stage_labels;
      scannableStages = eventsData.scannable_stages;

      await loadModules();
      showScreen('app');
      if (window.MXRacha) window.MXRacha.load();
      // Enlace directo a una publicación del muro (push o campana): #muro/123
      if (/^#muro(\/|$)/.test(location.hash)) { const el = document.querySelector('.nav-item[data-view="muro"]'); if (el) el.click(); }
      if (window.MXMuro) window.MXMuro.refreshBadge();
      refreshAlertBadge();
      refreshStreakBadge();
      if (window.MXTour) window.MXTour.maybeStart();
      // Auto-refresh del badge cada 60s
      if (window._shBadgeTimer) clearInterval(window._shBadgeTimer);
      window._shBadgeTimer = setInterval(refreshAlertBadge, 60 * 1000);
    } catch (err) { logout(); }
  }

  // Auto-login de un solo uso desde el correo de bienvenida — consume el
  // token, guarda la sesión y arranca boot() como si hubiera hecho login a
  // mano. boot() ya redirige a onboarding solo con profile_completed=0.
  async function tryTokenLogin(loginToken) {
    location.hash = '';
    try {
      const data = await api('/api/auth/token-login', {
        method: 'POST',
        body: JSON.stringify({ token: loginToken }),
      });
      token = data.token; me = data.user;
      localStorage.setItem(STORAGE_TOKEN, token);
      await boot();
    } catch (err) {
      showScreen('login');
      const errEl = $('login-error');
      errEl.textContent = err.message || 'El link de acceso no es válido o ya expiró. Ingresa con tu código y contraseña.';
      errEl.hidden = false;
    }
  }

  // Si el usuario llegó por un link de reset o de auto-login, priorizar eso
  // aunque ya haya una sesión guardada.
  if (location.hash && location.hash.startsWith('#reset=')) {
    showScreen('reset');
  } else if (location.hash && location.hash.startsWith('#login=')) {
    const loginToken = location.hash.slice('#login='.length);
    tryTokenLogin(loginToken);
  } else if (token) {
    boot();
  } else {
    showScreen('login');
  }

})();


// ── Ojito para ver la contraseña mientras se escribe ──
// Se agrega a todos los campos de contraseña, también a los que se crean después (modales).
(function () {
  const ICON_SHOW = '<svg class="pw-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0"/><path d="M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6"/></svg>';
  const ICON_HIDE = '<svg class="pw-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.585 10.587a2 2 0 0 0 2.829 2.828"/><path d="M16.681 16.673a8.717 8.717 0 0 1 -4.681 1.327c-3.6 0 -6.6 -2 -9 -6c1.272 -2.12 2.712 -3.678 4.32 -4.674m2.86 -1.146a9.055 9.055 0 0 1 1.82 -.18c3.6 0 6.6 2 9 6c-.666 1.11 -1.379 2.067 -2.138 2.87"/><path d="M3 3l18 18"/></svg>';

  function setVisible(input, btn, visible) {
    input.type = visible ? 'text' : 'password';
    btn.setAttribute('aria-pressed', visible ? 'true' : 'false');
    btn.setAttribute('aria-label', visible ? 'Ocultar contraseña' : 'Mostrar contraseña');
    btn.innerHTML = visible ? ICON_HIDE : ICON_SHOW;
  }

  function enhance(input) {
    if (input.dataset.pwEnhanced || !input.parentNode) return;
    input.dataset.pwEnhanced = '1';
    const wrap = document.createElement('span');
    wrap.className = 'pw-field';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pw-toggle';
    wrap.appendChild(btn);
    setVisible(input, btn, false);
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // el campo no pierde el foco
    btn.addEventListener('click', () => {
      setVisible(input, btn, input.type === 'password');
      input.focus();
      try { const n = input.value.length; input.setSelectionRange(n, n); } catch (e) { /* tipo sin selección */ }
    });
    // Al enviar el formulario la contraseña vuelve a ocultarse.
    const form = input.form;
    if (form) form.addEventListener('submit', () => setVisible(input, btn, false), true);
  }

  const scan = (root) => root.querySelectorAll('input[type="password"]').forEach(enhance);
  scan(document);
  new MutationObserver((records) => {
    records.forEach((r) => r.addedNodes.forEach((n) => {
      if (n.nodeType !== 1) return;
      if (n.matches('input[type="password"]')) enhance(n); else scan(n);
    }));
  }).observe(document.body, { childList: true, subtree: true });
})();

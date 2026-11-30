(function () {
  const API = window.SOCIALHUB_API || 'https://web-production-5c3eb.up.railway.app';
  const STORAGE_TOKEN = 'sh_scanner_token';

  const $ = (id) => document.getElementById(id);
  const loginScreen = $('login-screen');
  const appScreen = $('app-screen');

  function show(screen) {
    loginScreen.classList.toggle('active', screen === 'login');
    appScreen.classList.toggle('active', screen === 'app');
  }

  let token = localStorage.getItem(STORAGE_TOKEN);
  let codeReader = null;
  let activeStream = null;
  let scanLocked = false;
  let stageLabels = {};

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`${API}${path}`, { ...opts, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `Error ${resp.status}`);
    return data;
  }

  // -------- LOGIN --------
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
      token = data.token;
      localStorage.setItem(STORAGE_TOKEN, token);
      await initApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });

  $('login-code').addEventListener('input', (e) => {
    e.target.value = e.target.value.toUpperCase();
  });

  $('logout-btn').addEventListener('click', () => {
    stopScanning();
    localStorage.removeItem(STORAGE_TOKEN);
    token = null;
    show('login');
  });

  // -------- APP --------
  async function initApp() {
    show('app');
    try {
      const data = await api('/api/events?active_only=true');
      stageLabels = data.stage_labels || {};
      // Excluir FIRMADO si por algún motivo aparece (es un cambio manual, no un evento)
      data.events = data.events.filter((ev) => ev.stage_target !== 'FIRMADO');
      const select = $('event-select');
      select.innerHTML = '';
      data.events.forEach((ev) => {
        const opt = document.createElement('option');
        opt.value = ev.id;
        opt.dataset.stage = ev.stage_target;
        opt.dataset.date = ev.date;
        opt.textContent = `${ev.name} — ${ev.date}`;
        select.appendChild(opt);
      });
      updateEventMeta();
      await refreshCount();
    } catch (err) {
      if (err.message.includes('expirado') || err.message.includes('inválido')) {
        localStorage.removeItem(STORAGE_TOKEN); token = null; show('login');
      } else {
        alert(err.message);
      }
    }
  }

  $('event-select').addEventListener('change', updateEventMeta);
  function updateEventMeta() {
    const sel = $('event-select');
    const opt = sel.options[sel.selectedIndex];
    if (!opt) return;
    $('event-stage').textContent = stageLabels[opt.dataset.stage] || opt.dataset.stage;
    $('event-date').textContent = opt.dataset.date;
  }

  async function refreshCount() {
    try {
      const data = await api('/api/events/scan/today-count');
      $('today-count').textContent = data.count;
    } catch (e) { /* silent */ }
  }

  // -------- SCANNING --------
  $('start-btn').addEventListener('click', startScanning);
  $('stop-btn').addEventListener('click', stopScanning);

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
    $('start-btn').hidden = true;
    $('stop-btn').hidden = false;
    $('scan-hint').textContent = 'Buscando código...';

    const video = $('video');
    codeReader = new ZXingBrowser.BrowserMultiFormatReader();

    try {
      const devices = await ZXingBrowser.BrowserCodeReader.listVideoInputDevices();
      const back = devices.find((d) => /back|trasera|rear|environment/i.test(d.label)) || devices[0];
      activeStream = await codeReader.decodeFromVideoDevice(back ? back.deviceId : null, video, async (result) => {
        if (result && !scanLocked) {
          scanLocked = true;
          await processScan(result.getText());
          setTimeout(() => { scanLocked = false; }, 1200);
        }
      });
    } catch (err) {
      console.error(err);
      $('scan-hint').textContent = 'No se pudo acceder a la cámara';
      $('start-btn').hidden = false;
      $('stop-btn').hidden = true;
    }
  }

  function stopScanning() {
    if (codeReader) {
      try { codeReader.reset(); } catch (e) {}
    }
    if (activeStream && activeStream.stop) activeStream.stop();
    activeStream = null;
    $('start-btn').hidden = false;
    $('stop-btn').hidden = true;
    $('scan-hint').textContent = 'Centra el QR del invitado';
  }

  // -------- MANUAL --------
  $('manual-btn').addEventListener('click', () => {
    const pane = $('manual-pane');
    pane.hidden = !pane.hidden;
  });
  $('manual-submit').addEventListener('click', async () => {
    const v = $('manual-input').value.trim();
    if (!v) return;
    await processScan(v);
    $('manual-input').value = '';
  });

  // -------- PROCESS --------
  const BIT_ASSIGNABLE_BOLETO_STAGES = ['BOLETO_PAGO', 'BOLETO_ABONADO', 'BOLETO_NO_PAGO'];

  async function processScan(text) {
    const eventId = $('event-select').value;
    if (!eventId) { alert('Selecciona un evento primero'); return; }
    const tokenStr = String(text).trim().split('/').pop();

    const sel = $('event-select');
    const opt = sel.options[sel.selectedIndex];
    const stage = opt ? opt.dataset.stage : '';

    // Boleto Pago/Abonado/No Pago: el líder elige a cuál de los próximos B.I.T
    // asistirá el invitado, antes de enviar el scan.
    let bitAssignedDate = null;
    if (BIT_ASSIGNABLE_BOLETO_STAGES.includes(stage)) {
      bitAssignedDate = await askBitDate(tokenStr);
      if (bitAssignedDate === null) return; // canceló
    }

    // BOLETO_ABONADO: pedir monto antes de enviar el scan (modal dedicado,
    // prompt() no es confiable en PWA / iOS Safari mientras la cámara está activa).
    let amount = null;
    if (stage === 'BOLETO_ABONADO') {
      amount = await askAmount(tokenStr);
      if (amount === null) return; // canceló
    }

    try {
      const result = await api('/api/events/scan', {
        method: 'POST',
        body: JSON.stringify({ event_id: parseInt(eventId, 10), qr_token: tokenStr, amount, bit_assigned_date: bitAssignedDate }),
      });
      showConfirm(result);
      await refreshCount();
      vibrate(80);
    } catch (err) {
      showFailure(err.message);
      vibrate([60, 80, 60]);
    }
  }

  function vibrate(pattern) {
    if (navigator.vibrate) try { navigator.vibrate(pattern); } catch(e){}
  }

  // Modal de monto para BOLETO_ABONADO. Resuelve con el número o null si canceló.
  function askAmount(tokenStr) {
    return new Promise((resolve) => {
      const modal = $('amount-modal');
      const input = $('amount-input');
      const ok    = $('amount-confirm');
      const cancel= $('amount-cancel');
      const nameEl= $('amount-guest-name');
      nameEl.textContent = tokenStr ? `QR ...${String(tokenStr).slice(-6)}` : '';
      input.value = '';
      modal.hidden = false;
      // Pequeño delay para que iOS Safari permita el focus tras detectar QR
      setTimeout(() => { try { input.focus(); } catch(e){} }, 50);

      const cleanup = () => {
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        input.removeEventListener('keydown', onKey);
        modal.hidden = true;
      };
      const onOk = () => {
        const v = parseFloat(String(input.value).replace(/[^\d.]/g, ''));
        if (isNaN(v) || v <= 0) { input.focus(); return; }
        cleanup();
        resolve(v);
      };
      const onCancel = () => { cleanup(); resolve(null); };
      const onKey = (e) => { if (e.key === 'Enter') onOk(); if (e.key === 'Escape') onCancel(); };

      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
      input.addEventListener('keydown', onKey);
    });
  }

  function formatBitDateOption(iso) {
    const d = new Date(iso + 'T00:00:00Z');
    const dayNames = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const monthShort = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    return `${dayNames[d.getUTCDay()]} ${String(d.getUTCDate()).padStart(2, '0')} ${monthShort[d.getUTCMonth()]}`;
  }

  // Modal para elegir a cuál de los próximos B.I.T asistirá el invitado
  // (Boleto Pago/Abonado/No Pago). Resuelve con la fecha ISO o null si canceló.
  async function askBitDate(tokenStr) {
    let dates = [];
    try {
      const r = await api('/api/events/next-bit-dates');
      dates = r.dates || [];
    } catch (e) {
      alert('No se pudo cargar las próximas fechas de B.I.T: ' + e.message);
      return null;
    }
    if (!dates.length) {
      alert('No hay un B.I.T activo configurado. No se puede asignar fecha.');
      return null;
    }
    return new Promise((resolve) => {
      const modal  = $('bitdate-modal');
      const select = $('bitdate-select');
      const ok     = $('bitdate-confirm');
      const cancel = $('bitdate-cancel');
      const nameEl = $('bitdate-guest-name');
      nameEl.textContent = tokenStr ? `QR ...${String(tokenStr).slice(-6)}` : '';
      select.innerHTML = dates.map((d) => `<option value="${d}">${formatBitDateOption(d)} — ${d}</option>`).join('');
      modal.hidden = false;

      const cleanup = () => {
        ok.removeEventListener('click', onOk);
        cancel.removeEventListener('click', onCancel);
        modal.hidden = true;
      };
      const onOk = () => { const v = select.value; cleanup(); resolve(v || null); };
      const onCancel = () => { cleanup(); resolve(null); };

      ok.addEventListener('click', onOk);
      cancel.addEventListener('click', onCancel);
    });
  }

  function showConfirm(result) {
    $('confirm-modal').hidden = false;

    const isWG = !!result.wg;
    const advancedOrWG = result.advanced || isWG;
    $('modal-mark').textContent = advancedOrWG ? '✓' : '↻';
    $('modal-mark').className = 'modal-mark' + (advancedOrWG ? '' : ' warn');

    if (isWG) {
      const dayDup = result.wg.already_attended_today;
      $('modal-title').textContent = dayDup ? 'Asistencia WG (ya registrada hoy)' : 'Asistencia WG registrada';
    } else if (result.advanced) {
      const prev = stageLabels[result.previous_stage] || result.previous_stage;
      const next = stageLabels[result.new_stage] || result.new_stage;
      $('modal-title').textContent = `${result.guest.full_name}: ${prev} → ${next}`;
    } else {
      $('modal-title').textContent = 'Re-escaneo registrado';
    }

    $('m-name').textContent = result.guest.full_name;
    $('m-partner').textContent = result.guest.distributor_name || result.guest.partner_name || '—';
    $('m-module').textContent = result.guest.module_number ? `Módulo ${result.guest.module_number}` : '—';
    $('m-prev').textContent = stageLabels[result.previous_stage] || result.previous_stage;
    $('m-new').textContent = stageLabels[result.new_stage] || result.new_stage;

    // Fila B.I.T asignado (solo si el scan guardó una fecha, ej. Boleto Pago/Abonado/No Pago)
    if (result.guest.bit_assigned_date) {
      $('m-bitdate-row').hidden = false;
      $('m-bitdate').textContent = formatBitDateOption(result.guest.bit_assigned_date);
    } else {
      $('m-bitdate-row').hidden = true;
    }

    // Bloque WG
    if (isWG) {
      $('m-wg-block').hidden = false;
      $('m-wg-day').textContent = result.wg.day_label;
      $('m-wg-week').textContent = result.wg.iso_week;
      $('m-wg-weeks').textContent = result.wg.status.total_weeks;
      $('m-wg-consec').textContent = result.wg.status.max_consecutive_weeks;

      const card = $('m-wg-status-card');
      card.className = 'wg-status-card ' + result.wg.status.status;
      const icons = { green: '🟢', yellow: '🟡', red: '🔴', none: '⚪' };
      const labels = { green: 'Sólido — 2+ semanas consecutivas', yellow: 'En riesgo — completar 2da semana', red: 'Abandonó — necesita seguimiento', none: 'Primera asistencia' };
      $('m-wg-status-icon').textContent = icons[result.wg.status.status] || '⚪';
      $('m-wg-status-text').textContent = labels[result.wg.status.status] || result.wg.status.status_label;
    } else {
      $('m-wg-block').hidden = true;
    }
  }

  function showFailure(msg) {
    $('confirm-modal').hidden = false;
    $('modal-mark').textContent = '✕';
    $('modal-mark').className = 'modal-mark fail';
    $('modal-title').textContent = 'No se pudo registrar';
    $('m-name').textContent = msg;
    $('m-partner').textContent = '—';
    $('m-module').textContent = '—';
    $('m-prev').textContent = '—';
    $('m-new').textContent = '—';
    $('m-bitdate-row').hidden = true;
  }

  $('modal-close').addEventListener('click', () => {
    $('confirm-modal').hidden = true;
  });

  // -------- BOOT --------
  if (token) {
    initApp().catch(() => {
      localStorage.removeItem(STORAGE_TOKEN); token = null; show('login');
    });
  } else {
    show('login');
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

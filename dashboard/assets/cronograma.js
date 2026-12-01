// Cronograma (DMO diario) dentro de "Mi racha":
//   · «Mi día»: las actividades de hoy (o ayer) en orden, para marcarlas al cumplirlas (da XP y cuenta para la racha).
//   · «Mi cronograma»: la semana tipo, donde cada quien agrega actividades predefinidas o escritas por él/ella.
// Las reglas (XP, 80 %, mínimo de actividades) las manda el servidor en `rules`; aquí solo se muestran.
// Usa el puente window.MX de app.js y las celebraciones de racha.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const DAYS_SHORT = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
  const GROUPS = { team: 'Equipo y eventos', grow: 'Prospección y contenido', follow: 'Seguimiento y orden', rest: 'Descanso (no suma XP)', other: 'Otras' };
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5l10 -10" /></svg>';
  const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240, 480];

  const state = { data: null, day: 'today', selDay: null, busy: new Set(), note: '', fresh: null, loadedAt: 0, edit: null };

  // ───────────── Formato ─────────────
  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (min) => { const m = ((min % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
  const fmtDur = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`);
  const weekdayOf = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  function fmtDate(date) {
    const t = new Date(`${date}T12:00:00`).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  // Minuto actual en la hora del país de la persona: lo que dijo el servidor + lo que ha pasado desde entonces.
  const curMin = () => (state.data.now_min + Math.floor((Date.now() - state.loadedAt) / 60000)) % 1440;

  // ───────────── Carga ─────────────
  async function load() {
    try {
      state.data = await MX.api('/api/plan');
      state.loadedAt = Date.now();
      if (state.selDay === null) state.selDay = state.data.weekday;
      state.note = '';
      render();
    } catch (err) {
      const box = $('plan-day-body');
      if (box) box.innerHTML = `<p class="muted">${esc(err.message || 'No se pudo cargar tu cronograma')}</p>`;
    }
  }
  function render() { renderDay(); renderWeek(); renderHow(); }

  // ───────────── Mi día ─────────────
  function dayView(which) {
    const d = state.data;
    const date = which === 'today' ? d.today : d.yesterday;
    const wd = weekdayOf(date);
    const items = d.items.filter((i) => i.weekday === wd).sort((a, b) => a.start_min - b.start_min || a.id - b.id);
    const checked = new Set(d.checks[date] || []);
    const tasks = items.filter((i) => i.group !== 'rest');
    const total = tasks.length;
    const done = tasks.filter((i) => checked.has(i.id)).length;
    const r = d.rules;
    const need = total >= r.min_tasks ? Math.ceil(r.pct * total) : 0;
    return { date, wd, items, checked, total, done, need, met: total >= r.min_tasks && done >= need };
  }

  function emptyState() {
    return `<div class="pl-empty">
      <p class="pl-empty-title">Arma tu día una vez y la plataforma te dice qué hacer cada mañana.</p>
      <p class="muted">Pon tus actividades en el cronograma (workshop, working group, contenido, live…) y cada día marca lo que cumples: suma XP y cuenta para tu racha.</p>
      <div class="pl-empty-actions"><button type="button" class="primary" data-pl="starter">Cargar un cronograma sugerido</button><button type="button" class="ghost-btn" data-pl="open-week">Armarlo yo</button></div>
      <p class="muted pl-empty-note">El sugerido es de lunes a viernes y lo puedes cambiar como quieras.</p>
    </div>`;
  }

  function renderDay() {
    const d = state.data;
    if (!d || !$('plan-day-body')) return;
    const v = dayView(state.day);
    const yv = dayView('yesterday');
    $('plan-day-date').textContent = fmtDate(v.date);
    $('plan-day-pick').innerHTML = yv.items.length
      ? ['yesterday', 'today'].map((k) => `<button type="button" class="seg-btn${state.day === k ? ' on' : ''}" data-pl-day="${k}" aria-pressed="${state.day === k}">${k === 'today' ? 'Hoy' : 'Ayer'}</button>`).join('')
      : '';
    const body = $('plan-day-body');
    if (!d.items.length) { body.innerHTML = emptyState(); return; }
    if (!v.items.length) {
      body.innerHTML = `<div class="pl-empty"><p class="pl-empty-title">No tienes actividades programadas ${state.day === 'today' ? 'para hoy' : 'para ayer'}.</p>
        <div class="pl-empty-actions"><button type="button" class="ghost-btn" data-pl="add" data-day="${v.wd}">Agregar una actividad al ${DAYS[v.wd].toLowerCase()}</button></div></div>`;
      return;
    }
    const r = d.rules;
    const pct = v.total ? Math.round((v.done / v.total) * 100) : 0;
    const mark = v.need ? Math.round((v.need / v.total) * 100) : null;
    let status;
    if (v.total < r.min_tasks) status = `Programa al menos ${r.min_tasks} actividades este día para que cuente en tu racha.`;
    else if (v.met) status = 'Día cumplido. Ya cuenta para tu racha.';
    else status = `Te ${v.need - v.done === 1 ? 'falta' : 'faltan'} ${v.need - v.done} para cumplir el día y sumarlo a tu racha.`;

    // Marcas de "Ahora" y "Sigue" solo en el día de hoy.
    const live = state.day === 'today';
    const now = live ? curMin() : -1;
    const open = v.items.filter((i) => i.group !== 'rest' && !v.checked.has(i.id));
    const nowItem = live ? open.find((i) => now >= i.start_min && now < i.start_min + i.dur_min) : null;
    const nextItem = live && !nowItem ? open.find((i) => i.start_min > now) : null;
    let xpLeft = r.max_xp_tasks;

    const rows = v.items.map((it) => {
      const rest = it.group === 'rest';
      const checked = v.checked.has(it.id);
      const late = live && !rest && !checked && it.start_min + it.dur_min <= now;
      const tag = nowItem && nowItem.id === it.id ? 'Ahora' : (nextItem && nextItem.id === it.id ? 'Sigue' : '');
      let xp = '';
      if (rest) xp = '<span class="pl-xp pl-xp--rest">Descanso</span>';
      else if (checked && xpLeft > 0) { xpLeft -= 1; xp = `<span class="pl-xp">+${r.task_xp} XP</span>`; }
      return `<li class="pl-row pl-g-${it.group}${checked ? ' is-done' : ''}${rest ? ' is-rest' : ''}${late ? ' is-late' : ''}${tag === 'Ahora' ? ' is-now' : ''}${state.fresh === it.id ? ' is-fresh' : ''}">
        ${rest ? '<span class="pl-rest-dot" aria-hidden="true"></span>'
    : `<button type="button" class="pl-check" role="checkbox" aria-checked="${checked}" data-pl-check="${it.id}" aria-label="${checked ? 'Desmarcar' : 'Marcar como cumplida'}: ${esc(it.label)}"><span class="pl-box">${CHECK}</span></button>`}
        <div class="pl-main"><span class="pl-time">${fmtTime(it.start_min)} – ${fmtTime(it.start_min + it.dur_min)}</span><span class="pl-label">${esc(it.label)}</span></div>
        <span class="pl-side">${tag ? `<span class="pl-tag">${tag}</span>` : ''}${xp}</span>
      </li>`;
    }).join('');
    state.fresh = null;

    body.innerHTML = `
      <div class="pl-progress${v.met ? ' is-met' : ''}">
        <div class="pl-prog-top"><span class="pl-count"><strong>${v.done}</strong> de ${v.total}</span><span class="pl-status">${esc(status)}</span></div>
        <div class="pl-bar" aria-hidden="true"><i style="width:${pct}%"></i>${mark !== null && mark < 100 ? `<b class="pl-mark" style="left:${mark}%"></b>` : ''}</div>
      </div>
      <ul class="pl-list">${rows}</ul>
      ${state.note ? `<p class="push-err" role="alert">${esc(state.note)}</p>` : ''}
      <p class="r-hint pl-foot">${state.day === 'yesterday' ? 'Estás viendo ayer: todavía puedes marcar lo que cumpliste. ' : ''}Cada actividad da +${r.task_xp} XP (hasta ${r.max_xp_tasks} al día) y cumplir el día da +${r.day_xp} XP más. <button type="button" class="pl-link" data-pl="open-week">Editar mi semana</button></p>`;
  }

  async function toggle(id) {
    if (state.busy.has(id)) return;
    const d = state.data;
    const date = state.day === 'today' ? d.today : d.yesterday;
    const list = d.checks[date] || (d.checks[date] = []);
    const was = list.includes(id);
    state.busy.add(id);
    if (was) list.splice(list.indexOf(id), 1); else { list.push(id); state.fresh = id; }
    state.note = '';
    renderDay();
    const refocus = () => { const b = document.querySelector(`[data-pl-check="${id}"]`); if (b) b.focus({ preventScroll: true }); };
    refocus();
    try {
      const r = await MX.api('/api/plan/check', { method: 'POST', body: JSON.stringify({ item_id: id, date, done: !was }) });
      const win = r.just_incremented || r.goal_reached || r.freeze_earned || (r.unlocked && r.unlocked.length);
      if (win && window.MXRacha) window.MXRacha.celebrate(r);
      else if (window.MXRacha) window.MXRacha.refreshSummary();
    } catch (err) {
      const i = list.indexOf(id);
      if (was) { if (i < 0) list.push(id); } else if (i >= 0) list.splice(i, 1);
      state.note = err.message || 'No se pudo guardar. Inténtalo de nuevo.';
      renderDay(); refocus();
    } finally { state.busy.delete(id); }
  }

  // ───────────── Mi semana ─────────────
  function renderWeek() {
    const d = state.data;
    const box = $('plan-week-body');
    if (!d || !box) return;
    const chips = DAYS_SHORT.map((n, i) => `<button type="button" role="tab" class="pl-chip${i === state.selDay ? ' on' : ''}${i === d.weekday ? ' is-today' : ''}" data-pl-sel="${i}" aria-selected="${i === state.selDay}">${n}</button>`).join('');
    const cols = DAYS.map((name, wd) => {
      const items = d.items.filter((i) => i.weekday === wd).sort((a, b) => a.start_min - b.start_min || a.id - b.id);
      const list = items.length
        ? `<ul class="pl-blocks">${items.map((it) => `<li><button type="button" class="pl-block pl-g-${it.group}" data-pl="edit" data-id="${it.id}" aria-label="Editar ${esc(it.label)}, ${DAYS[wd]} ${fmtTime(it.start_min)}">
            <span class="pl-b-time">${fmtTime(it.start_min)}</span><span class="pl-b-label">${esc(it.label)}</span><span class="pl-b-dur">${fmtDur(it.dur_min)}</span></button></li>`).join('')}</ul>`
        : '<p class="pl-col-empty">Sin actividades</p>';
      return `<section class="pl-col${wd === d.weekday ? ' is-today' : ''}${wd === state.selDay ? ' is-sel' : ''}" aria-label="${name}">
        <header class="pl-col-head"><span class="pl-col-name"><span class="pl-long">${name}</span><span class="pl-short">${DAYS_SHORT[wd]}</span></span>${wd === d.weekday ? '<span class="pl-col-today">Hoy</span>' : ''}</header>
        ${list}
        <button type="button" class="pl-add" data-pl="add" data-day="${wd}">+ Agregar</button>
      </section>`;
    }).join('');
    const legend = ['team', 'grow', 'follow', 'other', 'rest'].map((g) => `<span class="pl-key pl-g-${g}"><i></i>${GROUPS[g]}</span>`).join('');
    box.innerHTML = `
      ${d.items.length ? '' : '<div class="pl-starter"><span>¿Quieres empezar rápido? Carga un cronograma sugerido de lunes a viernes y ajústalo.</span><button type="button" class="ghost-btn" data-pl="starter">Cargar sugerido</button></div>'}
      <div class="pl-chips" role="tablist" aria-label="Día de la semana">${chips}</div>
      <div class="pl-week">${cols}</div>
      <div class="pl-legend" aria-label="Colores">${legend}</div>`;
  }

  // ───────────── Cómo funciona (pestaña «Cómo ganar XP») ─────────────
  function renderHow() {
    const ul = $('how-plan');
    if (!ul || !state.data) return;
    const r = state.data.rules;
    ul.innerHTML = [
      'Arma tu semana tipo en <strong>Mi cronograma</strong>: cada actividad tiene su día, hora y duración, y se repite cada semana. Si no está en la lista, escríbela.',
      `Cada día marcas en <strong>Mi día</strong> lo que cumples: <strong>+${r.task_xp} XP</strong> por actividad (hasta ${r.max_xp_tasks} al día). Solo se puede marcar hoy o ayer.`,
      `Si cumples al menos el <strong>${Math.round(r.pct * 100)} %</strong> de las actividades del día (con mínimo ${r.min_tasks} programadas), ganas <strong>+${r.day_xp} XP</strong> y el día cuenta para tu racha.`,
      'Dormir y Tiempo libre se ven en tu día, pero no se marcan ni dan XP.',
      'Si desmarcas una actividad, se quita el XP que había dado.',
    ].map((t) => `<li>${t}</li>`).join('');
  }

  // ───────────── Agregar / editar una actividad ─────────────
  function openForm(item, day) {
    const d = state.data;
    const rows = item ? d.items.filter((i) => i.series === item.series) : [];
    const days = rows.length ? rows.map((r) => r.weekday) : [day != null ? day : state.selDay];
    state.edit = item ? { series: item.series, id: item.id, count: rows.length } : null;
    const dur = item ? item.dur_min : 60;
    const durs = DURATIONS.includes(dur) ? DURATIONS : [...DURATIONS, dur].sort((a, b) => a - b);
    const sel = item ? (item.preset || 'custom') : '';
    const chips = d.presets.map((p) => `<button type="button" class="pl-pre pl-g-${p.group}${sel === p.key ? ' on' : ''}" data-pl-preset="${p.key}" aria-pressed="${sel === p.key}"><i></i>${esc(p.label)}</button>`).join('')
      + `<button type="button" class="pl-pre pl-g-other${sel === 'custom' ? ' on' : ''}" data-pl-preset="custom" aria-pressed="${sel === 'custom'}"><i></i>Otra actividad…</button>`;
    MX.openModal(item ? 'Editar actividad' : 'Nueva actividad', `
      <form id="pl-form" class="pl-form" novalidate data-preset="${esc(item ? (item.preset || '') : '')}" data-custom="${sel === 'custom' ? '1' : ''}">
        <div class="field"><label id="pl-lbl-act">Actividad</label>
          <div class="pl-pres" role="group" aria-labelledby="pl-lbl-act">${chips}</div>
          <input id="pl-label" type="text" maxlength="${d.rules.max_label}" placeholder="Escribe tu actividad" value="${esc(item && !item.preset ? item.label : '')}"${sel === 'custom' ? '' : ' hidden'} aria-label="Nombre de la actividad" />
        </div>
        <div class="pl-times">
          <div class="field"><label for="pl-start">Empieza</label><input id="pl-start" type="time" step="300" value="${fmtTime(item ? item.start_min : 540)}" required /></div>
          <div class="field"><label for="pl-dur">Dura</label><select id="pl-dur">${durs.map((m) => `<option value="${m}"${m === dur ? ' selected' : ''}>${fmtDur(m)}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label id="pl-lbl-days">Qué días</label>
          <div class="pl-days" role="group" aria-labelledby="pl-lbl-days">${DAYS_SHORT.map((n, i) => `<button type="button" class="pl-dow${days.includes(i) ? ' on' : ''}" data-pl-dow="${i}" aria-pressed="${days.includes(i)}" aria-label="${DAYS[i]}">${n}</button>`).join('')}</div>
          <div class="pl-quick"><button type="button" class="pl-link" data-pl-quick="weekdays">Lunes a viernes</button><button type="button" class="pl-link" data-pl-quick="all">Todos los días</button></div>
        </div>
        <p class="push-err" id="pl-err" role="alert" hidden></p>
        <div class="pl-actions">
          <div class="pl-del">${item ? (state.edit.count > 1
    ? `<button type="button" class="ghost-btn" data-pl="del-one">Quitar solo este día</button><button type="button" class="ghost-btn pl-danger" data-pl="del-series">Quitar de todos los días</button>`
    : '<button type="button" class="ghost-btn pl-danger" data-pl="del-series">Eliminar</button>') : ''}</div>
          <button type="submit" class="primary" id="pl-save">${item ? 'Guardar cambios' : 'Agregar al cronograma'}</button>
        </div>
      </form>`);
    const first = document.querySelector('#pl-form .pl-pre.on') || document.querySelector('#pl-form .pl-pre');
    if (first) first.focus({ preventScroll: true });
  }

  function pickPreset(key) {
    const f = $('pl-form'); if (!f) return;
    f.querySelectorAll('.pl-pre').forEach((b) => { const on = b.dataset.plPreset === key; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    const custom = key === 'custom';
    f.dataset.preset = custom ? '' : key; f.dataset.custom = custom ? '1' : '';
    const inp = $('pl-label'); inp.hidden = !custom;
    if (custom) inp.focus();
    // Una actividad nueva trae sus horas sugeridas, mientras no se hayan tocado.
    const p = state.data.presets.find((x) => x.key === key);
    if (p && !state.edit && !f.dataset.touched) {
      $('pl-start').value = fmtTime(p.start);
      const sel = $('pl-dur');
      if (![...sel.options].some((o) => parseInt(o.value, 10) === p.dur)) { const o = document.createElement('option'); o.value = p.dur; o.textContent = fmtDur(p.dur); sel.appendChild(o); }
      sel.value = p.dur;
    }
  }

  async function submitForm() {
    const f = $('pl-form'); const err = $('pl-err');
    err.hidden = true;
    const preset = f.dataset.preset;
    const custom = !!f.dataset.custom;
    const [h, m] = ($('pl-start').value || '').split(':').map((x) => parseInt(x, 10));
    const days = [...f.querySelectorAll('.pl-dow.on')].map((b) => parseInt(b.dataset.plDow, 10));
    const show = (t) => { err.textContent = t; err.hidden = false; };
    if (!preset && !custom) return show('Elige una actividad de la lista o escribe la tuya con «Otra actividad».');
    if (custom && !$('pl-label').value.trim()) return show('Escribe el nombre de tu actividad.');
    if (!Number.isInteger(h) || !Number.isInteger(m)) return show('Pon la hora en la que empieza.');
    if (!days.length) return show('Elige al menos un día.');
    const body = { preset: custom ? null : preset, label: $('pl-label').value, start_min: h * 60 + m, dur_min: parseInt($('pl-dur').value, 10), days };
    const btn = $('pl-save'); btn.disabled = true;
    try {
      if (state.edit) await MX.api(`/api/plan/series/${state.edit.series}`, { method: 'PUT', body: JSON.stringify(body) });
      else await MX.api('/api/plan/series', { method: 'POST', body: JSON.stringify(body) });
      MX.closeModal();
      await load();
    } catch (e) { show(e.message); btn.disabled = false; }
  }

  async function remove(kind) {
    if (!state.edit) return;
    try {
      if (kind === 'one') await MX.api(`/api/plan/items/${state.edit.id}`, { method: 'DELETE' });
      else await MX.api(`/api/plan/series/${state.edit.series}`, { method: 'DELETE' });
      MX.closeModal();
      await load();
    } catch (e) { const err = $('pl-err'); if (err) { err.textContent = e.message; err.hidden = false; } }
  }

  async function loadStarter(btn) {
    btn.disabled = true;
    try { await MX.api('/api/plan/starter', { method: 'POST' }); await load(); }
    catch (e) { btn.disabled = false; state.note = e.message; renderDay(); }
  }

  function goWeek() {
    if (window.MXRacha) window.MXRacha.selectTab('cronograma');
    const w = $('plan-week'); if (w) w.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ───────────── Eventos ─────────────
  document.addEventListener('click', (e) => {
    const t = e.target.closest('[data-pl-check], [data-pl-day], [data-pl], [data-pl-sel], [data-pl-preset], [data-pl-dow], [data-pl-quick]');
    if (!t || !state.data) return;
    const ds = t.dataset;
    if (ds.plCheck) return toggle(parseInt(ds.plCheck, 10));
    if (ds.plDay) { state.day = ds.plDay; return renderDay(); }
    if (ds.plSel !== undefined) { state.selDay = parseInt(ds.plSel, 10); return renderWeek(); }
    if (ds.plPreset) return pickPreset(ds.plPreset);
    if (ds.plDow !== undefined) { const on = !t.classList.contains('on'); t.classList.toggle('on', on); t.setAttribute('aria-pressed', on); return undefined; }
    if (ds.plQuick) {
      const set = ds.plQuick === 'all' ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
      document.querySelectorAll('#pl-form .pl-dow').forEach((b) => { const on = set.includes(parseInt(b.dataset.plDow, 10)); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
      return undefined;
    }
    switch (ds.pl) {
      case 'add': return openForm(null, ds.day !== undefined ? parseInt(ds.day, 10) : state.selDay);
      case 'edit': return openForm(state.data.items.find((i) => i.id === parseInt(ds.id, 10)));
      case 'starter': return loadStarter(t);
      case 'open-week': return goWeek();
      case 'del-one': return remove('one');
      case 'del-series': return remove('series');
      default: return undefined;
    }
  });
  document.addEventListener('submit', (e) => { if (e.target.id === 'pl-form') { e.preventDefault(); submitForm(); } });
  document.addEventListener('change', (e) => { if (e.target.id === 'pl-start' || e.target.id === 'pl-dur') { const f = $('pl-form'); if (f) f.dataset.touched = '1'; } });
  // Mantiene al día las marcas «Ahora» y «Sigue» mientras la pantalla está abierta.
  setInterval(() => { const v = document.querySelector('.view-racha.active'); if (state.data && v && !document.hidden && state.day === 'today' && !document.querySelector('#modal:not([hidden])')) renderDay(); }, 60000);

  window.MXPlan = { load, state };
})();

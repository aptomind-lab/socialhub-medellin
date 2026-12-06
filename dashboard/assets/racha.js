// "Mi racha": pantalla de inicio del dashboard (racha, meta diaria, nivel, liga, logros, Top LATAM y cómo ganar XP),
// celebraciones al avanzar y activación de avisos push. Usa el puente window.MX que expone app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Íconos de línea (Tabler, MIT) — un solo trazo para toda la pantalla.
  const ICONS = {
    flame: "<path d=\"M12 12c2 -2.96 0 -7 -1 -8c0 3.038 -1.773 4.741 -3 6c-1.226 1.26 -2 3.24 -2 5a6 6 0 1 0 12 0c0 -1.532 -1.056 -3.94 -2 -5c-1.786 3 -2.791 3 -4 2z\" />",
    award: "<path d=\"M12 9m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0\" /><path d=\"M12 15l3.4 5.89l1.598 -3.233l3.598 .232l-3.4 -5.889\" /><path d=\"M6.802 12l-3.4 5.89l3.598 -.233l1.598 3.232l3.4 -5.889\" />",
    target: "<path d=\"M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0\" /><path d=\"M12 12m-5 0a5 5 0 1 0 10 0a5 5 0 1 0 -10 0\" /><path d=\"M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0\" />",
    ticket: "<path d=\"M15 5l0 2\" /><path d=\"M15 11l0 2\" /><path d=\"M15 17l0 2\" /><path d=\"M5 5h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-3a2 2 0 0 0 0 -4v-3a2 2 0 0 1 2 -2\" />",
    bolt: "<path d=\"M13 3l0 7l6 0l-8 11l0 -7l-6 0l8 -11\" />",
    star: "<path d=\"M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z\" />",
    crown: "<path d=\"M12 6l4 6l5 -4l-2 10h-14l-2 -10l5 4z\" />",
    check: "<path d=\"M5 12l5 5l10 -10\" />",
    books: "<path d=\"M5 4m0 1a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1z\" /><path d=\"M9 4m0 1a1 1 0 0 1 1 -1h2a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-2a1 1 0 0 1 -1 -1z\" /><path d=\"M5 8h4\" /><path d=\"M9 16h4\" /><path d=\"M13.803 4.56l2.184 -.53c.562 -.135 1.133 .19 1.282 .732l3.695 13.418a1.02 1.02 0 0 1 -.634 1.219l-.133 .041l-2.184 .53c-.562 .135 -1.133 -.19 -1.282 -.732l-3.695 -13.418a1.02 1.02 0 0 1 .634 -1.219l.133 -.041z\" /><path d=\"M14 9l4 -1\" /><path d=\"M16 16l3.923 -.98\" />",
    video: "<path d=\"M15 10l4.553 -2.276a1 1 0 0 1 1.447 .894v6.764a1 1 0 0 1 -1.447 .894l-4.553 -2.276v-4z\" /><path d=\"M3 6m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z\" />",
    chart: "<path d=\"M3 13a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z\" /><path d=\"M15 9a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z\" /><path d=\"M9 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1z\" /><path d=\"M4 20h14\" />",
    rocket: "<path d=\"M4 13a8 8 0 0 1 7 7a6 6 0 0 0 3 -5a9 9 0 0 0 6 -8a3 3 0 0 0 -3 -3a9 9 0 0 0 -8 6a6 6 0 0 0 -5 3\" /><path d=\"M7 14a6 6 0 0 0 -3 6a6 6 0 0 0 6 -3\" /><path d=\"M15 9m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0\" />",
    trophy: "<path d=\"M8 21l8 0\" /><path d=\"M12 17l0 4\" /><path d=\"M7 4l10 0\" /><path d=\"M17 4v8a5 5 0 0 1 -10 0v-8\" /><path d=\"M5 9m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0\" /><path d=\"M19 9m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0\" />",
    shield: "<path d=\"M12 3a12 12 0 0 0 8.5 3a12 12 0 0 1 -8.5 15a12 12 0 0 1 -8.5 -15a12 12 0 0 0 8.5 -3\" />",
    bell: "<path d=\"M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3h-16a4 4 0 0 0 2 -3v-3a7 7 0 0 1 4 -6\" /><path d=\"M9 17v1a3 3 0 0 0 6 0v-1\" />"
  };
  const icon = (name, cls = 'r-ico') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.award}</svg>`;

  const state = { summary: null, league: null, latam: null, tab: 'cronograma', push: null, loaded: false };

  // ───────────── Carga ─────────────
  async function load() {
    try {
      const [summary, league] = await Promise.all([MX.api('/api/gamification/me'), MX.api('/api/gamification/league')]);
      state.summary = summary; state.league = league; state.loaded = true;
      renderAll();
      if (window.MXPlan) window.MXPlan.load();
      loadTop();
      refreshPush();
      syncExistingSubscription();
      if (!safeGet('mx_racha_intro')) { safeSet('mx_racha_intro', '1'); showIntro(); }
    } catch (err) {
      const box = $('racha-error');
      if (box) { box.textContent = err.message || 'No se pudo cargar tu progreso'; box.hidden = false; }
    }
  }
  function renderAll() {
    const s = state.summary;
    renderBadge(s.streak);
    renderHero(s);
    renderLeague(state.league);
    renderAchievements(s);
    renderHow(s, state.league);
    selectTab(state.tab);
  }
  function safeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } }

  // ───────────── Insignia de la barra superior ─────────────
  function renderBadge(st) {
    const b = $('streak-badge');
    if (!b) return;
    $('streak-count').textContent = st.current;
    b.hidden = false;
    b.classList.toggle('is-risk', !!st.at_risk);
    b.classList.toggle('is-cold', st.current === 0);
    b.title = st.at_risk ? `Tu racha de ${st.current} días está en riesgo: registra tu día` : (st.current ? `Racha de ${st.current} días` : 'Aún no tienes racha');
  }
  // Tras marcar una actividad: actualiza la racha, la meta, el nivel y los logros sin recargar toda la pantalla.
  async function refreshSummary() {
    try { const s = await MX.api('/api/gamification/me'); state.summary = s; renderBadge(s.streak); renderHero(s); renderAchievements(s); } catch (e) { /* silencioso */ }
  }
  async function refreshBadge() {
    try { const s = await MX.api('/api/gamification/me'); state.summary = s; renderBadge(s.streak); } catch (e) { /* silencioso */ }
  }

  // ───────────── Encabezado: racha, semana, meta, nivel, protectores ─────────────
  function countUp(el, to) {
    if (reduced() || to === 0) { el.textContent = to; return; }
    const t0 = performance.now(); const dur = 650;
    const step = (t) => { const p = Math.min(1, (t - t0) / dur); el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }
  function streakMessage(st) {
    if (st.current === 0) return 'Cumple tu cronograma o registra tu actividad de hoy y enciende tu racha.';
    if (st.today_done) return `Racha asegurada hoy. Mañana serán ${st.current + 1} días.`;
    return `Hoy todavía no suma. Cumple tu cronograma o registra tu actividad antes de medianoche para no perder tus ${st.current} días.`;
  }
  function renderHero(s) {
    const st = s.streak;
    const hero = $('streak-hero');
    hero.classList.toggle('is-lit', st.today_done);
    hero.classList.toggle('is-risk', st.at_risk);
    hero.classList.toggle('is-cold', st.current === 0);
    countUp($('r-streak'), st.current);
    $('r-streak-unit').textContent = st.current === 1 ? 'día de racha' : 'días de racha';
    $('r-streak-msg').textContent = streakMessage(st);
    $('r-best').textContent = `Mejor racha: ${st.longest} ${st.longest === 1 ? 'día' : 'días'}`;
    $('r-week').innerHTML = st.week.map((d) => `
      <div class="wd wd--${d.state}${d.is_today ? ' is-today' : ''}" title="${esc(d.date)}">
        <span class="wd-gem" aria-hidden="true"></span>
        <span class="wd-name">${esc(d.name)}</span>
        <span class="sr-only">${d.state === 'done' ? 'Día completado' : d.state === 'freeze' ? 'Día cubierto por un protector' : d.state === 'missed' ? 'Día perdido' : d.is_today ? 'Hoy' : 'Día por venir'}</span>
      </div>`).join('');
    const cta = $('r-cta');
    cta.hidden = st.today_done;
    $('racha-banner').hidden = !st.at_risk;
    $('racha-banner-text').textContent = `Tu racha de ${st.current} ${st.current === 1 ? 'día' : 'días'} se apaga hoy. Cumple tu cronograma o registra tu actividad para mantenerla.`;

    // Meta diaria
    const g = s.goal;
    $('r-goal-xp').textContent = g.xp_today;
    $('r-goal-total').textContent = g.goal_xp;
    $('r-goal-fill').style.width = `${g.pct}%`;
    $('r-goal-hint').textContent = g.reached ? 'Meta cumplida hoy. Cada XP extra cuenta para tu liga.' : `Te faltan ${g.goal_xp - g.xp_today} XP para cumplirla (+${(s.xp_sources.find((x) => x.key === 'daily_goal') || {}).xp || 20} XP de bono).`;
    const labels = { 20: 'Casual', 40: 'Regular', 80: 'Intenso' };
    $('r-goal-pick').innerHTML = g.options.map((o) => `<button type="button" class="seg-btn${o === g.goal_xp ? ' on' : ''}" data-goal="${o}" aria-pressed="${o === g.goal_xp}">${o}<span>${labels[o] || ''}</span></button>`).join('');

    // Nivel
    const lv = s.level;
    $('r-level').textContent = lv.level;
    $('r-level-fill').style.width = `${lv.pct}%`;
    $('r-level-hint').textContent = `${lv.needed} XP para el nivel ${lv.level + 1}`;
    $('r-xp-total').textContent = lv.xp.toLocaleString('es');
    $('r-xp-week').textContent = s.xp_week.toLocaleString('es');

    // Protectores
    $('r-freezes').innerHTML = Array.from({ length: st.max_freezes }, (_, i) => `<span class="fz${i < st.freezes ? ' on' : ''}">${icon('shield', 'r-ico')}</span>`).join('');
    $('r-freeze-hint').textContent = st.freezes
      ? `Tienes ${st.freezes}. Si faltas un día, se usa solo y tu racha sigue.`
      : `Ganas uno cada ${st.freeze_every} días seguidos (máx. ${st.max_freezes}).`;
  }

  // ───────────── Liga ─────────────
  function renderLeague(l) {
    const T = l.tiers;
    $('r-tier-name').textContent = `Liga ${l.tier_name}`;
    $('r-tier-ends').textContent = l.ends_in_hours >= 24 ? `Cierra en ${Math.floor(l.ends_in_hours / 24)} d ${l.ends_in_hours % 24} h` : `Cierra en ${l.ends_in_hours} h`;
    $('r-ladder').innerHTML = T.map((name, i) => `<div class="lad${i === l.tier ? ' on' : ''}${i < l.tier ? ' past' : ''}" style="--s:${20 + i * 4}px" title="${esc(name)}"><span class="lad-gem"></span><span class="lad-name">${esc(name)}</span></div>`).join('');
    const z = l.zones;
    $('r-league-rule').textContent = z.up
      ? `Los ${z.up} primeros suben a ${l.next_tier_name || 'la cima'} y los ${z.down} últimos bajan. Se reinicia cada lunes.`
      : 'Con 5 o más personas en tu grupo se activan los ascensos y descensos. Se reinicia cada lunes.';
    $('r-league-gap').textContent = l.xp_to_promotion ? `Te faltan ${l.xp_to_promotion} XP para entrar a la zona de ascenso.` : (l.my_zone === 'up' ? 'Estás en zona de ascenso. Defiende tu puesto.' : (l.my_zone === 'down' ? 'Estás en zona de descenso: suma XP para salir.' : ''));
    if (!l.rows.length) { $('r-league-list').innerHTML = '<li class="muted">Aún no hay actividad en tu grupo esta semana. Sé la primera persona.</li>'; return; }
    $('r-league-list').innerHTML = l.rows.map((r) => `
      <li class="lg-row lg-${r.zone}${r.me ? ' is-me' : ''}">
        <span class="lg-rank">${r.rank}</span>
        <span class="lg-name">${esc(r.full_name)}${r.me ? ' <span class="muted">(tú)</span>' : ''}${r.system_name ? ` <span class="muted lg-sys">· ${esc(r.system_name)}</span>` : ''}</span>
        <span class="lg-zone" aria-label="${r.zone === 'up' ? 'Zona de ascenso' : r.zone === 'down' ? 'Zona de descenso' : ''}">${r.zone === 'up' ? '<i class="zone-up"></i>' : r.zone === 'down' ? '<i class="zone-down"></i>' : ''}</span>
        <span class="lg-xp">${r.xp.toLocaleString('es')} XP</span>
      </li>`).join('');
  }

  // ───────────── Logros ─────────────
  function renderAchievements(s) {
    const got = s.achievements.filter((a) => a.unlocked).length;
    $('r-ach-count').textContent = `${got} de ${s.achievements.length}`;
    $('r-ach').innerHTML = s.achievements.map((a) => `
      <div class="ach ${a.unlocked ? 'is-on' : 'is-off'}">
        <div class="ach-ico">${icon(a.icon)}</div>
        <div class="ach-name">${esc(a.label)}</div>
        <div class="ach-desc">${esc(a.desc)}</div>
        <div class="ach-state">${a.unlocked ? `Logrado el ${esc(String(a.unlocked_at).slice(0, 10))}` : 'Por lograr'}</div>
      </div>`).join('');
  }

  // ───────────── Top de la semana (clientes nuevos y books) ─────────────
  // Por defecto se ve toda Latinoamérica; con un toque se cambia al sistema de la persona.
  const top = { scope: 'latam', systemId: null, data: null, busy: false };
  const MES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const dayLabel = (ymd) => { const [, m, d] = ymd.split('-').map(Number); return `${d} ${MES[m - 1]}`; };
  async function loadTop() {
    if (top.busy) return; top.busy = true;
    try {
      const q = `?scope=${top.scope}${top.systemId ? `&system_id=${encodeURIComponent(top.systemId)}` : ''}`;
      top.data = await MX.api(`/api/gamification/top-week${q}`);
      top.scope = top.data.scope; top.systemId = top.data.system_id;
      renderTop();
    } catch (e) { const l = $('tw-clients'); if (l) l.innerHTML = `<li class="muted tw-empty">${esc(e.message)}</li>`; }
    finally { top.busy = false; }
  }
  function renderTop() {
    const d = top.data; if (!d || !$('top-week')) return;
    const left = d.days_left <= 0 ? 'cierra hoy a medianoche' : d.days_left === 1 ? 'cierra el domingo a medianoche' : `cierra el domingo · faltan ${d.days_left} días`;
    $('tw-sub').textContent = `${dayLabel(d.week_start)} – ${dayLabel(d.week_end)} · ${left}`;
    // Selector: Latinoamérica / mi sistema (el Líder Supremo elige cualquier sistema).
    const latamBtn = `<button type="button" class="seg-btn${d.scope === 'latam' ? ' on' : ''}" data-tw-scope="latam" aria-pressed="${d.scope === 'latam'}">Latinoamérica</button>`;
    let sysCtl = '';
    if (d.systems && d.systems.length) {
      sysCtl = `<select class="tw-select${d.scope === 'system' ? ' on' : ''}" id="tw-system" aria-label="Ver un sistema"><option value="">Por sistema…</option>${d.systems.map((x) => `<option value="${x.id}"${d.scope === 'system' && d.system_id === x.id ? ' selected' : ''}>${esc(x.nombre)}</option>`).join('')}</select>`;
    } else if (d.own_system_name) {
      sysCtl = `<button type="button" class="seg-btn${d.scope === 'system' ? ' on' : ''}" data-tw-scope="system" aria-pressed="${d.scope === 'system'}">${esc(d.own_system_name)}</button>`;
    }
    $('tw-scope').innerHTML = latamBtn + sysCtl;
    renderBoard('clients', d.clients, 'cliente nuevo', 'clientes nuevos', d.scope === 'latam', d.competes);
    renderBoard('books', d.books, 'book', 'books', d.scope === 'latam', d.competes);
  }
  function renderBoard(key, b, one, many, showSystem, competes) {
    const unit = (n) => (n === 1 ? one : many);
    $(`tw-${key}`).innerHTML = b.top.length ? b.top.map((r, i) => `
      <li class="tw-row tw-row--${i + 1}${r.me ? ' is-me' : ''}">
        <span class="tw-medal" aria-label="Puesto ${i + 1}">${i + 1}</span>
        <span class="tw-who"><span class="tw-name">${esc(r.name)}${r.me ? ' <span class="tw-you">Tú</span>' : ''}</span>
          <span class="tw-meta">${showSystem && r.system_name ? `${esc(r.system_name)}` : ''}${showSystem && r.system_name && r.streak ? ' · ' : ''}${r.streak ? `<span class="tw-streak" title="Racha activa">🔥 ${r.streak} ${r.streak === 1 ? 'día' : 'días'}</span>` : ''}</span></span>
        <span class="tw-n" aria-label="${r.n} ${unit(r.n)}">${r.n}</span>
      </li>`).join('') : `<li class="tw-empty">Nadie ha sumado ${many} esta semana. ¡El primero se queda con el puesto 1!</li>`;
    const meEl = $(`tw-${key}-me`); meEl.hidden = !competes; // el Líder Supremo mira, no compite
    if (!competes) return;
    const m = b.me;
    let msg;
    if (m.in_top) msg = `<strong>¡Estás en el top 3!</strong> Defiende tu puesto hasta el domingo.`;
    else if (!m.n) msg = `Aún no sumas ${many} esta semana. ${m.need === 1 ? `Con <strong>1 ${one}</strong> entras` : `Con <strong>${m.need} ${unit(m.need)}</strong> entras`} al top 3.`;
    else msg = `Vas en el puesto <strong>${m.rank}</strong> con ${m.n} ${unit(m.n)}. Te ${m.need === 1 ? 'falta' : 'faltan'} <strong>${m.need} ${unit(m.need)}</strong> para el top 3.`;
    meEl.innerHTML = msg;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tw-scope]'); if (!b) return;
    if (b.dataset.twScope === top.scope) return;
    top.scope = b.dataset.twScope; top.systemId = null; loadTop();
  });
  document.addEventListener('change', (e) => {
    if (e.target.id !== 'tw-system') return;
    if (!e.target.value) { top.scope = 'latam'; top.systemId = null; } else { top.scope = 'system'; top.systemId = e.target.value; }
    loadTop();
  });

  // ───────────── Top LATAM (se carga al abrir la pestaña) ─────────────
  async function loadLatam() {
    if (state.latam) return;
    try {
      const [signs, bit] = await Promise.all([MX.api('/api/rankings/latam-signs'), MX.api('/api/rankings/latam-bit')]);
      state.latam = { signs, bit };
      $('latam-signs').innerHTML = latamRows(signs.rows, 'signs');
      $('latam-bit').innerHTML = latamRows(bit.rows, 'bit_shows');
    } catch (e) { $('latam-signs').innerHTML = `<li class="muted">${esc(e.message)}</li>`; }
  }
  function latamRows(rows, metric) {
    if (!rows || !rows.length) return '<li class="muted">Sin datos del mes aún.</li>';
    return rows.map((r, i) => `
      <li class="lg-row${r.id === (MX.me() || {}).id ? ' is-me' : ''}">
        <span class="lg-rank">${i + 1}</span>
        <span class="lg-name">${esc(r.full_name)}${r.system_name ? ` <span class="muted lg-sys">· ${esc(r.system_name)}</span>` : ''}</span>
        <span class="lg-zone"></span>
        <span class="lg-xp">${r[metric]}</span>
      </li>`).join('');
  }

  // ───────────── Cómo ganar XP ─────────────
  function renderHow(s, l) {
    $('how-sources').innerHTML = s.xp_sources.map((x) => `
      <tr><td><strong>${esc(x.label)}</strong><div class="muted how-where">${esc(x.where)}</div></td><td class="num how-xp">+${x.xp} XP</td><td class="muted">${esc(x.per)}</td></tr>`).join('');
    const lv = [2, 3, 4, 5, 6, 8, 10].map((n) => `<tr><td>Nivel ${n}</td><td class="num">${(60 * (n - 1) ** 2).toLocaleString('es')} XP</td></tr>`).join('');
    $('how-levels').innerHTML = lv;
    $('how-tiers').textContent = l.tiers.join('  ›  ');
  }

  // ───────────── Pestañas ─────────────
  function selectTab(name) {
    state.tab = name;
    document.querySelectorAll('[data-rtab]').forEach((b) => { const on = b.dataset.rtab === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
    document.querySelectorAll('[data-rpanel]').forEach((p) => { p.hidden = p.dataset.rpanel !== name; });
    if (name === 'latam') loadLatam();
  }

  // ───────────── Celebración al avanzar ─────────────
  function sheet(html, cls = '') {
    const root = $('celebrate');
    root.className = `celebrate ${cls}`;
    root.innerHTML = `<div class="cel-card" role="dialog" aria-modal="true">${html}</div><div class="cel-burst" aria-hidden="true"></div>`;
    root.hidden = false;
    document.body.classList.add('cel-open');
    const burst = root.querySelector('.cel-burst');
    if (!reduced() && cls.includes('cel--win')) {
      for (let i = 0; i < 16; i += 1) {
        const a = (i / 16) * Math.PI * 2; const d = 110 + (i % 3) * 50;
        const el = document.createElement('i');
        el.style.setProperty('--x', `${Math.cos(a) * d}px`); el.style.setProperty('--y', `${Math.sin(a) * d}px`);
        el.style.setProperty('--delay', `${(i % 4) * 40}ms`);
        el.className = i % 4 === 0 ? 'teal' : '';
        burst.appendChild(el);
      }
    }
    const close = () => { root.hidden = true; root.innerHTML = ''; document.body.classList.remove('cel-open'); };
    root.querySelectorAll('[data-cel-close]').forEach((b) => b.addEventListener('click', close));
    root.addEventListener('click', (e) => { if (e.target === root) close(); }, { once: true });
    const first = root.querySelector('button'); if (first) first.focus();
    return close;
  }

  function celebrate(g) {
    if (!g) return;
    const rows = [];
    (g.xp_gained || []).forEach((x) => {
      const src = ((state.summary || {}).xp_sources || []).find((o) => o.key === x.action);
      const label = x.action === 'daily_activity' ? 'Registrar tu actividad del día'
        : x.action === 'book' ? `${x.count} book${x.count === 1 ? '' : 's'} registrado${x.count === 1 ? '' : 's'}`
        : x.action === 'plan_task' ? `${x.count} actividad${x.count === 1 ? '' : 'es'} cumplida${x.count === 1 ? '' : 's'}`
        : (src ? src.label : x.action);
      rows.push(`<li><span>${esc(label)}</span><strong>+${x.xp} XP</strong></li>`);
    });
    if (g.goal_reached) rows.push(`<li class="win"><span>Meta del día cumplida</span><strong>+20 XP</strong></li>`);
    const names = (g.unlocked || []).map((k) => { const a = ((state.summary || {}).achievements || []).find((x) => x.key === k); return a ? a.label : k; });
    names.forEach((n) => rows.push(`<li class="win"><span>Logro desbloqueado: ${esc(n)}</span><strong>${icon('award', 'r-ico r-ico--sm')}</strong></li>`));
    if (g.freeze_earned) rows.push(`<li class="win"><span>Ganaste un protector de racha</span><strong>${icon('shield', 'r-ico r-ico--sm')}</strong></li>`);
    if (!rows.length && !g.just_incremented) return;
    const st = g.streak || { current: 0 };
    const milestone = { 7: 'Una semana entera.', 14: 'Dos semanas seguidas.', 30: 'Un mes completo. Eso es constancia.', 100: 'Cien días. Leyenda.' }[st.current] || '';
    const can = canAskPush();
    const head = g.just_incremented
      ? `<div class="cel-flame">${icon('flame', 'r-ico r-ico--xl')}</div><div class="cel-num">${st.current}</div><div class="cel-title">${st.current === 1 ? 'día de racha' : 'días de racha'}</div>${milestone ? `<p class="cel-note">${milestone}</p>` : ''}`
      : `<div class="cel-flame">${icon('bolt', 'r-ico r-ico--xl')}</div><div class="cel-title">Buen trabajo</div>`;
    sheet(`${head}<ul class="cel-list">${rows.join('')}</ul>
      ${g.level ? `<p class="cel-level">Nivel ${g.level.level} · ${g.level.needed} XP para el siguiente</p>` : ''}
      <div class="cel-actions">${can ? '<button type="button" class="ghost-btn" id="cel-push">Activar avisos de racha</button>' : ''}<button type="button" class="primary" data-cel-close>Seguir</button></div>`, 'cel--win');
    const pb = $('cel-push');
    if (pb) pb.addEventListener('click', async () => { pb.disabled = true; await enablePush(); pb.textContent = 'Avisos activados'; });
    renderBadge(g.streak);
    load();
  }

  // Bienvenida: se muestra una sola vez.
  function showIntro() {
    sheet(`
      <div class="cel-title cel-title--left">Así funciona Mi racha</div>
      <ol class="intro-steps">
        <li><span class="intro-n" data-n="1"></span><div><strong>Cada día cuenta.</strong> Cumple tu cronograma, registra tu actividad del día o llega a tu meta de XP y tu racha sube. Si faltas, se reinicia.</div></li>
        <li><span class="intro-n" data-n="2"></span><div><strong>El XP son tus puntos.</strong> Los ganas registrando books, y cuando tus invitados hacen show, B.I.T o firman. Mira la pestaña «Cómo ganar XP».</div></li>
        <li><span class="intro-n" data-n="3"></span><div><strong>Compites en una liga semanal.</strong> Cada lunes se reinicia: los mejores suben de liga y los últimos bajan.</div></li>
      </ol>
      <div class="cel-actions"><button type="button" class="primary" data-cel-close>Entendido</button></div>`, 'cel--intro');
  }

  // ───────────── Avisos push ─────────────
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  function canAskPush() { return pushSupported() && Notification.permission === 'default' && !(state.push && state.push.subscribed) && state.push && state.push.configured; }
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };

  async function getRegistration() {
    const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
    await navigator.serviceWorker.ready;
    return reg;
  }
  async function enablePush() {
    const note = $('r-push-note');
    try {
      if (!pushSupported()) throw new Error('Tu navegador no admite avisos');
      const cfg = await MX.api('/api/push/config');
      if (!cfg.configured) throw new Error('Los avisos aún no están activos en el servidor');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('No diste permiso para los avisos');
      const reg = await getRegistration();
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(cfg.public_key) });
      state.push = await MX.api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
      state.push.configured = true;
      if (note) note.textContent = '';
    } catch (err) {
      if (note) note.textContent = err.message;
    }
    renderPush();
  }
  async function disablePush() {
    try {
      const reg = await navigator.serviceWorker.getRegistration('./');
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await MX.api('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }); await sub.unsubscribe(); }
      state.push = await MX.api('/api/push/prefs');
    } catch (err) { $('r-push-note').textContent = err.message; }
    renderPush();
  }
  async function refreshPush() {
    try {
      const [prefs, cfg] = await Promise.all([MX.api('/api/push/prefs'), MX.api('/api/push/config')]);
      state.push = { ...prefs, configured: cfg.configured };
    } catch (e) { state.push = null; }
    renderPush();
  }
  // Si ya había permiso, se asegura que el dispositivo siga suscrito (y que el service worker esté al día).
  async function syncExistingSubscription() {
    try {
      if (!pushSupported() || Notification.permission !== 'granted' || !state.push || !state.push.configured) return;
      const reg = await getRegistration();
      const sub = await reg.pushManager.getSubscription();
      if (sub) await MX.api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: sub.toJSON() }) });
    } catch (e) { /* silencioso */ }
  }
  function renderPush() {
    const box = $('r-push');
    if (!box) return;
    const p = state.push;
    let html = '';
    if (!pushSupported()) {
      html = isIos() && !isStandalone()
        ? '<p class="push-msg">En iPhone, los avisos funcionan al instalar el dashboard: toca <strong>Compartir</strong> y luego <strong>Agregar a pantalla de inicio</strong>. Después ábrelo desde ahí.</p>'
        : '<p class="push-msg muted">Tu navegador no admite avisos. Prueba con Chrome, Edge o Safari actualizado.</p>';
    } else if (!p) {
      html = '<p class="push-msg muted">No se pudo consultar tus avisos.</p>';
    } else if (!p.configured) {
      html = '<p class="push-msg muted">Los avisos aún no están activos en el servidor.</p>';
    } else if (Notification.permission === 'denied') {
      html = '<p class="push-msg">Bloqueaste los avisos en este navegador. Actívalos desde el candado junto a la dirección y recarga.</p>';
    } else if (!p.subscribed) {
      html = '<p class="push-msg">Te avisamos cuando tu racha esté en riesgo, cuando un invitado te dé XP y cuando cierre tu liga.</p><button type="button" class="primary sm" id="r-push-on">Activar avisos</button>';
    } else {
      const times = ['07:00', '08:00', '09:00', '12:00', '15:00', '17:00', '18:00', '18:30', '19:00', '20:00', '20:30'];
      if (!times.includes(p.reminder_time)) times.push(p.reminder_time);
      times.sort();
      html = `
        <label class="push-switch"><input type="checkbox" id="r-push-enabled" ${p.enabled ? 'checked' : ''} /><span>Avisos activados en este dispositivo</span></label>
        <div class="push-row"><label for="r-push-time" class="push-lbl">Recordarme a las</label>
          <select id="r-push-time" ${p.enabled ? '' : 'disabled'}>${times.map((t) => `<option value="${t}"${t === p.reminder_time ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
        <p class="push-msg muted">Máximo 3 avisos al día. Si ya cumpliste el día, no te molestamos.</p>
        <div class="push-actions"><button type="button" class="ghost-btn" id="r-push-test">Enviarme una prueba</button><button type="button" class="ghost-btn" id="r-push-off">Quitar este dispositivo</button></div>`;
    }
    box.innerHTML = html + '<p class="push-msg push-err" id="r-push-note" aria-live="polite"></p>';
  }

  // ───────────── Eventos ─────────────
  document.addEventListener('click', async (e) => {
    const t = e.target.closest('button, [data-rtab]');
    if (!t) return;
    if (t.dataset && t.dataset.rtab) return selectTab(t.dataset.rtab);
    if (t.id === 'r-cta') return MX.go('messages');
    if (t.id === 'racha-banner-go') return MX.go('messages');
    if (t.dataset && t.dataset.goal) {
      try { await MX.api('/api/gamification/goal', { method: 'PUT', body: JSON.stringify({ goal_xp: parseInt(t.dataset.goal, 10) }) }); state.summary = await MX.api('/api/gamification/me'); renderHero(state.summary); renderBadge(state.summary.streak); }
      catch (err) { alert(err.message); }
      return;
    }
    if (t.id === 'r-push-on') { t.disabled = true; await enablePush(); }
    if (t.id === 'r-push-off') await disablePush();
    if (t.id === 'r-push-test') {
      try { await MX.api('/api/push/test', { method: 'POST' }); $('r-push-note').textContent = 'Prueba enviada. Debería llegarte en unos segundos.'; }
      catch (err) { $('r-push-note').textContent = err.message; }
    }
    if (t.id === 'r-how-intro') showIntro();
  });
  document.addEventListener('change', async (e) => {
    if (e.target.id === 'r-push-enabled') { state.push = (await MX.api('/api/push/prefs', { method: 'PUT', body: JSON.stringify({ enabled: e.target.checked }) })); state.push.configured = true; renderPush(); }
    if (e.target.id === 'r-push-time') {
      try { state.push = await MX.api('/api/push/prefs', { method: 'PUT', body: JSON.stringify({ reminder_time: e.target.value }) }); state.push.configured = true; } catch (err) { alert(err.message); }
      renderPush();
    }
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('celebrate').hidden) { $('celebrate').hidden = true; $('celebrate').innerHTML = ''; document.body.classList.remove('cel-open'); } });

  window.MXRacha = { load, refreshBadge, refreshSummary, celebrate, selectTab, state };
})();

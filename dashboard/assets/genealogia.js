// "Genealogía": árbol genealógico en forma de gráfica (como el Backoffice). Se puede mover con el dedo o el mouse,
// acercar con pellizco o con los botones, y agregar, editar, mover y quitar personas.
//   · Si la persona ya está en la plataforma, recibe una solicitud: solo cuando acepta se ven sus datos.
//   · Los árboles de las personas que aceptan se acomodan solos debajo de ellas.
//   · Los seguimientos (pasaron el B.I.T y el Power Talk, aún no firman) se colocan SOLO debajo de quien los invitó.
// Usa el puente window.MX que expone app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => Number(n || 0).toLocaleString('es');
  const cut = (s, n) => { s = String(s || ''); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

  const state = {
    data: null, period: 'month', owner: '', collapsed: new Set(), seeded: false,
    selected: null, mode: null, showSlots: false, full: false, view: { x: 0, y: 0, k: 1 }, fitted: false,
    moreOpen: false, followTab: 'L',
  };
  const PERIODS = [['month', 'Este mes'], ['prev_month', 'Mes pasado'], ['d90', '90 días'], ['all', 'Todo']];
  const SIDE_LABEL = { L: 'izquierda', R: 'derecha' };
  const TEAM_LABEL = { L: 'izquierdo', R: 'derecho' };
  const W = 168; const H = 66; const RW = 210; const RH = 76; const SH = 40; const XGAP = 190; const YGAP = 124;

  // ───────────── Carga ─────────────
  async function load(keepView = true) {
    const root = $('gn-root');
    if (!root) return;
    if (!state.data) root.innerHTML = '<p class="muted">Cargando…</p>';
    try {
      const q = `?period=${encodeURIComponent(state.period)}${state.owner ? `&owner=${encodeURIComponent(state.owner)}` : ''}`;
      const isSupreme = !!(MX.me() && MX.me().role === 'lider_supremo');
      const [data, all] = await Promise.all([
        MX.api(`/api/genealogy${q}`),
        isSupreme ? MX.api('/api/genealogy/all').catch(() => null) : Promise.resolve(null),
      ]);
      state.data = data; state.all = all;
      const real = state.data.nodes.filter((n) => !n.ghost);
      if (!state.seeded) { // árboles grandes: se abren 3 niveles; el resto se abre tocando el círculo de cada persona
        if (real.length > 60) real.filter((n) => n.depth >= 3).forEach((n) => state.collapsed.add(n.parent_key));
        state.seeded = true;
      }
      if (state.selected && !state.data.nodes.some((n) => n.key === state.selected)) state.selected = null;
      if (!keepView) state.fitted = false;
      render();
      refreshBell();
    } catch (err) {
      root.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  }

  // ───────────── Pantalla ─────────────
  function render() {
    const d = state.data; const root = $('gn-root');
    const empty = d.nodes.filter((n) => !n.ghost).length === 0;
    root.innerHTML = `
      ${allTrees()}
      ${toolbar(d)}
      ${d.can_edit ? '' : `<div class="gn-viewing">Estás viendo la genealogía de <strong>${esc(d.owner.full_name)}</strong> (${esc(d.owner.role_label)}). Solo lectura: ves lo que esa persona ve.</div>`}
      ${d.can_edit ? requestsBanner(d) : ''}
      ${d.can_edit ? sponsorPanel(d) : ''}
      ${empty && d.can_edit ? intro() : ''}
      ${tiles(d)}
      <div class="gn-stage${state.full ? ' is-full' : ''}" id="gn-stage">
        <div class="gn-bar">
          <div class="gn-legend" aria-hidden="true"><span class="lg lg-L"></span>Equipo izquierdo<span class="lg lg-R"></span>Equipo derecho<span class="lg lg-S"></span>Seguimiento</div>
          <div class="gn-ctrls">
            <button type="button" class="gn-ctrl${state.showSlots ? ' is-on' : ''}" data-gn="slots" title="Mostrar los lugares libres de todo tu árbol"${d.can_edit ? '' : ' hidden'}>Lugares libres</button>
            <button type="button" class="gn-ctrl gn-ctrl--desk" data-gn="expand" title="Abrir todos los equipos">Abrir todo</button>
            <button type="button" class="gn-ctrl gn-ctrl--desk" data-gn="fold" title="Dejar abiertos solo los primeros niveles">Plegar</button>
            <button type="button" class="gn-ctrl" data-gn="zoom-out" aria-label="Alejar">−</button>
            <button type="button" class="gn-ctrl" data-gn="zoom-in" aria-label="Acercar">+</button>
            <button type="button" class="gn-ctrl" data-gn="fit">Ajustar</button>
            <button type="button" class="gn-ctrl" data-gn="full" aria-label="${state.full ? 'Salir de pantalla completa' : 'Pantalla completa'}">${state.full ? 'Salir' : 'Ampliar'}</button>
          </div>
        </div>
        <div class="gn-modebar" id="gn-modebar" hidden></div>
        <div class="gn-canvas" id="gn-canvas" tabindex="0" aria-label="Árbol genealógico"></div>
        <aside class="gn-sheet" id="gn-sheet" hidden></aside>
        <p class="gn-hint">Arrastra para moverte · pellizca o usa + / − para acercar · toca a una persona para ver sus datos${d.can_edit ? ' · toca un lugar libre para agregar' : ''}.</p>
      </div>
      ${details(d)}
      ${followPanel(d)}`;
    drawGraph();
  }

  // Solo Líder Supremo: todos los árboles que la gente va llenando (no tienen que estar conectados entre sí).
  function allTrees() {
    const a = state.all;
    if (!a) return '';
    const t = a.totals;
    const cards = a.trees.map((x) => {
      const where = [x.system_name, x.module_number ? `Módulo ${x.module_number}` : ''].filter(Boolean).join(' · ');
      const fresh = x.added_24h ? `<span class="gn-all-new">+${num(x.added_24h)} hoy</span>` : (x.added_7d ? `<span class="gn-all-new is-week">+${num(x.added_7d)} esta semana</span>` : '');
      return `<button type="button" class="gn-all-card${String(x.owner_id) === String(state.owner) ? ' is-current' : ''}" data-gn="open-tree" data-owner="${x.owner_id}">
        <span class="gn-all-top"><strong>${esc(x.full_name)}</strong>${fresh}</span>
        <span class="gn-all-sub muted">${esc(x.bhip_id || '')} · ${esc(x.role_label)}${where ? ` · ${esc(where)}` : ''}</span>
        <span class="gn-all-nums"><span><b>${num(x.people)}</b> ${x.people === 1 ? 'persona' : 'personas'}</span><span class="gn-all-l"><b>${num(x.left)}</b> izq.</span><span class="gn-all-r"><b>${num(x.right)}</b> der.</span></span>
        <span class="gn-all-sub muted">${num(x.accepted)} ${x.accepted === 1 ? 'comparte' : 'comparten'} sus datos${x.pending ? ` · ${num(x.pending)} por responder` : ''}${x.last_activity ? ` · Última actividad ${esc(ago(x.last_activity))}` : ''}</span>
      </button>`;
    }).join('');
    return `<details class="panel gn-all" id="gn-all"${state.allOpen === false ? '' : ' open'}>
      <summary><span class="gn-all-title">Todas las genealogías</span><span class="muted">${num(t.trees)} ${t.trees === 1 ? 'árbol' : 'árboles'} · ${num(t.people)} ${t.people === 1 ? 'persona' : 'personas'}${t.added_7d ? ` · +${num(t.added_7d)} esta semana` : ''}</span></summary>
      ${a.trees.length ? `<p class="r-hint">Aparecen aquí conforme cada persona llena su genealogía, estén conectadas entre sí o no. Toca una para verla (solo lectura).</p><div class="gn-all-grid">${cards}</div>` : '<p class="muted">Todavía nadie ha empezado su genealogía. Cuando alguien agregue a su primera persona, aparecerá aquí.</p>'}
    </details>`;
  }

  function toolbar(d) {
    const people = d.people || [];
    return `<div class="gn-toolbar">
      ${(people.length || state.owner) ? `<div class="gn-owner"><label for="gn-owner">Ver la genealogía de</label>
        <select id="gn-owner"><option value="">Mi genealogía</option>${people.map((p) => `<option value="${p.id}"${String(p.id) === String(state.owner) ? ' selected' : ''}>${esc(p.full_name)} · ${p.people} personas</option>`).join('')}${state.owner && !people.some((p) => String(p.id) === String(state.owner)) ? `<option value="${esc(state.owner)}" selected>${esc(d.owner.full_name)}</option>` : ''}</select></div>` : '<div></div>'}
      <div class="gn-toolbar-r">
        ${d.can_edit ? '<button type="button" class="ghost-btn" data-gn="privacy">Quién ve mis datos</button>' : ''}
        <div class="tab-bar gn-periods" role="tablist" aria-label="Periodo">
          ${PERIODS.map(([k, l]) => `<button type="button" class="tab-btn${state.period === k ? ' active' : ''}" data-gn-period="${k}" role="tab" aria-selected="${state.period === k}">${l}</button>`).join('')}
        </div>
      </div>
    </div>`;
  }

  // Quién te firmó: no siempre es la persona que tienes arriba en el árbol, por eso se pregunta aparte.
  function sponsorPanel(d) {
    const sp = d.sponsor;
    if (!sp) {
      return `<article class="panel gn-sponsor">
        <div><h3 class="gn-req-title">¿Quién te firmó?</h3>
        <p class="how-p">Es tu patrocinador: la persona que te inscribió en el negocio. Puede ser distinta a la que tienes arriba en tu árbol, por eso lo preguntamos aparte. Si no recuerdas su ID BHIP, con su nombre basta.</p></div>
        <button type="button" class="primary" data-gn="sponsor">Responder</button></article>`;
    }
    const who = sp.none ? 'Eres el primero de tu línea (sin patrocinador)' : `Te firmó <strong>${esc(sp.name)}</strong>${sp.bhip_id ? ` · ${esc(sp.bhip_id)}` : ''}${sp.in_platform ? ' · está en la plataforma' : ''}`;
    return `<div class="gn-sponsor-line">${who}<button type="button" class="gn-link" data-gn="sponsor">Cambiar</button></div>`;
  }
  function openSponsor() {
    const sp = (state.data && state.data.sponsor) || {};
    MX.openModal('¿Quién te firmó?', `
      <p class="r-hint gn-where">Es la persona que te inscribió en el negocio. Solo lo guardamos como dato tuyo: no le enviamos ninguna solicitud ni ve tus datos por esto.</p>
      <form id="gn-sp-form" autocomplete="off">
        <div class="field"><label for="gn-sp-name">Su nombre completo</label><input type="text" id="gn-sp-name" maxlength="120" value="${esc(sp.name || '')}" placeholder="Como lo conoces" /></div>
        <div class="field"><label for="gn-sp-bhip">Su ID BHIP (si lo sabes)</label><input type="text" id="gn-sp-bhip" maxlength="30" autocapitalize="characters" spellcheck="false" class="upper" value="${esc(sp.bhip_id || '')}" placeholder="Opcional" />
          <div class="gn-verify" id="gn-sp-lookup"><p class="r-hint">Con el ID verás su nombre para confirmar que es la persona correcta. Si no lo sabes, deja este campo vacío.</p></div></div>
        <div id="gn-sp-err" class="error" hidden></div>
        <div class="gn-form-actions">
          <button type="submit" class="primary">Guardar</button>
          <button type="button" class="ghost-btn" data-sp-none="1">No lo sé / soy el primero de mi línea</button>
        </div>
      </form>`);
    let timer = null; let seq = 0;
    $('gn-sp-bhip').addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const v = $('gn-sp-bhip').value.trim(); const box = $('gn-sp-lookup'); const mine = ++seq;
        if (!v) return;
        try {
          const r = await MX.api(`/api/genealogy/lookup?bhip=${encodeURIComponent(v)}`);
          if (mine !== seq || !$('gn-sp-lookup')) return;
          if (r.is_you) box.innerHTML = '<p class="gn-v gn-v--bad">Ese es tu propio ID BHIP.</p>';
          else if (r.found) { box.innerHTML = `<div class="gn-v gn-v--ok"><div class="gn-v-name">${esc(r.full_name)}</div><div class="gn-v-meta">${esc(r.role_label)}${r.system_name ? ` · ${esc(r.system_name)}` : ''}${r.module_number ? ` · Módulo ${esc(r.module_number)}` : ''}</div><p class="r-hint">¿Es quien te firmó?</p></div>`; $('gn-sp-name').value = r.full_name; }
          else box.innerHTML = '<p class="r-hint">Ese ID no está en la plataforma: se guarda con el nombre que escribas.</p>';
        } catch (e) { /* la consulta es solo una ayuda */ }
      }, 350);
    });
    $('gn-sp-name').focus();
  }
  async function saveSponsor(body) {
    const box = $('gn-sp-err');
    try { await MX.api('/api/genealogy/sponsor', { method: 'PUT', body: JSON.stringify(body) }); MX.closeModal(); await load(); }
    catch (err) { if (box) { box.textContent = err.message; box.hidden = false; } }
  }

  // Primera vez: explica el proceso y el beneficio.
  function intro() {
    return `<article class="panel gn-intro">
      <h3 class="gn-intro-title">Crea tu genealogía tal cual aparece en tu Backoffice</h3>
      <p class="how-p">Creando tu genealogía podrás ver los <strong>books, shows y boletos pagos de todo tu equipo</strong> y así medir tu progreso.</p>
      <ol class="how-list gn-steps">
        <li><strong>Toca un lugar libre</strong> (los recuadros con “+”) y escribe el ID BHIP de la persona que tienes a tu izquierda y a tu derecha.</li>
        <li><strong>Verifica que sea quien crees:</strong> verás su nombre, sistema y módulo antes de guardar.</li>
        <li><strong>Esa persona recibe una solicitud.</strong> Cuando acepta, ves sus books, shows y boletos, y su propio árbol aparece solo debajo de ella.</li>
      </ol>
    </article>`;
  }

  // Solicitudes que me llegaron (me agregaron al árbol de alguien)
  function requestsBanner(d) {
    const pend = (d.requests.incoming || []).filter((r) => r.status === 'pending');
    if (!pend.length) return '';
    return `<article class="panel gn-req">
      <h3 class="gn-req-title">${pend.length === 1 ? 'Te agregaron a un árbol genealógico' : `Te agregaron a ${pend.length} árboles genealógicos`}</h3>
      ${pend.map((r) => `<div class="gn-req-row">
        <p><strong>${esc(r.owner_name)}</strong> (${esc(r.owner_role_label)}) te agregó a su árbol. Si aceptas, podrá ver tus books, shows y boletos pagos. Si no lo conoces, rechaza.</p>
        <div class="gn-req-actions"><button type="button" class="primary" data-gn-resp="accept" data-node="${r.node_id}">Aceptar</button><button type="button" class="ghost-btn" data-gn-resp="reject" data-node="${r.node_id}">Rechazar</button></div>
      </div>`).join('')}
    </article>`;
  }

  // Resumen compacto + detalle (books, shows, boletos y metas)
  function tile(d, t, title, cls) {
    return `<div class="gn-tile ${cls}"><div class="gn-tile-h"><span class="gn-dot"></span>${title}${d.shorter === t.side ? '<span class="tag gold tag--xs">más corto</span>' : ''}</div>
      <div class="gn-tile-n">${num(t.people)}<small>${t.people === 1 ? 'pro' : 'pros'}</small></div>
      <div class="gn-tile-s">${num(t.leaders)} líder${t.leaders === 1 ? '' : 'es'} · ${num(t.professionals)} prof.${t.pending ? ` · <span class="gn-warn">${t.pending} sin responder</span>` : ''}</div></div>`;
  }
  function tiles(d) {
    const f = d.total.followups;
    return `<div class="gn-tiles">
      ${tile(d, d.left, 'Equipo izquierdo', 'L')}${tile(d, d.right, 'Equipo derecho', 'R')}
      <div class="gn-tile S"><div class="gn-tile-h"><span class="gn-dot"></span>Seguimientos · ${esc(d.period_label.toLowerCase())}</div>
        <div class="gn-tile-n">${num(f.total)}<small>${f.total === 1 ? 'persona' : 'personas'}</small></div>
        <div class="gn-tile-s">${num(f.placed)} colocados · ${num(f.unplaced)} por colocar</div></div>
    </div>`;
  }
  function statCell(label, value) { return `<div class="gn-stat"><div class="gn-stat-v">${value}</div><div class="gn-stat-l">${label}</div></div>`; }
  function teamCard(d, t, title) {
    const a = t.activity;
    return `<article class="r-card gn-team">
      <div class="r-card-head"><h3>${title}</h3></div>
      <div class="gn-grid">
        ${statCell('Books', num(a.books))}${statCell('Shows', num(a.shows))}
        ${statCell('Boletos pagos', num(a.boletos_pago))}${statCell('B.I.T', num(a.bit))}
      </div>
      <p class="r-hint">${t.verified} de ${t.people} ${t.people === 1 ? 'persona comparte' : 'personas comparten'} sus datos contigo.${t.unlinked ? ` ${t.unlinked} no ${t.unlinked === 1 ? 'está' : 'están'} en la plataforma.` : ''}${t.rejected ? ` ${t.rejected} rechazó${t.rejected === 1 ? '' : 'aron'}.` : ''} ${num(a.firmados)} ${a.firmados === 1 ? 'firmado' : 'firmados'} en el periodo.</p>
    </article>`;
  }
  function goalCard(d, t, title) {
    const c = d.conversion; const rate = c.rate;
    const pct = t.goal ? Math.min(100, Math.round((t.people / t.goal) * 100)) : 0;
    let text;
    if (t.goal == null) text = d.can_edit ? 'Escribe tu meta de pros para este equipo y te digo cuántos books te faltan.' : 'Aún no definió una meta para este equipo.';
    else if (t.gap === 0) text = `Ya llegaste a tu meta: tienes ${num(t.people)} de ${num(t.goal)} pros.`;
    else if (!rate) text = `Tienes ${num(t.people)} de ${num(t.goal)} pros: te faltan ${num(t.gap)}. Aún no hay datos suficientes para calcular cuántos books necesitas.`;
    else {
      const p = t.projection;
      text = `Tienes ${num(t.people)} de ${num(t.goal)} pros: te faltan <strong>${num(t.gap)}</strong>. Necesitas unos <strong>${num(p.books_for_gap)} books</strong> en total para cerrar esa brecha. Llevas ${num(t.activity.books)} books este periodo (≈ ${p.expected_from_books} pros), así que te faltan unos <strong>${num(p.books_missing)} books</strong> más.`;
    }
    return `<article class="r-card gn-goal">
      <div class="r-card-head"><h3>${title}</h3>
        <label class="gn-goal-in">Meta de pros <input type="number" min="0" step="1" inputmode="numeric" data-gn-goal="${t.side}" value="${t.goal ?? ''}" ${d.can_edit ? '' : 'disabled'} aria-label="Meta de pros del equipo ${TEAM_LABEL[t.side]}" /></label></div>
      <div class="funnel-bar"><div class="funnel-fill" style="width:${pct}%"></div></div>
      <p class="r-hint">${text}</p>
    </article>`;
  }
  function details(d) {
    const c = d.conversion; const a = d.total.activity;
    const note = c.rate
      ? `Conversión de ${c.scope === 'system' ? 'tu sistema' : 'toda la plataforma'} (${c.window}): ${(c.rate * 100).toFixed(2).replace('.', ',')}% de los books terminan firmados, es decir, 1 pro por cada ${num(Math.round(1 / c.rate))} books.${c.scope === 'global' ? ' Tu sistema aún tiene pocos books, por eso uso la de toda la plataforma.' : ''}`
      : 'Todavía no hay firmados registrados en los últimos 90 días para calcular la conversión.';
    return `<details class="gn-more" id="gn-more"${state.moreOpen ? ' open' : ''}>
      <summary>Books, shows, boletos y metas de tu equipo</summary>
      <div class="gn-teams gn-teams--3">
        ${teamCard(d, d.left, 'Equipo izquierdo')}${teamCard(d, d.right, 'Equipo derecho')}
        <article class="r-card gn-team gn-total"><div class="r-card-head"><h3>Total con los tuyos</h3></div>
          <div class="gn-grid">${statCell('Books', num(a.books))}${statCell('Shows', num(a.shows))}${statCell('Boletos pagos', num(a.boletos_pago))}${statCell('B.I.T', num(a.bit))}</div>
          <p class="r-hint">Solo suman las personas que aceptaron compartir sus datos. Tus propios books del periodo: ${num(d.self.books)}.</p></article>
      </div>
      <div class="gn-sum-head"><h3>Tu meta de pros</h3><span class="muted r-sub">Pros = todas las personas firmadas de tu equipo (profesionales y líderes productivos).</span></div>
      <div class="gn-teams gn-teams--2">${goalCard(d, d.left, 'Equipo izquierdo')}${goalCard(d, d.right, 'Equipo derecho')}</div>
      <p class="r-hint">${note}</p>
    </details>`;
  }

  // ───────────── Seguimientos ─────────────
  function followPanel(d) {
    const list = d.followups;
    const groups = [['L', 'Equipo izquierdo'], ['R', 'Equipo derecho'], ['self', 'Invitados por mí']];
    const cnt = (g) => list.filter((f) => f.team === g).length;
    if (!groups.some(([g]) => g === state.followTab) || (!cnt(state.followTab) && groups.some(([g]) => cnt(g)))) state.followTab = (groups.find(([g]) => cnt(g)) || groups[0])[0];
    const rows = list.filter((f) => f.team === state.followTab);
    return `<article class="panel gn-follow" id="gn-follow">
      <header class="panel-head"><h3>Seguimientos del periodo</h3><span class="muted r-sub">Pasaron el B.I.T y el Power Talk y aún no firman. Colócalos debajo de quien los invitó, bajo alguien que ya es profesional.</span></header>
      ${list.length ? `
      <div class="tab-bar" role="tablist">${groups.map(([g, l]) => `<button type="button" class="tab-btn${state.followTab === g ? ' active' : ''}" data-gn-ftab="${g}" role="tab">${l} · ${cnt(g)}</button>`).join('')}</div>
      <div class="gn-follow-list">${rows.length ? rows.map((f) => `<div class="gn-fol">
        <div class="gn-fol-main"><strong>${esc(f.full_name)}</strong><span class="muted">${esc(f.stage_label)} · ${esc(f.date)}</span></div>
        <div class="gn-fol-by muted">Invitó: ${esc(f.inviter_id === d.owner.id ? 'tú' : f.inviter_name)}</div>
        ${f.placed ? `<span class="tag green tag--xs">Colocado</span>${d.can_edit ? `<button type="button" class="gn-mini" data-gn="unplace" data-guest="${f.guest_id}">Quitar</button><button type="button" class="gn-mini" data-gn="place" data-guest="${f.guest_id}">Mover</button>` : ''}` : (d.can_edit ? `<button type="button" class="primary gn-fol-btn" data-gn="place" data-guest="${f.guest_id}">Colocar en el árbol</button>` : '<span class="tag gray tag--xs">Sin colocar</span>')}
        ${d.can_edit ? `<button type="button" class="gn-mini gn-mini--danger" data-gn="dismiss" data-guest="${f.guest_id}" aria-label="${esc(f.full_name)} no sigue: sacarlo de la lista">No sigue</button>` : ''}
      </div>`).join('') : '<p class="r-hint">No hay seguimientos en este grupo.</p>'}</div>` : '<p class="r-hint">No hay seguimientos en este periodo. Aparecen cuando alguien de tu equipo tiene invitados que pasaron el B.I.T y el Power Talk y aún no firman.</p>'}
      ${dismissedBlock(d)}
    </article>`;
  }

  // Los que se marcaron "No sigue": plegados al final, con opción de restaurarlos a la lista.
  function dismissedBlock(d) {
    const list = d.dismissed || [];
    if (!list.length) return '';
    return `<details class="gn-dismissed">
      <summary class="muted">No siguen · ${list.length}</summary>
      <div class="gn-follow-list">${list.map((x) => `<div class="gn-fol gn-fol--off">
        <div class="gn-fol-main"><strong>${esc(x.full_name)}</strong><span class="muted">${esc(x.stage_label)} · marcado el ${esc(x.date)}</span></div>
        <div class="gn-fol-by muted">Invitó: ${esc(x.inviter_name || '—')}</div>
        ${d.can_edit ? `<button type="button" class="gn-mini" data-gn="restore" data-guest="${x.guest_id}">Restaurar</button>` : ''}
      </div>`).join('')}</div>
    </details>`;
  }

  // ───────────── Gráfica ─────────────
  function keyIndex(d) { const m = {}; d.nodes.forEach((n) => { m[n.key] = n; }); return m; }
  function descendants(d, key) { // claves bajo `key` (incluida)
    const kids = {}; d.nodes.forEach((n) => { (kids[n.parent_key] = kids[n.parent_key] || []).push(n.key); });
    const out = new Set([key]); const st = [key];
    while (st.length) { const k = st.pop(); (kids[k] || []).forEach((c) => { out.add(c); st.push(c); }); }
    return out;
  }
  function freeSlotsOf(d, parentKeys) {
    const used = new Set(d.nodes.map((n) => `${n.parent_key}:${n.side}`)); const idx = keyIndex(d); const out = [];
    parentKeys.forEach((pk) => {
      const p = pk === 'root' ? { depth: 0, team: null } : idx[pk];
      if (!p || p.ghost) return;
      ['L', 'R'].forEach((s) => { if (!used.has(`${pk}:${s}`)) out.push({ key: `s:${pk}:${s}`, slot: true, parent_key: pk, side: s, depth: (p.depth || 0) + 1, team: p.team || s }); });
    });
    return out;
  }
  function slotsToShow(d) {
    if (!d.can_edit) return [];
    const real = d.nodes.filter((n) => !n.ghost);
    const mine = real.filter((n) => n.editable).map((n) => n.key);
    const m = state.mode;
    if (m && m.type === 'move') {
      const bad = descendants(d, `n${m.id}`);
      return freeSlotsOf(d, ['root', ...mine.filter((k) => !bad.has(k))]);
    }
    if (m && m.type === 'place') {
      const f = d.followups.find((x) => x.guest_id === m.guest);
      if (!f) return [];
      const base = f.inviter_key === 'root' ? ['root', ...real.map((n) => n.key)] : [...descendants(d, f.inviter_key)].filter((k) => real.some((n) => n.key === k));
      return freeSlotsOf(d, base).slice(0, 600);
    }
    const keys = ['root'];
    if (state.showSlots) keys.push(...mine);
    else if (state.selected && mine.includes(state.selected)) keys.push(state.selected);
    return freeSlotsOf(d, keys);
  }

  // Cada persona queda centrada sobre sus dos lugares (izquierda y derecha), como en el Backoffice. Ningún equipo se
  // sobrepone con otro: cada rama reserva el ancho de lo que tiene debajo.
  function layoutAll(items) {
    const kids = new Map();
    items.forEach((n) => { const k = kids.get(n.parent_key) || {}; k[n.side] = n; kids.set(n.parent_key, k); });
    const open = (k) => k === 'root' || !state.collapsed.has(k);
    const order = []; const depth = { root: 0 }; const stack = ['root'];
    while (stack.length) { // recorrido: cada persona antes que las de abajo
      const k = stack.pop(); order.push(k); const ks = kids.get(k) || {};
      if (open(k)) [ks.R, ks.L].forEach((c) => { if (c) { depth[c.key] = depth[k] + 1; stack.push(c.key); } });
    }
    const w = {}; const c = {};
    for (let i = order.length - 1; i >= 0; i -= 1) {
      const k = order[i]; const ks = kids.get(k) || {}; const L = open(k) && ks.L; const R = open(k) && ks.R;
      if (!L && !R) { w[k] = 1; c[k] = 0.5; continue; }
      const wl = L ? w[L.key] : 1; const wr = R ? w[R.key] : 1; const cl = L ? c[L.key] : 0.5; const cr = R ? c[R.key] : 0.5;
      w[k] = wl + wr; c[k] = (cl + wl + cr) / 2;
    }
    const left = { root: 0 }; const pos = new Map();
    order.forEach((k) => {
      pos.set(k, { x: (left[k] + c[k]) * XGAP, y: depth[k] * YGAP });
      const ks = kids.get(k) || {};
      if (open(k)) { if (ks.L) left[ks.L.key] = left[k]; if (ks.R) left[ks.R.key] = left[k] + (ks.L ? w[ks.L.key] : 1); }
    });
    return { pos, kids };
  }
  function countBelow(d, key) { return descendants(d, key).size - 1; }

  function cardSvg(n, p, d, modeTarget) {
    const sel = state.selected === n.key ? ' is-sel' : '';
    const cx = p.x - W / 2; const cy = p.y;
    if (n.slot) {
      return `<g class="gn-n gn-slot ${n.team}${modeTarget ? ' is-target' : ''}" data-slot="${esc(n.parent_key)}" data-side="${n.side}" transform="translate(${cx},${cy})" role="button" tabindex="0" aria-label="${modeTarget ? 'Colocar aquí' : 'Agregar'} a la ${SIDE_LABEL[n.side]}">
        <rect class="gn-card" width="${W}" height="${SH}" rx="9"/><text class="gn-t-slot" x="${W / 2}" y="${SH / 2 + 4}" text-anchor="middle">${modeTarget ? 'Colocar aquí' : `+ ${n.side === 'L' ? 'Izquierda' : 'Derecha'}`}</text></g>`;
    }
    if (n.ghost) {
      return `<g class="gn-n gn-ghost ${n.team}${sel}" data-key="${n.key}" transform="translate(${cx},${cy})" role="button" tabindex="0" aria-label="Seguimiento ${esc(n.full_name)}">
        <rect class="gn-card" width="${W}" height="${H}" rx="10"/><text class="gn-t-name" x="14" y="24">${esc(cut(n.full_name, 19))}</text>
        <text class="gn-t-sub" x="14" y="41">SEGUIMIENTO · ${esc(cut(n.stage_label, 18))}</text>
        <text class="gn-t-act" x="14" y="56">Invitó: ${esc(cut(n.inviter_name, 18))}</text></g>`;
    }
    const a = n.activity;
    let status = '';
    let line3;
    if (n.accepted && a) line3 = `<tspan class="gn-b">${a.books}</tspan> books · <tspan class="gn-b">${a.shows}</tspan> shows · <tspan class="gn-b">${a.boletos_pago}</tspan> pagos`;
    else if (n.link_status === 'pending') line3 = '<tspan class="gn-st-wait">Esperando su respuesta</tspan>';
    else if (n.link_status === 'rejected') line3 = '<tspan class="gn-st-no">No comparte sus datos</tspan>';
    else if (n.dup) line3 = 'Ya aparece en otro lugar';
    else line3 = 'Sin vincular';
    if (n.accepted) status = '<path class="gn-ok" d="M0 -5 L5 0 L0 5 L-5 0 Z" transform="translate(' + (W - 14) + ',14)"/>';
    else if (n.link_status === 'pending') status = '<path class="gn-wait" d="M0 -5 L5 0 L0 5 L-5 0 Z" transform="translate(' + (W - 14) + ',14)"/>';
    else if (n.link_status === 'rejected') status = '<path class="gn-no" d="M-4 -4 L4 4 M4 -4 L-4 4" transform="translate(' + (W - 14) + ',14)"/>';
    const below = countBelow(d, n.key); const has = below > 0;
    const closed = state.collapsed.has(n.key);
    const tog = has ? `<g class="gn-tog" data-toggle="${n.key}" transform="translate(${W / 2},${H})"><circle r="11"/><text y="4" text-anchor="middle">${closed ? `+${below > 99 ? '99+' : below}` : '−'}</text></g>` : '';
    return `<g class="gn-n gn-person ${n.team}${n.kind === 'lider_productivo' ? ' is-leader' : ''}${n.editable ? '' : ' is-composed'}${sel}" data-key="${n.key}" transform="translate(${cx},${cy})" role="button" tabindex="0" aria-label="${esc(n.full_name)}">
      <rect class="gn-card" width="${W}" height="${H}" rx="10"/><rect class="gn-stripe" x="0" y="9" width="3" height="${H - 18}" rx="1.5"/>
      <text class="gn-t-name" x="14" y="24">${esc(cut(n.full_name, 17))}</text>${status}
      <text class="gn-t-sub" x="14" y="41">${esc(n.bhip_id || 'sin ID')} · ${n.kind === 'lider_productivo' ? 'Líder' : 'Profesional'}</text>
      <text class="gn-t-act" x="14" y="56">${line3}</text>${tog}</g>`;
  }
  function rootSvg(d, rp) {
    const sel = state.selected === 'root' ? ' is-sel' : '';
    const s = d.self;
    return `<g class="gn-n gn-rootn${sel}" data-key="root" transform="translate(${rp.x - RW / 2},0)" role="button" tabindex="0" aria-label="${esc(d.owner.full_name)}">
      <rect class="gn-card" width="${RW}" height="${RH}" rx="12"/><text class="gn-t-name gn-t-root" x="16" y="27">${esc(cut(d.owner.full_name, 21))}</text>
      <text class="gn-t-sub" x="16" y="45">${esc(d.owner.bhip_id || '')} · ${d.can_edit ? 'Tú' : esc(cut(d.owner.role_label, 18))}</text>
      <text class="gn-t-act" x="16" y="62"><tspan class="gn-b">${s.books}</tspan> books · <tspan class="gn-b">${s.shows}</tspan> shows · <tspan class="gn-b">${s.boletos_pago}</tspan> pagos</text></g>`;
  }

  function drawGraph() {
    const d = state.data; const canvas = $('gn-canvas');
    if (!canvas) return;
    const slots = slotsToShow(d);
    const modeSlots = !!state.mode;
    const items = [...d.nodes, ...slots];
    const { pos } = layoutAll(items);
    const idx = {}; items.forEach((n) => { idx[n.key] = n; });
    let edges = ''; let cards = '';
    pos.forEach((p, key) => {
      if (key === 'root') return;
      const n = idx[key]; const par = pos.get(n.parent_key); if (!par) return;
      const ph = n.parent_key === 'root' ? RH : H;
      const x1 = par.x; const y1 = par.y + ph; const x2 = p.x; const y2 = p.y; const my = (y1 + y2) / 2;
      edges += `<path class="gn-edge ${n.ghost ? 'S' : n.team}${n.slot ? ' is-slot' : ''}" d="M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2}"/>`;
      cards += cardSvg(n, p, d, modeSlots && n.slot);
    });
    const v = state.view;
    canvas.innerHTML = `<svg class="gn-svg" width="100%" height="100%" role="group" aria-label="Árbol genealógico"><g id="gn-vp" transform="translate(${v.x},${v.y}) scale(${v.k})">${edges}${rootSvg(d, pos.get('root'))}${cards}</g></svg>`;
    state.bounds = bounds(pos, idx);
    state.pos = pos;
    if (!state.fitted) { fit(true); state.fitted = true; }
    drawSheet(); drawModebar();
  }
  function bounds(pos, idx) {
    const rp = pos.get('root'); let x0 = rp.x - RW / 2; let x1 = rp.x + RW / 2; let y0 = 0; let y1 = RH;
    pos.forEach((p, key) => { if (key === 'root') return; const n = idx[key]; const hh = n && n.slot ? SH : H; x0 = Math.min(x0, p.x - W / 2); x1 = Math.max(x1, p.x + W / 2); y1 = Math.max(y1, p.y + hh + 14); });
    return { x0, x1, y0, y1 };
  }
  function applyView() { const g = $('gn-vp'); if (g) g.setAttribute('transform', `translate(${state.view.x},${state.view.y}) scale(${state.view.k})`); }
  function canvasSize() { const c = $('gn-canvas'); return { w: c.clientWidth || 600, h: c.clientHeight || 500 }; }
  function fit(initial) {
    const b = state.bounds; if (!b) return;
    const { w, h } = canvasSize(); const pad = 28;
    const bw = b.x1 - b.x0; const bh = b.y1 - b.y0;
    let k = Math.min((w - pad * 2) / bw, (h - pad * 2) / bh, 1);
    k = Math.max(initial ? 0.55 : 0.12, k);
    state.view = { k, x: w / 2 - ((b.x0 + b.x1) / 2) * k, y: pad - b.y0 * k };
    if (initial && bw * k > w - pad) state.view.x = w / 2 - state.pos.get('root').x * k; // árbol grande: parte centrado en ti
    applyView();
  }
  function zoomAt(f, cx, cy) {
    const v = state.view; const k = Math.min(2.6, Math.max(0.1, v.k * f)); const r = k / v.k;
    const c = $('gn-canvas'); if (cx == null) { cx = c.clientWidth / 2; cy = c.clientHeight / 2; }
    state.view = { k, x: cx - (cx - v.x) * r, y: cy - (cy - v.y) * r }; applyView();
  }
  function focusKey(key) {
    const p = state.pos && state.pos.get(key); if (!p) return;
    const { w, h } = canvasSize(); const k = Math.max(state.view.k, 0.8);
    state.view = { k, x: w / 2 - p.x * k, y: h / 3 - p.y * k }; applyView();
  }

  // ───────────── Panel de la persona ─────────────
  function linkText(n) {
    if (n.ghost) return '';
    if (n.accepted) return '<span class="tag green tag--xs">Comparte sus datos contigo</span>';
    if (n.link_status === 'pending') return '<span class="tag gold tag--xs">Esperando que acepte</span>';
    if (n.link_status === 'rejected') return '<span class="tag red tag--xs">Rechazó compartir</span>';
    if (n.dup) return '<span class="tag gray tag--xs">Repetida en el árbol</span>';
    return '<span class="tag gray tag--xs">No está en la plataforma</span>';
  }
  function sheetHtml(d, key) {
    if (key === 'root') {
      const s = d.self;
      return `<div class="gn-sh-head"><div><h4>${esc(d.owner.full_name)}</h4><span class="muted">${esc(d.owner.bhip_id || '')} · ${esc(d.can_edit ? 'Tú' : d.owner.role_label)}</span></div><button type="button" class="gn-x" data-gn="close" aria-label="Cerrar">×</button></div>
        <div class="gn-sh-grid">${statCell('Books', num(s.books))}${statCell('Shows', num(s.shows))}${statCell('Boletos pagos', num(s.boletos_pago))}${statCell('B.I.T', num(s.bit))}</div>
        <p class="r-hint">${d.can_edit ? 'Tus números' : 'Sus números'} del periodo (${esc(d.period_label.toLowerCase())}).</p>
        ${d.sponsor ? `<p class="r-hint">${d.sponsor.none ? 'Primero de su línea (sin patrocinador).' : `${d.can_edit ? 'Te' : 'Lo'} firmó <strong>${esc(d.sponsor.name)}</strong>${d.sponsor.bhip_id ? ` (${esc(d.sponsor.bhip_id)})` : ''}.`}</p>` : ''}`;
    }
    const n = d.nodes.find((x) => x.key === key); if (!n) return '';
    const head = `<div class="gn-sh-head"><div><h4>${esc(n.full_name)}</h4><span class="muted">${n.ghost ? 'Seguimiento' : `${esc(n.bhip_id || 'sin ID')} · ${esc(d.kind_labels[n.kind] || n.kind)}`}</span></div><button type="button" class="gn-x" data-gn="close" aria-label="Cerrar">×</button></div>`;
    if (n.ghost) {
      return `${head}<p class="r-hint">${esc(n.stage_label)}${n.signed ? ' · ya firmó' : ''}. Lo invitó ${esc(n.inviter_name)}.</p>
        ${d.can_edit ? `<div class="gn-sh-actions"><button type="button" class="gn-mini" data-gn="place" data-guest="${n.guest_id}">Mover</button><button type="button" class="gn-mini gn-mini--danger" data-gn="unplace" data-guest="${n.guest_id}">Quitar del árbol</button><button type="button" class="gn-mini gn-mini--danger" data-gn="dismiss" data-guest="${n.guest_id}">No sigue</button></div>` : ''}`;
    }
    const a = n.activity;
    const free = (s) => !d.nodes.some((x) => x.parent_key === n.key && x.side === s);
    const canEdit = d.can_edit && n.editable;
    const body = n.accepted && a
      ? `<div class="gn-sh-grid">${statCell('Books', num(a.books))}${statCell('Shows', num(a.shows))}${statCell('Boletos pagos', num(a.boletos_pago))}${statCell('B.I.T', num(a.bit))}</div><p class="r-hint">Sus números en el periodo (${esc(d.period_label.toLowerCase())}). ${num(a.firmados)} ${a.firmados === 1 ? 'firmado' : 'firmados'}.</p>`
      : `<p class="r-hint">${n.link_status === 'pending' ? 'Aún no responde la solicitud. Hasta que acepte no puedes ver sus books, shows ni boletos.' : n.link_status === 'rejected' ? 'Esta persona no comparte sus datos contigo. No suma a las estadísticas de tu equipo.' : n.user_id ? '' : 'Todavía no está en la plataforma. Cuando se registre con ese ID BHIP le llegará la solicitud.'}</p>`;
    const own = n.editable ? '' : `<p class="r-hint gn-note">Esta parte del árbol la arma ${esc(ownerOfTree(d, n))}. Tú solo la ves.</p>`;
    const acts = canEdit ? `<div class="gn-sh-actions">
        ${free('L') ? `<button type="button" class="gn-mini" data-gn="add" data-parent="${n.id}" data-side="L">+ Izquierda</button>` : ''}
        ${free('R') ? `<button type="button" class="gn-mini" data-gn="add" data-parent="${n.id}" data-side="R">+ Derecha</button>` : ''}
        <button type="button" class="gn-mini" data-gn="edit" data-id="${n.id}">Editar</button>
        <button type="button" class="gn-mini" data-gn="move" data-id="${n.id}">Mover</button>
        ${n.user_id && n.link_status !== 'accepted' && !n.dup ? `<button type="button" class="gn-mini" data-gn="reinvite" data-id="${n.id}">Volver a invitar</button>` : ''}
        <button type="button" class="gn-mini gn-mini--danger" data-gn="del" data-id="${n.id}">Quitar</button></div>` : '';
    const how = n.is_direct === 1 ? `<span class="tag gray tag--xs">${d.can_edit && n.editable ? 'Directo tuyo' : 'Directo'}</span>`
      : n.is_direct === 0 ? `<span class="tag gray tag--xs">Spillover${n.enroller_name ? ` · lo firmó ${esc(n.enroller_name)}` : ''}</span>` : '';
    return `${head}<div class="gn-sh-tags">${linkText(n)}<span class="tag gray tag--xs">Equipo ${TEAM_LABEL[n.team]} · nivel ${n.depth}</span>${how}</div>${body}${own}${acts}`;
  }
  function ownerOfTree(d, n) { // nombre de la persona dueña de esa rama
    const o = d.nodes.find((x) => !x.ghost && x.user_id === n.tree_owner && x.accepted);
    return o ? o.full_name : 'otra persona';
  }
  function drawSheet() {
    const el = $('gn-sheet'); if (!el) return;
    if (!state.selected || state.mode) { el.hidden = true; return; }
    el.innerHTML = sheetHtml(state.data, state.selected); el.hidden = !el.innerHTML;
  }
  function drawModebar() {
    const el = $('gn-modebar'); if (!el) return;
    const m = state.mode; const d = state.data;
    if (!m) { el.hidden = true; return; }
    let text;
    if (m.type === 'move') { const n = d.nodes.find((x) => x.key === `n${m.id}`); text = `Elige el lugar libre donde va <strong>${esc(n ? n.full_name : '')}</strong> (con todo su equipo).`; }
    else { const f = d.followups.find((x) => x.guest_id === m.guest); text = f ? `Elige dónde colocar a <strong>${esc(f.full_name)}</strong>. Solo puede ir ${f.inviter_key === 'root' ? 'en tu árbol' : `debajo de <strong>${esc(f.inviter_name)}</strong> (quien lo invitó)`}: en otro equipo sería cross line.` : ''; }
    el.innerHTML = `<span>${text}</span><button type="button" class="ghost-btn" data-gn="cancel">Cancelar</button>`; el.hidden = false;
  }

  // ───────────── Formulario (agregar / editar) con verificación ─────────────
  const HELP = 'Escribe el ID BHIP tal como aparece en tu Backoffice. Si la persona ya está en la plataforma, verás aquí quién es para confirmar que es la correcta.';
  function openForm({ parent, side, edit }) {
    const d = state.data;
    const n = edit ? d.nodes.find((x) => x.id === edit && !x.ghost) : null;
    const pn = parent ? d.nodes.find((x) => x.id === parent) : null;
    const where = n ? `Editando a ${esc(n.full_name)}`
      : pn ? `Va debajo de <strong>${esc(pn.full_name)}</strong>, a su <strong>${SIDE_LABEL[side]}</strong>.`
        : `Primera persona de tu <strong>equipo ${TEAM_LABEL[side]}</strong>.`;
    MX.openModal(n ? 'Editar persona' : 'Agregar persona', `
      <p class="r-hint gn-where">${where}</p>
      <form id="gn-form" autocomplete="off">
        <div class="field"><label for="gn-bhip">ID BHIP</label><input type="text" id="gn-bhip" maxlength="30" autocapitalize="characters" spellcheck="false" class="upper" value="${esc(n ? n.bhip_id || '' : '')}" placeholder="Tal como aparece en tu Backoffice" />
          <div class="gn-verify" id="gn-lookup"><p class="r-hint">${HELP}</p></div></div>
        <div class="field"><label for="gn-name">Nombre completo</label><input type="text" id="gn-name" maxlength="120" required value="${esc(n ? n.full_name : '')}" /></div>
        <div class="field"><label for="gn-kind">Tipo</label>
          <select id="gn-kind"><option value="profesional"${n && n.kind === 'profesional' || !n ? ' selected' : ''}>Profesional</option><option value="lider_productivo"${n && n.kind === 'lider_productivo' ? ' selected' : ''}>Líder productivo</option></select></div>
        <div class="field"><label for="gn-direct">¿Cómo llegó a tu equipo?</label>
          <select id="gn-direct"><option value="">No estoy seguro</option><option value="yes"${n && n.is_direct === 1 ? ' selected' : ''}>Es mi directo (lo firmé yo)</option><option value="no"${n && n.is_direct === 0 ? ' selected' : ''}>Es spillover (lo firmó otra persona)</option></select>
          <p class="r-hint">Estar en el primer lugar de tu equipo no siempre significa que lo firmaste tú. Este dato hace tu genealogía más precisa.</p></div>
        <div class="field" id="gn-enr-wrap"${n && n.is_direct === 0 ? '' : ' hidden'}><label for="gn-enroller">¿Quién lo firmó? (opcional)</label><input type="text" id="gn-enroller" maxlength="120" value="${esc(n && n.enroller_name ? n.enroller_name : '')}" placeholder="Nombre de quien lo firmó" /></div>
        <div id="gn-err" class="error" hidden></div>
        <div class="gn-form-actions">
          <button type="submit" class="primary" data-mode="close">Guardar</button>
          ${n ? '' : '<button type="submit" class="ghost-btn" data-mode="more">Guardar y agregar otra</button>'}
        </div>
      </form>`);
    const form = $('gn-form');
    form.dataset.parent = parent || ''; form.dataset.side = side || ''; form.dataset.edit = edit || '';
    let kindTouched = !!n;
    $('gn-kind').addEventListener('change', () => { kindTouched = true; });
    $('gn-direct').addEventListener('change', () => { $('gn-enr-wrap').hidden = $('gn-direct').value !== 'no'; });
    let timer = null; let seq = 0;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const v = $('gn-bhip').value.trim(); const box = $('gn-lookup'); const mine = ++seq;
        if (!v) { box.innerHTML = `<p class="r-hint">${HELP}</p>`; return; }
        try {
          const r = await MX.api(`/api/genealogy/lookup?bhip=${encodeURIComponent(v)}`);
          if (mine !== seq || !$('gn-lookup')) return;
          if (r.is_you) box.innerHTML = '<p class="gn-v gn-v--bad">Ese es tu propio ID BHIP: tú eres la raíz de tu genealogía.</p>';
          else if (r.found && r.already_in_tree && !(n && n.bhip_id === r.bhip_id)) box.innerHTML = `<p class="gn-v gn-v--bad"><strong>${esc(r.full_name)}</strong> ya está en tu genealogía.</p>`;
          else if (r.found) {
            box.innerHTML = `<div class="gn-v gn-v--ok"><div class="gn-v-name">${esc(r.full_name)}</div>
              <div class="gn-v-meta">${esc(r.role_label)}${r.system_name ? ` · ${esc(r.system_name)}` : ''}${r.module_number ? ` · Módulo ${esc(r.module_number)}` : ''}</div>
              <p class="r-hint">¿Es quien crees? Al guardar, le llegará una <strong>solicitud</strong>: cuando la acepte podrás ver sus books, shows y boletos pagos. Si no la acepta, no verás nada de sus datos.</p></div>`;
            $('gn-name').value = r.full_name;
            if (!kindTouched) $('gn-kind').value = r.kind;
          } else box.innerHTML = '<p class="r-hint">Ese ID no está en la plataforma: se guarda solo con el nombre y, si esa persona se registra con ese ID, le llegará la solicitud.</p>';
        } catch (e) { /* la consulta es solo una ayuda */ }
      }, 350);
    };
    $('gn-bhip').addEventListener('input', check);
    if (n && n.bhip_id) check();
    $('gn-bhip').focus();
  }

  async function submitForm(e) {
    e.preventDefault();
    const form = e.target; const more = e.submitter && e.submitter.dataset.mode === 'more';
    const body = { full_name: $('gn-name').value, bhip_id: $('gn-bhip').value, kind: $('gn-kind').value, is_direct: $('gn-direct').value, enroller_name: $('gn-enroller').value };
    try {
      if (form.dataset.edit) { await MX.api(`/api/genealogy/nodes/${form.dataset.edit}`, { method: 'PATCH', body: JSON.stringify(body) }); MX.closeModal(); await load(); return; }
      const parent = form.dataset.parent ? parseInt(form.dataset.parent, 10) : null;
      const side = form.dataset.side;
      const r = await MX.api('/api/genealogy/nodes', { method: 'POST', body: JSON.stringify({ ...body, parent_id: parent, side }) });
      await load();
      if (more) {
        // Siguiente lugar sugerido: el otro lado de la misma persona de arriba; si está ocupado, debajo de la recién agregada.
        // (El formulario se reemplaza sin cerrar el modal para que no se pise con la animación de cierre.)
        const pk = parent ? `n${parent}` : 'root';
        const otherFree = ['L', 'R'].find((s) => !state.data.nodes.some((n) => n.parent_key === pk && n.side === s));
        if (otherFree && parent !== null) openForm({ parent, side: otherFree });
        else if (otherFree) openForm({ parent: null, side: otherFree });
        else openForm({ parent: r.node.id, side: 'L' });
      } else { state.selected = `n${r.node.id}`; MX.closeModal(); drawGraph(); }
    } catch (err) {
      const box = $('gn-err'); box.textContent = err.message; box.hidden = false;
    }
  }

  // ───────────── Solicitudes y campana ─────────────
  async function respond(nodeId, action) {
    await MX.api(`/api/genealogy/requests/${nodeId}/${action}`, { method: 'POST' });
    refreshBell();
  }
  function ago(s) {
    const t = Date.parse(`${String(s).replace(' ', 'T')}Z`); if (!t) return '';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'ahora'; if (m < 60) return `hace ${m} min`; if (m < 1440) return `hace ${Math.round(m / 60)} h`; return `hace ${Math.round(m / 1440)} d`;
  }
  async function refreshBell() {
    const b = $('notif-bell'); if (!b || !MX.me()) return;
    try {
      const r = await MX.api('/api/notifications/count'); b.hidden = false;
      const c = $('notif-count'); c.textContent = r.unread > 9 ? '9+' : r.unread; c.hidden = !r.unread;
      b.classList.toggle('has-unread', r.unread > 0);
    } catch (e) { /* silencioso */ }
  }
  async function openBell() {
    try {
      const [n, r] = await Promise.all([MX.api('/api/notifications'), MX.api('/api/genealogy/requests')]);
      const st = {}; r.incoming.forEach((x) => { st[x.node_id] = x.status; });
      MX.openModal('Notificaciones', n.items.length ? `<div class="gn-notifs">${n.items.map((it) => {
        const nid = it.data && it.data.node_id; const s = it.type === 'genealogy_request' ? st[nid] : null;
        return `<div class="gn-notif${it.read ? '' : ' is-new'}"><div class="gn-notif-t"><strong>${esc(it.title)}</strong><span class="muted">${esc(ago(it.created_at))}</span></div>
          <p>${esc(it.body)}</p>
          ${/^wall_/.test(it.type) && it.data && it.data.post_id ? `<div class="gn-req-actions"><button type="button" class="ghost-btn" data-wall-post="${parseInt(it.data.post_id, 10)}">Ver en el muro</button></div>` : ''}
          ${s === 'pending' ? `<div class="gn-req-actions"><button type="button" class="primary" data-gn-resp="accept" data-node="${nid}" data-bell="1">Aceptar</button><button type="button" class="ghost-btn" data-gn-resp="reject" data-node="${nid}" data-bell="1">Rechazar</button></div>`
    : s === 'accepted' ? '<span class="tag green tag--xs">Aceptaste</span>' : s === 'rejected' ? '<span class="tag red tag--xs">Rechazaste</span>' : ''}</div>`;
      }).join('')}</div>` : '<p class="r-hint">No tienes notificaciones.</p>');
      if (n.unread) { await MX.api('/api/notifications/read-all', { method: 'POST' }); refreshBell(); }
    } catch (err) { MX.openModal('Notificaciones', `<div class="error">${esc(err.message)}</div>`); }
  }
  async function openPrivacy() {
    try {
      const r = await MX.api('/api/genealogy/requests');
      MX.openModal('Quién ve mis datos', r.incoming.length ? `<p class="r-hint">Estas personas te agregaron a su árbol genealógico. Solo ven tus books, shows y boletos si tú aceptaste.</p>
        <div class="gn-notifs">${r.incoming.map((x) => `<div class="gn-notif"><div class="gn-notif-t"><strong>${esc(x.owner_name)}</strong><span class="muted">${esc(x.owner_role_label)}</span></div>
          ${x.status === 'pending' ? `<p>Esperando tu respuesta.</p><div class="gn-req-actions"><button type="button" class="primary" data-gn-resp="accept" data-node="${x.node_id}" data-priv="1">Aceptar</button><button type="button" class="ghost-btn" data-gn-resp="reject" data-node="${x.node_id}" data-priv="1">Rechazar</button></div>`
    : x.status === 'accepted' ? `<p><span class="tag green tag--xs">Ve tus datos</span></p><button type="button" class="ghost-btn" data-gn-resp="revoke" data-node="${x.node_id}" data-priv="1">Dejar de compartir</button>`
      : `<p><span class="tag red tag--xs">No ve tus datos</span></p><button type="button" class="ghost-btn" data-gn-resp="accept" data-node="${x.node_id}" data-priv="1">Compartir de nuevo</button>`}</div>`).join('')}</div>`
        : '<p class="r-hint">Nadie te ha agregado a su árbol genealógico todavía.</p>');
    } catch (err) { MX.openModal('Quién ve mis datos', `<div class="error">${esc(err.message)}</div>`); }
  }

  // ───────────── Acciones sobre el árbol ─────────────
  async function doSlot(parentKey, side) {
    const d = state.data; const m = state.mode;
    const parentId = parentKey === 'root' ? null : parseInt(parentKey.slice(1), 10);
    if (!m) { openForm({ parent: parentId, side }); return; }
    try {
      if (m.type === 'move') { await MX.api(`/api/genealogy/nodes/${m.id}/move`, { method: 'POST', body: JSON.stringify({ parent_id: parentId, side }) }); state.selected = `n${m.id}`; }
      else { await MX.api(`/api/genealogy/followups/${m.guest}/place`, { method: 'POST', body: JSON.stringify({ parent_id: parentId, side }) }); state.selected = null; }
      state.mode = null; await load();
    } catch (err) { alert(err.message); }
  }
  function startPlace(guest) {
    const d = state.data; const f = d.followups.find((x) => x.guest_id === guest); if (!f) return;
    const idx = keyIndex(d);
    // abrir lo plegado: el camino hasta quien lo invitó y todo lo que cuelga de él
    if (f.inviter_key !== 'root') { descendants(d, f.inviter_key).forEach((k) => state.collapsed.delete(k)); let k = f.inviter_key; while (k && k !== 'root') { state.collapsed.delete(k); k = idx[k] ? idx[k].parent_key : null; } }
    state.mode = { type: 'place', guest }; state.selected = null;
    drawGraph(); focusKey(f.inviter_key);
    const st = $('gn-stage'); if (st) st.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  async function unplace(guest) { try { await MX.api(`/api/genealogy/followups/${guest}/place`, { method: 'DELETE' }); state.selected = null; await load(); } catch (err) { alert(err.message); } }

  // ───────────── Eventos ─────────────
  document.addEventListener('submit', (e) => {
    if (e.target && e.target.id === 'gn-form') submitForm(e);
    if (e.target && e.target.id === 'gn-sp-form') { e.preventDefault(); saveSponsor({ full_name: $('gn-sp-name').value, bhip_id: $('gn-sp-bhip').value }); }
  });
  document.addEventListener('change', async (e) => {
    if (e.target.id === 'gn-owner') { state.owner = e.target.value; state.collapsed.clear(); state.seeded = false; state.selected = null; state.mode = null; state.data = null; state.fitted = false; await load(false); return; }
    if (e.target.dataset && e.target.dataset.gnGoal) {
      const body = { goal_left: ($('gn-root').querySelector('[data-gn-goal="L"]') || {}).value, goal_right: ($('gn-root').querySelector('[data-gn-goal="R"]') || {}).value };
      state.moreOpen = true;
      try { await MX.api('/api/genealogy/goals', { method: 'PUT', body: JSON.stringify(body) }); await load(); } catch (err) { alert(err.message); }
    }
  });
  document.addEventListener('toggle', (e) => {
    if (e.target && e.target.id === 'gn-more') state.moreOpen = e.target.open;
    if (e.target && e.target.id === 'gn-all') state.allOpen = e.target.open;
  }, true);

  document.addEventListener('click', async (e) => {
    if (e.target.closest && e.target.closest('[data-sp-none]')) { saveSponsor({ none: true }); return; }
    const bell = e.target.closest('#notif-bell');
    if (bell) { openBell(); return; }
    const rs = e.target.closest('[data-gn-resp]');
    if (rs) {
      const action = rs.dataset.gnResp; const nid = rs.dataset.node;
      rs.disabled = true;
      try {
        await respond(nid, action);
        if (rs.dataset.bell) openBell(); else if (rs.dataset.priv) openPrivacy();
        if ($('gn-root') && $('gn-root').offsetParent) await load();
      } catch (err) { rs.disabled = false; alert(err.message); }
      return;
    }
    const root = $('gn-root');
    if (!root) return;
    const t = e.target.closest('[data-gn], [data-gn-period], [data-gn-ftab], [data-toggle], [data-key], [data-slot]');
    if (!t || !root.contains(t)) return;
    if (state.dragged) { state.dragged = false; return; }
    if (t.dataset.gnPeriod) { state.period = t.dataset.gnPeriod; await load(); return; }
    if (t.dataset.gnFtab) { state.followTab = t.dataset.gnFtab; const f = $('gn-follow'); if (f) f.outerHTML = followPanel(state.data); return; }
    if (t.dataset.toggle) { const k = t.dataset.toggle; if (state.collapsed.has(k)) state.collapsed.delete(k); else state.collapsed.add(k); drawGraph(); return; }
    if (t.dataset.slot !== undefined) { await doSlot(t.dataset.slot, t.dataset.side); return; }
    if (t.dataset.key) { if (state.mode) return; state.selected = state.selected === t.dataset.key ? null : t.dataset.key; drawGraph(); return; }
    const d = state.data; const a = t.dataset.gn;
    if (a === 'open-tree') {
      state.owner = t.dataset.owner === String(MX.me().id) ? '' : t.dataset.owner;
      state.collapsed.clear(); state.seeded = false; state.selected = null; state.mode = null; state.data = null; state.fitted = false;
      await load(false);
      const st = $('gn-stage'); if (st) st.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return;
    }
    if (a === 'close') { state.selected = null; drawGraph(); }
    if (a === 'cancel') { state.mode = null; drawGraph(); }
    if (a === 'expand') { state.collapsed.clear(); drawGraph(); fit(false); }
    if (a === 'fold') { state.collapsed.clear(); d.nodes.filter((n) => !n.ghost && n.depth >= 3).forEach((n) => state.collapsed.add(n.parent_key)); drawGraph(); fit(false); }
    if (a === 'zoom-in') zoomAt(1.3); if (a === 'zoom-out') zoomAt(1 / 1.3);
    if (a === 'fit') fit(false);
    if (a === 'full') { state.full = !state.full; const st = $('gn-stage'); st.classList.toggle('is-full', state.full); t.textContent = state.full ? 'Salir' : 'Ampliar'; setTimeout(() => fit(false), 30); }
    if (a === 'slots') { state.showSlots = !state.showSlots; t.classList.toggle('is-on', state.showSlots); drawGraph(); }
    if (a === 'privacy') openPrivacy();
    if (a === 'sponsor') openSponsor();
    if (a === 'add') openForm({ parent: t.dataset.parent ? parseInt(t.dataset.parent, 10) : null, side: t.dataset.side });
    if (a === 'edit') openForm({ edit: parseInt(t.dataset.id, 10) });
    if (a === 'move') { state.mode = { type: 'move', id: parseInt(t.dataset.id, 10) }; drawGraph(); }
    if (a === 'place') { if (state.full) { state.full = false; const st0 = $('gn-stage'); if (st0) st0.classList.remove('is-full'); } startPlace(parseInt(t.dataset.guest, 10)); }
    if (a === 'unplace') await unplace(parseInt(t.dataset.guest, 10));
    if (a === 'dismiss') {
      const guest = parseInt(t.dataset.guest, 10);
      const f = d.followups.find((x) => x.guest_id === guest) || d.nodes.find((x) => x.ghost && x.guest_id === guest);
      const placed = d.nodes.some((x) => x.ghost && x.guest_id === guest);
      if (!f || !confirm(`¿${f.full_name} no sigue? Sale de tu lista de seguimientos${placed ? ' y de tu árbol' : ''}. Puedes restaurarlo después en «No siguen».`)) return;
      try { await MX.api(`/api/genealogy/followups/${guest}/dismiss`, { method: 'POST' }); state.selected = null; await load(); } catch (err) { alert(err.message); }
    }
    if (a === 'restore') {
      try { await MX.api(`/api/genealogy/followups/${t.dataset.guest}/dismiss`, { method: 'DELETE' }); await load(); } catch (err) { alert(err.message); }
    }
    if (a === 'reinvite') { try { await MX.api(`/api/genealogy/nodes/${t.dataset.id}/reinvite`, { method: 'POST' }); t.textContent = 'Solicitud enviada'; t.disabled = true; } catch (err) { alert(err.message); } }
    if (a === 'del') {
      const id = parseInt(t.dataset.id, 10); const n = d.nodes.find((x) => x.id === id && !x.ghost); const below = countBelow(d, `n${id}`);
      if (!n || !confirm(`¿Quitar a ${n.full_name}${below ? ` y a las ${below} ${below === 1 ? 'persona' : 'personas'} que tiene debajo` : ''} de tu genealogía? Esto no se puede deshacer.`)) return;
      try { await MX.api(`/api/genealogy/nodes/${id}`, { method: 'DELETE' }); state.selected = null; await load(); } catch (err) { alert(err.message); }
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.mode) { state.mode = null; drawGraph(); } else if (state.full) { state.full = false; render(); }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('#gn-canvas') && e.target.matches('.gn-n')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  });

  // Mover (arrastrar) y acercar (pellizco / ctrl + rueda) sobre la gráfica
  const ptrs = new Map(); let pan = null; let pinch = null;
  document.addEventListener('pointerdown', (e) => {
    const c = e.target.closest && e.target.closest('#gn-canvas'); if (!c) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) { pan = { x: e.clientX, y: e.clientY, vx: state.view.x, vy: state.view.y, moved: false }; pinch = null; }
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: state.view.k }; pan = null; state.dragged = true; }
  });
  document.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const c = $('gn-canvas'); if (!c) return;
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()]; const dist = Math.hypot(a.x - b.x, a.y - b.y); const r = c.getBoundingClientRect();
      const k = Math.min(2.6, Math.max(0.1, pinch.k * (dist / pinch.d))); const f = k / state.view.k;
      const cx = (a.x + b.x) / 2 - r.left; const cy = (a.y + b.y) / 2 - r.top;
      state.view = { k, x: cx - (cx - state.view.x) * f, y: cy - (cy - state.view.y) * f }; applyView(); return;
    }
    if (pan) {
      const dx = e.clientX - pan.x; const dy = e.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) < 6) return;
      if (!pan.moved) { pan.moved = true; try { c.setPointerCapture(e.pointerId); } catch (err) { /* sin captura */ } c.classList.add('is-panning'); }
      state.view.x = pan.vx + dx; state.view.y = pan.vy + dy; applyView();
    }
  });
  const endPtr = (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.delete(e.pointerId);
    if (pan && pan.moved) state.dragged = true;
    if (ptrs.size < 2) pinch = null;
    if (!ptrs.size) { pan = null; const c = $('gn-canvas'); if (c) c.classList.remove('is-panning'); setTimeout(() => { state.dragged = false; }, 60); }
  };
  document.addEventListener('pointerup', endPtr); document.addEventListener('pointercancel', endPtr);
  document.addEventListener('wheel', (e) => {
    const c = e.target.closest && e.target.closest('#gn-canvas'); if (!c || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault(); const r = c.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  window.addEventListener('resize', () => { if ($('gn-canvas') && state.data) fit(false); });

  setInterval(() => { if (!document.hidden) refreshBell(); }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshBell(); });

  window.MXGen = { load, refreshBell };
})();

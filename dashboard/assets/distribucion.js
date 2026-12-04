// "Distribución": CRM de clientes de producto. Guarda a cada cliente y lo que compró, programa los toques ideales
// (día 1, 3, 7, 14, 21 y 28 desde que le llega el producto, por WhatsApp o por correo), muestra las cifras del equipo de la genealogía y calcula
// un aproximado del BV mensual si todo el equipo diera el seguimiento ideal. Usa el puente window.MX de app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n, d = 0) => Number(n || 0).toLocaleString('es', { maximumFractionDigits: d });
  const bvf = (n) => `${num(n, 1)} BV`;

  const TABS = [['hoy', 'Hoy'], ['clientes', 'Clientes'], ['mensajes', 'Mis mensajes'], ['equipo', 'Equipo'], ['proyeccion', 'Proyección'], ['catalogo', 'Catálogo']];
  const CALLING = { CO: '57', MX: '52', US: '1', CA: '1' };
  const state = { tplOpen: null, tplField: null, tpl: null, tab: 'hoy', today: null, customers: null, q: '', overview: null, proj: null, rates: { ideal: null, baseline: null }, catalog: null, openCustomer: null, scope: 'mine', sys: '', systems: null, all: null };
  const isSupreme = () => { const me = MX.me && MX.me(); return !!me && me.role === 'lider_supremo'; };

  const fmtDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('es', { day: 'numeric', month: 'short', timeZone: 'UTC' }).replace('.', '') : '—');
  const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const todayLocal = () => (state.today && state.today.today) || new Date().toISOString().slice(0, 10);
  // Estado del correo de un toque (lo avisa Resend): enviado → entregado → abierto → clic; o rebotó / spam.
  const MAIL_TXT = { sent: 'Correo enviado', delivered: 'Correo entregado', opened: 'Abrió el correo', clicked: 'Abrió el correo y tocó un enlace', bounced: 'El correo rebotó', complained: 'Marcó el correo como spam' };
  const mailTitle = (t) => (t.email_status ? ` · ${MAIL_TXT[t.email_status]}${t.open_count > 1 ? ` (${t.open_count} veces)` : ''}` : '');
  const mailMark = (t) => (t.email_status ? `<i class="ds-em ds-em--${t.email_status}" aria-hidden="true">✉</i>` : '');
  const dotInner = (t) => `<b>${t.day ?? t.day_offset}</b><span>${mailMark(t)}${fmtDate(t.due_on)}</span>`;
  const dotTitle = (t) => `${esc(t.label)} · ${fmtDate(t.due_on)}${esc(mailTitle(t))}`;
  // Resumen de los correos de un pedido y hasta cuándo le alcanza el producto.
  const mailSummary = (o) => (o.email ? `<p class="ds-mailsum">Correos: ${o.email.sent} ${o.email.sent === 1 ? 'enviado' : 'enviados'} · ${o.email.delivered} ${o.email.delivered === 1 ? 'entregado' : 'entregados'} · <strong>${o.email.opened} ${o.email.opened === 1 ? 'abierto' : 'abiertos'}</strong>${o.email.clicked ? ` · ${o.email.clicked} con clic` : ''}${o.email.bounced ? ` · <span class="gn-warn">${o.email.bounced} ${o.email.bounced === 1 ? 'rebotó' : 'rebotaron'}</span>` : ''}</p>` : '');
  const cycleLine = (o) => (o.runs_out_on ? `<p class="r-hint ds-cycle">Le alcanza hasta el <strong>${fmtDate(o.runs_out_on)}</strong> (${o.cycle_days} días) · recompra el ${fmtDate(o.reorder_on)}</p>` : '<p class="r-hint ds-cycle">Recompra al día 28: aún no se sabe cuánto dura este producto.</p>');
  const toast = (m) => { const el = document.createElement('div'); el.className = 'ds-toast'; el.textContent = m; document.body.appendChild(el); setTimeout(() => el.remove(), 2200); };

  // ───────────── Pantalla ─────────────
  async function load() {
    const root = $('ds-root'); if (!root) return;
    if (!root.firstChild || !$('ds-body')) {
      root.innerHTML = `<div class="tab-bar ds-tabs" role="tablist">${TABS.map(([k, l]) => `<button type="button" class="tab-btn${state.tab === k ? ' active' : ''}" data-ds-tab="${k}" role="tab">${l}</button>`).join('')}</div><div id="ds-body"></div>`;
    }
    await show(state.tab);
  }
  async function show(tab) {
    state.tab = tab;
    document.querySelectorAll('[data-ds-tab]').forEach((b) => { b.classList.toggle('active', b.dataset.dsTab === tab); b.setAttribute('aria-selected', b.dataset.dsTab === tab); });
    const body = $('ds-body'); body.innerHTML = '<p class="muted">Cargando…</p>';
    try {
      if (tab === 'hoy') { state.today = await MX.api('/api/distribution/today'); body.innerHTML = viewToday(state.today); }
      if (tab === 'clientes') {
        if (state.scope === 'all' && isSupreme()) {
          if (!state.systems) { try { state.systems = (await MX.api('/api/systems')).systems || []; } catch (err) { state.systems = []; } }
          state.all = await MX.api(`/api/distribution/customers?scope=all&q=${encodeURIComponent(state.q)}${state.sys ? `&system_id=${encodeURIComponent(state.sys)}` : ''}`);
          body.innerHTML = viewAllCustomers();
        } else { state.customers = (await MX.api(`/api/distribution/customers?q=${encodeURIComponent(state.q)}`)).customers; body.innerHTML = viewCustomers(); }
      }
      if (tab === 'mensajes') { state.tpl = await MX.api('/api/distribution/templates'); body.innerHTML = viewTemplates(state.tpl); }
      if (tab === 'equipo') { state.overview = await MX.api('/api/distribution/overview'); body.innerHTML = viewTeam(state.overview); }
      if (tab === 'proyeccion') { await loadProjection(); }
      if (tab === 'catalogo') { state.catalog = await MX.api('/api/distribution/catalog'); body.innerHTML = viewCatalog(state.catalog); }
    } catch (err) { body.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }

  // ───────────── Hoy ─────────────
  function waLink(t) {
    const digits = String(t.phone || '').replace(/\D/g, ''); if (digits.length < 7) return null;
    const full = digits.length <= 10 ? `${CALLING[t.market] || ''}${digits}` : digits;
    return `https://wa.me/${full}?text=${encodeURIComponent(t.message)}`;
  }
  function touchCard(t) {
    const wa = waLink(t);
    return `<article class="ds-touch ds-touch--${t.status}" data-touch="${t.id}">
      <div class="ds-touch-head"><div><strong>${esc(t.customer_name)}</strong><span class="muted ds-sub">${esc(t.label)}${t.products.length ? ` · ${esc(t.products.join(', '))}` : ''}</span>${t.emailed_at ? '<span class="ds-mail ds-mail--sent">Correo enviado</span>' : (t.email_auto && !t.custom ? '<span class="ds-mail">Se enviará por correo el día del toque</span>' : '')}</div>
        <span class="ds-due ds-due--${t.status}">${t.status === 'overdue' ? `Atrasado · ${fmtDate(t.due_on)}` : t.status === 'today' ? 'Hoy' : fmtDate(t.due_on)}</span></div>
      <p class="ds-msg">${esc(t.message)}</p>${t.edited ? '<span class="ds-mail">Mensaje ajustado por ti</span>' : ''}
      <div class="ds-actions" data-edited="${t.edited ? 1 : 0}">
        <button type="button" class="primary ds-btn" data-ds="done" data-id="${t.id}">Hecho</button>
        ${wa ? `<a class="ghost-btn ds-btn" href="${wa}" target="_blank" rel="noopener" data-ds="wa" data-id="${t.id}">WhatsApp</a>` : ''}
        ${t.can_email ? `<button type="button" class="ghost-btn ds-btn" data-ds="email" data-id="${t.id}">${t.emailed_at ? 'Reenviar correo' : 'Enviar por correo'}</button>` : ''}
        <button type="button" class="ghost-btn ds-btn" data-ds="copy" data-id="${t.id}">Copiar mensaje</button>
        <button type="button" class="gn-mini" data-ds="edit-msg" data-id="${t.id}">Editar mensaje</button>
        <button type="button" class="gn-mini" data-ds="snooze" data-id="${t.id}">Mañana</button>
        <button type="button" class="gn-mini" data-ds="open-customer" data-id="${t.customer_id}">Ver cliente</button>
      </div></article>`;
  }
  // Cliente que abrió un correo de toque hace poco: buen momento para escribirle por WhatsApp.
  function warmCard(t) {
    const wa = waLink(t);
    return `<article class="ds-touch ds-touch--warm" data-touch="${t.id}">
      <div class="ds-touch-head"><div><strong>${esc(t.customer_name)}</strong><span class="muted ds-sub">${esc(t.label)}${t.products.length ? ` · ${esc(t.products.join(', '))}` : ''}</span><span class="ds-mail ds-mail--warm">${esc(MAIL_TXT[t.email_status] || 'Abrió el correo')}${t.open_count > 1 ? ` · ${t.open_count} veces` : ''}</span></div>
        <span class="ds-due ds-due--warm">${t.seen_on ? fmtDate(t.seen_on) : ''}</span></div>
      <p class="ds-msg">${esc(t.message)}</p>
      <div class="ds-actions">
        ${wa ? `<a class="primary ds-btn" href="${wa}" target="_blank" rel="noopener" data-ds="wa" data-id="${t.id}">Escribir por WhatsApp</a>` : ''}
        <button type="button" class="ghost-btn ds-btn" data-ds="warm-seen" data-id="${t.id}">Ya le escribí</button>
        <button type="button" class="ghost-btn ds-btn" data-ds="copy" data-id="${t.id}">Copiar mensaje</button>
        <button type="button" class="gn-mini" data-ds="open-customer" data-id="${t.customer_id}">Ver cliente</button>
      </div></article>`;
  }
  function viewToday(d) {
    const pend = d.overdue.length + d.due_today.length;
    const es = d.email_stats || { sent: 0 }; const pct = (n) => (es.sent ? Math.round((n / es.sent) * 100) : 0);
    const warm = d.warm || [];
    const group = (title, list, cls) => (list.length ? `<section class="ds-group ${cls || ''}"><h3 class="ds-group-title">${title} <span class="muted">${list.length}</span></h3>${list.map(touchCard).join('')}</section>` : '');
    const none = !pend && !d.upcoming.length && !warm.length;
    return `<div class="gn-tiles ds-tiles">
        <div class="gn-tile"><div class="gn-tile-h">Por hacer hoy</div><div class="gn-tile-n">${num(pend)}<small>toques</small></div><div class="gn-tile-s">${d.overdue.length ? `<span class="gn-warn">${d.overdue.length} atrasados</span> · ` : ''}${num(d.done_today)} hechos hoy</div></div>
        <div class="gn-tile"><div class="gn-tile-h">Próximos 7 días</div><div class="gn-tile-n">${num(d.upcoming.length)}<small>toques</small></div><div class="gn-tile-s">Ya programados</div></div>
        <div class="gn-tile ds-tile-mail"><div class="gn-tile-h">Tus correos · 30 días</div><div class="gn-tile-n">${es.sent ? `${pct(es.opened)}%<small>abiertos</small>` : `0<small>enviados</small>`}</div><div class="gn-tile-s">${es.sent ? `${num(es.sent)} enviados · ${num(es.delivered)} entregados${es.clicked ? ` · ${num(es.clicked)} con clic` : ''}${es.bounced ? ` · <span class="gn-warn">${num(es.bounced)} ${es.bounced === 1 ? 'rebotó' : 'rebotaron'}</span>` : ''}` : 'Aún no se envían correos de toques'}</div></div>
        <div class="gn-tile S"><div class="gn-tile-h">Seguimiento ideal</div><div class="gn-tile-n ds-ideal">1·3·7·14·21·28</div><div class="gn-tile-s">Días desde que le llega el producto; la recompra se ajusta a lo que dura cada producto</div></div>
      </div>
      ${warm.length ? `<section class="ds-group ds-group--warm"><h3 class="ds-group-title">Abrieron tu correo <span class="muted">${warm.length}</span></h3><p class="r-hint">Abrieron un correo de seguimiento en los últimos 3 días: es un buen momento para escribirles. Algunos programas de correo (como Mail de iPhone) marcan los correos como abiertos solos, así que tómalo como una señal, no como certeza.</p>${warm.map(warmCard).join('')}</section>` : ''}
      ${none ? `<article class="panel"><p class="how-p"><strong>Hoy no tienes toques pendientes.</strong></p><p class="r-hint">Cuando registres un pedido con la fecha en que le llega a tu cliente, aquí aparecen solos los toques de los días 1, 3, 7, 14, 21 y 28, con un mensaje sugerido para cada uno (por WhatsApp o por correo).</p><button type="button" class="primary" data-ds="goto-clientes">Registrar un cliente</button></article>` : ''}
      ${group('Atrasados', d.overdue, 'is-overdue')}${group('Para hoy', d.due_today)}${group('Próximos 7 días', d.upcoming)}`;
  }

  // ───────────── Clientes ─────────────
  // Solo el Líder Supremo: cambiar entre sus clientes y todos los de la plataforma.
  const scopeBar = () => (isSupreme() ? `<div class="ds-scope" role="tablist" aria-label="Qué clientes ver"><button type="button" class="seg-btn${state.scope === 'mine' ? ' on' : ''}" data-ds="scope" data-scope="mine" role="tab" aria-selected="${state.scope === 'mine'}">Mis clientes</button><button type="button" class="seg-btn${state.scope === 'all' ? ' on' : ''}" data-ds="scope" data-scope="all" role="tab" aria-selected="${state.scope === 'all'}">Todos los clientes</button></div>` : '');
  function viewCustomers() {
    const list = state.customers;
    return `${scopeBar()}<div class="ds-bar"><input type="search" id="ds-q" placeholder="Buscar por nombre o teléfono" value="${esc(state.q)}" autocomplete="off" /><button type="button" class="primary" data-ds="new-customer">Agregar cliente</button></div>
      ${list.length ? `<div class="ds-list">${list.map((c) => `<button type="button" class="ds-cust" data-ds="open-customer" data-id="${c.id}">
        <span class="ds-cust-main"><strong>${esc(c.full_name)}</strong><span class="muted ds-sub">${c.last_products.length ? esc(c.last_products.join(', ')) : 'Sin pedidos todavía'}</span></span>
        <span class="ds-cust-meta">${c.orders ? `<span class="tag ${c.active ? 'green' : 'gray'} tag--xs">${c.active ? 'Activo' : 'Inactivo'}</span>` : ''}
          <span class="muted ds-sub">${c.orders} ${c.orders === 1 ? 'pedido' : 'pedidos'}${c.repurchases ? ` · ${c.repurchases} ${c.repurchases === 1 ? 'recompra' : 'recompras'}` : ''}</span>
          ${c.next_touch ? `<span class="ds-sub ${c.overdue ? 'gn-warn' : 'muted'}">Próx. toque: ${fmtDate(c.next_touch)}</span>` : ''}
          ${c.runs_out_on && c.active ? `<span class="muted ds-sub">Se le acaba: ${fmtDate(c.runs_out_on)}</span>` : ''}</span></button>`).join('')}</div>`
    : `<article class="panel"><p class="how-p">${state.q ? 'No hay clientes con esa búsqueda.' : '<strong>Aún no tienes clientes.</strong>'}</p>${state.q ? '' : '<p class="r-hint">Agrega a la primera persona a la que le distribuiste producto y registra qué compró. La plataforma te recuerda cuándo darle seguimiento.</p>'}</article>`}`;
  }

  function viewAllCustomers() {
    const d = state.all; const list = d.customers; const t = d.totals;
    const fmtReg = (s) => (s ? fmtDate(s) : "—");
    const sysOpts = (state.systems || []).map((x) => `<option value="${esc(x.id)}"${String(x.id) === String(state.sys) ? ' selected' : ''}>${esc(x.nombre)}</option>`).join('');
    return `${scopeBar()}
      <div class="ds-all-stats">${[['Clientes registrados', t.customers], ['Con pedidos', t.with_orders], ['Activos (60 días)', t.active], ['Con correo', t.with_email], ['Personas que registran', t.owners]].map(([l, n]) => `<div class="ds-all-stat"><span class="ds-all-n">${num(n)}</span><span class="muted ds-sub">${l}</span></div>`).join('')}</div>
      <div class="ds-bar ds-bar--all"><input type="search" id="ds-q" placeholder="Buscar por cliente, teléfono, correo o quien lo registró" value="${esc(state.q)}" autocomplete="off" />
        <select id="ds-sys" aria-label="Filtrar por sistema"><option value="">Todos los sistemas</option>${sysOpts}</select></div>
      <p class="r-hint">Solo lectura: cada cliente lo edita y le da seguimiento la persona que lo registró.${d.truncated ? ` Se muestran los ${num(d.limit)} más recientes; usa la búsqueda para encontrar el resto.` : ''}</p>
      ${list.length ? `<div class="ds-list">${list.map((c) => `<button type="button" class="ds-cust" data-ds="open-any" data-id="${c.id}">
        <span class="ds-cust-main"><strong>${esc(c.full_name)}</strong><span class="muted ds-sub">Registró: ${esc(c.owner_name || '—')}${c.owner_code ? ` (${esc(c.owner_code)})` : ''}${c.system_name ? ` · ${esc(c.system_name)}` : ''}</span><span class="muted ds-sub">${c.last_products.length ? esc(c.last_products.join(', ')) : 'Sin pedidos todavía'}</span></span>
        <span class="ds-cust-meta">${c.orders ? `<span class="tag ${c.active ? 'green' : 'gray'} tag--xs">${c.active ? 'Activo' : 'Inactivo'}</span>` : ''}
          <span class="muted ds-sub">${c.orders} ${c.orders === 1 ? 'pedido' : 'pedidos'}${c.repurchases ? ` · ${c.repurchases} ${c.repurchases === 1 ? 'recompra' : 'recompras'}` : ''}</span>
          <span class="muted ds-sub">Registrado: ${fmtReg(c.created_on)}</span>
          ${c.next_touch ? `<span class="ds-sub ${c.overdue ? 'gn-warn' : 'muted'}">Próx. toque: ${fmtDate(c.next_touch)}</span>` : ''}</span></button>`).join('')}</div>`
    : `<article class="panel"><p class="how-p">${state.q || state.sys ? 'No hay clientes con ese filtro.' : 'Todavía nadie ha registrado clientes.'}</p></article>`}`;
  }
  // Ficha de un cliente de otra persona: la misma información, sin botones para cambiar nada.
  async function openAnyCustomer(id) {
    const d = await MX.api(`/api/distribution/customers/${id}?scope=all`); const c = d.customer;
    const dots = (o) => `<div class="ds-line">${o.touches.map((t) => `<span class="ds-dot ds-dot--${t.status}" title="${dotTitle(t)}">${dotInner(t)}</span>`).join('')}</div>`;
    const orders = d.orders.map((o) => `<article class="ds-order"><div class="ds-order-head"><div><strong>Compra ${fmtDate(o.ordered_on)}</strong><span class="muted ds-sub"> · llega ${fmtDate(o.arrival_date)}</span></div></div>
        <div class="ds-chips">${o.items.map((i) => `<span class="ds-chip">${i.qty > 1 ? `${i.qty}× ` : ''}${esc(i.name)}</span>`).join('')}</div>
        <p class="r-hint ds-bvline">${o.unknown ? 'Falta el BV de algún producto de este pedido.' : `${bvf(o.bv)}`}</p>${cycleLine(o)}${dots(o)}${mailSummary(o)}</article>`).join('');
    const extra = d.extra_touches.length ? `<div class="ds-extra"><h4>Toques propios</h4>${d.extra_touches.map((t) => `<div class="ds-extra-row"><span class="ds-dot ds-dot--${t.status} ds-dot--sm"></span><span>${esc(t.note || 'Toque')} <span class="muted">· ${fmtDate(t.due_on)}</span></span></div>`).join('')}</div>` : '';
    const mail = !c.email ? 'Sin correo' : (d.email_blocked ? 'Pidió no recibir correos o su correo rebotó' : `Toques por correo ${c.email_touches ? 'activados' : 'desactivados'}`);
    MX.openModal(c.full_name, `<div class="ds-cust-head"><div class="muted ds-sub">${esc(d.market_label)}${c.phone ? ` · ${esc(c.phone)}` : ''}${c.email ? ` · ${esc(c.email)}` : ''}</div>
      <p class="r-hint">Registrado por <strong>${esc(d.owner.name || '—')}</strong>${d.owner.code ? ` (${esc(d.owner.code)})` : ''}${d.owner.system_name ? ` · ${esc(d.owner.system_name)}` : ''} · ${esc(mail)}. Solo lectura.</p>
      ${c.notes ? `<p class="r-hint">${esc(c.notes)}</p>` : ''}</div>
      ${orders || '<p class="r-hint">Aún no tiene pedidos.</p>'}${extra}`);
  }

  function customerForm(c) {
    const cat = state.catalogLite; const markets = (cat && cat.markets) || { CO: 'Colombia', MX: 'México', US: 'Estados Unidos', CA: 'Canadá' };
    const cur = c ? c.market : ((cat && cat.default_market) || 'CO');
    MX.openModal(c ? 'Editar cliente' : 'Agregar cliente', `<form id="ds-cform" autocomplete="off">
      <div class="field"><label for="dsc-name">Nombre</label><input id="dsc-name" maxlength="120" required value="${esc(c ? c.full_name : '')}" /></div>
      <div class="field"><label for="dsc-phone">Teléfono / WhatsApp</label><input id="dsc-phone" type="tel" inputmode="tel" maxlength="30" value="${esc(c ? c.phone || '' : '')}" placeholder="Con código de país si vive en otro país" /></div>
      <div class="field"><label for="dsc-email">Correo</label><input id="dsc-email" type="email" maxlength="120" ${!c || c.email ? 'required' : ''} value="${esc(c ? c.email || '' : '')}" placeholder="Para enviarle sus toques por correo" />
        <label class="ds-check"><input type="checkbox" id="dsc-noemail" /><span>Este cliente no tiene correo</span></label></div>
      <div class="field ds-mailopt"><label class="ds-check"><input type="checkbox" id="dsc-mailtouches" ${!c || c.email_touches ? 'checked' : ''} /><span>Enviarle sus toques por correo automáticamente</span></label>
        <p class="r-hint">Le llega el mensaje de cada toque (días 1, 3, 7, 14, 21 y 28) el día que toca, entre las 9 a. m. y las 7 p. m. Cada correo trae un enlace para darse de baja y sus respuestas te llegan a tu correo. Tú sigues viendo cada toque en «Hoy».</p></div>
      <div class="field"><label for="dsc-market">País del cliente</label><select id="dsc-market" ${c && c.orders ? 'disabled' : ''}>${Object.entries(markets).map(([k, l]) => `<option value="${k}"${k === cur ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <p class="r-hint">Define qué productos puedes registrarle: cada país tiene su catálogo.</p></div>
      <div class="field"><label for="dsc-notes">Notas (opcional)</label><input id="dsc-notes" maxlength="500" value="${esc(c ? c.notes || '' : '')}" placeholder="Cómo lo conociste, preferencias…" /></div>
      <div id="dsc-err" class="error" hidden></div>
      <div class="gn-form-actions"><button type="submit" class="primary">Guardar</button>${c ? '<button type="button" class="ghost-btn" data-ds="archive-customer" data-id="' + c.id + '">Archivar cliente</button>' : ''}</div></form>`);
    $('ds-cform').dataset.id = c ? c.id : '';
    const noMail = $('dsc-noemail'); const mailT = $('dsc-mailtouches'); const mailIn = $('dsc-email');
    noMail.addEventListener('change', () => { const off = noMail.checked; mailIn.disabled = off; mailIn.required = !off && (!c || !!c.email); if (off) { mailIn.value = ''; mailT.checked = false; } mailT.disabled = off; });
    $('dsc-name').focus();
  }
  async function submitCustomer(e) {
    e.preventDefault(); const f = e.target;
    const body = { full_name: $('dsc-name').value, phone: $('dsc-phone').value, email: $('dsc-email').value, notes: $('dsc-notes').value, no_email: $('dsc-noemail').checked, email_touches: $('dsc-mailtouches').checked };
    if (!$('dsc-market').disabled) body.market = $('dsc-market').value;
    try {
      if (f.dataset.id) { await MX.api(`/api/distribution/customers/${f.dataset.id}`, { method: 'PATCH', body: JSON.stringify(body) }); await openCustomer(parseInt(f.dataset.id, 10)); }
      else { const r = await MX.api('/api/distribution/customers', { method: 'POST', body: JSON.stringify(body) }); await openCustomer(r.customer.id); }
      refreshList();
    } catch (err) { const b = $('dsc-err'); b.textContent = err.message; b.hidden = false; }
  }

  // Ficha del cliente: pedidos y su línea de toques
  async function openCustomer(id) {
    try {
      const d = await MX.api(`/api/distribution/customers/${id}`); state.openCustomer = d;
      const c = d.customer;
      const dots = (o) => `<div class="ds-line">${o.touches.map((t) => `<button type="button" class="ds-dot ds-dot--${t.status}" data-ds="touch-info" data-id="${t.id}" title="${dotTitle(t)}">${dotInner(t)}</button>`).join('')}</div>`;
      const orders = d.orders.map((o) => `<article class="ds-order"><div class="ds-order-head"><div><strong>Compra ${fmtDate(o.ordered_on)}</strong><span class="muted ds-sub"> · llega ${fmtDate(o.arrival_date)}</span></div>
          <div class="ds-order-actions"><button type="button" class="gn-mini" data-ds="edit-order" data-id="${o.id}">Cambiar llegada</button><button type="button" class="gn-mini gn-mini--danger" data-ds="del-order" data-id="${o.id}">Quitar</button></div></div>
          <div class="ds-chips">${o.items.map((i) => `<span class="ds-chip">${i.qty > 1 ? `${i.qty}× ` : ''}${esc(i.name)}</span>`).join('')}</div>
          <p class="r-hint ds-bvline">${o.unknown ? 'Falta el BV de algún producto de este pedido.' : `${bvf(o.bv)}`}</p>${cycleLine(o)}${dots(o)}${mailSummary(o)}<p class="ds-dothint muted">Toca un día para marcarlo como hecho.${o.email ? ' El ✉ dice qué pasó con el correo: <span class="ds-em ds-em--delivered">entregado</span>, <span class="ds-em ds-em--opened">abierto</span>, <span class="ds-em ds-em--bounced">rebotó</span>.' : ''}</p></article>`).join('');
      const extra = d.extra_touches.length ? `<div class="ds-extra"><h4>Toques propios</h4>${d.extra_touches.map((t) => `<div class="ds-extra-row"><span class="ds-dot ds-dot--${t.status} ds-dot--sm"></span><span>${esc(t.note || 'Toque')} <span class="muted">· ${fmtDate(t.due_on)}</span></span>${t.done ? '' : `<button type="button" class="gn-mini" data-ds="done" data-id="${t.id}" data-reopen="${c.id}">Hecho</button>`}<button type="button" class="gn-mini gn-mini--danger" data-ds="del-touch" data-id="${t.id}">×</button></div>`).join('')}</div>` : '';
      MX.openModal(c.full_name, `<div class="ds-cust-head"><div class="muted ds-sub">${esc(d.market_label)}${c.phone ? ` · ${esc(c.phone)}` : ''}${c.email ? ` · ${esc(c.email)}` : ''}</div>${c.notes ? `<p class="r-hint">${esc(c.notes)}</p>` : ''}
        ${mailLine(d)}
        <div class="ds-cust-actions"><button type="button" class="primary" data-ds="new-order" data-id="${c.id}">Registrar pedido</button><button type="button" class="ghost-btn" data-ds="add-touch" data-id="${c.id}">Crear toque</button><button type="button" class="ghost-btn" data-ds="edit-customer" data-id="${c.id}">Editar</button></div></div>
        ${orders || '<p class="r-hint">Aún no hay pedidos. Registra lo que compró y le programamos los toques de seguimiento.</p>'}${extra}`);
    } catch (err) { alert(err.message); }
  }
  // Estado del correo del cliente: activado, desactivado, sin correo o dado de baja.
  function mailLine(d) {
    const c = d.customer;
    if (!c.email) return '<p class="r-hint ds-mailstate">Sin correo: agrégalo en «Editar» para enviarle sus toques por correo.</p>';
    if (d.email_blocked) return '<p class="r-hint ds-mailstate">Este cliente pidió no recibir correos (o su correo rebotó). Sigue disponible por WhatsApp.</p>';
    return `<p class="r-hint ds-mailstate">Toques por correo: <strong>${c.email_touches ? 'activados' : 'desactivados'}</strong> · <button type="button" class="pl-link" data-ds="toggle-mail" data-id="${c.id}">${c.email_touches ? 'Desactivar' : 'Activar'}</button></p>`;
  }
  // Correo de un toque: se ve y se puede editar antes de enviarlo.
  async function emailForm(touchId) {
    const p = await MX.api(`/api/distribution/touches/${touchId}/email`);
    if (!p.can_send) { alert(p.reason || 'No se puede enviar el correo.'); return; }
    MX.openModal('Enviar por correo', `<form id="ds-mform" data-id="${touchId}">
      <p class="r-hint">Para <strong>${esc(p.to)}</strong>. Puedes cambiar el texto antes de enviarlo. Lleva el enlace para darse de baja y las respuestas te llegan a ti.${p.already_sent ? ' <strong>Ya se le envió este toque antes.</strong>' : ''}</p>
      <div class="field"><label for="dsm-subject">Asunto</label><input id="dsm-subject" maxlength="150" required value="${esc(p.subject)}" /></div>
      <div class="field"><label for="dsm-body">Mensaje</label><textarea id="dsm-body" rows="12" maxlength="4000" required>${esc(p.body)}</textarea></div>
      <div id="dsm-err" class="error" hidden></div>
      <div class="gn-form-actions"><button type="submit" class="primary" id="dsm-send">Enviar correo</button><button type="button" class="ghost-btn" data-ds="close-modal">Cancelar</button></div></form>`);
    $('dsm-body').focus();
  }
  async function sendEmail(e) {
    e.preventDefault(); const f = e.target; const btn = $('dsm-send'); btn.disabled = true; $('dsm-err').hidden = true;
    try {
      await MX.api(`/api/distribution/touches/${f.dataset.id}/email`, { method: 'POST', body: JSON.stringify({ subject: $('dsm-subject').value, body: $('dsm-body').value }) });
      MX.closeModal(); toast('Correo enviado'); refreshList();
    } catch (err) { const b = $('dsm-err'); b.textContent = err.message; b.hidden = false; btn.disabled = false; }
  }
  async function refreshList() { if (state.tab === 'clientes') { await show('clientes'); } else if (state.tab === 'hoy') { await show('hoy'); } }

  // Pedido: producto(s) que compró + cuándo le llega
  async function orderForm(customerId) {
    const [cat, d] = await Promise.all([MX.api('/api/distribution/catalog'), MX.api(`/api/distribution/customers/${customerId}`)]);
    const c = d.customer; const today = d.today;
    const prods = cat.products.filter((p) => p.active && p.markets.some((m) => m.market === c.market));
    const byCat = {}; prods.forEach((p) => { (byCat[p.category || 'Otros'] = byCat[p.category || 'Otros'] || []).push(p); });
    MX.openModal(`Pedido de ${c.full_name}`, `<form id="ds-oform" autocomplete="off" data-customer="${c.id}">
      <p class="r-hint">Productos de ${esc(d.market_label)}. Elige lo que compró y cuántos.</p>
      <div class="ds-prods">${Object.entries(byCat).map(([k, list]) => `<div class="ds-cat"><div class="ds-cat-t">${esc(k)}</div>${list.map((p) => `<label class="ds-prod"><input type="checkbox" data-prod="${p.id}" /><span>${esc(p.name)}</span><input type="number" class="ds-qty" min="1" max="99" value="1" data-qty="${p.id}" aria-label="Cantidad de ${esc(p.name)}" /></label>`).join('')}</div>`).join('') || '<p class="r-hint">No hay productos para este país.</p>'}</div>
      <div class="ds-two"><div class="field"><label for="dso-ordered">Fecha de compra</label><input id="dso-ordered" type="date" value="${today}" max="${addDays(today, 1)}" /></div>
        <div class="field"><label for="dso-arrival">Le llega el producto</label><input id="dso-arrival" type="date" value="${today}" /></div></div>
      <div class="ds-plan" id="ds-plan"></div><p class="r-hint">Si el producto llegó hace más de una semana, solo se programan los toques que aún tienen sentido.</p>
      <div class="field"><label for="dso-notes">Notas (opcional)</label><input id="dso-notes" maxlength="300" /></div>
      <div id="dso-err" class="error" hidden></div>
      <div class="gn-form-actions"><button type="submit" class="primary">Guardar pedido</button><button type="button" class="ghost-btn" data-ds="open-customer" data-id="${c.id}">Cancelar</button></div></form>`);
    // Misma regla que el servidor: la recompra cae 5 días antes de que se le acabe el primer producto (dura × cantidad).
    const dur = Object.fromEntries(prods.map((p) => [p.id, p.duration_days]));
    const plan = () => {
      const a = $('dso-arrival').value; if (!a) { $('ds-plan').innerHTML = ''; return; }
      const f = $('ds-oform');
      const known = [...f.querySelectorAll('[data-prod]:checked')].map((i) => { const d = dur[i.dataset.prod]; const q = parseInt(f.querySelector(`[data-qty="${i.dataset.prod}"]`).value, 10) || 1; return d ? d * q : null; }).filter(Boolean);
      const cycle = known.length ? Math.min(...known) : null; const rd = cycle == null ? 28 : Math.max(cycle - 5, 5);
      const days = [...[1, 3, 7, 14, 21].filter((n) => n < rd), rd];
      $('ds-plan').innerHTML = `<div class="ds-plan-t">Toques que se programan</div><div class="ds-line">${days.map((n) => `<span class="ds-dot ds-dot--upcoming"><b>${n}</b><span>${fmtDate(addDays(a, n))}</span></span>`).join('')}</div>
        <p class="r-hint">${cycle == null ? 'La recompra queda al día 28: aún no se sabe cuánto dura este producto.' : `Le alcanza hasta el ${fmtDate(addDays(a, cycle))} (${cycle} días): la recompra queda el día ${rd}, unos días antes de que se le acabe.`}</p>`;
    };
    $('dso-arrival').addEventListener('input', plan); $('ds-oform').addEventListener('change', (ev) => { if (ev.target.matches('[data-prod], [data-qty]')) plan(); }); $('ds-oform').addEventListener('input', (ev) => { if (ev.target.matches('[data-qty]')) plan(); }); $('dso-ordered').addEventListener('input', () => { if ($('dso-arrival').value < $('dso-ordered').value) { $('dso-arrival').value = $('dso-ordered').value; plan(); } });
    plan();
  }
  async function submitOrder(e) {
    e.preventDefault(); const f = e.target;
    const items = [...f.querySelectorAll('[data-prod]:checked')].map((i) => ({ product_id: parseInt(i.dataset.prod, 10), qty: parseInt(f.querySelector(`[data-qty="${i.dataset.prod}"]`).value, 10) || 1 }));
    try {
      await MX.api(`/api/distribution/customers/${f.dataset.customer}/orders`, { method: 'POST', body: JSON.stringify({ items, ordered_on: $('dso-ordered').value, arrival_date: $('dso-arrival').value, notes: $('dso-notes').value }) });
      await openCustomer(parseInt(f.dataset.customer, 10)); refreshList(); toast('Pedido guardado y toques programados');
    } catch (err) { const b = $('dso-err'); b.textContent = err.message; b.hidden = false; }
  }
  function editOrder(orderId) {
    const d = state.openCustomer; const o = d.orders.find((x) => x.id === orderId); if (!o) return;
    MX.openModal('Cambiar la llegada', `<form id="ds-eform" data-order="${o.id}" data-customer="${d.customer.id}"><p class="r-hint">Los toques que aún no haces se mueven a las nuevas fechas.</p>
      <div class="field"><label for="dse-arrival">Le llega el producto</label><input id="dse-arrival" type="date" min="${o.ordered_on}" value="${o.arrival_date}" /></div><div id="dse-err" class="error" hidden></div>
      <div class="gn-form-actions"><button type="submit" class="primary">Guardar</button><button type="button" class="ghost-btn" data-ds="open-customer" data-id="${d.customer.id}">Cancelar</button></div></form>`);
  }
  function touchForm(customerId) {
    MX.openModal('Crear toque', `<form id="ds-tform" data-customer="${customerId}"><div class="field"><label for="dst-note">¿Qué quieres recordar?</label><input id="dst-note" maxlength="200" required placeholder="Ej. preguntarle por el pedido de su mamá" /></div>
      <div class="field"><label for="dst-due">Fecha</label><input id="dst-due" type="date" value="${todayLocal()}" /></div><div id="dst-err" class="error" hidden></div>
      <div class="gn-form-actions"><button type="submit" class="primary">Guardar toque</button><button type="button" class="ghost-btn" data-ds="open-customer" data-id="${customerId}">Cancelar</button></div></form>`);
  }

  // ───────────── Mis mensajes ─────────────
  function viewTemplates(tp) {
    const toks = Object.entries(tp.tokens).map(([k, d]) => `<button type="button" class="ds-token" data-ds="token" data-token="${k}" title="${esc(d)}">{${k}}</button>`).join('');
    const open = state.tplOpen;
    return `<article class="panel"><p class="how-p"><strong>Tus mensajes de cada día.</strong> Cámbialos a tu estilo: se usan en «Hoy», al enviar por correo y en los correos automáticos. Lo que no cambies sigue el texto sugerido.</p>
      <p class="r-hint">Las marcas entre llaves se reemplazan con los datos de cada cliente. Toca una para insertarla donde tengas el cursor:</p><div class="ds-tokens">${toks}</div></article>
      ${tp.days.map((d) => `<details class="panel ds-tpl" data-day="${d.day}"${open === d.day ? ' open' : ''}>
        <summary><strong>${esc(d.label)}</strong><span class="tag ${d.custom ? 'green' : 'gray'} tag--xs">${d.custom ? 'Personalizado' : 'Sugerido'}</span></summary>
        <div class="field"><label for="tpl-${d.day}-whatsapp">Mensaje de WhatsApp</label><textarea id="tpl-${d.day}-whatsapp" rows="5" maxlength="${tp.limits.whatsapp}">${esc(d.current.whatsapp)}</textarea></div>
        <div class="field"><label for="tpl-${d.day}-subject">Asunto del correo</label><input id="tpl-${d.day}-subject" maxlength="${tp.limits.subject}" value="${esc(d.current.subject)}" /></div>
        <div class="field"><label for="tpl-${d.day}-body">Texto del correo</label><textarea id="tpl-${d.day}-body" rows="10" maxlength="${tp.limits.body}">${esc(d.current.body)}</textarea></div>
        <p class="r-hint"><strong>Ejemplo con un cliente:</strong> ${esc(d.sample.whatsapp)}</p>
        <div id="tpl-${d.day}-err" class="error" hidden></div>
        <div class="gn-form-actions"><button type="button" class="primary" data-ds="save-tpl" data-id="${d.day}">Guardar</button><button type="button" class="ghost-btn" data-ds="reset-tpl" data-id="${d.day}"${d.custom ? '' : ' disabled'}>Volver al sugerido</button></div>
      </details>`).join('')}`;
  }
  async function saveTemplate(day) {
    const err = $(`tpl-${day}-err`); err.hidden = true;
    try {
      await MX.api(`/api/distribution/templates/${day}`, { method: 'PUT', body: JSON.stringify({ whatsapp: $(`tpl-${day}-whatsapp`).value, subject: $(`tpl-${day}-subject`).value, body: $(`tpl-${day}-body`).value }) });
      state.tplOpen = day; await show('mensajes'); toast('Mensaje guardado');
    } catch (e) { err.textContent = e.message; err.hidden = false; }
  }
  // Editar el texto de WhatsApp de un toque (solo ese toque).
  function editMessage(card, id) {
    const p = card.querySelector('.ds-msg'); if (!p || card.querySelector('.ds-editor')) return;
    const edited = card.querySelector('.ds-actions').dataset.edited === '1';
    const ed = document.createElement('div'); ed.className = 'ds-editor';
    ed.innerHTML = `<textarea rows="6" maxlength="1200" aria-label="Mensaje para este cliente"></textarea><div class="ds-actions"><button type="button" class="primary ds-btn" data-ds="save-msg" data-id="${id}">Guardar mensaje</button>${edited ? `<button type="button" class="ghost-btn ds-btn" data-ds="reset-msg" data-id="${id}">Volver al sugerido</button>` : ''}<button type="button" class="gn-mini" data-ds="cancel-msg">Cancelar</button></div>`;
    ed.querySelector('textarea').value = p.textContent;
    p.replaceWith(ed); ed.querySelector('textarea').focus();
  }

  // ───────────── Equipo ─────────────
  function goalBlock(o) {
    const goal = o.goal; const pct = goal ? Math.min(100, Math.round((o.total.bv_month / goal) * 100)) : 0;
    return `<article class="r-card ds-goal"><div class="r-card-head"><h3>Meta de BV del mes</h3><label class="gn-goal-in">Meta <input type="number" min="0" step="1" inputmode="numeric" id="ds-goal" value="${goal ?? ''}" aria-label="Meta de BV del mes" /></label></div>
      <div class="funnel-bar"><div class="funnel-fill" style="width:${pct}%"></div></div>
      <p class="r-hint">${goal ? `Llevan ${bvf(o.total.bv_month)} de ${bvf(goal)} (${pct}%) entre tú y tu equipo.` : 'Escribe la meta de BV del mes para ti y tu equipo y verás tu avance.'}${o.total.bv_unknown_units ? ` Faltan los BV de ${o.total.bv_unknown_units} unidades: pide que carguen el BV del catálogo.` : ''}</p></article>`;
  }
  function viewTeam(o) {
    const cell = (label, v, hint) => `<div class="gn-stat"><div class="gn-stat-v">${v}</div><div class="gn-stat-l">${label}</div></div>`;
    const card = (title, x, sub) => `<article class="r-card gn-team"><div class="r-card-head"><h3>${title}</h3></div><div class="gn-grid">${cell('Clientes', num(x.customers))}${cell('Activos (60 días)', num(x.active))}${cell('Productos este mes', num(x.units_month))}${cell('BV este mes', num(x.bv_month, 1))}</div><p class="r-hint">${sub}</p></article>`;
    return `<div class="gn-teams">${card('Mi distribución', o.mine, (o.mine.compliance == null ? 'Aún no vencen toques este mes.' : `${o.mine.compliance}% de tus toques de este mes están hechos.`))}${card('Mi equipo', o.team, o.teamSize ? `${o.teamSize} ${o.teamSize === 1 ? 'persona comparte' : 'personas comparten'} contigo en Genealogía.` : 'Aún nadie comparte contigo.')}${goalBlock(o)}</div>
      <article class="panel ds-people"><header class="panel-head"><h3>Distribución por persona</h3><span class="muted r-sub">Solo cifras de quienes aceptaron compartir contigo en Genealogía. Nunca ves los nombres ni teléfonos de sus clientes.</span></header>
      <div class="table-wrap"><table class="table"><thead><tr><th>Persona</th><th>Equipo</th><th>Clientes</th><th>Activos</th><th>Productos del mes</th><th>BV del mes</th><th>Toques</th></tr></thead><tbody>
      ${o.people.map((p) => `<tr><td><strong>${esc(p.team === 'self' ? `${p.name} (tú)` : p.name)}</strong></td><td>${p.team === 'L' ? 'Izquierdo' : p.team === 'R' ? 'Derecho' : '—'}</td><td>${num(p.customers)}</td><td>${num(p.active)}</td><td>${num(p.units_month)}</td><td>${p.bv_unknown_units && !p.bv_month ? '<span class="muted">sin BV</span>' : num(p.bv_month, 1)}</td><td>${p.compliance == null ? '<span class="muted">—</span>' : `${p.compliance}%`}</td></tr>`).join('')}</tbody></table></div></article>`;
  }

  // ───────────── Proyección ─────────────
  async function loadProjection() {
    const q = new URLSearchParams(); if (state.rates.ideal != null) q.set('ideal', state.rates.ideal); if (state.rates.baseline != null) q.set('baseline', state.rates.baseline);
    state.proj = await MX.api(`/api/distribution/projection?${q}`);
    $('ds-body').innerHTML = viewProjection(state.proj);
  }
  function viewProjection(p) {
    const r = p.rates; const t = p.total; const pc = (v) => Math.round(v * 100);
    const obs = r.observed;
    const obsLine = (g, lab) => (g && g.n ? `${lab}: ${g.n} pedidos${g.rate == null ? '' : `, ${pc(g.rate)}% volvió a comprar`}` : `${lab}: sin pedidos todavía`);
    const miss = t.customers_without_bv;
    return `<article class="panel ds-proj"><header class="panel-head"><h3>Cuánto BV podría generar tu equipo este mes</h3><span class="muted r-sub">Aproximado, sobre los clientes activos (compraron en los últimos 60 días) de ti y de quienes comparten contigo.</span></header>
      <div class="gn-tiles ds-tiles">
        <div class="gn-tile"><div class="gn-tile-h">BV real este mes</div><div class="gn-tile-n">${num(t.actual_bv, 1)}</div><div class="gn-tile-s">Todos los pedidos del mes, incluidas ventas nuevas</div></div>
        <div class="gn-tile"><div class="gn-tile-h">Recompra · sin seguimiento ideal</div><div class="gn-tile-n">${num(t.baseline_bv, 1)}</div><div class="gn-tile-s">Recompra de ${pc(r.baseline)}% de tus clientes</div></div>
        <div class="gn-tile R"><div class="gn-tile-h">Recompra · con seguimiento ideal</div><div class="gn-tile-n ds-up">${num(t.potential_bv, 1)}</div><div class="gn-tile-s">${t.gain_bv > 0 ? `+${num(t.gain_bv, 1)} BV más` : 'Recompra de ' + pc(r.ideal) + '%'}</div></div>
      </div>
      <div class="ds-sliders">
        <label>Recompra con seguimiento ideal <strong id="ds-ideal-v">${pc(r.ideal)}%</strong><input type="range" min="0" max="100" step="1" id="ds-ideal" value="${pc(r.ideal)}" /></label>
        <label>Recompra sin seguimiento ideal <strong id="ds-base-v">${pc(r.baseline)}%</strong><input type="range" min="0" max="100" step="1" id="ds-base" value="${pc(r.baseline)}" /></label>
      </div>
      <p class="r-hint">${r.observed_used.ideal && r.observed_used.baseline ? 'Estos porcentajes salen de lo que ya pasó con tus clientes y los de tu equipo.' : 'Estos porcentajes son un supuesto para empezar: ajústalos. Cuando haya al menos ' + r.min_observed + ' pedidos de cada tipo, la plataforma usa los reales.'}
        <br>${obsLine(obs && obs.full, 'Con los 5 toques hechos')} · ${obsLine(obs && obs.other, 'Sin seguimiento completo')} (compras en los 45 días siguientes, pedidos con 35+ días).</p>
      ${miss ? `<p class="r-hint gn-warn">${miss} ${miss === 1 ? 'cliente activo no suma' : 'clientes activos no suman'} porque a sus productos les falta el BV en el catálogo.</p>` : ''}
      <div class="table-wrap"><table class="table"><thead><tr><th>Persona</th><th>Clientes activos</th><th>BV real</th><th>Recompra sin seguimiento ideal</th><th>Recompra con seguimiento ideal</th></tr></thead><tbody>
      ${p.people.map((x) => `<tr><td><strong>${esc(x.team === 'self' ? `${x.name} (tú)` : x.name)}</strong></td><td>${num(x.active)}</td><td>${num(x.actual_bv, 1)}</td><td>${num(x.baseline_bv, 1)}</td><td>${num(x.potential_bv, 1)}</td></tr>`).join('')}</tbody></table></div>
      <p class="r-hint">Las dos últimas columnas cuentan solo la recompra esperada de los clientes activos; el BV real incluye además las ventas nuevas. Cómo se calcula: la canasta promedio en BV de cada cliente activo (sus últimos pedidos) × la probabilidad de recompra. Es una estimación para planear, no una promesa de ingresos ni de resultados.</p></article>`;
  }

  // ───────────── Catálogo ─────────────
  function viewCatalog(c) {
    const byCat = {}; c.products.forEach((p) => { (byCat[p.category || 'Otros'] = byCat[p.category || 'Otros'] || []).push(p); });
    const missing = c.products.reduce((a, p) => a + p.markets.filter((m) => m.bv == null).length, 0);
    return `${missing ? `<div class="gn-viewing">Faltan ${missing} valores de BV (producto y país). ${c.can_edit ? 'Escríbelos aquí: con ellos se calcula el volumen y la proyección.' : 'El Líder Supremo los carga; mientras tanto verás unidades en lugar de volumen.'}</div>` : ''}
      ${c.can_edit ? '<div class="ds-bar"><span></span><button type="button" class="ghost-btn" data-ds="new-product">Agregar producto</button></div>' : ''}
      <p class="r-hint">${c.can_edit ? '<strong>Dura (días):</strong> cuántos días le alcanza 1 unidad a un cliente. Con ese dato el toque de recompra cae 5 días antes de que se le acabe (si compra 2, el doble). Sin dato, la recompra queda al día 28. Al cambiarlo se ajustan los toques de recompra pendientes.' : '<strong>Dura (días):</strong> cuántos días le alcanza 1 unidad a un cliente; con eso se programa el toque de recompra.'}</p>
      ${Object.entries(byCat).map(([k, list]) => `<article class="panel ds-cat-panel"><header class="panel-head"><h3>${esc(k)}</h3></header><div class="ds-cat-list">${list.map((p) => `<div class="ds-prow${p.active ? '' : ' is-off'}"><div class="ds-pname"><strong>${esc(p.name)}</strong>${p.active ? '' : '<span class="tag gray tag--xs">Oculto</span>'}</div>
        <label class="ds-bvf ds-durf"><span>Dura (días)</span>${c.can_edit ? `<input type="number" min="7" max="365" step="1" inputmode="numeric" placeholder="—" value="${p.duration_days ?? ''}" data-dur="${p.id}" aria-label="Días que dura 1 unidad de ${esc(p.name)}" />` : `<b>${p.duration_days ? `${p.duration_days} días` : '—'}</b>`}</label>
        <div class="ds-pmk">${p.markets.map((m) => `<label class="ds-bvf"><span>${esc(c.markets[m.market] || m.market)}</span>${c.can_edit ? `<input type="number" min="0" step="0.01" inputmode="decimal" placeholder="BV" value="${m.bv ?? ''}" data-bv="${p.id}" data-market="${m.market}" />` : `<b>${m.bv == null ? 'sin BV' : bvf(m.bv)}</b>`}</label>`).join('')}</div>
        ${c.can_edit ? `<button type="button" class="gn-mini" data-ds="toggle-product" data-id="${p.id}" data-active="${p.active ? 0 : 1}">${p.active ? 'Ocultar' : 'Mostrar'}</button>` : ''}</div>`).join('')}</div></article>`).join('')}
      <p class="r-hint">Nombres tomados de bhipglobal.com (Estados Unidos y Canadá) y bhipproducts.com (Colombia y México). El BV por producto no es público.</p>`;
  }
  async function newProduct() {
    const cat = state.catalog;
    MX.openModal('Agregar producto', `<form id="ds-pform"><div class="field"><label for="dsp-name">Nombre del producto</label><input id="dsp-name" maxlength="80" required /></div>
      <div class="field"><label for="dsp-cat">Categoría</label><input id="dsp-cat" maxlength="40" placeholder="Ej. Health & Wellness" /></div>
      <div class="field"><label>Países donde se vende</label><div class="ds-mchecks">${Object.entries(cat.markets).map(([k, l]) => `<label><input type="checkbox" data-pm="${k}" /> ${l}</label>`).join('')}</div></div>
      <div id="dsp-err" class="error" hidden></div><div class="gn-form-actions"><button type="submit" class="primary">Agregar</button></div></form>`);
  }

  // ───────────── Eventos ─────────────
  document.addEventListener('focusin', (e) => { if (e.target.closest && e.target.closest('.ds-tpl') && /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) state.tplField = e.target; });
  document.addEventListener('submit', async (e) => {
    const id = e.target && e.target.id;
    if (id === 'ds-cform') return submitCustomer(e);
    if (id === 'ds-oform') return submitOrder(e);
    if (id === 'ds-mform') return sendEmail(e);
    if (id === 'ds-eform') {
      e.preventDefault(); const f = e.target;
      try { await MX.api(`/api/distribution/orders/${f.dataset.order}`, { method: 'PATCH', body: JSON.stringify({ arrival_date: $('dse-arrival').value }) }); await openCustomer(parseInt(f.dataset.customer, 10)); refreshList(); }
      catch (err) { const b = $('dse-err'); b.textContent = err.message; b.hidden = false; }
    }
    if (id === 'ds-tform') {
      e.preventDefault(); const f = e.target;
      try { await MX.api(`/api/distribution/customers/${f.dataset.customer}/touches`, { method: 'POST', body: JSON.stringify({ note: $('dst-note').value, due_on: $('dst-due').value }) }); await openCustomer(parseInt(f.dataset.customer, 10)); refreshList(); toast('Toque creado'); }
      catch (err) { const b = $('dst-err'); b.textContent = err.message; b.hidden = false; }
    }
    if (id === 'ds-pform') {
      e.preventDefault();
      try { await MX.api('/api/distribution/catalog', { method: 'POST', body: JSON.stringify({ name: $('dsp-name').value, category: $('dsp-cat').value, markets: [...document.querySelectorAll('[data-pm]:checked')].map((i) => i.dataset.pm) }) }); MX.closeModal(); await show('catalogo'); }
      catch (err) { const b = $('dsp-err'); b.textContent = err.message; b.hidden = false; }
    }
  });
  let qTimer = null;
  document.addEventListener('input', (e) => {
    if (e.target.id === 'ds-q') { clearTimeout(qTimer); state.q = e.target.value; qTimer = setTimeout(async () => { const pos = e.target.selectionStart; await show('clientes'); const el = $('ds-q'); if (el) { el.focus(); el.setSelectionRange(pos, pos); } }, 300); }
    if (e.target.id === 'ds-ideal' || e.target.id === 'ds-base') { $('ds-ideal-v').textContent = `${$('ds-ideal').value}%`; $('ds-base-v').textContent = `${$('ds-base').value}%`; }
  });
  document.addEventListener('change', async (e) => {
    if (e.target.id === 'ds-sys') { state.sys = e.target.value; await show('clientes'); return; }
    if (e.target.id === 'ds-ideal' || e.target.id === 'ds-base') { state.rates = { ideal: $('ds-ideal').value / 100, baseline: $('ds-base').value / 100 }; await loadProjection(); return; }
    if (e.target.id === 'ds-goal') { try { await MX.api('/api/distribution/goal', { method: 'PUT', body: JSON.stringify({ month_bv_goal: e.target.value }) }); await show('equipo'); } catch (err) { alert(err.message); } return; }
    if (e.target.dataset && e.target.dataset.dur) {
      try { const r = await MX.api(`/api/distribution/catalog/${e.target.dataset.dur}/duration`, { method: 'PUT', body: JSON.stringify({ duration_days: e.target.value }) }); e.target.classList.add('is-saved'); setTimeout(() => e.target.classList.remove('is-saved'), 900); if (r.rescheduled) toast(`${r.rescheduled} ${r.rescheduled === 1 ? 'toque de recompra se reprogramó' : 'toques de recompra se reprogramaron'}`); }
      catch (err) { alert(err.message); } return;
    }
    if (e.target.dataset && e.target.dataset.bv) { try { await MX.api(`/api/distribution/catalog/${e.target.dataset.bv}/bv`, { method: 'PUT', body: JSON.stringify({ market: e.target.dataset.market, bv: e.target.value }) }); e.target.classList.add('is-saved'); setTimeout(() => e.target.classList.remove('is-saved'), 900); } catch (err) { alert(err.message); } }
  });
  document.addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-ds-tab]');
    if (tab && $('ds-root') && $('ds-root').contains(tab)) { await show(tab.dataset.dsTab); return; }
    const t = e.target.closest('[data-ds]'); if (!t) return;
    const a = t.dataset.ds; const id = t.dataset.id ? parseInt(t.dataset.id, 10) : null;
    const inMod = !!(t.closest('.modal') || t.closest('#modal-body'));
    if (!inMod && !($('ds-root') && $('ds-root').contains(t))) return;
    try {
      if (a === 'goto-clientes') await show('clientes');
      if (a === 'new-customer') { await ensureCatalogLite(); customerForm(null); }
      if (a === 'open-customer') await openCustomer(id);
      if (a === 'open-any') await openAnyCustomer(id);
      if (a === 'scope') { if (state.scope !== t.dataset.scope) { state.scope = t.dataset.scope === 'all' ? 'all' : 'mine'; state.q = ''; state.sys = ''; await show('clientes'); } }
      if (a === 'edit-customer') { await ensureCatalogLite(); customerForm({ ...state.openCustomer.customer, orders: state.openCustomer.orders.length }); }
      if (a === 'archive-customer') { if (confirm('¿Archivar a este cliente? Dejará de aparecer y sus toques pendientes se borran.')) { await MX.api(`/api/distribution/customers/${id}`, { method: 'DELETE' }); MX.closeModal(); refreshList(); } }
      if (a === 'close-modal') MX.closeModal();
      if (a === 'email') await emailForm(id);
      if (a === 'edit-msg') editMessage(t.closest('.ds-touch'), id);
      if (a === 'cancel-msg') refreshList();
      if (a === 'save-msg') { await MX.api(`/api/distribution/touches/${id}`, { method: 'PATCH', body: JSON.stringify({ message: t.closest('.ds-editor').querySelector('textarea').value }) }); toast('Mensaje guardado'); refreshList(); }
      if (a === 'reset-msg') { await MX.api(`/api/distribution/touches/${id}`, { method: 'PATCH', body: JSON.stringify({ message: '' }) }); toast('Volvió al mensaje sugerido'); refreshList(); }
      if (a === 'save-tpl') await saveTemplate(id);
      if (a === 'reset-tpl') { if (confirm('¿Volver al mensaje sugerido de este día? Se pierde tu versión.')) { await MX.api(`/api/distribution/templates/${id}`, { method: 'DELETE' }); state.tplOpen = id; await show('mensajes'); toast('Volvió al sugerido'); } }
      if (a === 'token') { const f = state.tplField; if (f && document.contains(f)) { const s = f.selectionStart ?? f.value.length; const e2 = f.selectionEnd ?? s; const tk = `{${t.dataset.token}}`; f.value = f.value.slice(0, s) + tk + f.value.slice(e2); f.focus(); f.setSelectionRange(s + tk.length, s + tk.length); } else toast('Toca primero el texto donde quieres insertarla'); }
      if (a === 'toggle-mail') { const cu = state.openCustomer.customer; await MX.api(`/api/distribution/customers/${id}`, { method: 'PATCH', body: JSON.stringify({ email_touches: !cu.email_touches }) }); await openCustomer(id); refreshList(); }
      if (a === 'new-order') await orderForm(id);
      if (a === 'edit-order') editOrder(id);
      if (a === 'del-order') { if (confirm('¿Quitar este pedido y sus toques?')) { await MX.api(`/api/distribution/orders/${id}`, { method: 'DELETE' }); await openCustomer(state.openCustomer.customer.id); refreshList(); } }
      if (a === 'add-touch') touchForm(id);
      if (a === 'del-touch') { await MX.api(`/api/distribution/touches/${id}`, { method: 'DELETE' }); await openCustomer(state.openCustomer.customer.id); refreshList(); }
      if (a === 'touch-info') {
        const all = state.openCustomer.orders.flatMap((o) => o.touches); const tt = all.find((x) => x.id === id); if (!tt) return;
        if (tt.done) { await MX.api(`/api/distribution/touches/${id}/undo`, { method: 'POST' }); toast('Toque reabierto'); } else { await MX.api(`/api/distribution/touches/${id}/done`, { method: 'POST', body: '{}' }); toast('Toque hecho'); }
        await openCustomer(state.openCustomer.customer.id); refreshList();
      }
      if (a === 'done') { await MX.api(`/api/distribution/touches/${id}/done`, { method: 'POST', body: '{}' }); toast('Toque hecho'); if (t.dataset.reopen) await openCustomer(parseInt(t.dataset.reopen, 10)); refreshList(); }
      if (a === 'warm-seen') { await MX.api(`/api/distribution/touches/${id}/warm-seen`, { method: 'POST', body: '{}' }); toast('Listo'); refreshList(); }
      if (a === 'snooze') { await MX.api(`/api/distribution/touches/${id}`, { method: 'PATCH', body: JSON.stringify({ due_on: addDays(todayLocal(), 1) }) }); toast('Pasó a mañana'); refreshList(); }
      if (a === 'copy') {
        const card = t.closest('.ds-touch'); const text = card.querySelector('.ds-msg').textContent;
        try { await navigator.clipboard.writeText(text); } catch (err) { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
        toast('Mensaje copiado');
      }
      if (a === 'new-product') await newProduct();
      if (a === 'toggle-product') { await MX.api(`/api/distribution/catalog/${id}/active`, { method: 'PUT', body: JSON.stringify({ active: t.dataset.active === '1' }) }); await show('catalogo'); }
    } catch (err) { alert(err.message); }
  });
  async function ensureCatalogLite() { if (!state.catalogLite) { try { const c = await MX.api('/api/distribution/catalog'); state.catalogLite = { markets: c.markets, default_market: c.default_market }; } catch (err) { /* usa valores por defecto */ } } }

  window.MXDist = { load };
})();

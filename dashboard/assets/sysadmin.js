// "Administración del sistema" (solo Líder de Sistema): tarifas, cobranza de membresías, boletos, gastos,
// punto de equilibrio e historial. Usa el puente window.MX que expone app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = { st: null, ov: null, tab: 'resumen', editing: null, filter: '', loading: false };

  // ───────────── Formato ─────────────
  const cur = () => (state.st && state.st.currency) || { code: 'COP', locale: 'es-CO' };
  const money = (n) => new Intl.NumberFormat(cur().locale, { style: 'currency', currency: cur().code, maximumFractionDigits: 0 }).format(Number(n) || 0);
  const monthName = (p) => {
    const t = new Intl.DateTimeFormat('es', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${p}-01T00:00:00Z`));
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const monthShort = (p) => new Intl.DateTimeFormat('es', { month: 'short', timeZone: 'UTC' }).format(new Date(`${p}-01T00:00:00Z`)).replace('.', '');
  const pct = (n) => (n == null ? '—' : `${n}%`);

  // ───────────── Carga ─────────────
  async function load() {
    const root = $('sa-root');
    if (!root) return;
    if (!state.st) root.innerHTML = '<p class="muted">Cargando…</p>';
    try {
      const r = await MX.api('/api/sysadmin/overview');
      state.st = r; state.ov = r.overview;
      render();
    } catch (err) {
      root.innerHTML = `<div class="error">${esc(err.message)}</div>`;
    }
  }

  function render() {
    const root = $('sa-root');
    if (!state.st.configured) { root.innerHTML = wizard(); bindWizardPreview(); return; }
    root.innerHTML = main();
    bindWizardPreview();
  }

  // ───────────── Primera vez: preguntar los precios ─────────────
  const cfgVal = (k, d = '') => (state.st && state.st.settings && state.st.settings[k] != null ? state.st.settings[k] : d);
  function priceField(id, label, hint, value, { optional = false } = {}) {
    return `<div class="field sa-field">
      <label for="${id}">${esc(label)}</label>
      <input type="number" id="${id}" min="0" step="any" inputmode="decimal" value="${esc(value)}" ${optional ? '' : 'required'} data-money="${id}-p" />
      <p class="r-hint"><span id="${id}-p" class="sa-preview"></span>${hint ? ` ${esc(hint)}` : ''}</p>
    </div>`;
  }
  function categoryOptions(sel) {
    return state.st.categories.map((c) => `<option value="${c.key}"${c.key === sel ? ' selected' : ''}>${esc(c.label)}</option>`).join('');
  }
  function settingsFields() {
    return `
      <fieldset class="sa-group"><legend>Membresía mensual</legend>
        <p class="r-hint sa-lead">Cuánto paga cada persona al mes por pertenecer a tu sistema.</p>
        <div class="sa-grid">
          ${priceField('sa-p-member', 'Miembro', '', cfgVal('price_member'))}
          ${priceField('sa-p-productive', 'Líder productivo', 'Paga más que un miembro.', cfgVal('price_productive'))}
          ${priceField('sa-p-module', 'Líder de módulo', 'Si no pagan membresía, escribe 0.', cfgVal('price_module'))}
          ${priceField('sa-p-system', 'Líder de sistema', 'Si no pagas membresía, escribe 0.', cfgVal('price_system', 0))}
        </div>
      </fieldset>
      <fieldset class="sa-group"><legend>Boletos</legend>
        <div class="sa-grid">
          ${priceField('sa-p-ticket', 'Precio del boleto B.I.T', 'Precio completo. Sirve para calcular abonos y saldos.', cfgVal('price_ticket'))}
          ${priceField('sa-p-opening', 'Dinero que ya tiene el sistema en caja', 'Opcional. Si empiezas de cero, deja 0.', cfgVal('opening_balance', 0), { optional: true })}
        </div>
      </fieldset>`;
  }
  function wizard() {
    return `
      <article class="panel sa-wizard">
        <header class="panel-head"><h3>Antes de empezar</h3></header>
        <p class="how-p">Para mostrarte los números de tu sistema necesito saber <strong>cuánto cuesta cada cosa</strong>. Con eso calculo cuánto debería entrar cada mes y si alcanza para sostener el sistema. Los precios se muestran en ${esc(state.st.currency.label === 'México' ? 'pesos mexicanos (MXN)' : 'pesos colombianos (COP)')} y puedes cambiarlos cuando quieras.</p>
        <form id="sa-setup" autocomplete="off">
          ${settingsFields()}
          <fieldset class="sa-group"><legend>Gastos fijos del mes</legend>
            <p class="r-hint sa-lead">Lo que cuesta sostener el sistema cada mes (sala, plataforma, publicidad…). Es opcional ahora: puedes agregarlos después en la pestaña Gastos.</p>
            <div id="sa-exp-rows"></div>
            <button type="button" class="ghost-btn" id="sa-exp-add">Agregar un gasto</button>
          </fieldset>
          <div id="sa-setup-err" class="error" hidden></div>
          <button type="submit" class="primary">Guardar y ver mi sistema</button>
        </form>
      </article>`;
  }
  function expenseRow(i) {
    return `<div class="sa-exp-row" data-i="${i}">
      <input type="text" placeholder="Renta de sala" maxlength="120" data-f="concept" aria-label="Concepto" />
      <select data-f="category" aria-label="Categoría">${categoryOptions('sala')}</select>
      <input type="number" min="0" step="any" inputmode="decimal" placeholder="Monto mensual" data-f="amount" aria-label="Monto mensual" />
      <button type="button" class="ghost-btn" data-sa="exp-row-del" aria-label="Quitar este gasto">Quitar</button>
    </div>`;
  }
  function bindWizardPreview() {
    document.querySelectorAll('[data-money]').forEach((inp) => {
      const out = $(inp.dataset.money);
      const upd = () => { out.textContent = inp.value !== '' ? `${money(inp.value)}.` : ''; };
      inp.addEventListener('input', upd); upd();
    });
    const rows = $('sa-exp-rows');
    if (rows && !rows.children.length) rows.insertAdjacentHTML('beforeend', expenseRow(0));
  }

  // ───────────── Pantalla principal ─────────────
  const TABS = [['resumen', 'Resumen'], ['miembros', 'Miembros'], ['boletos', 'Boletos'], ['gastos', 'Gastos'], ['historial', 'Historial'], ['tarifas', 'Tarifas']];
  function main() {
    const ov = state.ov; const per = ov.period_info;
    const closeLabel = `Cerrar ${monthName(per.open).split(' ')[0].toLowerCase()} y empezar ${monthName(per.next).split(' ')[0].toLowerCase()}`;
    return `
      <div class="sa-top">
        <div><div class="sa-month">${esc(monthName(ov.period))}</div><div class="muted sa-month-sub">Mes en curso · ${esc(state.st.system_name)}</div></div>
        <div class="sa-close">
          <button type="button" class="ghost-btn" data-sa="close" ${per.can_close ? '' : 'disabled'}>${esc(closeLabel)}</button>
          ${per.can_close ? '' : `<span class="muted sa-close-note">Disponible desde el día ${per.close_from_day}</span>`}
        </div>
      </div>
      ${per.behind ? `<div class="racha-banner"><span>Ya terminó ${esc(monthName(per.open))}. Ciérralo para guardar su resumen y empezar el mes nuevo.</span><button type="button" class="primary sm" data-sa="close">Cerrar ${esc(monthName(per.open).split(' ')[0].toLowerCase())}</button></div>` : ''}
      <div class="tab-bar" role="tablist" aria-label="Administración del sistema">
        ${TABS.map(([k, l]) => `<button type="button" class="tab-btn${state.tab === k ? ' active' : ''}" data-sa-tab="${k}" role="tab" aria-selected="${state.tab === k}">${l}</button>`).join('')}
      </div>
      <div id="sa-body">${body()}</div>`;
  }
  function body() {
    return ({ resumen: tabResumen, miembros: tabMiembros, boletos: tabBoletos, gastos: tabGastos, historial: tabHistorial, tarifas: tabTarifas })[state.tab]();
  }

  // ── Resumen
  function tabResumen() {
    const ov = state.ov; const k = ov.kpis; const be = ov.break_even;
    const level = ov.health.level;
    const cover = k.coverage == null ? 0 : Math.min(100, k.coverage);
    return `
      <div class="sa-health sa-health--${level}">
        <div class="sa-health-msg">${esc(ov.health.message)}</div>
        <ul class="sa-steps">${ov.health.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
      </div>

      <div class="kpi-grid sa-kpis">
        <article class="kpi kpi--positive"><div class="kpi-label">Ya cobrado</div><div class="kpi-value kpi-value--positive sa-num">${money(k.cobrado)}</div><div class="kpi-sub">Dinero que ya entró este mes: ${money(ov.income.memberships)} en membresías y ${money(ov.income.tickets)} en boletos.</div></article>
        <article class="kpi kpi--accent"><div class="kpi-label">Por cobrar</div><div class="kpi-value kpi-value--accent sa-num">${money(k.por_cobrar)}</div><div class="kpi-sub">Dinero que te deben: ${money(ov.pending.memberships)} de membresías y ${money(ov.pending.tickets)} de boletos.</div></article>
        <article class="kpi kpi--warning"><div class="kpi-label">Gastos</div><div class="kpi-value sa-num">${money(k.gastos)}</div><div class="kpi-sub">Lo que cuesta sostener el sistema este mes.</div></article>
        <article class="kpi ${k.resultado >= 0 ? 'kpi--positive' : 'kpi--warning'}"><div class="kpi-label">Resultado</div><div class="kpi-value ${k.resultado >= 0 ? 'kpi-value--positive' : 'kpi-value--warning'} sa-num">${money(k.resultado)}</div><div class="kpi-sub">Lo que queda: cobrado menos gastos.${k.por_cobrar ? ` Si cobras todo: ${money(k.potential)}.` : ''}</div></article>
      </div>

      <div class="grid-2">
        <article class="panel">
          <header class="panel-head"><h3>¿Se sostiene el sistema?</h3></header>
          <div class="goal-line"><span class="goal-xp">${pct(k.coverage)}</span><span class="muted">de tus gastos cubiertos</span></div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${cover}%"></div></div>
          <p class="r-hint">${be.gastos > 0
            ? (be.members_needed > be.members_paid
              ? `Para cubrir ${money(be.gastos)} necesitas <strong>${be.members_needed} miembros pagando</strong> (además de los boletos). Hoy pagan <strong>${be.members_paid}</strong>.`
              : `Con <strong>${be.members_paid} miembros pagando</strong> ya cubres tus gastos de ${money(be.gastos)}. El mínimo era ${be.members_needed}.`)
            : 'Registra tus gastos en la pestaña Gastos para ver tu punto de equilibrio.'}</p>
        </article>
        <article class="panel">
          <header class="panel-head"><h3>Cobranza de membresías</h3></header>
          <div class="goal-line"><span class="goal-xp">${ov.members.paid} / ${ov.members.total}</span><span class="muted">miembros ya pagaron (${pct(ov.members.collection_rate)})</span></div>
          <div class="funnel-bar"><div class="funnel-fill" style="width:${ov.members.collection_rate || 0}%"></div></div>
          <p class="r-hint">${ov.members.pending ? `Faltan ${ov.members.pending} por pagar (${money(ov.pending.memberships)}). Actívalos en la pestaña Miembros cuando paguen.` : 'Todos los miembros ya pagaron este mes.'}${ov.members.grace ? ` ${ov.members.grace} miembro${ov.members.grace === 1 ? '' : 's'} nuevo${ov.members.grace === 1 ? '' : 's'} en su mes de gracia no cuenta${ov.members.grace === 1 ? '' : 'n'} aquí.` : ''}</p>
        </article>
      </div>

      <div class="grid-2">
        <article class="panel">
          <header class="panel-head"><h3>Caja y reserva</h3></header>
          <div class="goal-line"><span class="goal-xp">${money(ov.cash.balance)}</span><span class="muted">en caja (saldo inicial + resultados)</span></div>
          <p class="r-hint">${ov.cash.reserve_target > 0
            ? (ov.cash.reserve_ok ? `Tienes una reserva sana: cubre más de un mes de gastos (${money(ov.cash.reserve_target)}).` : `Meta de reserva: ${money(ov.cash.reserve_target)}, un mes de gastos. Te faltan ${money(Math.max(0, ov.cash.reserve_target - ov.cash.balance))}.`)
            : 'Cuando registres gastos te diré cuánto conviene tener de reserva.'}</p>
        </article>
        <article class="panel">
          <header class="panel-head"><h3>Cinco principios para administrar tu sistema</h3></header>
          <ol class="how-list sa-principles">
            <li><strong>Cobra primero, gasta después.</strong> Gasta solo lo que ya cobraste.</li>
            <li><strong>Conoce tu punto de equilibrio:</strong> cuántos miembros necesitas pagando para cubrir tus gastos.</li>
            <li><strong>Separa lo cobrado de lo por cobrar.</strong> Lo que te deben aún no es dinero en caja.</li>
            <li><strong>Ten una reserva</strong> de al menos un mes de gastos.</li>
            <li><strong>Cierra cada mes:</strong> guarda el resumen y empieza el siguiente en limpio.</li>
          </ol>
        </article>
      </div>`;
  }

  // ── Miembros
  const rank = (m) => (m.exempt ? 3 : m.paid ? 2 : m.grace ? 1 : 0); // pendientes primero
  function tabMiembros() {
    const ov = state.ov; const f = state.filter.trim().toLowerCase();
    const rows = ov.members.list.filter((m) => !f || m.name.toLowerCase().includes(f) || (m.code || '').toLowerCase().includes(f))
      .sort((a, b) => (rank(a) - rank(b)) || a.name.localeCompare(b.name));
    const nextMonth = monthName(ov.period_info.next).split(' ')[0].toLowerCase();
    const tag = (m) => (m.exempt ? '<span class="tag gray">Exento</span>' : m.grace ? '<span class="tag gray">En gracia</span>' : m.paid ? '<span class="tag green">Pagó</span>' : '<span class="tag gold">Pendiente</span>');
    return `
      <article class="panel">
        <header class="panel-head"><h3>Miembros del mes</h3>
          <input type="search" id="sa-filter" class="search" placeholder="Buscar por nombre o código" value="${esc(state.filter)}" aria-label="Buscar miembro" /></header>
        <p class="r-hint sa-lead"><strong>Activo = pagó.</strong> Cuando alguien paga su membresía, pulsa «Marcar como pagó» y quedará activo en la plataforma. Quien aún no paga permanece desactivado. <strong>Los miembros nuevos tienen un mes de gracia:</strong> no se cobran hasta el mes siguiente, y su aporte cuenta desde que tú los marcas como pagó.</p>
        <div class="sa-chips">
          <span class="tag green">Pagaron ${ov.members.paid}</span><span class="tag gold">Pendientes ${ov.members.pending}</span>${ov.members.grace ? `<span class="tag gray">En gracia ${ov.members.grace}</span>` : ''}${ov.members.exempt ? `<span class="tag gray">Exentos ${ov.members.exempt}</span>` : ''}
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Miembro</th><th>Tarifa</th><th>Membresía</th><th>Estado</th><th></th></tr></thead>
          <tbody>${rows.length ? rows.map((m) => `<tr>
            <td><strong>${esc(m.name)}</strong><div class="muted sa-sub">${esc(m.role_label)}${m.code ? ` · ${esc(m.code)}` : ''}${m.grace ? ` · empieza a pagar en ${esc(nextMonth)}` : ''}</div></td>
            <td>${esc(m.tier_label)}</td>
            <td class="num">${m.exempt ? '—' : m.grace ? `<span class="muted">${money(m.price)}</span>` : money(m.price)}</td>
            <td>${tag(m)}</td>
            <td>${m.exempt ? '' : m.paid
              ? `<button type="button" class="ghost-btn" data-sa="unpay" data-id="${m.id}" data-name="${esc(m.name)}">Desactivar</button>`
              : m.grace
                ? `<button type="button" class="ghost-btn" data-sa="pay" data-id="${m.id}" data-name="${esc(m.name)}">Marcar como pagó</button>`
                : `<button type="button" class="primary sm" data-sa="pay" data-id="${m.id}" data-name="${esc(m.name)}">Marcar como pagó</button>`}</td>
          </tr>`).join('') : '<tr><td colspan="5" class="muted">No hay miembros con ese nombre.</td></tr>'}</tbody>
        </table></div>
      </article>`;
  }

  // ── Boletos
  function tabBoletos() {
    const t = state.ov.tickets;
    return `
      <div class="kpi-grid sa-kpis3">
        <article class="kpi kpi--positive"><div class="kpi-label">Cobrado este mes</div><div class="kpi-value kpi-value--positive sa-num">${money(t.cobrado)}</div><div class="kpi-sub">Pagos completos y abonos que entraron este mes.</div></article>
        <article class="kpi kpi--accent"><div class="kpi-label">Por cobrar</div><div class="kpi-value kpi-value--accent sa-num">${money(t.pending_total)}</div><div class="kpi-sub">${t.counts.abonado} con saldo y ${t.counts.no_pago} sin pagar. También es ingreso del sistema cuando se cobre.</div></article>
        <article class="kpi"><div class="kpi-label">Boletos del mes</div><div class="kpi-value sa-num">${t.sold_this_month}</div><div class="kpi-sub">Registrados este mes, a ${money(t.price)} cada uno.</div></article>
      </div>
      <article class="panel">
        <header class="panel-head"><h3>Boletos por cobrar</h3></header>
        <p class="r-hint sa-lead">Para registrar un pago o un abono, cambia la etapa del invitado en <strong>Invitados</strong>; aquí se actualiza solo.</p>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Invitado</th><th>Invitado por</th><th>Estado</th><th>Abonado</th><th>Saldo</th><th>Días</th></tr></thead>
          <tbody>${t.pending.length ? t.pending.map((r) => `<tr>
            <td><strong>${esc(r.name)}</strong></td><td>${esc(r.inviter)}</td>
            <td>${r.state === 'abonado' ? '<span class="tag gold">Abonado</span>' : '<span class="tag red">No pagó</span>'}</td>
            <td class="num">${r.paid ? money(r.paid) : '—'}</td><td class="num"><strong>${money(r.balance)}</strong></td><td class="num">${r.days}</td>
          </tr>`).join('') : '<tr><td colspan="6" class="muted">No hay boletos por cobrar. Todo lo registrado está pagado.</td></tr>'}</tbody>
        </table></div>
      </article>`;
  }

  // ── Gastos
  function tabGastos() {
    const ex = state.ov.expenses; const e = state.editing && ex.list.find((x) => x.id === state.editing);
    return `
      <article class="panel">
        <header class="panel-head"><h3>${e ? 'Editar gasto' : 'Agregar un gasto'}</h3></header>
        <form id="sa-exp-form" class="sa-exp-form" autocomplete="off">
          <div class="field"><label for="sa-e-concept">¿En qué se gasta?</label><input type="text" id="sa-e-concept" maxlength="120" required value="${esc(e ? e.concept : '')}" placeholder="Renta de sala" /></div>
          <div class="field"><label for="sa-e-cat">Categoría</label><select id="sa-e-cat">${categoryOptions(e ? e.category : 'sala')}</select></div>
          <div class="field"><label for="sa-e-amount">Monto</label><input type="number" id="sa-e-amount" min="0" step="any" inputmode="decimal" required value="${e ? e.amount : ''}" data-money="sa-e-amount-p" /><p class="r-hint"><span id="sa-e-amount-p" class="sa-preview"></span></p></div>
          <div class="field"><label for="sa-e-kind">¿Cada cuánto?</label><select id="sa-e-kind" ${e ? 'disabled' : ''}><option value="monthly"${e && e.kind === 'monthly' ? ' selected' : ''}>Todos los meses</option><option value="once"${e && e.kind === 'once' ? ' selected' : ''}>Solo este mes</option></select></div>
          <div class="sa-exp-actions"><button type="submit" class="primary">${e ? 'Guardar cambios' : 'Agregar gasto'}</button>${e ? '<button type="button" class="ghost-btn" data-sa="exp-cancel">Cancelar</button>' : ''}</div>
        </form>
        <div id="sa-exp-err" class="error" hidden></div>
      </article>
      <article class="panel">
        <header class="panel-head"><h3>Gastos de ${esc(monthName(state.ov.period))}</h3><span class="muted r-sub">Total ${money(ex.total)}</span></header>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Gasto</th><th>Categoría</th><th>Frecuencia</th><th>Monto</th><th></th></tr></thead>
          <tbody>${ex.list.length ? ex.list.map((g) => `<tr>
            <td><strong>${esc(g.concept)}</strong></td><td>${esc(g.category_label || '')}</td>
            <td>${g.kind === 'monthly' ? '<span class="tag gray">Todos los meses</span>' : '<span class="tag gray">Solo este mes</span>'}</td>
            <td class="num">${money(g.amount)}</td>
            <td><button type="button" class="ghost-btn" data-sa="exp-edit" data-id="${g.id}">Editar</button> <button type="button" class="ghost-btn" data-sa="exp-del" data-id="${g.id}" data-name="${esc(g.concept)}">Quitar</button></td>
          </tr>`).join('') : '<tr><td colspan="5" class="muted">Aún no hay gastos. Agrega el primero arriba para conocer tu punto de equilibrio.</td></tr>'}</tbody>
        </table></div>
        <p class="r-hint">Si cambias el monto de un gasto que se repite cada mes, el cambio aplica desde este mes; los meses ya cerrados no se modifican.</p>
      </article>`;
  }

  // ── Historial
  function tabHistorial() {
    const h = state.ov.history;
    const max = Math.max(1, ...h.map((r) => Math.max(r.cobrado, r.gastos)));
    return `
      <article class="panel">
        <header class="panel-head"><h3>Últimos meses</h3></header>
        <p class="r-hint sa-lead">Cada mes cerrado queda guardado con sus cifras. El mes en curso se actualiza solo. Se cuenta desde que empezaste a usar esta sección.</p>
        <div class="sa-bars" role="img" aria-label="Cobrado y gastos por mes">
          ${h.map((r) => `<div class="sa-bar-col">
            <div class="sa-bar-pair"><div class="sa-bar sa-bar--in" style="height:${Math.round((r.cobrado / max) * 100)}%" title="Cobrado ${money(r.cobrado)}"></div><div class="sa-bar sa-bar--out" style="height:${Math.round((r.gastos / max) * 100)}%" title="Gastos ${money(r.gastos)}"></div></div>
            <div class="sa-bar-name">${esc(monthShort(r.period))}</div></div>`).join('')}
        </div>
        <div class="sa-legend"><span><i class="sa-key sa-key--in"></i>Cobrado</span><span><i class="sa-key sa-key--out"></i>Gastos</span></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>Mes</th><th>Membresías</th><th>Boletos</th><th>Gastos</th><th>Resultado</th><th>Pagaron</th></tr></thead>
          <tbody>${h.slice().reverse().map((r) => `<tr>
            <td><strong>${esc(monthName(r.period))}</strong>${r.closed ? '' : ' <span class="tag gold">En curso</span>'}</td>
            <td class="num">${money(r.memb_cobrado)}</td><td class="num">${money(r.tickets_cobrado)}</td><td class="num">${money(r.gastos)}</td>
            <td class="num ${r.resultado >= 0 ? 'sa-pos' : 'sa-neg'}"><strong>${money(r.resultado)}</strong></td><td class="num">${r.members_paid} / ${r.members_total}</td>
          </tr>`).join('')}</tbody>
        </table></div>
      </article>`;
  }

  // ── Tarifas
  function tabTarifas() {
    return `
      <article class="panel sa-wizard">
        <header class="panel-head"><h3>Tarifas y precios</h3></header>
        <p class="r-hint sa-lead">Los cambios aplican a los próximos pagos. Lo que ya cobraste en meses anteriores no cambia.</p>
        <form id="sa-settings" autocomplete="off">
          ${settingsFields()}
          <div id="sa-setup-err" class="error" hidden></div>
          <button type="submit" class="primary">Guardar tarifas</button>
        </form>
      </article>`;
  }

  // ───────────── Acciones ─────────────
  const num = (id) => { const v = $(id).value; return v === '' ? '' : Number(v); };
  const readSettings = () => ({
    price_member: num('sa-p-member'), price_productive: num('sa-p-productive'), price_module: num('sa-p-module'),
    price_system: num('sa-p-system'), price_ticket: num('sa-p-ticket'), opening_balance: num('sa-p-opening') || 0,
  });
  function showErr(id, msg) { const b = $(id); if (b) { b.textContent = msg; b.hidden = false; } }

  document.addEventListener('submit', async (e) => {
    if (e.target.id === 'sa-setup') {
      e.preventDefault();
      try {
        await MX.api('/api/sysadmin/settings', { method: 'PUT', body: JSON.stringify(readSettings()) });
        for (const row of document.querySelectorAll('#sa-exp-rows .sa-exp-row')) {
          const concept = row.querySelector('[data-f="concept"]').value.trim(); const amount = Number(row.querySelector('[data-f="amount"]').value);
          if (concept && amount > 0) await MX.api('/api/sysadmin/expenses', { method: 'POST', body: JSON.stringify({ concept, amount, category: row.querySelector('[data-f="category"]').value, kind: 'monthly' }) });
        }
        state.st = null; await load();
      } catch (err) { showErr('sa-setup-err', err.message); }
    }
    if (e.target.id === 'sa-settings') {
      e.preventDefault();
      try { await MX.api('/api/sysadmin/settings', { method: 'PUT', body: JSON.stringify(readSettings()) }); state.tab = 'resumen'; await load(); }
      catch (err) { showErr('sa-setup-err', err.message); }
    }
    if (e.target.id === 'sa-exp-form') {
      e.preventDefault();
      const payload = { concept: $('sa-e-concept').value.trim(), category: $('sa-e-cat').value, amount: Number($('sa-e-amount').value), kind: $('sa-e-kind').value };
      try {
        if (state.editing) await MX.api(`/api/sysadmin/expenses/${state.editing}`, { method: 'PATCH', body: JSON.stringify({ concept: payload.concept, category: payload.category, amount: payload.amount }) });
        else await MX.api('/api/sysadmin/expenses', { method: 'POST', body: JSON.stringify(payload) });
        state.editing = null; await load();
      } catch (err) { showErr('sa-exp-err', err.message); }
    }
  });

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-sa], [data-sa-tab]');
    if (!t || !$('sa-root') || !$('sa-root').contains(t)) return;
    if (t.dataset.saTab) { state.tab = t.dataset.saTab; state.editing = null; render(); return; }
    const a = t.dataset.sa;
    try {
      if (a === 'exp-row-del') { const rows = $('sa-exp-rows'); t.closest('.sa-exp-row').remove(); if (!rows.children.length) rows.insertAdjacentHTML('beforeend', expenseRow(0)); }
      if (a === 'close') {
        const per = state.ov.period_info;
        if (!confirm(`¿Cerrar ${monthName(per.open)} y empezar ${monthName(per.next)}?\n\nSe guarda el resumen del mes y se desactiva a todos los miembros para que vayan pagando de nuevo. Esto no se puede deshacer.`)) return;
        const r = await MX.api('/api/sysadmin/close', { method: 'POST' });
        alert(`Listo. ${monthName(r.closed)} quedó cerrado y ya estás en ${monthName(r.opened)}. Se desactivaron ${r.deactivated} miembros.`);
        await load();
      }
      if (a === 'pay') { await MX.api(`/api/sysadmin/members/${t.dataset.id}/pay`, { method: 'POST' }); await load(); }
      if (a === 'unpay') {
        if (!confirm(`¿Desactivar a ${t.dataset.name}? Quedará como pendiente de pago.`)) return;
        await MX.api(`/api/users/${t.dataset.id}/toggle-active`, { method: 'PATCH' });
        await load();
      }
      if (a === 'exp-edit') { state.editing = parseInt(t.dataset.id, 10); render(); }
      if (a === 'exp-cancel') { state.editing = null; render(); }
      if (a === 'exp-del') {
        if (!confirm(`¿Quitar el gasto «${t.dataset.name}»? Si se repite cada mes, dejará de contar desde este mes.`)) return;
        await MX.api(`/api/sysadmin/expenses/${t.dataset.id}`, { method: 'DELETE' }); await load();
      }
    } catch (err) { alert(err.message); }
  });
  document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'sa-exp-add') $('sa-exp-rows').insertAdjacentHTML('beforeend', expenseRow($('sa-exp-rows').children.length));
  });
  document.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'sa-filter') {
      state.filter = e.target.value;
      const pos = e.target.selectionStart;
      $('sa-body').innerHTML = body();
      const f = $('sa-filter'); if (f) { f.focus(); f.setSelectionRange(pos, pos); }
      bindWizardPreview();
    }
  });

  window.MXAdmin = { load };
})();

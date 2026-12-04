// «Correos a tu sistema» (Seguimiento, solo Líder de Sistema): redactar un correo para los usuarios de su sistema
// —todos, los que tienen la membresía del mes pendiente o los que están al día, y por rol— y ver cómo le fue a cada envío.
// Usa el motor de comunicados del servidor (/api/announcements/system) y el puente window.MX de app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ROLE_LABEL = { system_leader: 'Líderes de Sistema', module_leader: 'Líderes de Módulo', productive_leader: 'Líderes Productivos', distributor: 'Profesionales Activos' };
  const state = { meta: null, preview: null, timer: null };
  // created_at llega en UTC (SQLite): se muestra en la hora local de quien mira.
  const when = (s) => { const d = new Date(`${String(s).replace(' ', 'T')}Z`); return Number.isNaN(d.getTime()) ? String(s).slice(0, 16) : d.toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace('.', ''); };

  // ───────────── Historial ─────────────
  async function load() {
    clearTimeout(state.timer);
    const body = $('sysmail-body'); if (!body) return;
    try {
      const d = await MX.api('/api/announcements/system');
      state.meta = d;
      const t = d.totals;
      const left = Math.max(0, d.daily_cap - d.sent_today);
      body.innerHTML = `${d.announcements.length ? `<p class="hint">${t.sent} ${t.sent === 1 ? 'correo enviado' : 'correos enviados'} en total${t.tracking ? ` · ${t.delivered_pct}% entregados · ${t.opened_pct}% abiertos${t.bounced ? ` · ${t.bounced} rebotados` : ''}` : ''}. Hoy puedes enviar ${left} ${left === 1 ? 'correo más' : 'correos más'} a tu sistema.</p>
        <div class="table-wrap"><table class="table"><thead><tr><th>Asunto</th><th>Para</th><th>Fecha</th><th>Estado</th><th>Enviados</th><th>Entregados</th><th>Abiertos</th><th>Rebotados</th></tr></thead><tbody>
        ${d.announcements.map((a) => `<tr><td>${esc(a.subject)}</td><td>${esc(d.audiences[a.audience] || 'Todos')}${a.roles ? `<div class="muted" style="font-size:12px;">${a.roles.split(',').map((r) => esc(ROLE_LABEL[r] || r)).join(', ')}</div>` : ''}</td>
          <td>${esc(when(a.created_at))}</td><td>${a.status === 'sending' ? '<span class="tag gold">Enviando…</span>' : '<span class="tag green">Terminado</span>'}</td>
          <td>${esc(a.sent)} de ${esc(a.total)}${a.skipped ? ` <span class="muted">(${esc(a.skipped)} omitidos)</span>` : ''}</td><td>${esc(a.delivered)}</td><td>${esc(a.opened)}</td><td>${esc(a.bounced || '—')}</td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted">Aún no les has escrito. Usa «+ Redactar correo» para enviar tu primer aviso o recordatorio de membresía.</p>'}`;
      if (d.announcements.some((a) => a.status === 'sending') && document.querySelector('.view.active[data-view="seguimiento"]')) state.timer = setTimeout(load, 4000);
    } catch (err) { body.innerHTML = `<div class="error">${esc(err.message)}</div>`; }
  }

  // ───────────── Plantillas ─────────────
  const leaderName = () => { const me = MX.me && MX.me(); return me ? String(me.full_name || '').split(' ')[0] : ''; };
  function template(kind, configured) {
    const firma = leaderName() ? `Un abrazo,\n${leaderName()}` : 'Un abrazo.';
    if (kind === 'membership') {
      return {
        subject: '{nombre}, tu membresía de {mes} en {sistema}',
        body: `previa: Un recordatorio rápido para que sigas con todo activo este mes.\nHola {nombre},\n\nTe escribo para recordarte que tu membresía de {mes} en {sistema} todavía está pendiente.\n\n${configured ? '> Valor de tu membresía: **{monto}**\n\n' : ''}Con ella mantienes tu cuenta activa en la plataforma este mes.\n\nSi ya la pagaste, responde este correo y lo confirmo. Si tienes alguna dificultad, escríbeme y buscamos una solución juntos.\n\nGracias por ser parte de {sistema}.\n\n${firma}`,
      };
    }
    return {
      subject: '{nombre}, un aviso importante de {sistema}',
      body: `previa: Lo que necesitas saber esta semana.\nHola {nombre},\n\n# Título del aviso\n\nEscribe aquí lo que necesitas que sepa todo tu sistema.\n\n- Fecha:\n- Lugar:\n- Hora:\n\nSi tienes preguntas, responde este correo.\n\n${firma}`,
    };
  }

  // ───────────── Redactar ─────────────
  function open() {
    const m = state.meta || { roles: Object.keys(ROLE_LABEL), audiences: {}, daily_cap: 5, sent_today: 0, system_name: '' };
    MX.openModal(`Correo a ${m.system_name || 'tu sistema'}`, `<form id="sm-form" novalidate>
      <div class="sm-tpl"><span class="muted">Empezar con:</span><button type="button" class="ghost-btn sm" data-sm-tpl="membership">Recordatorio de membresía</button><button type="button" class="ghost-btn sm" data-sm-tpl="notice">Aviso importante</button></div>
      <fieldset class="an-roles"><legend>¿A quiénes?</legend>
        ${Object.entries(m.audiences).map(([k, l], i) => `<label class="an-check"><input type="radio" name="sm-aud" value="${k}"${i === 0 ? ' checked' : ''} /><span>${esc(l)} <span class="muted" data-sm-aud="${k}"></span></span></label>`).join('')}
        <p class="hint" id="sm-aud-hint" style="margin:4px 0 0;"></p></fieldset>
      <fieldset class="an-roles"><legend>Roles</legend><div>${m.roles.map((r) => `<label class="an-check"><input type="checkbox" class="sm-role" value="${r}" checked /><span>${esc(ROLE_LABEL[r] || r)} <span class="muted" data-sm-role="${r}"></span></span></label>`).join('')}</div></fieldset>
      <div class="field"><label for="sm-subject">Asunto</label><input id="sm-subject" maxlength="150" placeholder="Ej. {nombre}, tu membresía de {mes}" /></div>
      <div class="field"><label for="sm-body">Mensaje</label><textarea id="sm-body" rows="10" maxlength="8000" placeholder="Hola {nombre},"></textarea></div>
      <p class="hint">Marcas: <code>{nombre}</code> primer nombre · <code>{sistema}</code> nombre de tu sistema · <code>{mes}</code> mes en curso · <code>{monto}</code> valor de su membresía (solo para «Membresía pendiente»).</p>
      <details class="hint"><summary>Cómo darle formato (el correo sale con el diseño de la marca)</summary>
        <div style="margin-top:6px;line-height:1.7;"><code># Título</code> · <code>## Subtítulo</code> · <code>&gt; destacado</code> · <code>- lista</code> · <code>1. pasos</code> · <code>[boton: Texto](https://enlace)</code> · <code>**negrita**</code> · <code>---</code> separador · <code>previa: texto</code> (se ve junto al asunto en la bandeja). Una línea en blanco separa párrafos.</div></details>
      <p class="hint" id="sm-count">Calculando destinatarios…</p>
      <div id="sm-msg" class="error" hidden></div>
      <div class="an-actions"><button type="button" class="ghost-btn" id="sm-test">Enviarme una prueba</button><button type="submit" class="primary" id="sm-send">Enviar</button></div>
    </form>`);
    refresh();
  }
  const audience = () => (document.querySelector('input[name="sm-aud"]:checked') || {}).value || 'all';
  const roles = () => [...document.querySelectorAll('.sm-role:checked')].map((c) => c.value);
  const payload = () => ({ subject: $('sm-subject').value, body: $('sm-body').value, audience: audience(), roles: roles() });
  const msg = (text, ok) => { const el = $('sm-msg'); if (!el) return; el.textContent = text; el.hidden = !text; el.classList.toggle('ok', !!ok); };

  async function refresh() {
    const el = $('sm-count'); if (!el) return;
    try {
      const p = await MX.api(`/api/announcements/system/preview?audience=${encodeURIComponent(audience())}&roles=${encodeURIComponent(roles().join(','))}`);
      state.preview = p;
      Object.entries(p.by_audience || {}).forEach(([k, n]) => { const s = document.querySelector(`[data-sm-aud="${k}"]`); if (s) s.textContent = `(${n})`; });
      Object.entries(p.by_role || {}).forEach(([k, n]) => { const s = document.querySelector(`[data-sm-role="${k}"]`); if (s) s.textContent = `(${n})`; });
      $('sm-aud-hint').textContent = p.configured
        ? `Membresía de ${p.month}: «pendiente» son quienes deben pagar este mes y aún no lo marcas como pagado en Administración del sistema (no incluye a quienes están en su mes de gracia ni a los exentos).`
        : 'Aún no configuras las tarifas en Administración del sistema: «pendiente» son las cuentas desactivadas y «al día», las activas. {monto} no está disponible.';
      if (p.error) { el.textContent = p.error; return; }
      const sk = p.skipped; const skipped = sk.invalid + sk.suppressed + sk.bounced + sk.optout + sk.duplicate;
      el.innerHTML = `Se enviará a <strong>${esc(p.recipients)}</strong> ${p.recipients === 1 ? 'persona' : 'personas'}${skipped ? ` <span class="muted">(se omiten ${skipped}: sin correo válido, repetidos, rebotados o dados de baja)</span>` : ''}.`;
    } catch (err) { el.textContent = 'No se pudo calcular los destinatarios.'; }
  }

  document.addEventListener('change', (e) => { if (e.target.name === 'sm-aud' || (e.target.classList && e.target.classList.contains('sm-role'))) refresh(); });
  document.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.id === 'sysmail-new') return open();
    if (t.dataset && t.dataset.smTpl) {
      const sub = $('sm-subject'); const bod = $('sm-body');
      if ((sub.value.trim() || bod.value.trim()) && !confirm('¿Reemplazar lo que escribiste con la plantilla?')) return;
      const configured = !!(state.preview && state.preview.configured);
      const tpl = template(t.dataset.smTpl, configured);
      sub.value = tpl.subject; bod.value = tpl.body;
      const want = t.dataset.smTpl === 'membership' ? 'pending' : 'all';
      const radio = document.querySelector(`input[name="sm-aud"][value="${want}"]`); if (radio && !radio.checked) { radio.checked = true; refresh(); }
      bod.focus(); return;
    }
    if (t.id === 'sm-test') {
      t.disabled = true; msg('');
      try { const r = await MX.api('/api/announcements/system/test', { method: 'POST', body: JSON.stringify(payload()) }); msg(`Te enviamos una prueba a ${r.to}.`, true); }
      catch (err) { msg(err.message); }
      t.disabled = false;
    }
  });
  document.addEventListener('submit', async (e) => {
    if (e.target.id !== 'sm-form') return;
    e.preventDefault(); msg('');
    const b = payload();
    if (!b.subject.trim() || !b.body.trim()) return msg('Escribe el asunto y el mensaje.');
    if (!b.roles.length) return msg('Elige al menos un rol.');
    const n = state.preview ? state.preview.recipients : 0;
    if (!n) return msg('No hay destinatarios con correo válido en ese grupo.');
    if (!confirm(`Se enviará a ${n} ${n === 1 ? 'persona' : 'personas'} de tu sistema y no se puede deshacer. ¿Enviar ahora?\n\nTip: usa «Enviarme una prueba» para ver cómo se ve.`)) return;
    const btn = $('sm-send'); btn.disabled = true;
    try { const r = await MX.api('/api/announcements/system', { method: 'POST', body: JSON.stringify(b) }); MX.closeModal(); alert(`Listo: se está enviando a ${r.total} ${r.total === 1 ? 'persona' : 'personas'}. Verás el avance en «Correos a tu sistema».`); load(); }
    catch (err) { msg(err.message); btn.disabled = false; }
  });

  window.MXSysmail = { load };
})();

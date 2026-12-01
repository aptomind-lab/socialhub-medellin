// Recorrido de bienvenida por las secciones nuevas (Distribución y Genealogía; y Seguimiento para líderes de módulo y de sistema).
// No se puede saltar: bloquea la pantalla hasta llegar al último paso. Solo cuando se completa queda guardado en el servidor
// (si la persona cierra o recarga a la mitad, vuelve a aparecer). Cada persona lo ve una sola vez completo. Termina en Genealogía.
// Usa el puente window.MX que expone app.js.
(function () {
  const MX = window.MX;
  if (!MX) return;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LEADERS = ['lider_supremo', 'system_leader', 'module_leader'];

  const STEPS = {
    welcome: (leader) => ({
      view: null, kicker: 'Novedades', title: 'Novedades en tu plataforma',
      lead: leader
        ? 'Estrenamos Distribución y Genealogía, y te recordamos para qué sirve Seguimiento. En 2 minutos ves qué puedes hacer con cada una.'
        : 'Estrenamos dos herramientas: Distribución y Genealogía. En 2 minutos ves qué puedes hacer con cada una.',
      points: [], note: 'Dura solo 2 minutos y lo ves una vez.',
    }),
    dist: () => ({
      view: 'distribucion', kicker: 'Distribución', title: 'Tus clientes y su seguimiento, en un solo lugar',
      lead: 'Cuidar a cada cliente es lo que construye relación y recompra.',
      points: [
        'Guarda a cada cliente y los productos que te compró.',
        'Cada día verás en <strong>Hoy</strong> a quién escribirle: el día 1, 3, 7, 14, 21 y 28 después de que le llega su pedido. Te sugerimos el mensaje de cada día, y lo envías por WhatsApp con un toque o por correo.',
        'Mira cuántos clientes y productos mueve tu equipo (solo de quienes comparten sus datos contigo).',
        'Pon tu meta del mes y mira una <strong>estimación de tu volumen (BV)</strong>. Es una estimación para planear, no una promesa de resultados.',
      ],
    }),
    seg: () => ({
      view: 'seguimiento', kicker: 'Seguimiento', title: 'Que ningún book se enfríe',
      lead: 'Correos programados que empujan a tus books por el embudo, sin que tengas que acordarte.',
      points: [
        'Recuerda el próximo evento a quienes ya van en camino.',
        'Recupera a quienes no llegaron: sin show, con boleto sin pagar o con saldo pendiente.',
        'Se envían solos, dentro de tu equipo y con límites para no saturar a nadie.',
      ],
    }),
    gen: () => ({
      view: 'genealogia', kicker: 'Genealogía', title: 'Tu árbol, tal cual lo ves en tu Backoffice',
      lead: 'Ver a tu equipo completo te muestra dónde enfocarte.',
      points: [
        'Ve los <strong>books, shows y boletos pagos</strong> de tu equipo y cuánto te falta para tu meta.',
        'Coloca a tus seguimientos debajo de quien los invitó.',
        '<strong>Tú decides quién ve tus datos:</strong> si agregas a alguien de la plataforma, le llega una solicitud y solo ves lo suyo cuando la acepta.',
        'Cuando tu gente arma su árbol, el tuyo se completa solo.',
      ],
    }),
    cta: () => ({
      view: 'genealogia', kicker: 'Tu primer paso', title: 'Empieza hoy: crea tu genealogía en 2 minutos',
      lead: 'Con estos pasos tu árbol ya queda armado:',
      steps: [
        'Toca un lugar libre (el recuadro con “+”) y escribe el <strong>ID BHIP</strong> de tu primera persona.',
        'Verifica que sea quien crees y dinos si es tu directo o spillover.',
        'Cuéntanos <strong>quién te firmó</strong>: con su ID o solo con su nombre.',
      ],
      final: true,
    }),
  };

  let el = null; let order = []; let idx = 0; let started = false; let lastHl = null; let lastFocus = null; let shade = null;

  function sequence(role) {
    const leader = LEADERS.includes(role);
    return { leader, keys: leader ? ['welcome', 'dist', 'seg', 'gen', 'cta'] : ['welcome', 'dist', 'gen', 'cta'] };
  }
  function highlight(view) {
    if (lastHl) lastHl.classList.remove('tour-hl');
    lastHl = view ? document.querySelector(`.nav-item[data-view="${view}"]`) : null;
    if (lastHl) lastHl.classList.add('tour-hl');
  }
  function markSeen() { MX.api('/api/tour/seen', { method: 'POST' }).catch(() => {}); }

  function close(goToTree) {
    markSeen();
    highlight(null);
    document.removeEventListener('keydown', onKey, true);
    if (shade) { shade.remove(); shade = null; }
    if (el) { el.remove(); el = null; }
    started = false;
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* nada */ } }
    if (goToTree) {
      MX.go('genealogia');
      setTimeout(() => { const st = document.getElementById('gn-stage'); if (st) st.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 350);
    }
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return; } // no se puede saltar
    if (e.key === 'Tab' && el) { // el foco se queda dentro del recorrido
      const f = [...el.querySelectorAll('button')]; if (!f.length) return;
      const first = f[0]; const lastB = f[f.length - 1];
      if (!el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastB.focus(); }
      else if (!e.shiftKey && document.activeElement === lastB) { e.preventDefault(); first.focus(); }
    }
  }
  // Si algo falla, el recorrido se quita SIN marcarlo como visto para no dejar la pantalla bloqueada.
  function abort() {
    highlight(null); document.removeEventListener('keydown', onKey, true);
    if (shade) { shade.remove(); shade = null; } if (el) { el.remove(); el = null; }
    started = false;
  }

  function show(i) {
    const { leader } = sequence((MX.me() || {}).role);
    idx = Math.max(0, Math.min(order.length - 1, i));
    const st = STEPS[order[idx]](leader);
    if (st.view) MX.go(st.view);
    highlight(st.view);
    const last = idx === order.length - 1;
    const dots = order.map((_, k) => `<span class="tour-dot${k === idx ? ' is-on' : (k < idx ? ' is-done' : '')}"></span>`).join('');
    const list = st.points && st.points.length ? `<ul class="tour-points">${st.points.map((p) => `<li>${p}</li>`).join('')}</ul>` : '';
    const steps = st.steps ? `<ol class="tour-steps">${st.steps.map((p) => `<li>${p}</li>`).join('')}</ol>` : '';
    el.innerHTML = `
      <div class="tour-head"><span class="tour-kicker">${esc(st.kicker)}</span><span class="tour-count" aria-hidden="true">${idx + 1} de ${order.length}</span></div>
      <h3 class="tour-title" id="tour-title">${esc(st.title)}</h3>
      <p class="tour-lead">${esc(st.lead)}</p>
      ${list}${steps}
      ${st.note ? `<p class="tour-note">${esc(st.note)}</p>` : ''}
      <div class="tour-dots" role="img" aria-label="Paso ${idx + 1} de ${order.length}">${dots}</div>
      <div class="tour-actions">
        ${st.final
    ? '<button type="button" class="primary" data-tour="create">Crear mi genealogía</button><button type="button" class="ghost-btn" data-tour="finish">Explorar por mi cuenta</button>'
    : `${idx > 0 ? '<button type="button" class="ghost-btn" data-tour="back">Atrás</button>' : ''}<button type="button" class="primary" data-tour="next">${idx === 0 ? 'Empezar' : 'Siguiente'}</button>`}
      </div>`;
    const primary = el.querySelector('.primary'); if (primary) primary.focus({ preventScroll: true });
  }

  function start() {
    if (started) return;
    started = true;
    const { keys } = sequence((MX.me() || {}).role);
    order = keys;
    lastFocus = document.activeElement;
    el = document.createElement('section');
    el.className = 'tour-card'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-labelledby', 'tour-title'); el.setAttribute('aria-live', 'polite');
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-tour]'); if (!b) return;
      const a = b.dataset.tour;
      try {
        if (a === 'next') show(idx + 1);
        else if (a === 'back') show(idx - 1);
      } catch (err) { abort(); return; }
      if (a === 'next' || a === 'back') return;
      else if (a === 'finish') close(false);
      else if (a === 'create') close(true);
    });
    shade = document.createElement('div'); shade.className = 'tour-shade'; shade.setAttribute('aria-hidden', 'true');
    el.setAttribute('aria-modal', 'true');
    document.body.appendChild(shade); document.body.appendChild(el);
    document.addEventListener('keydown', onKey, true);
    try { show(0); } catch (e) { abort(); }
  }

  // Se llama al entrar a la plataforma: solo se muestra si la persona aún no lo ha visto.
  async function maybeStart() {
    const uid = (MX.me() || {}).id;
    if (started || !uid || window._mxTourUser === uid) return;
    window._mxTourUser = uid;
    try {
      const r = await MX.api('/api/tour');
      if (!r.seen) setTimeout(start, 700);
    } catch (e) { /* si falla, no se muestra */ }
  }

  window.MXTour = { maybeStart };
})();

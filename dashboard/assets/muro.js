// Muro: la comunidad interna (muro de mi sistema + muro general de Latinoamérica).
// Publicar (texto, hasta 4 fotos comprimidas en el dispositivo, un enlace), 🔥 Me impulsa, comentarios,
// reportar, silenciar (de líder de módulo hacia arriba) y revisión del Líder Supremo.
// Cada persona se ve con su foto de perfil y la insignia de su rango BHIP; arriba, las «Destacadas de hoy».
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const API = () => window.SOCIALHUB_API || '';
  const abs = (u) => (/^https?:/.test(u) ? u : `${API()}${u}`);

  const state = {
    meta: null, wall: 'system', systemId: null,
    posts: [], featured: [], hasMore: false, loading: false, error: '',
    draft: { body: '', link: '', showLink: false, photos: [] }, // photos: { key, url (blob), id, status: 'up'|'ok'|'err', err }
    open: {}, // post_id → { comments, loading, text }
    menu: null, posting: false, observer: null,
  };

  // ─────── Utilidades ───────
  function ago(s) {
    const t = Date.parse(`${String(s).replace(' ', 'T')}Z`); if (!t) return '';
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 1) return 'ahora'; if (m < 60) return `hace ${m} min`; if (m < 1440) return `hace ${Math.round(m / 60)} h`;
    const d = Math.round(m / 1440); if (d < 7) return `hace ${d} d`;
    return new Date(t).toLocaleDateString('es', { day: 'numeric', month: 'short', year: d > 300 ? 'numeric' : undefined });
  }
  const fullDate = (s) => { const t = Date.parse(`${String(s).replace(' ', 'T')}Z`); return t ? new Date(t).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' }) : ''; };
  // Texto seguro con enlaces clicables y saltos de línea.
  function richText(s) {
    return esc(s).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u.length > 60 ? `${u.slice(0, 57)}…` : u}</a>`);
  }
  function linkInfo(url) {
    let u; try { u = new URL(url); } catch (e) { return { host: url, video: false }; }
    const host = u.hostname.replace(/^www\.|^m\./, '');
    const video = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|vimeo\.com|instagram\.com|facebook\.com|fb\.watch|loom\.com)$/.test(host) || (host === 'drive.google.com');
    return { host, video };
  }
  // Foto de perfil con la insignia del rango (las iniciales quedan debajo por si la foto no carga).
  const GEM = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12l4 5.5l-10 11.5l-10 -11.5z"/><path d="M2 9.5h20M9 4l3 5.5l3 -5.5M12 9.5v11.5" class="mu-gem-cut"/></svg>';
  function avatar(who, opts = {}) {
    const cls = ['mu-av', opts.sm ? 'mu-av--sm' : '', opts.lg ? 'mu-av--lg' : '', opts.cls || ''].filter(Boolean).join(' ');
    if (!who) return `<span class="${cls}" aria-hidden="true">M</span>`;
    const tag = opts.button ? 'button type="button" data-mu="avatar" aria-label="Cambiar mi foto de perfil"' : 'span aria-hidden="true"';
    return `<${tag} class="${cls}" data-rank="${who.rank_idx || 0}"><span class="mu-av-i">${esc(who.initials)}</span>${who.avatar_url ? `<img src="${esc(abs(who.avatar_url))}" alt="" loading="lazy" decoding="async" />` : ''}<span class="mu-gem" title="Rango ${esc(who.rank)}">${GEM}</span></${opts.button ? 'button' : 'span'}>`;
  }
  const rankChip = (who) => (who && who.rank ? `<span class="mu-rank" data-rank="${who.rank_idx || 0}">${esc(who.rank)}</span>` : '');
  const roleCan = () => state.meta && state.meta.me;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  // ─────── Carga ───────
  async function load() {
    const root = $('mu-root'); if (!root) return;
    try {
      state.meta = await MX.api('/api/wall/meta');
    } catch (err) { root.innerHTML = `<div class="error">${esc(err.message)}</div>`; return; }
    const m = state.meta;
    if (m.me.is_supreme) { if (!state.systemId && m.systems.length) state.systemId = m.systems[0].id; }
    if (!m.own_system && !m.me.is_supreme) state.wall = 'latam';
    renderShell();
    await reload();
    refreshBadge();
    openFromHash();
  }
  async function reload() {
    state.posts = []; state.featured = []; state.hasMore = false; state.error = '';
    await more(true);
  }
  async function more(first) {
    if (state.loading) return;
    state.loading = true; if (!first) renderFeedFooter();
    try {
      const q = new URLSearchParams({ wall: state.wall, limit: '12' });
      if (state.wall === 'system' && state.meta.me.is_supreme && state.systemId) q.set('system_id', state.systemId);
      if (!first && state.posts.length) q.set('before', state.posts[state.posts.length - 1].id);
      const r = await MX.api(`/api/wall?${q}`);
      state.error = r.error || '';
      state.posts = first ? r.posts : state.posts.concat(r.posts);
      if (first) state.featured = r.featured || [];
      state.hasMore = r.has_more;
    } catch (err) { state.error = err.message; }
    state.loading = false;
    renderFeed();
  }

  // ─────── Estructura ───────
  function wallLabel() {
    const m = state.meta;
    if (state.wall === 'latam') return 'Latinoamérica';
    if (m.me.is_supreme) { const s = m.systems.find((x) => x.id === state.systemId); return s ? s.name : 'sistema'; }
    return m.own_system ? m.own_system.name : 'tu sistema';
  }
  function renderShell() {
    const m = state.meta;
    const sysTab = m.own_system || m.me.is_supreme;
    $('mu-root').innerHTML = `
      <div class="mu-layout">
        <div class="mu-main">
          <div class="mu-top">
            <div class="tab-bar mu-tabs" role="tablist" aria-label="Muro">
              ${sysTab ? `<button type="button" class="tab-btn${state.wall === 'system' ? ' active' : ''}" role="tab" aria-selected="${state.wall === 'system'}" data-mu-wall="system">${m.me.is_supreme ? 'Sistemas' : esc(m.own_system.name)}</button>` : ''}
              <button type="button" class="tab-btn${state.wall === 'latam' ? ' active' : ''}" role="tab" aria-selected="${state.wall === 'latam'}" data-mu-wall="latam">Latinoamérica</button>
            </div>
            ${m.me.is_supreme && m.systems.length ? `<select class="tw-select mu-sys${state.wall === 'system' ? ' on' : ''}" id="mu-sys" aria-label="Sistema" ${state.wall === 'system' ? '' : 'hidden'}>${m.systems.map((s) => `<option value="${s.id}"${s.id === state.systemId ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}
            ${m.me.is_supreme ? `<button type="button" class="ghost-btn mu-review-btn" data-mu="review">Revisión <span class="mu-count" id="mu-review-count">${m.pending_review || 0}</span></button>` : ''}
          </div>
          <div id="mu-composer"></div>
          <div id="mu-feed" class="mu-feed" aria-live="polite"></div>
          <div id="mu-foot"></div>
        </div>
        <aside class="mu-side">
          <div class="panel mu-me" id="mu-me"></div>
          <div class="panel mu-guide">
            <p class="overline">Qué publicar</p>
            <ul>
              <li><strong>Ventas del día</strong>: una foto tuya con la orden</li>
              <li><strong>Nuevos profesionales</strong>: una foto con quien firmó</li>
              <li><strong>Avances de rango</strong>, metas y logros</li>
              <li><strong>Aprendizajes</strong>, novedades y promociones</li>
            </ul>
            <p class="mu-guide-hot"><strong>🔥 Destacadas de hoy:</strong> las publicaciones con más «Me impulsa» del día suben al inicio del muro.</p>
            <p class="mu-guide-no">No se permite política, temas fuera del negocio ni publicidad de otras empresas. Los líderes pueden silenciar lo que no cumpla.</p>
          </div>
        </aside>
      </div>`;
    renderComposer();
    renderMe();
  }
  // Mi tarjeta: foto, rango y botón para cambiar la foto.
  function renderMe() {
    const el = $('mu-me'); if (!el) return;
    const me = state.meta.me;
    el.innerHTML = `
      <div class="mu-me-row">
        ${avatar(me, { lg: true, button: true })}
        <div class="mu-me-who"><strong>${esc(me.name)}</strong>${rankChip(me)}</div>
      </div>
      <button type="button" class="ghost-btn mu-me-btn" data-mu="avatar">${me.avatar_url ? 'Cambiar foto de perfil' : 'Agregar foto de perfil'}</button>
      ${me.avatar_url ? '' : '<p class="mu-me-hint">Con tu foto, el equipo te reconoce en cada publicación.</p>'}`;
  }

  // ─────── Publicar ───────
  function renderComposer() {
    const el = $('mu-composer'); if (!el) return;
    const m = state.meta; const d = state.draft;
    const where = state.wall === 'latam' ? 'Latinoamérica' : wallLabel();
    const busy = d.photos.some((p) => p.status === 'up');
    el.innerHTML = `
      <div class="panel mu-composer">
        <div class="mu-comp-row">
          ${avatar(m.me, { button: true })}
          <div class="mu-comp-main">
            <label class="sr-only" for="mu-body">Escribe tu publicación</label>
            <textarea id="mu-body" class="mu-textarea" rows="3" maxlength="${m.limits.body}" placeholder="Comparte tus ventas del día, un nuevo profesional, un aprendizaje o una novedad con ${esc(where)}…">${esc(d.body)}</textarea>
            ${d.photos.length ? `<div class="mu-thumbs">${d.photos.map((p) => `
              <div class="mu-thumb${p.status === 'err' ? ' is-err' : ''}">
                <img src="${p.url}" alt="" />
                ${p.status === 'up' ? '<span class="mu-thumb-state">Subiendo…</span>' : ''}
                ${p.status === 'err' ? `<span class="mu-thumb-state">${esc(p.err || 'Error')}</span>` : ''}
                <button type="button" class="mu-thumb-x" data-mu="photo-x" data-key="${p.key}" aria-label="Quitar foto">×</button>
              </div>`).join('')}</div>` : ''}
            ${d.showLink ? `<div class="mu-link-row"><label class="sr-only" for="mu-link">Enlace</label><input type="url" id="mu-link" maxlength="${m.limits.link}" placeholder="https://… (video de YouTube, TikTok, Drive…)" value="${esc(d.link)}" /></div>` : ''}
            <div class="mu-comp-bar">
              <div class="mu-comp-tools">
                <label class="mu-tool${d.photos.length >= m.limits.images ? ' is-off' : ''}" title="Agregar fotos (máx. ${m.limits.images})">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 8h.01"/><path d="M3 6a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v12a3 3 0 0 1 -3 3h-12a3 3 0 0 1 -3 -3v-12z"/><path d="M3 16l5 -5c.928 -.893 2.072 -.893 3 0l5 5"/><path d="M14 14l1 -1c.928 -.893 2.072 -.893 3 0l3 3"/></svg>
                  <span>Fotos</span>
                  <input type="file" id="mu-files" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" multiple ${d.photos.length >= m.limits.images ? 'disabled' : ''} />
                </label>
                <button type="button" class="mu-tool${d.showLink ? ' is-on' : ''}" data-mu="toggle-link" aria-pressed="${d.showLink}">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 15l6 -6"/><path d="M11 6l.463 -.536a5 5 0 0 1 7.071 7.072l-.534 .464"/><path d="M13 18l-.397 .534a5.068 5.068 0 0 1 -7.127 0a4.972 4.972 0 0 1 0 -7.071l.524 -.463"/></svg>
                  <span>Enlace o video</span>
                </button>
              </div>
              <span class="mu-left" id="mu-left"></span>
              <button type="button" class="primary sm" data-mu="publish" ${state.posting || busy ? 'disabled' : ''}>${state.posting ? 'Publicando…' : busy ? 'Subiendo fotos…' : 'Publicar'}</button>
            </div>
            <div class="error" id="mu-comp-err" hidden></div>
          </div>
        </div>
      </div>`;
    updateLeft();
  }
  function updateLeft() {
    const t = $('mu-body'); const l = $('mu-left'); if (!t || !l) return;
    const left = state.meta.limits.body - t.value.length;
    l.textContent = left < 200 ? `${left}` : '';
    l.classList.toggle('is-low', left < 50);
  }
  function compErr(msg) { const e = $('mu-comp-err'); if (!e) return; e.textContent = msg || ''; e.hidden = !msg; }

  // Comprime en el dispositivo: máx. 1600 px por lado, JPEG ~82 %. Así cada foto pesa ~150–400 KB.
  async function compress(file) {
    let src; let w; let h;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
    catch (e) {
      src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Formato no compatible')); i.src = URL.createObjectURL(file); });
      w = src.naturalWidth; h = src.naturalHeight;
    }
    const k = Math.min(1, 1600 / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * k)); const ch = Math.max(1, Math.round(h * k));
    const c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch); ctx.drawImage(src, 0, 0, cw, ch);
    if (src.close) src.close();
    const toBlob = (q) => new Promise((res) => c.toBlob(res, 'image/jpeg', q));
    let blob = await toBlob(0.82);
    if (blob && blob.size > 2.3 * 1024 * 1024) blob = await toBlob(0.68);
    if (!blob) throw new Error('No se pudo procesar la foto');
    return { blob, w: cw, h: ch };
  }
  async function addFiles(files) {
    const room = state.meta.limits.images - state.draft.photos.length;
    const list = [...files].slice(0, Math.max(0, room));
    if (files.length > list.length) compErr(`Máximo ${state.meta.limits.images} fotos por publicación.`); else compErr('');
    const jobs = list.map((f) => {
      const p = { key: Math.random().toString(36).slice(2), url: URL.createObjectURL(f), id: null, status: 'up' };
      state.draft.photos.push(p);
      return { f, p };
    });
    keepDraft(); renderComposer();
    await Promise.all(jobs.map(async ({ f, p }) => {
      try {
        const { blob, w, h } = await compress(f);
        URL.revokeObjectURL(p.url); p.url = URL.createObjectURL(blob);
        const token = localStorage.getItem('sh_dashboard_token');
        const res = await fetch(`${API()}/api/wall/media?w=${w}&h=${h}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/jpeg' }, body: blob });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'No se pudo subir');
        p.id = j.id; p.status = 'ok';
      } catch (err) { p.status = 'err'; p.err = /compatible|decode|source/i.test(err.message) ? 'Formato no compatible' : err.message; }
      if (state.draft.photos.includes(p)) { keepDraft(); renderComposer(); }
    }));
  }
  function keepDraft() {
    const b = $('mu-body'); if (b) state.draft.body = b.value;
    const l = $('mu-link'); if (l) state.draft.link = l.value;
  }
  async function publish() {
    keepDraft(); compErr('');
    const d = state.draft;
    if (d.photos.some((p) => p.status === 'err')) return compErr('Quita las fotos que no se pudieron subir.');
    const body = d.body.trim(); const link = d.showLink ? d.link.trim() : '';
    if (!body && !d.photos.length && !link) return compErr('Escribe algo, agrega una foto o un enlace.');
    state.posting = true; renderComposer();
    try {
      const payload = { wall: state.wall, body, link_url: link, media_ids: d.photos.map((p) => p.id) };
      if (state.wall === 'system' && state.meta.me.is_supreme) payload.system_id = state.systemId;
      const r = await MX.api('/api/wall/posts', { method: 'POST', body: JSON.stringify(payload) });
      d.photos.forEach((p) => URL.revokeObjectURL(p.url));
      state.draft = { body: '', link: '', showLink: false, photos: [] };
      state.posts.unshift(r.post);
      state.posting = false; renderComposer(); renderFeed();
    } catch (err) {
      state.posting = false; renderComposer(); compErr(err.message);
    }
  }

  // ─────── Publicaciones ───────
  const AUTO = {
    new_pro: { label: 'Nuevo profesional', icon: '<path d="M8 7a4 4 0 1 0 8 0a4 4 0 0 0 -8 0"/><path d="M16 19h6"/><path d="M19 16v6"/><path d="M6 21v-2a4 4 0 0 1 4 -4h4"/>' },
    achievement: { label: 'Logro', icon: '<path d="M12 9m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0"/><path d="M12 15l3.4 5.89l1.598 -3.233l3.598 .232l-3.4 -5.889"/><path d="M6.802 12l-3.4 5.89l3.598 -.233l1.598 3.232l3.4 -5.889"/>' },
    rank: { label: 'Nuevo rango', icon: '<path d="M6 5h12l3 5l-8.5 9.5a.7 .7 0 0 1 -1 0l-8.5 -9.5l3 -5"/><path d="M10 12l-2 -2.2l.6 -1"/>' },
    role: { label: 'Nuevo liderazgo', icon: '<path d="M12 6l4 6l5 -4l-2 10h-14l-2 -10l5 4z"/>' },
  };
  function mediaGrid(p) {
    if (!p.media.length) return '';
    const n = p.media.length;
    const one = n === 1 ? p.media[0] : null;
    const ratio = one && one.w && one.h ? Math.min(Math.max(one.w / one.h, 0.8), 1.9) : null;
    return `<div class="mu-media mu-media--${n}"${ratio ? ` style="aspect-ratio:${ratio.toFixed(3)}"` : ''}>${p.media.map((m, i) => `
      <button type="button" class="mu-media-i" data-mu="photo" data-post="${p.id}" data-i="${i}" aria-label="Ver foto ${i + 1} de ${n}">
        <img src="${esc(abs(m.url))}" alt="" loading="lazy" decoding="async" />
      </button>`).join('')}</div>`;
  }
  function statusBanner(p) {
    if (!p.hidden) return '';
    const h = p.hidden;
    if (state.meta.me.is_supreme) {
      return `<div class="mu-banner${h.final ? ' is-final' : ''}">
        <div><strong>${h.final ? 'Retirada' : 'Silenciada · pendiente de tu decisión'}</strong>
        <span>${h.by_name ? `${esc(h.by_name)} · ` : ''}${esc(h.reason)}${h.note ? ` — ${esc(h.note)}` : ''}</span></div>
        <div class="mu-banner-actions">
          <button type="button" class="ghost-btn" data-mu="review-do" data-type="post" data-id="${p.id}" data-decision="allow">Permitir</button>
          ${h.final ? '' : `<button type="button" class="ghost-btn mu-danger" data-mu="review-do" data-type="post" data-id="${p.id}" data-decision="ban">Banear</button>`}
        </div></div>`;
    }
    return `<div class="mu-banner${h.final ? ' is-final' : ''}"><div><strong>${h.final ? 'Retirada' : 'En revisión'}</strong>
      <span>${h.final ? `El Líder Supremo la retiró del muro (${esc(h.reason)}). Solo tú la ves.` : `Un líder la silenció (${esc(h.reason)}). Solo tú la ves hasta que el Líder Supremo decida.`}</span></div></div>`;
  }
  function postCard(p, opts = {}) {
    const m = state.meta;
    const auto = p.kind === 'auto' ? (AUTO[p.auto_type] || { label: 'Novedad', icon: '' }) : null;
    const who = auto ? p.subject : p.author;
    const showSystem = state.wall === 'latam' || opts.modal;
    const fe = opts.featured ? state.featured.find((x) => x.id === p.id) : null;
    const metaBits = [
      !auto && who && who.role_label ? esc(who.role_label) : null,
      showSystem && p.system_name ? esc(p.system_name) : null,
      `<time datetime="${esc(p.created_at)}Z" title="${esc(fullDate(p.created_at))}">${esc(ago(p.created_at))}</time>`,
    ].filter(Boolean).join(' · ');
    const hasMenu = p.can.delete || p.can.hide || p.can.report;
    const o = state.open[p.id];
    const link = p.link_url ? linkInfo(p.link_url) : null;
    return `<article class="panel mu-post${auto ? ` mu-post--auto mu-post--${esc(p.auto_type)}` : ''}${fe ? ' mu-post--featured' : ''}${p.hidden ? ' is-hidden' : ''}" data-post-id="${p.id}">
      ${fe ? `<div class="mu-hot"><span>🔥 ${plural(fe.today_reactions, 'impulso', 'impulsos')} hoy</span></div>` : ''}
      ${statusBanner(p)}
      ${auto ? `<div class="mu-auto-head"><svg viewBox="0 0 24 24" aria-hidden="true">${auto.icon}</svg><span>${esc(auto.label)}</span></div>` : ''}
      <header class="mu-post-head">
        ${avatar(who, { cls: auto ? 'mu-av--auto' : '' })}
        <div class="mu-who">
          <span class="mu-name"><strong>${esc(who ? who.name : 'Metanoia')}</strong>${rankChip(who)}</span>
          <span class="mu-meta">${metaBits}</span>
        </div>
        ${hasMenu ? `<div class="mu-menu-wrap"><button type="button" class="mu-more" data-mu="menu" data-type="post" data-id="${p.id}" aria-haspopup="true" aria-expanded="false" aria-label="Más opciones"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/></svg></button></div>` : ''}
      </header>
      ${p.body ? `<div class="mu-body${auto ? ' mu-body--auto' : ''}" data-mu-body>${richText(p.body)}</div><button type="button" class="mu-readmore" data-mu="readmore" hidden>Ver más</button>` : ''}
      ${mediaGrid(p)}
      ${link ? `<a class="mu-link" href="${esc(p.link_url)}" target="_blank" rel="noopener noreferrer nofollow">
        <svg viewBox="0 0 24 24" aria-hidden="true">${link.video ? '<path d="M15 10l4.553 -2.276a1 1 0 0 1 1.447 .894v6.764a1 1 0 0 1 -1.447 .894l-4.553 -2.276v-4z"/><path d="M3 6m0 2a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/>' : '<path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6"/><path d="M11 13l9 -9"/><path d="M15 4h5v5"/>'}</svg>
        <span><strong>${link.video ? 'Ver video' : 'Abrir enlace'}</strong><em>${esc(link.host)}</em></span></a>` : ''}
      <footer class="mu-actions">
        <button type="button" class="mu-act mu-fire${p.reacted ? ' is-on' : ''}" data-mu="react" data-id="${p.id}" aria-pressed="${p.reacted}" ${p.can.react ? '' : 'disabled'}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c2 -2.96 0 -7 -1 -8c0 3.038 -1.773 4.741 -3 6c-1.226 1.26 -2 3.24 -2 5a6 6 0 1 0 12 0c0 -1.532 -1.056 -3.94 -2 -5c-1.786 3 -2.791 3 -4 2z"/></svg>
          <span>Me impulsa</span>${p.reaction_count ? `<b>${p.reaction_count}</b>` : ''}
        </button>
        <button type="button" class="mu-act" data-mu="comments" data-id="${p.id}" aria-expanded="${!!o}">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20l1.3 -3.9c-2.324 -3.437 -1.426 -7.872 2.1 -10.374c3.526 -2.501 8.59 -2.296 11.845 .48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235 -7.615 4.215 -11.574 2.293l-4.7 1"/></svg>
          <span>Comentar</span>${p.comment_count ? `<b>${p.comment_count}</b>` : ''}
        </button>
      </footer>
      ${o ? commentsBox(p, o) : ''}
    </article>`;
  }
  function commentsBox(p, o) {
    const m = state.meta;
    const list = o.loading ? '<p class="mu-c-empty">Cargando…</p>' : (o.comments || []).map((c) => `
      <div class="mu-c${c.hidden ? ' is-hidden' : ''}" data-comment-id="${c.id}">
        ${avatar(c.author, { sm: true })}
        <div class="mu-c-main">
          <div class="mu-c-bubble">
            <div class="mu-c-head"><strong>${esc(c.author.name)}</strong>${rankChip(c.author)}<span class="mu-meta">${c.author.role_label ? `${esc(c.author.role_label)} · ` : ''}<time title="${esc(fullDate(c.created_at))}">${esc(ago(c.created_at))}</time></span></div>
            <div class="mu-c-text">${richText(c.body)}</div>
          </div>
          ${c.hidden ? `<p class="mu-c-note">${c.hidden.final ? 'Retirado' : 'En revisión'} · ${esc(c.hidden.reason)}${c.hidden.note ? ` — ${esc(c.hidden.note)}` : ''}${c.can.review ? ` <button type="button" class="mu-link-btn" data-mu="review-do" data-type="comment" data-id="${c.id}" data-decision="allow">Permitir</button>${c.hidden.final ? '' : ` <button type="button" class="mu-link-btn mu-danger" data-mu="review-do" data-type="comment" data-id="${c.id}" data-decision="ban">Banear</button>`}` : ''}</p>` : ''}
        </div>
        ${(c.can.delete || c.can.hide || c.can.report) ? `<div class="mu-menu-wrap"><button type="button" class="mu-more mu-more--sm" data-mu="menu" data-type="comment" data-id="${c.id}" data-post="${p.id}" aria-haspopup="true" aria-expanded="false" aria-label="Opciones del comentario"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M19 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/></svg></button></div>` : ''}
      </div>`).join('');
    return `<div class="mu-comments">
      ${!o.loading && !(o.comments || []).length ? `<p class="mu-c-empty">${p.can.comment ? 'Sé la primera persona en comentar.' : 'Sin comentarios.'}</p>` : list}
      ${p.can.comment ? `<form class="mu-c-form" data-mu-cform="${p.id}">
        ${avatar(m.me, { sm: true })}
        <label class="sr-only" for="mu-c-${p.id}">Escribe un comentario</label>
        <textarea id="mu-c-${p.id}" rows="1" maxlength="${m.limits.comment}" placeholder="Escribe un comentario…">${esc(o.text || '')}</textarea>
        <button type="submit" class="primary sm">Enviar</button>
      </form>` : ''}
    </div>`;
  }
  function renderFeed() {
    const el = $('mu-feed'); if (!el) return;
    if (state.error && !state.posts.length) { el.innerHTML = `<div class="panel mu-empty"><p>${esc(state.error)}</p></div>`; renderFeedFooter(); return; }
    if (!state.posts.length && !state.featured.length && !state.loading) {
      el.innerHTML = `<div class="panel mu-empty"><p class="overline">Muro de ${esc(wallLabel())}</p><h3>Aún no hay publicaciones</h3><p>Comparte el primer aprendizaje, resultado o novedad. Lo que publiques aquí lo ve ${state.wall === 'latam' ? 'toda Latinoamérica' : `todo ${esc(wallLabel())}`}.</p></div>`;
      renderFeedFooter(); return;
    }
    const fIds = new Set(state.featured.map((f) => f.id));
    const featured = state.featured.length ? `<section class="mu-featured" aria-label="Destacadas de hoy">
        <div class="mu-featured-head"><span class="overline">🔥 Destacadas de hoy</span><span class="mu-meta">Las de más «Me impulsa» del día</span></div>
        ${state.featured.map((p) => postCard(state.posts.find((x) => x.id === p.id) || p, { featured: true })).join('')}
      </section>` : '';
    const rest = state.posts.filter((p) => !fIds.has(p.id)).map((p) => postCard(p)).join('');
    el.innerHTML = featured + (featured && rest ? '<div class="mu-feed-sep"><span>Lo más reciente</span></div>' : '') + rest;
    clampBodies(el);
    renderFeedFooter();
  }
  function renderFeedFooter() {
    const f = $('mu-foot'); if (!f) return;
    if (state.loading) { f.innerHTML = '<p class="mu-loading">Cargando…</p>'; return; }
    f.innerHTML = state.hasMore ? '<button type="button" class="ghost-btn mu-more-btn" data-mu="more">Ver más publicaciones</button>' : (state.posts.length > 4 ? '<p class="mu-end">Llegaste al inicio del muro.</p>' : '');
    const btn = f.querySelector('[data-mu="more"]');
    if (state.observer) state.observer.disconnect();
    if (btn && 'IntersectionObserver' in window) {
      state.observer = new IntersectionObserver((en) => { if (en.some((e) => e.isIntersecting)) more(false); }, { rootMargin: '400px' });
      state.observer.observe(btn);
    }
  }
  function clampBodies(scope) {
    scope.querySelectorAll('[data-mu-body]').forEach((b) => {
      if (b.dataset.clamped) return; b.dataset.clamped = '1';
      if (b.scrollHeight > b.clientHeight + 4) { b.classList.add('is-clamped'); const btn = b.nextElementSibling; if (btn) btn.hidden = false; }
    });
  }
  function replacePost(post) {
    const i = state.posts.findIndex((x) => x.id === post.id);
    if (i >= 0) state.posts[i] = post;
    const f = state.featured.findIndex((x) => x.id === post.id);
    if (f >= 0 && state.featured[f] !== post) state.featured[f] = { ...post, today_reactions: state.featured[f].today_reactions };
    document.querySelectorAll(`[data-post-id="${post.id}"]`).forEach((node) => {
      const inModal = !!node.closest('#modal');
      node.outerHTML = postCard(post, { modal: inModal, featured: !inModal && !!node.closest('.mu-featured') });
    });
    document.querySelectorAll(`[data-post-id="${post.id}"]`).forEach((n) => clampBodies(n));
  }
  const findPost = (id) => state.posts.find((x) => x.id === id) || state.featured.find((x) => x.id === id) || (state.modalPost && state.modalPost.id === id ? state.modalPost : null);
  async function refreshPost(id) {
    try { const r = await MX.api(`/api/wall/posts/${id}`); if (state.modalPost && state.modalPost.id === id) state.modalPost = r.post; replacePost(r.post); }
    catch (e) { // ya no se puede ver (retirada/eliminada): se quita de la lista
      state.posts = state.posts.filter((x) => x.id !== id);
      state.featured = state.featured.filter((x) => x.id !== id);
      document.querySelectorAll(`[data-post-id="${id}"]`).forEach((n) => n.remove());
    }
  }

  // ─────── Comentarios ───────
  async function toggleComments(id) {
    if (state.open[id]) { delete state.open[id]; const p = findPost(id); if (p) replacePost(p); return; }
    state.open[id] = { loading: true, comments: [] };
    const p = findPost(id); if (p) replacePost(p);
    await loadComments(id, true);
  }
  async function loadComments(id, focus) {
    try { const r = await MX.api(`/api/wall/posts/${id}/comments`); state.open[id] = { ...(state.open[id] || {}), loading: false, comments: r.comments }; }
    catch (err) { state.open[id] = { loading: false, comments: [] }; alert(err.message); }
    const p = findPost(id); if (p) replacePost(p);
    if (focus) { const t = document.getElementById(`mu-c-${id}`); if (t) t.focus({ preventScroll: true }); }
  }
  async function sendComment(form) {
    const id = parseInt(form.dataset.muCform, 10);
    const t = form.querySelector('textarea'); const body = t.value.trim(); if (!body) return;
    const btn = form.querySelector('button'); btn.disabled = true;
    try {
      const r = await MX.api(`/api/wall/posts/${id}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
      const o = state.open[id] || { comments: [] };
      o.comments = (o.comments || []).concat(r.comment); o.text = ''; o.loading = false; state.open[id] = o;
      const p = findPost(id); if (p) { p.comment_count = r.comment_count; replacePost(p); }
      const nt = document.getElementById(`mu-c-${id}`); if (nt) nt.focus({ preventScroll: true });
    } catch (err) { btn.disabled = false; alert(err.message); }
  }

  // ─────── Menú ⋯ ───────
  function closeMenu() {
    if (!state.menu) return;
    state.menu.el.remove();
    if (state.menu.btn) state.menu.btn.setAttribute('aria-expanded', 'false');
    state.menu = null;
  }
  function openMenu(btn) {
    const same = state.menu && state.menu.btn === btn; closeMenu(); if (same) return;
    const type = btn.dataset.type; const id = parseInt(btn.dataset.id, 10);
    let can; let mine;
    if (type === 'post') { const p = findPost(id); if (!p) return; can = p.can; mine = p.mine; }
    else { const o = state.open[parseInt(btn.dataset.post, 10)]; const c = o && (o.comments || []).find((x) => x.id === id); if (!c) return; can = c.can; mine = c.mine; }
    const what = type === 'post' ? 'publicación' : 'comentario';
    const items = [];
    if (can.report) items.push(['report', `Reportar ${what}`]);
    if (can.hide) items.push(['hide', state.meta.me.is_supreme ? `Retirar ${what}` : `Silenciar ${what}`]);
    if (can.delete) items.push(['delete', mine ? `Eliminar mi ${what}` : `Eliminar ${what}`]);
    const el = document.createElement('div');
    el.className = 'mu-menu'; el.setAttribute('role', 'menu');
    el.innerHTML = items.map(([a, l]) => `<button type="button" role="menuitem" class="${a === 'delete' || a === 'hide' ? 'mu-danger' : ''}" data-mu="menu-do" data-action="${a}" data-type="${type}" data-id="${id}"${btn.dataset.post ? ` data-post="${btn.dataset.post}"` : ''}>${l}</button>`).join('');
    btn.parentElement.appendChild(el);
    btn.setAttribute('aria-expanded', 'true');
    state.menu = { el, btn };
    const first = el.querySelector('button'); if (first) first.focus();
  }
  function reasonsHtml(name) {
    return `<div class="mu-reasons" role="radiogroup">${state.meta.reasons.map((r, i) => `<label class="mu-reason"><input type="radio" name="${name}" value="${r.key}"${i === 0 ? ' checked' : ''} /> <span>${esc(r.label)}</span></label>`).join('')}</div>`;
  }
  function askReport(type, id, postId) {
    const what = type === 'post' ? 'esta publicación' : 'este comentario';
    MX.openModal(`Reportar ${type === 'post' ? 'publicación' : 'comentario'}`, `
      <p class="r-hint mu-dlg-hint">Avisaremos a los líderes de quien ${type === 'post' ? 'la publicó para que la revisen' : 'lo escribió para que lo revisen'}. Tu nombre no se le muestra a esa persona.</p>
      <div class="field"><label>¿Por qué reportas ${what}?</label>${reasonsHtml('mu-rep')}</div>
      <div class="error" id="mu-dlg-err" hidden></div>
      <button type="button" class="primary" id="mu-dlg-ok" style="width:100%">Enviar reporte</button>`);
    $('mu-dlg-ok').onclick = async () => {
      const reason = (document.querySelector('input[name="mu-rep"]:checked') || {}).value;
      try {
        const r = await MX.api(`/api/wall/${type === 'post' ? 'posts' : 'comments'}/${id}/report`, { method: 'POST', body: JSON.stringify({ reason }) });
        MX.openModal('Gracias por avisar', `<p>${r.already ? 'Ya habías reportado esto; los líderes ya fueron avisados.' : 'Los líderes revisarán el reporte. Gracias por cuidar el muro.'}</p>`);
      } catch (err) { const e = $('mu-dlg-err'); e.textContent = err.message; e.hidden = false; }
    };
  }
  function askHide(type, id, postId) {
    const supreme = state.meta.me.is_supreme;
    const what = type === 'post' ? 'publicación' : 'comentario';
    MX.openModal(supreme ? `Retirar ${what}` : `Silenciar ${what}`, `
      <p class="r-hint mu-dlg-hint">${supreme ? `Se retira del muro para todos. Quien ${type === 'post' ? 'la publicó' : 'lo escribió'} recibe un aviso con el motivo.` : `Se oculta para todos de inmediato y pasa a revisión del Líder Supremo, que decide si se retira o vuelve a verse.`}</p>
      <div class="field"><label>Motivo</label>${reasonsHtml('mu-hide')}</div>
      <div class="field"><label for="mu-hide-note">Nota para el Líder Supremo (opcional)</label><textarea id="mu-hide-note" rows="2" maxlength="${state.meta.limits.note}" placeholder="Ej. publicidad de otra empresa"></textarea></div>
      <div class="error" id="mu-dlg-err" hidden></div>
      <button type="button" class="primary" id="mu-dlg-ok" style="width:100%">${supreme ? 'Retirar' : 'Silenciar y enviar a revisión'}</button>`);
    $('mu-dlg-ok').onclick = async () => {
      const reason = (document.querySelector('input[name="mu-hide"]:checked') || {}).value;
      const note = $('mu-hide-note').value;
      try {
        await MX.api(`/api/wall/${type === 'post' ? 'posts' : 'comments'}/${id}/hide`, { method: 'POST', body: JSON.stringify({ reason, note }) });
        MX.closeModal();
        if (type === 'post') await refreshPost(id); else { await loadComments(postId); await refreshPost(postId); }
        refreshBadge();
      } catch (err) { const e = $('mu-dlg-err'); e.textContent = err.message; e.hidden = false; }
    };
  }
  async function doDelete(type, id, postId) {
    const what = type === 'post' ? 'esta publicación' : 'este comentario';
    if (!confirm(`¿Eliminar ${what}? No se puede deshacer.`)) return;
    try {
      await MX.api(`/api/wall/${type === 'post' ? 'posts' : 'comments'}/${id}`, { method: 'DELETE' });
      if (type === 'post') {
        state.posts = state.posts.filter((x) => x.id !== id);
        state.featured = state.featured.filter((x) => x.id !== id);
        document.querySelectorAll(`[data-post-id="${id}"]`).forEach((n) => n.remove());
        if (state.modalPost && state.modalPost.id === id) MX.closeModal();
        if (!state.posts.length || !document.querySelector('.mu-featured .mu-post')) renderFeed();
      } else { await loadComments(postId); await refreshPost(postId); }
    } catch (err) { alert(err.message); }
  }
  async function doReview(type, id, decision) {
    if (decision === 'ban' && !confirm(`¿Banear ${type === 'post' ? 'esta publicación' : 'este comentario'}? Queda retirad${type === 'post' ? 'a' : 'o'} del muro.`)) return;
    try {
      await MX.api(`/api/wall/${type === 'post' ? 'posts' : 'comments'}/${id}/review`, { method: 'POST', body: JSON.stringify({ decision }) });
      if (state.reviewOpen) await openReview();
      if (type === 'post') { if (findPost(id)) await refreshPost(id); }
      else {
        const postId = Object.keys(state.open).map(Number).find((pid) => (state.open[pid].comments || []).some((c) => c.id === id));
        if (postId) { await loadComments(postId); await refreshPost(postId); }
      }
      refreshBadge();
    } catch (err) { alert(err.message); }
  }

  // ─────── Revisión (Líder Supremo) ───────
  async function openReview() {
    state.reviewOpen = true;
    let r; try { r = await MX.api('/api/wall/review'); } catch (err) { return MX.openModal('Revisión del muro', `<div class="error">${esc(err.message)}</div>`); }
    MX.openModal('Revisión del muro', r.items.length ? `
      <p class="r-hint mu-dlg-hint">Lo que silenciaron los líderes. Está oculto para todos hasta que decidas.</p>
      <div class="mu-rv-list">${r.items.map((it) => {
        const by = it.type === 'post' ? (it.hidden && it.hidden.by_name) : it.hidden_by_name;
        const reason = it.hidden ? it.hidden.reason : '';
        const note = it.hidden ? it.hidden.note : '';
        const author = it.type === 'post' ? (it.author || it.subject) : it.author;
        const where = it.wall === 'latam' ? 'Latinoamérica' : (it.system_name || '');
        return `<div class="mu-rv">
          <div class="mu-rv-head"><span class="tag gold tag--xs">${it.type === 'post' ? 'Publicación' : 'Comentario'}</span><span class="mu-meta">${esc(where)}</span></div>
          <p class="mu-rv-who"><strong>${esc(author ? author.name : 'Metanoia')}</strong>${it.type === 'comment' && it.post_snippet ? ` <span class="mu-meta">en «${esc(it.post_snippet)}»</span>` : ''}</p>
          <div class="mu-rv-body">${richText(it.body || '')}${it.type === 'post' && it.media && it.media.length ? `<div class="mu-rv-media">${it.media.map((m) => `<img src="${esc(abs(m.url))}" alt="" loading="lazy" />`).join('')}</div>` : ''}${it.type === 'post' && it.link_url ? `<p class="mu-meta">Enlace: ${esc(it.link_url)}</p>` : ''}</div>
          <p class="mu-rv-why">${it.type === 'post' ? 'Silenciada' : 'Silenciado'} por <strong>${esc(by || '—')}</strong> · ${esc(reason)}${note ? ` — «${esc(note)}»` : ''}${it.reports ? ` · ${plural(it.reports, 'reporte', 'reportes')}` : ''}</p>
          <div class="mu-banner-actions">
            <button type="button" class="ghost-btn" data-mu="review-do" data-type="${it.type}" data-id="${it.id}" data-decision="allow">Permitir</button>
            <button type="button" class="ghost-btn mu-danger" data-mu="review-do" data-type="${it.type}" data-id="${it.id}" data-decision="ban">Banear</button>
          </div></div>`;
      }).join('')}</div>` : '<p class="r-hint">No hay nada pendiente de revisión.</p>');
  }
  async function refreshBadge() {
    const badge = $('mu-badge'); const me = MX.me && MX.me();
    if (!badge || !me || me.role !== 'lider_supremo') { if (badge) badge.hidden = true; return; }
    try {
      const m = await MX.api('/api/wall/meta');
      badge.textContent = m.pending_review; badge.hidden = !m.pending_review;
      const c = $('mu-review-count'); if (c) c.textContent = m.pending_review;
      if (state.meta) state.meta.pending_review = m.pending_review;
    } catch (e) { /* silencioso */ }
  }

  // ─────── Abrir una publicación (desde la campana o un push: #muro/123) ───────
  async function openPost(id) {
    try {
      const r = await MX.api(`/api/wall/posts/${id}`);
      state.modalPost = r.post;
      if (!state.open[id]) state.open[id] = { loading: true, comments: [] };
      MX.openModal('Publicación del muro', `<div class="mu-in-modal">${postCard(r.post, { modal: true })}</div>`);
      clampBodies(document.getElementById('modal'));
      await loadComments(id);
    } catch (err) { MX.openModal('Publicación del muro', `<p class="r-hint">${esc(/no encontrada/i.test(err.message) ? 'Esta publicación ya no está disponible (pudo ser eliminada o retirada).' : err.message)}</p>`); }
  }
  function openFromHash() {
    const m = (location.hash || '').match(/^#muro\/(\d+)/);
    if (!m) return;
    history.replaceState(null, '', location.pathname + location.search);
    openPost(parseInt(m[1], 10));
  }

  // ─────── Visor de fotos ───────
  function lightbox(postId, start) {
    const p = findPost(postId); if (!p || !p.media.length) return;
    let i = start;
    const box = document.createElement('div');
    box.className = 'mu-lightbox'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Foto');
    const draw = () => {
      box.innerHTML = `<img src="${esc(abs(p.media[i].url))}" alt="Foto ${i + 1} de ${p.media.length}" />
        <button type="button" class="mu-lb-x" aria-label="Cerrar">×</button>
        ${p.media.length > 1 ? `<button type="button" class="mu-lb-nav mu-lb-prev" aria-label="Anterior">‹</button><button type="button" class="mu-lb-nav mu-lb-next" aria-label="Siguiente">›</button><span class="mu-lb-count">${i + 1} / ${p.media.length}</span>` : ''}`;
    };
    const close = () => { document.removeEventListener('keydown', onKey, true); box.remove(); };
    const step = (d) => { i = (i + d + p.media.length) % p.media.length; draw(); };
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1);
    }
    box.addEventListener('click', (e) => {
      if (e.target.closest('.mu-lb-prev')) return step(-1);
      if (e.target.closest('.mu-lb-next')) return step(1);
      if (e.target.closest('.mu-lb-x') || e.target === box) close();
    });
    let x0 = null;
    box.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', (e) => { if (x0 == null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); x0 = null; });
    document.addEventListener('keydown', onKey, true);
    draw(); document.body.appendChild(box);
    const x = box.querySelector('.mu-lb-x'); if (x) x.focus();
  }

  // ─────── Foto de perfil ───────
  // Recorte cuadrado al centro, 512 px, JPEG ~86 % (≈40–90 KB).
  async function squareJpeg(file) {
    let src; let w; let h;
    try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); w = src.width; h = src.height; }
    catch (e) {
      src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Formato no compatible: usa JPG, PNG o WebP.')); i.src = URL.createObjectURL(file); });
      w = src.naturalWidth; h = src.naturalHeight;
    }
    const side = Math.min(w, h); const out = Math.min(512, side);
    const c = document.createElement('canvas'); c.width = out; c.height = out;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out, out);
    ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
    if (src.close) src.close();
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.86));
    if (!blob) throw new Error('No se pudo procesar la foto');
    return blob;
  }
  async function ensureMeta() { if (!state.meta) state.meta = await MX.api('/api/wall/meta'); return state.meta; }
  function afterAvatarChange(url) {
    const me = state.meta.me; me.avatar_url = url;
    const touch = (x) => { if (x && x.id === me.id) x.avatar_url = url; };
    [...state.posts, ...state.featured, ...(state.modalPost ? [state.modalPost] : [])].forEach((p) => { touch(p.author); touch(p.subject); });
    Object.values(state.open).forEach((o) => (o.comments || []).forEach((c) => touch(c.author)));
    if ($('mu-root') && $('mu-me')) { keepDraft(); renderComposer(); renderMe(); renderFeed(); }
    document.querySelectorAll('[data-mu-profile-photo]').forEach((el) => renderProfilePhoto(el));
  }
  async function openAvatar() {
    let m; try { m = await ensureMeta(); } catch (err) { return alert(err.message); }
    let picked = null;
    const draw = () => {
      const me = m.me;
      const preview = picked ? { ...me, avatar_url: null } : me;
      MX.openModal('Foto de perfil', `
        <div class="mu-avup">
          <div class="mu-avup-pic">${picked ? `<span class="mu-av mu-av--xl" data-rank="${me.rank_idx}"><img src="${picked.url}" alt="Vista previa" /><span class="mu-gem" title="Rango ${esc(me.rank)}">${GEM}</span></span>` : avatar(preview, { cls: 'mu-av--xl' })}</div>
          <div class="mu-avup-who"><strong>${esc(me.name)}</strong>${rankChip(me)}</div>
          <p class="r-hint mu-dlg-hint">Aparece en tus publicaciones y comentarios, con la insignia de tu rango. Usa una foto clara de tu rostro; se recorta en cuadrado.</p>
          <div class="error" id="mu-av-err" hidden></div>
          <div class="mu-avup-actions">
            <label class="ghost-btn mu-avup-pick">${picked || me.avatar_url ? 'Elegir otra foto' : 'Elegir foto'}<input type="file" id="mu-av-file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" /></label>
            ${picked ? '<button type="button" class="primary" id="mu-av-save">Guardar foto</button>' : ''}
            ${!picked && me.avatar_url ? '<button type="button" class="ghost-btn mu-danger" id="mu-av-del">Quitar foto</button>' : ''}
          </div>
        </div>`);
      const err = (msg) => { const e = $('mu-av-err'); if (e) { e.textContent = msg; e.hidden = !msg; } };
      $('mu-av-file').onchange = async (e) => {
        const f = e.target.files && e.target.files[0]; if (!f) return;
        try { const blob = await squareJpeg(f); if (picked) URL.revokeObjectURL(picked.url); picked = { blob, url: URL.createObjectURL(blob) }; draw(); }
        catch (x) { err(/compatible|decode|source/i.test(x.message) ? 'Formato no compatible: usa JPG, PNG o WebP.' : x.message); }
      };
      const save = $('mu-av-save');
      if (save) save.onclick = async () => {
        save.disabled = true; save.textContent = 'Guardando…';
        try {
          const res = await fetch(`${API()}/api/wall/avatar`, { method: 'POST', headers: { Authorization: `Bearer ${localStorage.getItem('sh_dashboard_token')}`, 'Content-Type': 'image/jpeg' }, body: picked.blob });
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(j.error || 'No se pudo guardar la foto.');
          URL.revokeObjectURL(picked.url); picked = null;
          afterAvatarChange(j.avatar_url); MX.closeModal();
        } catch (x) { save.disabled = false; save.textContent = 'Guardar foto'; err(x.message); }
      };
      const del = $('mu-av-del');
      if (del) del.onclick = async () => {
        if (!confirm('¿Quitar tu foto de perfil? Volverán a verse tus iniciales.')) return;
        try { await MX.api('/api/wall/avatar', { method: 'DELETE' }); afterAvatarChange(null); MX.closeModal(); } catch (x) { err(x.message); }
      };
    };
    draw();
  }
  // Bloque de foto para «Mi perfil».
  async function renderProfilePhoto(el) {
    if (!el) return;
    el.setAttribute('data-mu-profile-photo', '');
    let m; try { m = await ensureMeta(); } catch (e) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `${avatar(m.me, { lg: true })}
      <div class="mu-pf-main"><strong>Foto de perfil</strong><span class="mu-meta">Se ve en el muro con la insignia de tu rango</span>${rankChip(m.me)}</div>
      <button type="button" class="ghost-btn sm" data-mu-pf>${m.me.avatar_url ? 'Cambiar' : 'Agregar foto'}</button>`;
    el.querySelector('[data-mu-pf]').onclick = openAvatar;
  }

  // ─────── Eventos ───────
  document.addEventListener('click', async (e) => {
    if (state.menu && !e.target.closest('.mu-menu') && !e.target.closest('[data-mu="menu"]')) closeMenu();
    // Desde la campana: "Ver en el muro"
    const wp = e.target.closest('[data-wall-post]');
    if (wp) { const id = parseInt(wp.dataset.wallPost, 10); MX.closeModal(); setTimeout(() => { MX.go('muro'); setTimeout(() => openPost(id), 60); }, 240); return; }
    const t = e.target.closest('[data-mu], [data-mu-wall]');
    if (!t || !(t.closest('#mu-root') || t.closest('#modal'))) return;
    if (t.dataset.muWall) {
      if (state.wall === t.dataset.muWall) return;
      state.wall = t.dataset.muWall; state.open = {};
      renderShell(); await reload(); return;
    }
    const a = t.dataset.mu; const id = parseInt(t.dataset.id, 10);
    if (a === 'publish') return publish();
    if (a === 'avatar') return openAvatar();
    if (a === 'toggle-link') { keepDraft(); state.draft.showLink = !state.draft.showLink; renderComposer(); const l = $('mu-link'); if (l) l.focus(); return; }
    if (a === 'photo-x') {
      keepDraft();
      const p = state.draft.photos.find((x) => x.key === t.dataset.key);
      if (p) URL.revokeObjectURL(p.url);
      state.draft.photos = state.draft.photos.filter((x) => x.key !== t.dataset.key);
      compErr(''); renderComposer(); return;
    }
    if (a === 'react') {
      const p = findPost(id); if (!p) return;
      const fe = state.featured.find((x) => x.id === id);
      const flip = () => { p.reacted = !p.reacted; p.reaction_count += p.reacted ? 1 : -1; if (fe) { fe.today_reactions += p.reacted ? 1 : -1; if (fe !== p) { fe.reacted = p.reacted; fe.reaction_count = p.reaction_count; } } };
      flip(); replacePost(p); // respuesta inmediata
      try {
        const r = await MX.api(`/api/wall/posts/${id}/react`, { method: 'POST' });
        if (r.reacted !== p.reacted) flip();
        p.reaction_count = r.reaction_count; if (fe) fe.reaction_count = r.reaction_count; replacePost(p);
      } catch (err) { flip(); replacePost(p); alert(err.message); }
      return;
    }
    if (a === 'comments') return toggleComments(id);
    if (a === 'more') return more(false);
    if (a === 'readmore') { const b = t.previousElementSibling; if (b) b.classList.remove('is-clamped'); t.hidden = true; return; }
    if (a === 'photo') return lightbox(parseInt(t.dataset.post, 10), parseInt(t.dataset.i, 10));
    if (a === 'menu') return openMenu(t);
    if (a === 'menu-do') {
      closeMenu();
      const type = t.dataset.type; const postId = parseInt(t.dataset.post, 10) || id;
      if (t.dataset.action === 'report') return askReport(type, id, postId);
      if (t.dataset.action === 'hide') return askHide(type, id, postId);
      if (t.dataset.action === 'delete') return doDelete(type, id, postId);
      return;
    }
    if (a === 'review') return openReview();
    if (a === 'review-do') return doReview(t.dataset.type, id, t.dataset.decision);
  });
  document.addEventListener('change', (e) => {
    if (e.target.id === 'mu-files') { const files = e.target.files; if (files && files.length) addFiles(files); e.target.value = ''; }
    if (e.target.id === 'mu-sys') { state.systemId = parseInt(e.target.value, 10); state.open = {}; renderComposer(); reload(); }
  });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'mu-body') { state.draft.body = e.target.value; updateLeft(); }
    if (e.target.id === 'mu-link') state.draft.link = e.target.value;
    if (e.target.matches && e.target.matches('.mu-c-form textarea')) {
      const id = parseInt(e.target.closest('form').dataset.muCform, 10); if (state.open[id]) state.open[id].text = e.target.value;
      e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
    }
  });
  document.addEventListener('submit', (e) => {
    const f = e.target.closest('[data-mu-cform]'); if (!f) return;
    e.preventDefault(); sendComment(f);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.menu) { const b = state.menu.btn; closeMenu(); if (b) b.focus(); }
    // Enter envía el comentario; Mayús+Enter hace salto de línea.
    if (e.key === 'Enter' && !e.shiftKey && e.target.matches && e.target.matches('.mu-c-form textarea')) { e.preventDefault(); sendComment(e.target.closest('form')); }
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && e.target.id === 'mu-body') { e.preventDefault(); publish(); }
  });
  // El modal se cierra: la publicación abierta en él deja de estar "abierta".
  document.addEventListener('click', (e) => { if (e.target.id === 'modal-close' || e.target.id === 'modal') { state.reviewOpen = false; state.modalPost = null; } }, true);

  window.MXMuro = { load, openPost, refreshBadge, openAvatar, renderProfilePhoto };
})();

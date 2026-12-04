// Diseño de marca (Metanoia) para los comunicados a todos los usuarios.
// El Líder Supremo escribe texto simple y este módulo lo convierte en un correo con la identidad de la marca
// (logotipo «metanoia» con el rombo dorado, azul marino y dorado). Todo se escapa: nada de lo escrito se interpreta como HTML.
//
// Marcas (una por línea, salvo **negrita**):
//   previa: texto           → texto que se ve junto al asunto en la bandeja (no aparece dentro del correo)
//   # Título                → título grande
//   ## Subtítulo            → subtítulo
//   > texto                 → recuadro destacado (varias líneas seguidas forman un solo recuadro)
//   - texto                 → lista con rombos dorados
//   1. texto                → pasos numerados
//   + 4,6 mil millones | usuarios de correo   → dato grande (número | explicación)
//   [boton: Texto](https://…) → botón dorado
//   ---                     → separador
//   **negrita**             → resalta una parte del texto
// Una línea en blanco separa párrafos. {nombre} se cambia por el primer nombre de cada persona.
const NAVY = '#0B1B2B'; const CARD = '#0F2236'; const GOLD = '#C9A24A'; const IVORY = '#F5EFE2';
const TEXT = '#E8DFC9'; const MUTED = '#8FA3B8'; const LINE = 'rgba(201,162,74,0.25)';
const FONT = "'Helvetica Neue',Helvetica,Arial,sans-serif";

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isUrl = (u) => /^https?:\/\/[^\s<>"]+$/i.test(u);

// Texto en línea: escapa, resalta **negrita**, convierte enlaces y pone el nombre.
function inline(raw, name) {
  const re = /https?:\/\/[^\s<>"]+/g;
  const bold = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, `<strong style="color:${IVORY};">$1</strong>`);
  const withName = (t) => String(t).replace(/\{nombre\}/g, name);
  const src = withName(raw);
  let out = ''; let last = 0; let m;
  while ((m = re.exec(src)) !== null) {
    let url = m[0]; let trail = '';
    const t = /[.,;:!?)\]]+$/.exec(url);
    if (t) { trail = t[0]; url = url.slice(0, -trail.length); }
    out += bold(src.slice(last, m.index));
    out += `<a href="${esc(url)}" style="color:${GOLD};text-decoration:underline;">${esc(url.length > 45 ? 'Abrir enlace' : url)}</a>${esc(trail)}`;
    last = m.index + m[0].length;
  }
  return out + bold(src.slice(last));
}

// Convierte el texto en bloques: { type, ... }
function parseBlocks(body) {
  const lines = String(body || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = []; let para = []; let quote = []; let list = null; let preview = null;
  const flush = () => {
    if (para.length) { blocks.push({ type: 'p', text: para.join('\n') }); para = []; }
    if (quote.length) { blocks.push({ type: 'quote', text: quote.join('\n') }); quote = []; }
    if (list) { blocks.push(list); list = null; }
  };
  const addList = (type, text) => { if (!list || list.type !== type) { flush(); list = { type, items: [] }; } list.items.push(text); };
  lines.forEach((ln) => {
    const line = ln.trimEnd(); let m;
    if (!line.trim()) { flush(); return; }
    if ((m = /^previa:\s*(.+)$/i.exec(line))) { flush(); preview = m[1].trim(); return; }
    if (/^-{3,}$/.test(line.trim())) { flush(); blocks.push({ type: 'hr' }); return; }
    if ((m = /^##\s+(.+)$/.exec(line))) { flush(); blocks.push({ type: 'h2', text: m[1] }); return; }
    if ((m = /^#\s+(.+)$/.exec(line))) { flush(); blocks.push({ type: 'h1', text: m[1] }); return; }
    if ((m = /^\[bot[oó]n:\s*([^\]]+)\]\((https?:\/\/[^\s)]+)\)\s*$/i.exec(line.trim())) && isUrl(m[2])) { flush(); blocks.push({ type: 'cta', label: m[1].trim(), url: m[2] }); return; }
    if ((m = /^\+\s+(.+?)\s*\|\s*(.+)$/.exec(line))) { addList('stats', { value: m[1], label: m[2] }); return; }
    if ((m = /^>\s?(.*)$/.exec(line))) { if (para.length || list) flush(); quote.push(m[1]); return; }
    if ((m = /^-\s+(.+)$/.exec(line))) { addList('ul', m[1]); return; }
    if ((m = /^\d+[.)]\s+(.+)$/.exec(line))) { addList('ol', m[1]); return; }
    if (quote.length || list) flush();
    para.push(line);
  });
  flush();
  return { blocks, preview };
}

const P = (inner, extra = '') => `<tr><td style="padding:0 28px 16px 28px;font-family:${FONT};font-size:16px;line-height:1.7;color:${TEXT};${extra}">${inner}</td></tr>`;

function blockHtml(b, name) {
  switch (b.type) {
    case 'h1': return `<tr><td style="padding:8px 28px 18px 28px;font-family:${FONT};font-size:30px;line-height:1.15;font-weight:700;letter-spacing:-0.5px;color:${IVORY};">${inline(b.text, name)}</td></tr>`;
    case 'h2': return `<tr><td style="padding:14px 28px 10px 28px;font-family:${FONT};font-size:19px;line-height:1.3;font-weight:700;color:${GOLD};">${inline(b.text, name)}</td></tr>`;
    case 'p': return P(inline(b.text, name).replace(/\n/g, '<br>'));
    case 'hr': return `<tr><td style="padding:8px 28px 24px 28px;"><div style="height:1px;line-height:1px;background:${LINE};font-size:1px;">&nbsp;</div></td></tr>`;
    case 'quote': return `<tr><td style="padding:4px 28px 20px 28px;"><table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr><td width="4" style="background:${GOLD};font-size:1px;line-height:1px;">&nbsp;</td><td style="background:#142B44;padding:18px 20px;font-family:${FONT};font-size:16px;line-height:1.7;color:${IVORY};">${inline(b.text, name).replace(/\n/g, '<br>')}</td></tr></table></td></tr>`;
    case 'ul': return `<tr><td style="padding:0 28px 14px 28px;"><table width="100%" cellpadding="0" cellspacing="0" role="presentation">${b.items.map((t) => `<tr><td width="22" valign="top" style="padding:7px 0;font-size:9px;line-height:1.7;color:${GOLD};">&#9670;</td><td style="padding:3px 0;font-family:${FONT};font-size:16px;line-height:1.65;color:${TEXT};">${inline(t, name)}</td></tr>`).join('')}</table></td></tr>`;
    case 'ol': return `<tr><td style="padding:0 28px 14px 28px;"><table width="100%" cellpadding="0" cellspacing="0" role="presentation">${b.items.map((t, i) => `<tr><td width="38" valign="top" style="padding:6px 0;font-family:${FONT};font-size:22px;line-height:1.2;font-weight:700;color:${GOLD};">${i + 1}</td><td style="padding:6px 0;font-family:${FONT};font-size:16px;line-height:1.65;color:${TEXT};">${inline(t, name)}</td></tr>`).join('')}</table></td></tr>`;
    case 'stats': return `<tr><td style="padding:6px 28px 18px 28px;"><table width="100%" cellpadding="0" cellspacing="0" role="presentation">${b.items.map((s) => `<tr><td style="padding:6px 0;"><table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#142B44;border:1px solid ${LINE};"><tr><td width="42%" style="padding:14px 14px;font-family:${FONT};font-size:24px;line-height:1.1;font-weight:700;color:${GOLD};">${inline(s.value, name)}</td><td style="padding:14px 14px 14px 0;font-family:${FONT};font-size:14px;line-height:1.5;color:${TEXT};">${inline(s.label, name)}</td></tr></table></td></tr>`).join('')}</table></td></tr>`;
    case 'cta': return `<tr><td align="center" style="padding:10px 28px 30px 28px;"><table cellpadding="0" cellspacing="0" role="presentation"><tr><td align="center" bgcolor="${GOLD}" style="background:${GOLD};border-radius:10px;"><a href="${esc(b.url)}" style="display:inline-block;padding:16px 34px;font-family:${FONT};font-size:16px;font-weight:700;letter-spacing:0.3px;color:${NAVY};text-decoration:none;">${esc(b.label)}</a></td></tr></table></td></tr>`;
    default: return '';
  }
}

// Logotipo «metanoia»: la i sin punto, con un rombo dorado encima (como en la plataforma). Es HTML, no imagen, así se ve
// igual aunque el programa de correo bloquee las imágenes. La «ı» es una barra dibujada con una celda (no el carácter ı):
// en el iPhone ese carácter lo dibuja otra tipografía y sale más alta y desalineada.
const WORDMARK_FONT = `font-family:${FONT};font-size:38px;line-height:38px;font-weight:700;letter-spacing:-1.6px;color:${IVORY};`;
const BAR = `<table cellpadding="0" cellspacing="0" role="presentation"><tr><td width="6" height="20" bgcolor="${IVORY}" style="width:6px;height:20px;background:${IVORY};font-size:1px;line-height:1px;">&nbsp;</td></tr></table>`;
const GAP = (h) => `<tr><td height="${h}" style="height:${h}px;font-size:1px;line-height:${h}px;">&nbsp;</td></tr>`;
const WORDMARK = `<table cellpadding="0" cellspacing="0" role="presentation" aria-label="metanoia"><tr>
<td valign="bottom" style="${WORDMARK_FONT}">metano</td>
<td valign="bottom" align="center" style="padding:0 2px;"><table cellpadding="0" cellspacing="0" role="presentation"><tr><td align="center" height="10" style="height:10px;font-size:10px;line-height:10px;color:${GOLD};">&#9670;</td></tr>${GAP(1)}<tr><td align="center">${BAR}</td></tr>${GAP(5)}</table></td>
<td valign="bottom" style="${WORDMARK_FONT}">a</td></tr></table>`;

function buildBrandedHtml(body, { name = 'hola', unsubUrl, footerNote = '', unsubIntro = '', brandName = 'Metanoia' } = {}) {
  const { blocks, preview } = parseBlocks(body);
  const pre = preview ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${NAVY};">${esc(String(preview).replace(/\{nombre\}/g, name))}${'&nbsp;&zwnj;'.repeat(40)}</div>` : '';
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>${esc(brandName)}</title></head>
<body style="margin:0;padding:0;background:${NAVY};font-family:${FONT};color:${TEXT};">${pre}
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:${NAVY};padding:20px 8px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" role="presentation" style="width:100%;max-width:600px;background:${CARD};border:1px solid ${GOLD};border-radius:16px;">
        <tr><td style="padding:34px 28px 22px 28px;">${WORDMARK}</td></tr>
        <tr><td style="padding:0 28px 26px 28px;"><div style="height:2px;line-height:2px;font-size:2px;background:${GOLD};width:56px;">&nbsp;</div></td></tr>
        ${blocks.map((b) => blockHtml(b, name)).join('\n        ')}
        <tr><td style="padding:20px 28px 30px 28px;font-family:${FONT};font-size:12px;line-height:1.6;color:${MUTED};border-top:1px solid ${LINE};">
          ${esc(unsubIntro)} <a href="${esc(unsubUrl)}" style="color:${MUTED};">haz clic aquí</a>.${footerNote ? `<br><span style="font-size:11px;color:#6F8296;">${esc(footerNote)}</span>` : ''}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

// Versión en texto plano (sin marcas) para quien no ve el diseño.
function plainText(body, name = 'hola') {
  const { blocks } = parseBlocks(body);
  const t = (s) => String(s).replace(/\{nombre\}/g, name).replace(/\*\*(.+?)\*\*/g, '$1');
  const out = [];
  blocks.forEach((b) => {
    if (b.type === 'h1') out.push(t(b.text).toUpperCase());
    else if (b.type === 'h2') out.push(t(b.text));
    else if (b.type === 'p') out.push(t(b.text));
    else if (b.type === 'quote') out.push(t(b.text).split('\n').map((l) => `  ${l}`).join('\n'));
    else if (b.type === 'ul') out.push(b.items.map((i) => `• ${t(i)}`).join('\n'));
    else if (b.type === 'ol') out.push(b.items.map((i, n) => `${n + 1}. ${t(i)}`).join('\n'));
    else if (b.type === 'stats') out.push(b.items.map((s) => `${t(s.value)} — ${t(s.label)}`).join('\n'));
    else if (b.type === 'cta') out.push(`${b.label}: ${b.url}`);
    else if (b.type === 'hr') out.push('—');
  });
  return out.join('\n\n');
}

module.exports = { buildBrandedHtml, plainText, parseBlocks };

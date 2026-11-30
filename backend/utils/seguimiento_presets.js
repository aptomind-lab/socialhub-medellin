// Correos preestablecidos de Seguimiento (iguales para todos los líderes).
//
// Cada evento (audiencia) tiene 3 versiones para la prueba A/B, cada una mueve
// una palanca distinta de la "ecuación de valor":
//   A "Resultado"       → qué te llevas (resultado soñado + probabilidad percibida)
//   B "Esfuerzo cero"   → todo listo, cero fricción (esfuerzo/sacrificio + demora)
//   C "Tus metas"       → tus metas y urgencia real (la urgencia es solo la fecha/hora reales)
// Más una versión "R" (recordatorio de la mañana del evento) que NO entra en el A/B.
//
// Reglas de redacción: el lugar de la persona YA está reservado (el correo no lo
// reserva ni pide confirmar), una sola acción (agendar y llegar), sin ofrecer
// reprogramar, sin promesas de ingresos. Variables: {nombre} {nombre_completo}
// {lider} {hora} {lugar} {duracion} y la fecha del evento ({fecha_bom} / {fecha_bit} / {fecha_pt}).
//
// Se siembran en la tabla seguimiento_presets solo si no existen (por audiencia +
// versión): editar este archivo NO pisa lo que ya esté en la base de datos.
const LABELS = {
  A: 'Resultado',
  B: 'Esfuerzo cero',
  C: 'Tus metas y urgencia real',
  R: 'Recordatorio de la mañana',
};

const PRESETS = [
  // ───────── B.O.M (books que aún no hacen show) ─────────
  {
    audience: 'bom', variant: 'A',
    subject: '{nombre}, esto es lo que te llevas el {fecha_bom}',
    body: [
      'Hola {nombre},',
      '',
      'Tu lugar para el {fecha_bom} ya está reservado.',
      '',
      'Ese día ves, paso a paso, cómo funciona todo y qué se necesita para empezar. Y sales sabiendo con claridad si esto es para ti, con tus preguntas respondidas por personas que ya lo hacen.',
      '',
      '{fecha_bom} · {hora} · {lugar}',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bom', variant: 'B',
    subject: '{nombre}, todo listo para el {fecha_bom}: solo llega',
    body: [
      'Hola {nombre},',
      '',
      'Tu lugar ya está reservado y no tienes que preparar nada.',
      '',
      '• Cuándo: {fecha_bom} a las {hora}',
      '• Dónde: {lugar}',
      '• Qué llevar: solo tú y tus preguntas',
      '• Cuánto dura: {duracion}',
      '',
      'No necesitas saber nada antes; aquí te lo explicamos.',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bom', variant: 'C',
    subject: '{nombre}, el {fecha_bom} es tu día',
    body: [
      'Hola {nombre},',
      '',
      'Te registraste porque querías saber más. Ese momento llegó: {fecha_bom} a las {hora}.',
      '',
      'Dónde: {lugar}',
      '',
      'Tu lugar está reservado y el equipo va a estar ahí para ti. Es el paso que convierte tu interés en información real para decidir.',
      '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bom', variant: 'R', in_ab: 0,
    subject: '{nombre}, hoy es tu B.O.M',
    body: [
      'Hola {nombre},',
      '',
      'Hoy a las {hora}. Tu lugar está reservado. Sal con tiempo y llega puntual.',
      '',
      'Dónde: {lugar}',
      '',
      'Nos vemos hoy.',
      '{lider}',
    ].join('\n'),
  },

  // ───────── Boleto para el B.I.T (con boleto, sin show al B.I.T) ─────────
  {
    audience: 'bit_ticket', variant: 'A',
    subject: '{nombre}, esto te llevas del B.I.T el {fecha_bit}',
    body: [
      'Hola {nombre},',
      '',
      'Tu boleto ya está listo y tu lugar reservado.',
      '',
      'El B.I.T es donde todo lo que viste en el B.O.M se conecta en un plan que puedes seguir. Quien asiste sale con claridad sobre qué sigue y cómo hacerlo.',
      '',
      '{fecha_bit} · {hora} · {lugar}',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bit_ticket', variant: 'B',
    subject: '{nombre}, tu B.I.T está listo: solo llega el {fecha_bit}',
    body: [
      'Hola {nombre},',
      '',
      'Tu boleto ya está listo y tu lugar reservado; no tienes que hacer nada más.',
      '',
      '• Cuándo: {fecha_bit} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}',
      '',
      'Llega unos minutos antes para ubicarte con calma.',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bit_ticket', variant: 'C',
    subject: '{nombre}, ya diste el paso: el {fecha_bit} lo cumples',
    body: [
      'Hola {nombre},',
      '',
      'Separaste tu boleto porque quieres resultados distintos. El B.I.T es el momento en que ese interés se vuelve acción.',
      '',
      '{fecha_bit} · {hora} · {lugar}',
      '',
      'Tu lugar ya está reservado y ese día el equipo te espera.',
      '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'bit_ticket', variant: 'R', in_ab: 0,
    subject: '{nombre}, hoy es tu B.I.T',
    body: [
      'Hola {nombre},',
      '',
      'Hoy a las {hora}. Tu boleto y tu lugar están listos. Sal con tiempo y llega puntual.',
      '',
      'Dónde: {lugar}',
      '',
      'Nos vemos hoy.',
      '{lider}',
    ].join('\n'),
  },

  // ───────── Del B.I.T a Power Talk (hicieron show al B.I.T) ─────────
  {
    audience: 'power_talk', variant: 'A',
    subject: '{nombre}, tu siguiente paso: Power Talk el {fecha_pt}',
    body: [
      'Hola {nombre},',
      '',
      'Tu lugar ya está reservado.',
      '',
      'Lo que viste en el B.I.T necesita aterrizar en tu caso. En el Power Talk lo hacemos: sales con tus siguientes pasos definidos.',
      '',
      '{fecha_pt} · {hora} · {lugar}',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'power_talk', variant: 'B',
    subject: '{nombre}, Power Talk el {fecha_pt}: todo listo para ti',
    body: [
      'Hola {nombre},',
      '',
      'Tu lugar ya está reservado y no tienes que preparar nada.',
      '',
      '• Cuándo: {fecha_pt} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}',
      '',
      'Agéndalo ahora.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'power_talk', variant: 'C',
    subject: '{nombre}, no dejes enfriar lo que viste en el B.I.T',
    body: [
      'Hola {nombre},',
      '',
      'Después de un buen evento hay energía y claridad; con los días se enfría.',
      '',
      'Tu Power Talk es el {fecha_pt} a las {hora}, y tu lugar ya está reservado. Úsalo mientras lo tienes fresco.',
      '',
      'Dónde: {lugar}',
      '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ].join('\n'),
  },
  {
    audience: 'power_talk', variant: 'R', in_ab: 0,
    subject: '{nombre}, hoy es tu Power Talk',
    body: [
      'Hola {nombre},',
      '',
      'Hoy a las {hora}. Tu lugar está reservado. Sal con tiempo y llega puntual.',
      '',
      'Dónde: {lugar}',
      '',
      'Nos vemos hoy.',
      '{lider}',
    ].join('\n'),
  },
]
  .concat(require('./seguimiento_presets_retarget').RETARGET_PRESETS)
  // segment: 'upcoming' = recordatorio del próximo evento; el resto es retargeting.
  // La etiqueta sale de la última letra de la versión (A/B/C/R).
  .map((p) => ({ in_ab: 1, segment: 'upcoming', ...p, label: LABELS[p.variant.slice(-1)] }));

module.exports = { PRESETS, LABELS };

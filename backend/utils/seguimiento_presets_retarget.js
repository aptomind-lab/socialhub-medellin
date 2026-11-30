// Correos preestablecidos de RETARGETING (iguales para todos los líderes).
//
// Mismo esquema A/B de tres palancas de la ecuación de valor (resultado, esfuerzo cero,
// tus metas + urgencia real), pero con tono de reencuentro: sin culpa, sin reproche y
// sin decir que hay un lugar reservado (a quien faltó no se le reservó nada; su QR de
// registro sigue activo hasta que firme, y llega y se escanea).
//
// Códigos de versión (únicos por audiencia):
//   NA/NB/NC → no hicieron show (B.O.M, B.I.T con boleto, Power Talk)
//   PA/PB/PC → boleto sin pagar
//   SA/SB/SC → abonaron y falta el saldo
//
// Variables: {nombre} {nombre_completo} {lider} {hora} {lugar} {duracion}, la fecha del
// PRÓXIMO evento ({fecha_bom} / {fecha_bit} / {fecha_pt}) y {fecha_perdida} (el evento al que
// faltó). En boleto sin pagar / abonado: {datos_pago} (los escribe el líder al crear el toque)
// y {abono} (el abono registrado). Una línea cuya variable quede vacía se omite sola.
const L = (...lines) => lines.join('\n');

const RETARGET_PRESETS = [
  // ───────── No hicieron show al B.O.M ─────────
  {
    audience: 'bom', segment: 'noshow', variant: 'NA',
    subject: '{nombre}, tu próximo B.O.M es el {fecha_bom}',
    body: L(
      'Hola {nombre},', '',
      'El {fecha_perdida} no pudiste llegar, y está bien: a veces la vida se complica.', '',
      'La información sigue esperándote. En el B.O.M ves, paso a paso, cómo funciona todo y sales sabiendo con claridad si esto es para ti, con tus preguntas respondidas por personas que ya lo hacen.', '',
      '{fecha_bom} · {hora} · {lugar}', '',
      'Tu acceso (el QR que recibiste al registrarte) sigue activo. Agéndalo y llega.',
      '{lider}',
    ),
  },
  {
    audience: 'bom', segment: 'noshow', variant: 'NB',
    subject: '{nombre}, todo listo para tu B.O.M del {fecha_bom}',
    body: L(
      'Hola {nombre},', '',
      'Sabemos que el {fecha_perdida} no se pudo. Para que esta vez sea fácil, aquí tienes todo:', '',
      '• Cuándo: {fecha_bom} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}',
      '• Qué llevar: solo tú y tus preguntas', '',
      'No tienes que hacer nada más: tu QR de registro sigue activo, solo llega.', '',
      'Agéndalo ahora.',
      '{lider}',
    ),
  },
  {
    audience: 'bom', segment: 'noshow', variant: 'NC',
    subject: '{nombre}, lo que te hizo registrarte sigue ahí',
    body: L(
      'Hola {nombre},', '',
      'Cuando te registraste fue porque querías saber más. Esa razón sigue ahí, y no conviene dejar que se enfríe.', '',
      'Tu siguiente oportunidad es el {fecha_bom} a las {hora} en {lugar}. Tu acceso (el QR de registro) sigue activo.', '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ),
  },

  // ───────── Con boleto que no hicieron show al B.I.T ─────────
  {
    audience: 'bit_ticket', segment: 'noshow', variant: 'NA',
    subject: '{nombre}, tu boleto del B.I.T sigue esperándote: próximo B.I.T el {fecha_bit}',
    body: L(
      'Hola {nombre},', '',
      'El {fecha_perdida} no pudiste llegar al B.I.T, y tu boleto ya estaba listo. Queremos que lo aproveches.', '',
      'El B.I.T es donde todo lo que viste en el B.O.M se conecta en un plan que puedes seguir.', '',
      'Próximo B.I.T: {fecha_bit} · {hora} · {lugar}', '',
      'Si tienes dudas sobre cómo usar tu boleto, habla con tu líder. Agéndalo y llega.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'noshow', variant: 'NB',
    subject: '{nombre}, tu próximo B.I.T: todo listo, solo llega',
    body: L(
      'Hola {nombre},', '',
      'Sabemos que el {fecha_perdida} no se pudo. Tu boleto ya está listo; para que esta vez sea fácil:', '',
      '• Cuándo: {fecha_bit} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}', '',
      'Llega unos minutos antes para ubicarte con calma. Si tienes dudas sobre tu boleto, habla con tu líder.', '',
      'Agéndalo ahora.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'noshow', variant: 'NC',
    subject: '{nombre}, ya diste el paso: no dejes tu boleto sin usar',
    body: L(
      'Hola {nombre},', '',
      'Separaste tu boleto porque quieres resultados distintos, y esa decisión sigue en pie. El B.I.T es el momento en que se vuelve acción.', '',
      'Tu siguiente oportunidad es el {fecha_bit} a las {hora} en {lugar}. Si tienes dudas sobre tu boleto, habla con tu líder.', '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ),
  },

  // ───────── No hicieron show al Power Talk ─────────
  {
    audience: 'power_talk', segment: 'noshow', variant: 'NA',
    subject: '{nombre}, tu Power Talk te espera el {fecha_pt}',
    body: L(
      'Hola {nombre},', '',
      'El {fecha_perdida} no pudiste llegar al Power Talk. Lo que viste en el B.I.T necesita aterrizar en tu caso, y ahí es donde se hace: sales con tus siguientes pasos definidos.', '',
      '{fecha_pt} · {hora} · {lugar}', '',
      'Tu acceso sigue activo. Agéndalo y llega.',
      '{lider}',
    ),
  },
  {
    audience: 'power_talk', segment: 'noshow', variant: 'NB',
    subject: '{nombre}, Power Talk el {fecha_pt}: todo listo para ti',
    body: L(
      'Hola {nombre},', '',
      'Sabemos que el {fecha_perdida} no se pudo. Para que esta vez sea fácil:', '',
      '• Cuándo: {fecha_pt} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}', '',
      'Tu acceso sigue activo: solo llega.', '',
      'Agéndalo ahora.',
      '{lider}',
    ),
  },
  {
    audience: 'power_talk', segment: 'noshow', variant: 'NC',
    subject: '{nombre}, no dejes enfriar lo que viste en el B.I.T',
    body: L(
      'Hola {nombre},', '',
      'Después de un buen evento hay energía y claridad; con los días se enfría.', '',
      'El Power Talk del {fecha_pt} a las {hora} en {lugar} es el momento de usarla. Tu acceso sigue activo.', '',
      'Agéndalo ahora y llega puntual.',
      '{lider}',
    ),
  },

  // ───────── Boleto sin pagar ─────────
  {
    audience: 'bit_ticket', segment: 'nopago', variant: 'PA',
    subject: '{nombre}, tu boleto para el B.I.T aún está pendiente de pago',
    body: L(
      'Hola {nombre},', '',
      'Tomaste tu boleto para el B.I.T, pero todavía no aparece pago.', '',
      'Con el boleto pago aseguras tu entrada al evento donde todo lo del B.O.M se conecta en un plan que puedes seguir.', '',
      'B.I.T: {fecha_bit} · {hora} · {lugar}', '',
      '{datos_pago}', '',
      'Si ya lo pagaste, ignora este correo.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'nopago', variant: 'PB',
    subject: '{nombre}, solo falta el pago para tu B.I.T del {fecha_bit}',
    body: L(
      'Hola {nombre},', '',
      'Tu boleto para el B.I.T ya está separado; solo falta el pago para dejarlo listo.', '',
      '• Cuándo: {fecha_bit} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}', '',
      '{datos_pago}', '',
      'Si ya lo pagaste, ignora este correo.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'nopago', variant: 'PC',
    subject: '{nombre}, tu boleto sigue pendiente: el B.I.T es el {fecha_bit}',
    body: L(
      'Hola {nombre},', '',
      'Te llevaste el boleto porque querías ir. El B.I.T es el {fecha_bit} a las {hora} en {lugar}.', '',
      'Para asistir, el boleto debe estar pago. No lo dejes para el último momento.', '',
      '{datos_pago}', '',
      'Si ya lo pagaste, ignora este correo.',
      '{lider}',
    ),
  },

  // ───────── Abonaron y falta el saldo ─────────
  {
    audience: 'bit_ticket', segment: 'abonado', variant: 'SA',
    subject: '{nombre}, estás a un paso: falta completar tu boleto del B.I.T',
    body: L(
      'Hola {nombre},', '',
      'Ya diste el primer paso con tu abono.',
      'Tu abono registrado: {abono}', '',
      'Para completar tu boleto solo falta el saldo y quedas listo para el B.I.T.', '',
      'B.I.T: {fecha_bit} · {hora} · {lugar}', '',
      '{datos_pago}', '',
      'Si ya lo completaste, ignora este correo.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'abonado', variant: 'SB',
    subject: '{nombre}, tu boleto del B.I.T queda listo con el saldo',
    body: L(
      'Hola {nombre},', '',
      'Tu abono ya está registrado. Para dejar el boleto listo solo falta completar el pago.',
      'Tu abono registrado: {abono}', '',
      '• Cuándo: {fecha_bit} a las {hora}',
      '• Dónde: {lugar}',
      '• Cuánto dura: {duracion}', '',
      '{datos_pago}', '',
      'Si ya lo completaste, ignora este correo.',
      '{lider}',
    ),
  },
  {
    audience: 'bit_ticket', segment: 'abonado', variant: 'SC',
    subject: '{nombre}, tu abono ya cuenta: completa tu boleto antes del B.I.T',
    body: L(
      'Hola {nombre},', '',
      'Abonaste tu boleto porque quieres estar en el B.I.T. Ese esfuerzo ya cuenta; no lo dejes a medias.',
      'Tu abono registrado: {abono}', '',
      'El B.I.T es el {fecha_bit} a las {hora} en {lugar}. Para asistir, el boleto debe estar completo.', '',
      '{datos_pago}', '',
      'Si ya lo completaste, ignora este correo.',
      '{lider}',
    ),
  },
];

module.exports = { RETARGET_PRESETS };

// Mensajes preestablecidos de los toques de Distribución (WhatsApp y correo) para cada día del protocolo.
//
// Protocolo: días 1, 3, 7, 14, 21 y 28 desde que le llega el producto. Cada día tiene un objetivo, tomado de la
// psicología de ventas y retención de Alex Hormozi (ecuación de valor, dar antes de pedir, compromiso pequeño,
// pedir referidos en el pico de satisfacción y recompra sin fricción):
//
//   Día 1  · Primera victoria rápida   → bajar el esfuerzo y el tiempo del primer uso (ecuación de valor).
//   Día 3  · Anclar el hábito          → pegarlo a una rutina existente + compromiso pequeño (una línea de respuesta).
//   Día 7  · Progreso e identidad      → celebrar que ya pasó la primera semana y pedir opinión sincera (1 a 10).
//   Día 14 · Dar valor sin pedir nada  → una regla simple para sostener el hábito + preguntar qué ha sido fácil o difícil.
//   Día 21 · Referidos                 → pedir un nombre concreto, fácil de dar y con permiso para decir que no.
//   Día 28 · Continuidad sin fricción  → recompra con un solo «sí», con opción de cambiar o pausar, sin presión.
//
// Reglas de redacción: sin promesas de resultados ni de salud, sin testimonios inventados, sin ofertas ni garantías que
// no existan; el modo de uso es solo el que publica la marca (o «según la etiqueta» cuando no hay dato verificado).
// Los productos de uso íntimo (Pleasúr) van con total discreción: ni el asunto ni el texto nombran el producto.

const TOUCH_DAYS = [1, 3, 7, 14, 21, 28];
const TOUCH_LABEL = {
  1: 'Día 1 · ¿Llegó bien?', 3: 'Día 3 · Tu hábito', 7: 'Día 7 · Una semana',
  14: 'Día 14 · Mitad del camino', 21: 'Día 21 · Tres semanas', 28: 'Día 28 · Recompra',
};
// Los toques que ya existían con el protocolo anterior (15 y 25) usan el mensaje del día más cercano.
const LEGACY_DAY = { 15: 14, 25: 28 };
const normalizeDay = (d) => LEGACY_DAY[d] || d;
const labelFor = (d) => TOUCH_LABEL[d] || (d === 15 ? 'Día 15 · A mitad' : d === 25 ? 'Día 25 · Recompra' : `Día ${d}`);

const LABEL_SUFFIX = 'según las indicaciones de su etiqueta';
// use  = cómo se usa (solo lo que publica la marca); cue = momento del día al que se puede pegar el hábito.
const PROFILES = [
  { re: /b:fire/i, use: 'mezcla 1 sobre con 8 oz (unos 240 ml) de agua caliente, 1 hora antes de una comida o 2 horas después', cue: 'tu momento de café' },
  { re: /b:charged/i, use: 'mezcla 1 scoop con 8 oz de agua (o a tu gusto)', cue: 'un momento fijo de tu mañana' },
  { re: /blue energy/i, use: `úsalo ${LABEL_SUFFIX}`, cue: 'un momento fijo de tu mañana' },
  { re: /pink for women|red for men|noni gia/i, use: 'tómalo todos los días, según las indicaciones de su etiqueta', cue: 'un momento fijo de tu día' },
  { re: /b:multi/i, use: 'toma la dosis de tu etiqueta: en la mañana con comida y otra toma 6 a 8 horas después', cue: 'tu desayuno' },
  { re: /b:flex/i, use: 'mezcla 2 scoops con agua o con tu bebida favorita (láctea o vegetal)', cue: 'tu bebida favorita del día' },
  { re: /b:clear/i, use: 'mezcla 1 scoop con 6 a 8 oz de agua o con tu bebida favorita', cue: 'un momento fijo de tu mañana' },
  { re: /b:micros/i, use: 'toma 2 cápsulas al día', cue: 'tu desayuno' },
  { re: /b:base/i, use: 'mezcla 1 scoop con 6 a 8 oz de agua o con tu bebida favorita', cue: 'un momento fijo de tu mañana' },
  { re: /purple caps/i, use: 'toma 2 cápsulas al día', cue: 'tu desayuno' },
  { re: /p8 sleep/i, use: 'toma 1 cápsula en la noche o antes de dormir', cue: 'tu rutina de la noche' },
  { re: /p8 amino/i, use: 'toma 3 cápsulas al día como parte de tu rutina de ejercicio o bienestar', cue: 'tu rutina de ejercicio' },
  { re: /p8 charge/i, use: 'mezcla 1 scoop con agua antes de entrenar o en momentos de alta demanda', cue: 'tu rutina antes de entrenar' },
  { re: /p8 optimal/i, use: 'tómalo como indica la etiqueta, de preferencia antes de las comidas, dentro de una alimentación equilibrada y una vida activa', cue: 'tu momento antes de comer' },
  { re: /p8 performance/i, use: 'mastica la porción recomendada durante tu jornada o antes de tareas que piden concentración', cue: 'tu jornada de trabajo' },
  { re: /pleas[uú]r/i, use: 'sigue las indicaciones de uso del empaque', cue: 'tu rutina', sensitive: true },
];
const GENERIC = { use: `úsalo ${LABEL_SUFFIX}`, cue: 'tu desayuno, tu café o tu rutina de la noche' };
const profileFor = (name) => PROFILES.find((p) => p.re.test(String(name))) || GENERIC;

const firstName = (full) => { const f = String(full || '').trim().split(/\s+/)[0] || ''; return f ? f.charAt(0).toUpperCase() + f.slice(1) : ''; };

// Datos del pedido que alimentan el texto: nombre(s), cómo se usa y a qué hábito pegarlo.
function describe(items) {
  const list = (items || []).map((i) => ({ name: i.name, p: profileFor(i.name) }));
  const open = list.filter((x) => !x.p.sensitive);
  if (!list.length) return { ref: 'tu pedido', withRef: 'tu pedido', use: GENERIC.use, cue: GENERIC.cue, subject: 'tu pedido' };
  if (!open.length) return { ref: 'tu pedido', withRef: 'tu pedido', use: 'sigue las indicaciones de uso del empaque', cue: 'tu rutina', subject: 'tu pedido', discreet: true };
  if (open.length === 1 && list.length === 1) return { ref: `tu ${open[0].name}`, withRef: `tu ${open[0].name}`, use: open[0].p.use, cue: open[0].p.cue, subject: open[0].name };
  return {
    ref: 'tu pedido', withRef: 'tu pedido', subject: 'tu pedido',
    use: 'empieza por el que más te llame la atención y sigue las indicaciones de cada etiqueta; si quieres, te armo una rutina sencilla para que no se sienta abrumador',
    cue: 'tu desayuno, tu café o tu rutina de la noche',
  };
}

// ─────── Plantillas ───────
// Cada día tiene una plantilla con marcas {…} que se reemplazan con los datos de cada cliente. La persona puede
// cambiar la plantilla de cada día (se guarda como suya) o el texto de un toque en particular.
const TOKENS = {
  nombre: 'Nombre del cliente', yo: 'Tu nombre', producto: 'El producto (p. ej. «tu b:fire…» o «tu pedido»)',
  producto_asunto: 'El producto, sin «tu» (para el asunto)', uso: 'Cómo se usa el producto', habito: 'Momento del día para pegar el hábito',
};
const TEMPLATES = {
  1: {
    subject: '{nombre}, tu primer paso con {producto_asunto} toma 30 segundos',
    whatsapp: 'Hola {nombre}, soy {yo}. ¿Ya te llegó {producto}? Para empezar fácil, tu primer paso es este: {uso}. Si algo no llegó bien o tienes una duda, respóndeme y lo resolvemos hoy.',
    body: 'Hola {nombre}, soy {yo}. Tu pedido ya debería estar contigo: ¿te llegó bien?\n\nPara que empieces sin complicarte, tu primer paso es este: {uso}.\n\nEso es todo. Lo más difícil de cualquier hábito es el primer día, así que quiero que sea el más sencillo.\n\nSi algo no llegó como esperabas o tienes una duda, respóndeme este correo y lo resolvemos hoy.\n\n— {yo}',
  },
  3: {
    subject: '{nombre}, ¿en qué momento del día te funciona mejor?',
    whatsapp: 'Hola {nombre}, ya van 3 días con {producto}. Un truco para que se vuelva rutina: pégalo a algo que ya haces todos los días ({habito}). ¿Me cuentas en qué momento lo estás tomando? Con gusto te ayudo a acomodarlo a tu día.',
    body: 'Hola {nombre}, ya van tres días con {producto}. Los primeros días definen si algo se vuelve rutina o se queda guardado en la alacena.\n\nUn truco que funciona: pégalo a algo que ya haces todos los días ({habito}). Cuando un hábito nuevo se apoya en uno que ya tienes, se sostiene mucho más fácil.\n\n¿Me cuentas en una línea en qué momento lo estás tomando? Solo respóndeme este correo; con gusto te ayudo a acomodarlo a tu día.\n\n— {yo}',
  },
  7: {
    subject: 'Una semana con {producto_asunto}: ¿cómo te va, {nombre}?',
    whatsapp: 'Hola {nombre}, ¡ya llevas una semana con {producto}! Mucha gente no pasa de los primeros días y tú sí, eso dice mucho. Quiero tu opinión sincera: del 1 al 10, ¿qué tan cómoda se ha sentido tu rutina? Si algo se puede mejorar (horario, forma de tomarlo), lo ajustamos juntos.',
    body: 'Hola {nombre}, ¡una semana! Mucha gente no pasa de los primeros días y tú ya llevas siete: eso dice mucho de ti.\n\nQuiero tu opinión sincera: del 1 al 10, ¿qué tan cómoda se ha sentido tu rutina con {producto}? Y si algo se puede mejorar (el horario, la forma de tomarlo), dímelo y lo ajustamos juntos.\n\nNo busco una respuesta bonita, busco la verdadera: así te acompaño mejor.\n\n— {yo}',
  },
  14: {
    subject: '{nombre}, vas por la mitad: una regla simple para no soltar tu rutina',
    whatsapp: 'Hola {nombre}, ya llevas 2 semanas con {producto}: lo difícil ya pasó. Te comparto una regla simple, sin costo: lo que se ve, se hace. Deja tu producto justo donde ocurre {habito}. Y cuéntame: ¿qué ha sido lo más fácil y qué lo más difícil hasta ahora?',
    body: 'Hola {nombre}, llevas dos semanas con {producto}: la parte más difícil ya pasó.\n\nQuiero darte algo extra, sin costo: una regla simple que ayuda a sostener cualquier hábito. Lo que se ve, se hace. Deja tu producto justo donde ocurre {habito}; si tienes que buscarlo, se te olvida.\n\nY cuéntame, en una o dos líneas: ¿qué ha sido lo más fácil y qué lo más difícil hasta ahora? Con eso te ayudo a que el resto del camino sea más ligero.\n\n— {yo}',
  },
  21: {
    subject: '{nombre}, tres semanas: ¿a quién más le podría servir?',
    whatsapp: 'Hola {nombre}, ¡3 semanas de constancia! Eso ya es una rutina, no un intento. Te pido un favor pequeño: ¿hay alguien cercano (familia, un amigo, alguien del trabajo) a quien le pueda servir algo así? Solo dime su nombre y yo me encargo de escribirle con el mismo cuidado; tú no tienes que explicar nada. Y si prefieres no hacerlo, no pasa nada.',
    body: 'Hola {nombre}, tres semanas de constancia con {producto}: eso ya es una rutina, no un intento.\n\nTe pido un favor pequeño: ¿hay alguien cercano (familia, un amigo, alguien de tu trabajo) a quien le pueda servir algo así? Respóndeme con su nombre y yo me encargo de escribirle con el mismo cuidado con el que te atiendo a ti; tú no tienes que explicar nada.\n\nY si prefieres no hacerlo, no pasa nada: lo importante es que tú sigas cómodo con tu rutina.\n\n— {yo}',
  },
  28: {
    subject: '{nombre}, que no se te acabe a mitad de camino',
    whatsapp: 'Hola {nombre}, estás llegando al final de tu ciclo con {producto}. Para que no interrumpas tu rutina (un pedido nuevo toma unos días en llegar), lo más fácil es esto: respóndeme "sí" y te dejo listo el mismo pedido. Si prefieres cambiar algo (otro producto o cantidad) lo armamos juntos. Y si quieres pausar, también me lo dices sin problema.',
    body: 'Hola {nombre}, estás llegando al final de tu ciclo con {producto}.\n\nUn pedido nuevo toma unos días en llegar, así que si quieres seguir sin interrumpir tu rutina, conviene pedir ahora. Lo más fácil: respóndeme "sí" y te dejo listo el mismo pedido.\n\nSi prefieres cambiar algo (otro producto o otra cantidad), dímelo y lo armamos juntos. Y si quieres pausar, también me lo puedes decir: sin presión.\n\n— {yo}',
  },
};
const FIELDS = ['subject', 'whatsapp', 'body'];
const LIMITS = { subject: 150, whatsapp: 1200, body: 4000 };

const render = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
const unknownTokens = (text) => [...new Set([...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !(k in TOKENS)))];
const defaultTemplate = (day) => TEMPLATES[normalizeDay(day)] || TEMPLATES[28];

// Devuelve { subject, whatsapp, body } para el día del protocolo. `custom` = plantilla propia de quien envía
// (cualquier campo vacío usa el sugerido).
function compose(day, { customerName, ownerName, items }, custom = null) {
  const x = describe(items);
  const vars = { nombre: firstName(customerName) || 'hola', yo: firstName(ownerName), producto: x.ref, producto_asunto: x.subject, uso: x.use, habito: x.cue };
  const base = defaultTemplate(day);
  const out = {};
  FIELDS.forEach((f) => { out[f] = render((custom && custom[f]) || base[f], vars); });
  return out;
}

module.exports = { TOUCH_DAYS, TOUCH_LABEL, LEGACY_DAY, TOKENS, TEMPLATES, FIELDS, LIMITS, normalizeDay, labelFor, compose, render, unknownTokens, defaultTemplate, describe, profileFor, firstName };

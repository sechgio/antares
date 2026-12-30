'use strict';

const aliases = {
  es: 'espanol|castellano|spanish',
  en: 'ingles|english',
  fr: 'frances|french|francais',
  pt: 'portugues|portuguese',
  de: 'aleman|german|deutsch',
  it: 'italiano|italian',
  zh: 'chino|chinese',
  ja: 'japones|japanese',
  ru: 'ruso|russian',
  ar: 'arabe|arabic',
  ko: 'coreano|korean',
};
const clues = {
  es: 'hola gracias perfecto genial detallada detallado castellano adelante continuemos sigue recorta haz genera cambia mejor formato idioma regresa vuelve buenos dias buenas vuelve ahora quiero necesito cual cuales quien tu que como cuanto para por favor me puedes explicar explica explicame responde dime dame hazlo resume revisa busca muestra prepara calcula ordena solo sin mas corto menos larga breve pregunta archivo archivos tabla informe datos correo reporte aqui esto esta estos estas con los las el la del un una al de en es hay son ya listo hemos he resultado resultados puede puedes completado leyendo revisando preparando analizando buscando creando comparando verificando escribiendo trabajando pensando actualizando guardando voy',
  en: 'hello hi am an switch change shorten detailed longer instead solution welcome fine great good morning evening back again continue proceed format language now return completed saved finished waiting running summarizing drafting organizing thanks thank please how what who when which where why could should would can will you your we our is are was have has do does tell explain summarize summarise make write read answer respond give show use find calculate compare help create check list keep from now this that these those with only shorter short long more less file files report data here it and or for to the of on in my i done ready results there working planning checking preparing reviewing reading creating searching looking thinking analyzing writing processing updating comparing verifying',
  fr: 'bonjour merci vous votre pouvez comment expliquer explique veuillez rapport quel quelle les des une est avec',
  pt: 'ola obrigado obrigada voce porfavor explique relatorio para nao quero poderia dados como fazer uma',
  de: 'hallo danke bitte was wie kannst du mir ich die der das ein ist erklaren',
  it: 'ciao grazie vorrei puoi spiegare cosa come questo della degli dati',
};
const words = Object.entries(clues).map(([id, list]) => [id, new Set(list.split(' '))]);
const scripts = [
  ['ja', /[ぁ-ヿ]/],
  ['ko', /[가-힣]/],
  ['zh', /[\u4e00-\u9fff]/],
  ['ar', /[\u0600-\u06ff]/],
  ['ru', /[а-яё]/i],
];
const requests = Object.entries(aliases).map(([id, alias]) => [
  id,
  new RegExp('(?:^|\\b(?:en|in|into|usa|use|al|speak)\\s+)(?:' + alias + ')\\b', 'g'),
]);

function plain(value) {
  return value
    .replace(/[\x60]{3}[\s\S]*?(?:[\x60]{3}|$)|\x60[^\x60\n]*\x60|https?:\/\/\S+|\S+\.\w{1,8}(?=\s|$)/gi, ' ')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();
}

function detectedLanguage(value, threshold = 1) {
  const text = plain(value);
  for (const [id, pattern] of scripts) if (pattern.test(text)) return id;
  const tokens = text.match(/[a-z]+/g) || [];
  if (!tokens.length || /^(?:ok(?:ay)?|si|no|yes|vale|listo|continue|go|excel|pdf|word)[.!\s]*$/.test(text)) return '';
  const scores = words
    .map(([id, set]) => [id, tokens.filter((word) => set.has(word)).length])
    .sort((a, b) => b[1] - a[1]);
  if (scores[0][1] < threshold || scores[0][1] === scores[1][1]) return '';
  return scores[0][0];
}

function languageFor(value, previous = 'es') {
  const text = plain(value);
  let last = -1;
  let explicit = '';
  for (const [id, pattern] of requests) {
    for (const match of text.matchAll(pattern)) {
      if (match.index > last) {
        explicit = id;
        last = match.index;
      }
    }
  }
  return explicit || detectedLanguage(value) || previous;
}

module.exports = { languageFor, detectedLanguage };

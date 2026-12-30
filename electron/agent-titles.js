'use strict';

const topics = [
  /\b(?:correo|email|carta|mail|inbox)\b/i,
  /\b(?:informe|reporte|presentación|report|slides)\b/i,
  /\b(?:archivos?|carpeta|folder|files?)\b/i,
  /\b(?:excel|csv|tabla|datos|analizar|análisis|gráfico|data|chart)\b/i,
  /\b(?:web|investiga|buscar|research|search)\b/i,
  /\b(?:calendario|reunión|agenda|calendar|meeting)\b/i,
];

function shortTitle(text) {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ');
  if (line.length <= 60) return line;
  const words = line
    .slice(0, 61)
    .replace(/\s+\S*$/, '')
    .slice(0, 60);
  const phrase = words.split(/[,;:] |\s+(?:para que|y luego|después de|and then)\s+/i)[0];
  return (
    phrase.replace(
      /(?:\s+(?:y|o|e|a|en|con|de|del|al|la|el|los|las|un|una|para|por|and|or|in|the|to|with|of))+[.,:;]?$/i,
      '',
    ) || words
  );
}

function updateTitle(session, title) {
  if (!title || ['manual', 'updated'].includes(session.title_origin)) return;
  if (session.title_origin !== 'auto') {
    if (session.title !== 'Conversación' && session.title !== session.profile?.name) return;
    session.title_origin = 'auto';
  } else {
    const before = topics.findIndex((re) => re.test(session.title));
    const after = topics.findIndex((re) => re.test(title));
    if (before < 0 || after < 0 || before === after || title.split(' ').length < 3) return;
    if (/^(?:mejor|pero|corrige|en vez|sin|con|instead)\b/i.test(title)) return;
    session.title_origin = 'updated';
  }
  session.title = title;
}

module.exports = { shortTitle, updateTitle };

export type Preferences = { length?: 'breve' | 'normal' | 'detallada'; address?: 'tú' | 'usted'; direct?: boolean };
const lengthLine = /^- Extensión de respuesta: (breve|normal|detallada)\.$/m;
const addressLine = /^- Trato: (tú|usted)\.$/m;
const directLine = '- Prioridad: responder cada parte en orden.';

export function preferences(text = ''): Preferences {
  return {
    length: text.match(lengthLine)?.[1] as Preferences['length'],
    address: text.match(addressLine)?.[1] as Preferences['address'],
    direct: text.split('\n').includes(directLine),
  };
}

export function preferenceText(value: Preferences) {
  return [
    value.length && '- Extensión de respuesta: ' + value.length + '.',
    value.address && '- Trato: ' + value.address + '.',
    value.direct && directLine,
  ]
    .filter(Boolean)
    .join('\n');
}

export function mergePreferences(text = '', patch: Preferences) {
  const rest = text
    .split('\n')
    .filter((line) => !lengthLine.test(line) && !addressLine.test(line) && line !== directLine);
  return [rest.join('\n').trimEnd(), preferenceText({ ...preferences(text), ...patch })].filter(Boolean).join('\n\n');
}

export function preferenceRequest(text: string): Preferences | null {
  if (
    !/^(?:por favor[ ,]+|please[ ,]+)?(?:desde ahora|de ahora en adelante|a partir de ahora|from now on)\b/i.test(
      text.trim(),
    )
  )
    return null;
  if (/\b(?:no|don't|never)\b/i.test(text)) return null;
  const change: Preferences = {};
  if (/\b(?:cort[ao]s?|breve[s]?|short(?:er)?|brief(?:ly)?)\b/i.test(text)) change.length = 'breve';
  if (/\b(?:detallad[ao]s?|detalle|detailed|detail|longer)\b/i.test(text)) change.length = 'detallada';
  if (/\bnormal\b/i.test(text)) change.length = 'normal';
  if (/\busted\b/i.test(text)) change.address = 'usted';
  if (/(?:de tú|tutéame|tutear)/i.test(text)) change.address = 'tú';
  return Object.keys(change).length ? change : null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

const PLURAL_ES = new Intl.PluralRules('es');
const NUMBER_ES = new Intl.NumberFormat('es');

export function countLabel(count: number, singular: string, plural: string): string {
  return `${NUMBER_ES.format(count)} ${PLURAL_ES.select(count) === 'one' ? singular : plural}`;
}

import es from './locales/es.json';

type TOptions = Record<string, unknown> & { defaultValue?: string };
export type TFunction = (key: string, options?: TOptions) => string;

const messages = new Map<string, string>(Object.entries(es));

export const t: TFunction = (key, options = {}) => {
  const message = messages.get(key) ?? options.defaultValue ?? key;
  return message.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name: string) => String(options[name] ?? ''));
};

const translation = { t };

export function useTranslation(): { t: TFunction } {
  return translation;
}

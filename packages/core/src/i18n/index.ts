import { MESSAGES_EN_US, type MessageCatalog, type MessageKey } from './messages.en-US.ts';
import { MESSAGES_ZH_CN } from './messages.zh-CN.ts';

export { GLOSSARY, type GlossaryTerm } from './glossary.ts';
export type { MessageCatalog, MessageKey } from './messages.en-US.ts';

export const SUPPORTED_LOCALES = ['zh-CN', 'en-US'] as const;
export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const MESSAGES: Record<Locale, MessageCatalog> = {
  'zh-CN': MESSAGES_ZH_CN,
  'en-US': MESSAGES_EN_US,
};

export type TranslationParams = Record<string, string | number>;

/**
 * Normalize raw locale / POSIX LANG / BCP-47 tag to a supported Locale.
 */
export function resolveLocale(raw?: string | null, fallback: Locale = 'en-US'): Locale {
  if (!raw) return fallback;
  const normalized = raw.trim().toLowerCase().replace(/_/g, '-');
  if (normalized.startsWith('zh')) return 'zh-CN';
  if (normalized.startsWith('en')) return 'en-US';
  return fallback;
}

/**
 * Extract sorted unique `{placeholder}` names from a template string (used for parity gates).
 */
export function extractPlaceholders(template: string): string[] {
  const names = new Set<string>();
  const re = /\{([a-zA-Z0-9_]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) !== null) {
    if (match[1]) names.add(match[1]);
  }
  return Array.from(names).sort();
}

/**
 * Translate a strongly typed message key with optional `{param}` interpolation.
 */
export function t(
  key: MessageKey,
  params?: TranslationParams,
  locale: Locale = 'en-US',
): string {
  const template = MESSAGES[locale][key];
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_whole, name: string) => {
    const val = params[name];
    return val === undefined ? `{${name}}` : String(val);
  });
}

export type Translator = (key: MessageKey, params?: TranslationParams) => string;

/**
 * Bind a translator function to a fixed Locale (ideal for CLI sessions, reports, and UI contexts).
 */
export function createTranslator(locale: Locale): Translator {
  return (key, params) => t(key, params, locale);
}

import { createTranslator, resolveLocale, type Locale, type Translator } from '@s3m-transform/core';

export * from './config.ts';
export * from './browserFs.ts';
export * from './browserCodec.ts';
export * from './diffMetrics.ts';

export interface WorkbenchI18nState {
  readonly locale: Locale;
  readonly t: Translator;
}

/**
 * Initialize offline workbench i18n context from browser language or persisted preference.
 */
export function createWorkbenchI18n(preferred?: string | null): WorkbenchI18nState {
  const browserLang =
    typeof navigator !== 'undefined'
      ? (navigator.languages && navigator.languages[0]) || navigator.language
      : undefined;
  const locale = resolveLocale(preferred ?? browserLang, 'zh-CN');
  return { locale, t: createTranslator(locale) };
}

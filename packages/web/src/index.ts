import { createTranslator, resolveLocale, type Locale, type Translator } from '@s3m-transform/core';

export interface WorkbenchI18nState {
  readonly locale: Locale;
  readonly t: Translator;
}

/**
 * Initialize offline workbench i18n context from browser language or persisted preference.
 */
export function createWorkbenchI18n(preferred?: string | null): WorkbenchI18nState {
  const browserLang = typeof navigator !== 'undefined' ? navigator.language : undefined;
  const locale = resolveLocale(preferred ?? browserLang, 'zh-CN');
  return { locale, t: createTranslator(locale) };
}

import { t, type Locale, type MessageKey, type TranslationParams } from '../i18n/index.ts';

export type ErrorCategory = 'io' | 'parse' | 'crs' | 'codec' | 'verify';
export type ErrorSeverity = 'error' | 'warning';

export interface ErrorSpec<C extends string = string> {
  readonly code: C;
  readonly category: ErrorCategory;
  readonly defaultSeverity: ErrorSeverity;
  readonly messageKey: MessageKey;
  readonly hintKey: MessageKey;
}

export const ERROR_CATALOG = {
  E1001: {
    code: 'E1001',
    category: 'io',
    defaultSeverity: 'error',
    messageKey: 'err.E1001.message',
    hintKey: 'err.E1001.hint',
  },
  E1004: {
    code: 'E1004',
    category: 'io',
    defaultSeverity: 'warning',
    messageKey: 'err.E1004.message',
    hintKey: 'err.E1004.hint',
  },
  E1010: {
    code: 'E1010',
    category: 'io',
    defaultSeverity: 'error',
    messageKey: 'err.E1010.message',
    hintKey: 'err.E1010.hint',
  },
  E2001: {
    code: 'E2001',
    category: 'parse',
    defaultSeverity: 'warning',
    messageKey: 'err.E2001.message',
    hintKey: 'err.E2001.hint',
  },
  E2005: {
    code: 'E2005',
    category: 'parse',
    defaultSeverity: 'error',
    messageKey: 'err.E2005.message',
    hintKey: 'err.E2005.hint',
  },
  E2012: {
    code: 'E2012',
    category: 'parse',
    defaultSeverity: 'warning',
    messageKey: 'err.E2012.message',
    hintKey: 'err.E2012.hint',
  },
  E3001: {
    code: 'E3001',
    category: 'crs',
    defaultSeverity: 'warning',
    messageKey: 'err.E3001.message',
    hintKey: 'err.E3001.hint',
  },
  E3004: {
    code: 'E3004',
    category: 'crs',
    defaultSeverity: 'warning',
    messageKey: 'err.E3004.message',
    hintKey: 'err.E3004.hint',
  },
  E4002: {
    code: 'E4002',
    category: 'codec',
    defaultSeverity: 'warning',
    messageKey: 'err.E4002.message',
    hintKey: 'err.E4002.hint',
  },
  E4008: {
    code: 'E4008',
    category: 'codec',
    defaultSeverity: 'error',
    messageKey: 'err.E4008.message',
    hintKey: 'err.E4008.hint',
  },
  E5001: {
    code: 'E5001',
    category: 'verify',
    defaultSeverity: 'error',
    messageKey: 'err.E5001.message',
    hintKey: 'err.E5001.hint',
  },
  E5003: {
    code: 'E5003',
    category: 'verify',
    defaultSeverity: 'error',
    messageKey: 'err.E5003.message',
    hintKey: 'err.E5003.hint',
  },
  E5005: {
    code: 'E5005',
    category: 'verify',
    defaultSeverity: 'error',
    messageKey: 'err.E5005.message',
    hintKey: 'err.E5005.hint',
  },
} as const satisfies Record<string, ErrorSpec>;

export type ErrorCode = keyof typeof ERROR_CATALOG;

export interface DiagnosticRecord {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly message: string;
  readonly hint: string;
  readonly tilePath?: string;
  readonly params?: TranslationParams;
}

export interface TransformErrorOptions {
  readonly params?: TranslationParams;
  readonly tilePath?: string;
  readonly severity?: ErrorSeverity;
  readonly cause?: unknown;
}

/**
 * Structured bilingual domain error with error code, remediation hint, and NDJSON serialization.
 */
export class TransformError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly tilePath?: string;
  readonly params?: TranslationParams;

  constructor(code: ErrorCode, options: TransformErrorOptions = {}) {
    const spec = ERROR_CATALOG[code];
    const defaultMsg = `[${code}] ${t(spec.messageKey, options.params, 'en-US')}`;
    super(defaultMsg, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'TransformError';
    this.code = code;
    this.category = spec.category;
    this.severity = options.severity ?? spec.defaultSeverity;
    this.tilePath = options.tilePath;
    this.params = options.params;
  }

  format(locale: Locale = 'en-US'): DiagnosticRecord {
    const spec = ERROR_CATALOG[this.code];
    return {
      code: this.code,
      category: this.category,
      severity: this.severity,
      message: t(spec.messageKey, this.params, locale),
      hint: t(spec.hintKey, this.params, locale),
      ...(this.tilePath !== undefined ? { tilePath: this.tilePath } : {}),
      ...(this.params !== undefined ? { params: this.params } : {}),
    };
  }

  toJSON(locale: Locale = 'en-US'): DiagnosticRecord {
    return this.format(locale);
  }
}

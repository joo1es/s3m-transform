import { describe, expect, test } from 'bun:test';
import {
  ERROR_CATALOG,
  TransformError,
  type ErrorCode,
} from '../../packages/core/src/errors/index.ts';
import { MESSAGES } from '../../packages/core/src/i18n/index.ts';

describe('structured error code catalog (E1xxx-E5xxx)', () => {
  test('every catalog error code follows E[1-5]xxx format and maps to bilingual i18n keys', () => {
    const codes = Object.keys(ERROR_CATALOG) as ErrorCode[];
    expect(codes.length).toBeGreaterThanOrEqual(10);

    for (const code of codes) {
      expect(code).toMatch(/^E[1-5]\d{3}$/);
      const spec = ERROR_CATALOG[code];
      expect(spec.code).toBe(code);
      expect(['io', 'parse', 'crs', 'codec', 'verify']).toContain(spec.category);
      expect(['error', 'warning']).toContain(spec.defaultSeverity);
      expect(MESSAGES['zh-CN'][spec.messageKey]).toBeDefined();
      expect(MESSAGES['en-US'][spec.messageKey]).toBeDefined();
      expect(MESSAGES['zh-CN'][spec.hintKey]).toBeDefined();
      expect(MESSAGES['en-US'][spec.hintKey]).toBeDefined();
    }
  });

  test('TransformError formats localized diagnostics and machine-readable JSON', () => {
    const err = new TransformError('E5001', {
      params: { deviationCm: '2.45', maxCm: '1.00' },
      tilePath: 'Tile_001/Tile_001.s3mb',
    });

    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('E5001');
    expect(err.category).toBe('verify');
    expect(err.severity).toBe('error');

    const zh = err.format('zh-CN');
    const en = err.format('en-US');
    expect(zh.code).toBe('E5001');
    expect(zh.tilePath).toBe('Tile_001/Tile_001.s3mb');
    expect(zh.message).toContain('2.45');
    expect(en.message).toContain('2.45');
    expect(zh.message).not.toBe(en.message);
    expect(zh.hint.length).toBeGreaterThan(0);
    expect(en.hint.length).toBeGreaterThan(0);

    const json = err.toJSON('en-US');
    expect(json.code).toBe('E5001');
    expect(json.params).toEqual({ deviationCm: '2.45', maxCm: '1.00' });
  });
});

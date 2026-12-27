import { describe, expect, test } from 'bun:test';
import {
  GLOSSARY,
  MESSAGES,
  SUPPORTED_LOCALES,
  createTranslator,
  extractPlaceholders,
  resolveLocale,
  t,
  type MessageKey,
} from '../../packages/core/src/i18n/index.ts';

describe('i18n bilingual infrastructure (zh-CN / en-US)', () => {
  test('supports zh-CN and en-US locales', () => {
    expect(SUPPORTED_LOCALES).toEqual(['zh-CN', 'en-US']);
  });

  test('resolves locale variants and POSIX locale strings deterministically', () => {
    expect(resolveLocale('zh')).toBe('zh-CN');
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
    expect(resolveLocale('zh-Hans-CN')).toBe('zh-CN');
    expect(resolveLocale('zh_CN.UTF-8')).toBe('zh-CN');
    expect(resolveLocale('en')).toBe('en-US');
    expect(resolveLocale('en-US')).toBe('en-US');
    expect(resolveLocale('en_GB.UTF-8')).toBe('en-US');
    expect(resolveLocale(undefined, 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale('fr-FR', 'en-US')).toBe('en-US');
  });

  test('enforces 100% key parity and non-empty values between zh-CN and en-US', () => {
    const zhKeys = Object.keys(MESSAGES['zh-CN']).sort();
    const enKeys = Object.keys(MESSAGES['en-US']).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(zhKeys.length).toBeGreaterThan(20);

    for (const key of zhKeys as MessageKey[]) {
      expect(MESSAGES['zh-CN'][key].trim().length).toBeGreaterThan(0);
      expect(MESSAGES['en-US'][key].trim().length).toBeGreaterThan(0);
    }
  });

  test('enforces 100% interpolation placeholder parity across locales', () => {
    const keys = Object.keys(MESSAGES['en-US']) as MessageKey[];
    for (const key of keys) {
      const zhPlaceholders = extractPlaceholders(MESSAGES['zh-CN'][key]);
      const enPlaceholders = extractPlaceholders(MESSAGES['en-US'][key]);
      expect(zhPlaceholders).toEqual(enPlaceholders);
    }
  });

  test('interpolates parameters cleanly in both locales', () => {
    const zh = t('err.E1001.message', { path: 'cbd.scp' }, 'zh-CN');
    const en = t('err.E1001.message', { path: 'cbd.scp' }, 'en-US');
    expect(zh).toContain('cbd.scp');
    expect(en).toContain('cbd.scp');
    expect(zh).not.toBe(en);

    const tr = createTranslator('en-US');
    expect(tr('cli.app.tagline')).toBe(MESSAGES['en-US']['cli.app.tagline']);
  });

  test('includes standardized GIS/3D bilingual terminology glossary', () => {
    expect(GLOSSARY.length).toBeGreaterThanOrEqual(8);
    for (const entry of GLOSSARY) {
      expect(entry.id.trim().length).toBeGreaterThan(0);
      expect(entry.zh.trim().length).toBeGreaterThan(0);
      expect(entry.en.trim().length).toBeGreaterThan(0);
    }
  });
});

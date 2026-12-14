// Phase 25: interface translations (an English-keyed catalog, Japanese first).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LANGUAGES, catalog, hasTranslation, resolveLanguage, translate, translateMenuLabel } from '../src/shared/i18n';

describe('translations', () => {
  it('picks the language from the setting or the system locale', () => {
    expect(resolveLanguage('ja', 'en-US')).toBe('ja');
    expect(resolveLanguage('en', 'ja-JP')).toBe('en');
    expect(resolveLanguage('auto', 'ja-JP')).toBe('ja');
    expect(resolveLanguage(undefined, 'ja')).toBe('ja');
    expect(resolveLanguage('auto', 'de-DE')).toBe('en');
    expect(LANGUAGES.map((l) => l.id)).toEqual(['en', 'ja']);
  });

  it('translates text, keeping surrounding spaces, "..." and colons', () => {
    expect(translate('ja', 'Cancel')).toBe('キャンセル');
    expect(translate('ja', '  Cancel ')).toBe('  キャンセル ');
    expect(translate('ja', 'Connect...')).toBe('接続...');
    expect(translate('ja', 'Password:')).toBe('パスワード：');
    expect(translate('ja', 'Something nobody wrote')).toBe('Something nobody wrote');
    expect(translate('en', 'Cancel')).toBe('Cancel');
  });

  it('keeps menu access keys as a suffix', () => {
    expect(translateMenuLabel('ja', '&File')).toBe('ファイル(&F)');
    expect(translateMenuLabel('ja', 'T&ransfer')).toBe('転送(&R)');
    expect(translateMenuLabel('ja', 'Quick Connect...')).toBe('クイック接続...');
    expect(translateMenuLabel('en', '&File')).toBe('&File');
  });

  it('covers every menu label', () => {
    const src = readFileSync('src/main/main.ts', 'utf8');
    const start = src.indexOf('function buildMenu()');
    const labels = [...src.slice(start).matchAll(/label: '([^']+)'/g)].map((m) => m[1].replace(/&(\w)/, '$1').replace(/(\.\.\.|…)$/, ''));
    expect(labels.length).toBeGreaterThan(80);
    const missing = [...new Set(labels)].filter((l) => !hasTranslation('ja', l));
    expect(missing).toEqual([]);
  });

  it('covers the main window', () => {
    const html = readFileSync('src/renderer/index.html', 'utf8');
    const titles = [...html.matchAll(/title="([^"]+)"/g)].map((m) => m[1]);
    const missing = titles.filter((t) => translate('ja', t) === t);
    expect(missing.length / titles.length).toBeLessThan(0.25);
  });

  it('has no empty translations', () => {
    for (const [k, v] of Object.entries(catalog('ja'))) {
      expect(v.trim(), k).not.toBe('');
      expect(k.trim(), k).toBe(k);
    }
  });
});

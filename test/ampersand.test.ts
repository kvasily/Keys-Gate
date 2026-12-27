import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TERMINAL } from '../src/shared/types';
import { appearanceOf, normaliseSettings } from '../src/shared/productivity';
import { SCHEMES } from '../src/shared/themes';

const css = readFileSync('src/renderer/styles.css', 'utf8');
// Samples of terminal content keep the terminal's "&".
const TERMINAL_LIKE = ['.scheme', '.scheme-preview', '.hex-view', '.ck-sel', '.look-mini'];

/** Rules that name a monospace font without the app's "&" in front. */
function missing(sheet: string): string[] {
  return [...sheet.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, sel, body]) => !sel.includes('@font-face') && /font(-family)?:[^;]*monospace/.test(body) && !body.includes('var(--amp-mono'))
    .map(([, sel]) => sel.trim());
}

describe('Key’s Ampersand', () => {
  it('is off until it is turned on, and its choice is kept', () => {
    expect(appearanceOf(normaliseSettings({})).keysAmpersand).toBe(false);
    expect(appearanceOf(normaliseSettings({ keysAmpersand: true })).keysAmpersand).toBe(true);
    expect(/:root \{[^}]*\}/.exec(css)?.[0]).not.toContain("'KeysGate Ampersand");
  });

  it('comes with fonts that hold only that character and are shipped', () => {
    const faces = css.match(/@font-face \{[^}]*\}/g) ?? [];
    expect(faces).toHaveLength(3);
    for (const f of faces) {
      expect(f).toContain('unicode-range: U+26;');
      const file = readFileSync(`src/renderer/${/url\('([^']+)'\)/.exec(f)?.[1]}`);
      expect(file.subarray(0, 4).toString()).toBe('wOF2');
    }
    expect(readFileSync('scripts/build.mjs', 'utf8')).toContain("'src/renderer/fonts'");
  });

  it('is used by all app text except samples of terminal content', () => {
    expect(css).toMatch(/:root\.keys-ampersand \{\s*--font-ui: 'KeysGate Ampersand',/);
    expect(missing(css).sort()).toEqual([...TERMINAL_LIKE].sort());
    for (const id of readdirSync('extensions')) {
      let sheet = '';
      try { sheet = readFileSync(`extensions/${id}/style.css`, 'utf8'); } catch { continue; }
      expect(missing(sheet), id).toEqual([]);
    }
  });

  it('stays out of terminals', () => {
    expect(DEFAULT_TERMINAL.fontFamily).not.toContain('Ampersand');
    expect(JSON.stringify(SCHEMES)).not.toContain('Ampersand');
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  brightnessFilter, clampBrightness, copyScheme, forMode, GUIDE_LEGEND, GUIDE_SCHEME_ID, legendColor, SCHEMES, schemeById,
  isLightColor, LARP_SCHEME_ID,
} from '../src/shared/themes';
import { appearanceOf, normaliseSettings } from '../src/shared/productivity';
import { hasTranslation } from '../src/shared/i18n';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts have CRLF

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

describe('new color schemes', () => {
  const added = ['guide', 'harbor', 'ember', 'dusk', 'meadow'];

  it('adds five built-in schemes, each with a full palette', () => {
    for (const id of added) {
      const s = schemeById(id);
      expect(s.id).toBe(id);
      expect(s.ansi).toHaveLength(16);
    }
    expect(new Set(SCHEMES.map((s) => s.id)).size).toBe(SCHEMES.length);
    expect(SCHEMES.at(-1)!.id).toBe(LARP_SCHEME_ID);
  });

  it('marks light schemes as light', () => {
    for (const s of SCHEMES) expect(!!s.light, s.id).toBe(isLightColor(s.background));
  });

  it('keeps text readable on every new scheme, in both of Terminal Guide’s versions', () => {
    const versions = [...added.map((id) => schemeById(id)), forMode(schemeById(GUIDE_SCHEME_ID), true)];
    for (const s of versions) {
      expect(contrast(s.foreground, s.background), s.id).toBeGreaterThan(7);
      // The colors that carry meaning (prompt, folders, links, archives, media, devices) stay readable too.
      for (const i of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) expect(contrast(s.ansi[i], s.background), `${s.id} ${i}`).toBeGreaterThan(3);
    }
  });

  it('gives Terminal Guide clearly different colors for the parts the key names', () => {
    for (const light of [false, true]) {
      const s = forMode(schemeById(GUIDE_SCHEME_ID), light);
      const colors = GUIDE_LEGEND.filter((e) => typeof e.color === 'number').map((e) => legendColor(s, e));
      expect(new Set(colors).size).toBe(colors.length);
      expect(s.legend).toBe(GUIDE_LEGEND);
    }
  });

  it('switches Terminal Guide to its light version in light mode only', () => {
    const guide = schemeById(GUIDE_SCHEME_ID);
    expect(forMode(guide, false)).toBe(guide);
    const light = forMode(guide, true);
    expect(light.background).toBe(guide.lightVersion!.background);
    expect(light.light).toBe(true);
    expect(isLightColor(light.background)).toBe(true);
    // Schemes without a light version are drawn as they are.
    expect(forMode(schemeById('harbor'), true)).toBe(schemeById('harbor'));
  });

  it('does not carry the light version or the key into a custom copy', () => {
    const copy = copyScheme(schemeById(GUIDE_SCHEME_ID), 'Mine', SCHEMES.map((s) => s.id));
    expect(copy.lightVersion).toBeUndefined();
    expect(copy.legend).toBeUndefined();
  });

  it('has the color key in Japanese', () => {
    for (const e of GUIDE_LEGEND) {
      expect(hasTranslation('ja', e.label), e.label).toBe(true);
      expect(hasTranslation('ja', e.tip), e.tip).toBe(true);
    }
    expect(hasTranslation('ja', schemeById(GUIDE_SCHEME_ID).name)).toBe(true);
  });
});

describe('brightness', () => {
  it('keeps brightness within 50-150 percent, 100 when unset or broken', () => {
    expect(clampBrightness(undefined)).toBe(100);
    expect(clampBrightness('80')).toBe(100);
    expect(clampBrightness(NaN)).toBe(100);
    expect(clampBrightness(10)).toBe(50);
    expect(clampBrightness(400)).toBe(150);
    expect(clampBrightness(72.4)).toBe(72);
  });

  it('draws no filter at 100 percent', () => {
    expect(brightnessFilter(100)).toBe('none');
    expect(brightnessFilter(80)).toBe('brightness(0.8)');
    expect(brightnessFilter(125)).toBe('brightness(1.25)');
  });

  it('reads brightness and the color key from settings', () => {
    const s = normaliseSettings({ appBrightness: 70, terminalBrightness: 999, showColorKey: false });
    expect(appearanceOf(s)).toEqual({ scheme: 'slate', ui: 'dark', appBrightness: 70, terminalBrightness: 150, colorKey: false, keysAmpersand: false });
    expect(appearanceOf(normaliseSettings({}))).toMatchObject({ appBrightness: 100, terminalBrightness: 100, colorKey: true });
  });

  it('dims the terminal apart from the rest of the window', () => {
    const css = read('src/renderer/styles.css');
    expect(css).toContain('.term-host, #color-key { filter: var(--term-filter, none); }');
    expect(css).toMatch(/#app > :not\(#main\), #main > :not\(#workspace\), #workspace > :not\(#terminals\):not\(#color-key\), #terminals > :not\(\.term-host\)/);
  });
});

describe('first-run look and the new-to-Linux offer', () => {
  const renderer = read('src/renderer/renderer.ts');
  const look = read('src/renderer/lookChoice.ts');

  it('asks light or dark before the extension offer and the tour, never in kiosk mode', () => {
    const ask = renderer.indexOf('if (!kiosk && shouldAskLook(isFirstRun()))');
    expect(ask).toBeGreaterThan(0);
    expect(ask).toBeLessThan(renderer.indexOf('await firstRunExtensionsDialog(onExtensionInstalled)'));
    expect(ask).toBeLessThan(renderer.indexOf('if (!kiosk && shouldOfferTour())'));
    expect(renderer).toContain("scheme: mode === 'light' ? 'paper' : 'slate'");
  });

  it('offers the Linux look only after an install of the Linux extension, once its dialog has closed', () => {
    expect(renderer).toContain("if (x.manifest.id === 'linux') linuxJustInstalled = true;");
    expect(renderer).toContain("case 'extensions': await extensionsDialog(onExtensionInstalled); return offerLinuxLook();");
    expect(renderer).toMatch(/await firstRunExtensionsDialog\(onExtensionInstalled\);\n\s+await offerLinuxLook\(\);/);
    expect(renderer).toContain('await productivity.setAppearance({ scheme: GUIDE_SCHEME_ID, colorKey: true });');
  });

  it('has all its text in Japanese', () => {
    const texts = [...look.matchAll(/'([A-Z][^'\n]{2,})'/g)].map((m) => m[1])
      .filter((t) => !/^[A-Z_]+$/.test(t) && !t.startsWith('../'));
    expect(texts.length).toBeGreaterThan(8);
    for (const t of texts) expect(hasTranslation('ja', t), t).toBe(true);
    const ui = read('src/renderer/productivityUi.ts') + read('src/renderer/colorKey.ts');
    for (const t of ['App brightness', 'Terminal brightness', 'Back to 100%', 'Follows light or dark mode', 'Color key:',
      'Show the color key under the terminal (for schemes that have one, such as Terminal Guide)', 'Hide the color key (Tools > Appearance shows it again)']) {
      expect(ui).toContain(`'${t}'`);
      expect(hasTranslation('ja', t), t).toBe(true);
    }
  });
});

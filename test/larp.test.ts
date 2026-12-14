import { describe, expect, it } from 'vitest';
import { LarpFeed } from '../src/shared/larp';
import { LARP_SCHEME_ID, normaliseSchemes, schemeById } from '../src/shared/themes';
import { hasTranslation } from '../src/shared/i18n';

describe('LARP mode', () => {
  it('has a built-in green-on-black scheme with its own font', () => {
    const s = schemeById(LARP_SCHEME_ID);
    expect(s.id).toBe('larp');
    expect(s.background).toBe('#000000');
    expect(s.foreground).toBe('#00ff41');
    expect(s.fontFamily).toMatch(/monospace$/);
    expect(s.ansi).toHaveLength(16);
  });

  it('keeps a font on custom schemes copied from it', () => {
    const [copy] = normaliseSchemes([{ ...schemeById(LARP_SCHEME_ID), id: 'custom-1' }]);
    expect(copy.fontFamily).toBe(schemeById(LARP_SCHEME_ID).fontFamily);
  });

  it('streams the same lines for the same seed', () => {
    const a = new LarpFeed(42), b = new LarpFeed(42);
    for (let i = 0; i < 50; i++) expect(a.next()).toEqual(b.next());
  });

  it('only ever names example.net hosts and documentation addresses', () => {
    const feed = new LarpFeed(7);
    const lines = Array.from({ length: 2000 }, () => feed.next());
    const kinds = new Set(lines.map((l) => l.kind));
    expect([...kinds].sort()).toEqual(['alert', 'hex', 'log', 'ok', 'progress']);
    for (const l of lines.filter((x) => x.kind === 'log')) {
      const host = l.text.split(' ').pop()!;
      expect(host).toMatch(/^([a-z]+-[0-9a-f]{4}\.example\.net|(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3})$/);
    }
    for (const l of lines.filter((x) => x.kind === 'progress')) expect(l.text).toMatch(/\[[#.]{20}\]\s+\d{1,3}%$/);
  });

  it('has Japanese text for the menu and screen', () => {
    expect(['LARP Mode', 'Start LARP Mode', 'Simulated output for fun. Nothing here is real. Press Esc to exit.'].filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });
});

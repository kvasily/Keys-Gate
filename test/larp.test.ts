import { describe, expect, it } from 'vitest';
import { LARP_INTRO, LarpFeed, larpSpeed, larpTiming } from '../src/shared/larp';
import { normaliseSettings } from '../src/shared/productivity';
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
    const lines = Array.from({ length: 3000 }, () => feed.next());
    const kinds = new Set(lines.map((l) => l.kind));
    expect([...kinds].sort()).toEqual(['alert', 'header', 'hex', 'log', 'ok', 'progress', 'table']);
    const host = /^([a-z]+-[0-9a-f]{4}\.example\.net|(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3})$/;
    for (const l of lines.filter((x) => x.kind === 'log' || x.kind === 'header' || x.kind === 'table')) {
      // Anything that looks like a host or IPv4 address must be a reserved one.
      for (const m of l.text.match(/[a-z0-9-]+(\.[a-z0-9-]+)+/g) ?? []) {
        if (/\.example\.net$|^\d+(\.\d+){3}$/.test(m)) expect(m).toMatch(host);
        else expect(m).not.toMatch(/\.(com|org|net|io|gov|mil)$/);
      }
      expect(l.text).not.toMatch(/\b(?!192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)\d+\.\d+\.\d+\.\d+\b/);
    }
    for (const l of lines.filter((x) => x.kind === 'progress')) expect(l.text).toMatch(/\[[#.]{20}\]\s+\d{1,3}%$/);
  });

  it('opens with a fixed intro, then generates operations that each start with a header', () => {
    expect(LARP_INTRO.length).toBeGreaterThan(3);
    expect(LARP_INTRO).toContain('>>> ACCESS GRANTED <<<');
    const feed = new LarpFeed(3);
    const lines = Array.from({ length: 1500 }, () => feed.next());
    expect(lines[0].kind).toBe('header');
    lines.forEach((l, i) => { if (l.kind === 'ok' && i + 1 < lines.length) expect(lines[i + 1].kind).toBe('header'); });
    expect(lines.filter((l) => l.kind === 'header').length).toBeGreaterThan(10);
  });

  it('does not loop a fixed script', () => {
    const feed = new LarpFeed(11);
    const lines = Array.from({ length: 500 }, () => feed.next().text);
    expect(new Set(lines).size).toBeGreaterThan(480);
    const a = new LarpFeed(1), b = new LarpFeed(2);
    const ta = Array.from({ length: 50 }, () => a.next().text), tb = Array.from({ length: 50 }, () => b.next().text);
    expect(ta).not.toEqual(tb);
  });

  it('has slow, normal and fast speeds, remembered in settings', () => {
    const slow = larpTiming('slow'), normal = larpTiming('normal'), fast = larpTiming('fast');
    expect(slow.lineDelay).toBeGreaterThan(normal.lineDelay);
    expect(normal.lineDelay).toBeGreaterThan(fast.lineDelay);
    expect(slow.burst).toBeLessThan(fast.burst);
    expect(slow.charDelay).toBeGreaterThan(fast.charDelay);
    expect(larpTiming('bogus')).toEqual(normal);
    expect(larpSpeed(undefined)).toBe('normal');
    expect(normaliseSettings({}).larpSpeed).toBe('normal');
    expect(normaliseSettings({ larpSpeed: 'slow' }).larpSpeed).toBe('slow');
    expect(normaliseSettings({ larpSpeed: 'warp' }).larpSpeed).toBe('normal');
  });

  it('has Japanese text for the menu and screen', () => {
    expect(['LARP Mode', 'Start LARP Mode', 'Speed', 'Slow', 'Normal', 'Fast', 'Simulated output for fun. Nothing here is real. Press Esc to exit.'].filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });
});

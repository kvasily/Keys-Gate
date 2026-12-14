import { describe, expect, it } from 'vitest';
import {
  EscapeStripper, LineStamper, compileKeywords, expandLogPath, findKeywordMatches, normaliseSettings, unescapeSendText, type KeywordRule,
} from '../src/shared/productivity';

describe('unescapeSendText', () => {
  it('expands escapes', () => {
    expect(unescapeSendText('ls -la\\r')).toBe('ls -la\r');
    expect(unescapeSendText('a\\tb\\nc\\e[0m\\\\\\x03')).toBe('a\tb\nc\x1b[0m\\\x03');
    expect(unescapeSendText('no escapes')).toBe('no escapes');
  });
});

describe('expandLogPath', () => {
  it('fills in the template and makes names file-safe', () => {
    const d = new Date(2026, 0, 2, 3, 4, 5);
    expect(expandLogPath('%S-%Y%M%D-%h%m%s.log', 'prod/web:01', 'h', d)).toBe('prod_web_01-20260102-030405.log');
    expect(expandLogPath('%H_100%%.txt', 's', '10.0.0.1', d)).toBe('10.0.0.1_100%.txt');
  });
});

describe('EscapeStripper', () => {
  it('removes CSI, OSC and charset sequences, even split across chunks', () => {
    const s = new EscapeStripper();
    const out = s.push('\x1b[1;32mgre') + s.push('en\x1b[') + s.push('0m \x1b]0;title\x07ok\x1b(B!\r\n');
    expect(out).toBe('green ok!\n');
  });
  it('handles backspace and ST-terminated strings', () => {
    const s = new EscapeStripper();
    expect(s.push('abc\b\bX\x1bP1$r\x1b\\end')).toBe('aXend');
  });
});

describe('LineStamper', () => {
  it('stamps each line once across chunks', () => {
    const st = new LineStamper(() => new Date(2026, 11, 14, 9, 8, 7));
    expect(st.push('one\ntw') + st.push('o\n')).toBe('[2026-12-14 09:08:07] one\n[2026-12-14 09:08:07] two\n');
  });
});

describe('keywords', () => {
  const rules: KeywordRule[] = [
    { id: '1', pattern: 'error', regex: false, caseSensitive: false, color: 'red', enabled: true },
    { id: '2', pattern: 'err\\w+', regex: true, caseSensitive: true, color: 'blue', enabled: true },
    { id: '3', pattern: '(', regex: true, caseSensitive: false, color: 'x', enabled: true },
    { id: '4', pattern: 'ok', regex: false, caseSensitive: false, color: 'green', enabled: false },
    { id: '5', pattern: 'a.b', regex: false, caseSensitive: false, color: 'gray', enabled: true },
  ];
  it('skips invalid and disabled rules and escapes literal patterns', () => {
    expect(compileKeywords(rules)).toHaveLength(3);
  });
  it('finds non-overlapping matches, first rule wins', () => {
    const c = compileKeywords(rules);
    expect(findKeywordMatches('ERROR: errno ok a.b axb', c)).toEqual([
      { start: 0, end: 5, color: 'red' },
      { start: 7, end: 12, color: 'blue' },
      { start: 16, end: 19, color: 'gray' },
    ]);
  });
  it('loads settings with defaults', () => {
    const s = normaliseSettings({ buttons: [{ id: 'b', label: 'x', text: 'y', target: 'all' }] });
    expect(s.buttons).toHaveLength(1);
    expect(s.keywords.length).toBeGreaterThan(0);
    expect(normaliseSettings(null).showButtonBar).toBe(true);
  });
});

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionLogger } from '../src/main/sessionLogger';
import { SettingsStore } from '../src/main/settingsStore';

describe('SessionLogger', () => {
  it('writes plain text with escapes removed, and raw bytes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-log-'));
    const plain = new SessionLogger(join(dir, 'sub', 'plain.log'), { mode: 'plain', timestamps: false, header: '# start\\n' });
    const euro = Buffer.from('\x1b[31m€uro\x1b[0m\r\n');
    plain.write(euro.subarray(0, 7)); // splits the multi-byte character
    plain.write(euro.subarray(7));
    await plain.close();
    expect(readFileSync(join(dir, 'sub', 'plain.log'), 'utf8')).toBe('# start\n€uro\n');

    const raw = new SessionLogger(join(dir, 'raw.log'), { mode: 'raw', timestamps: true });
    raw.write(euro);
    await raw.close();
    expect(readFileSync(join(dir, 'raw.log')).equals(euro)).toBe(true);
  });

  it('adds header, footer and line prefixes, overwrites or appends, pauses, and rolls over at midnight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-log2-'));
    let now = new Date(2026, 11, 13, 23, 59, 58);
    const opts = { mode: 'plain' as const, timestamps: false, header: '>> %S %H %Y-%M-%D\\n', footer: '<< %h:%m\\n', linePrefix: '[%h:%m:%s] ', newFileDaily: true, sessionName: 'web', host: 'w1' };
    const pathFor = (d: Date) => join(dir, `web-${d.getDate()}.log`);
    const log = new SessionLogger(pathFor, opts, () => now);
    log.write(Buffer.from('one\ntw'));
    log.paused = true;
    log.write(Buffer.from('hidden\n'));
    log.paused = false;
    log.write(Buffer.from('o\n'));
    now = new Date(2026, 11, 14, 0, 0, 1);
    log.write(Buffer.from('three\n'));
    await log.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(readFileSync(join(dir, 'web-13.log'), 'utf8')).toBe('>> web w1 2026-12-13\n[23:59:58] one\n[23:59:58] two\n<< 00:00\n');
    expect(readFileSync(join(dir, 'web-14.log'), 'utf8')).toBe('>> web w1 2026-12-14\n[00:00:01] three\n<< 00:00\n');

    const fixed = join(dir, 'fixed.log');
    for (const append of [true, true, false]) {
      const l = new SessionLogger(fixed, { mode: 'plain', timestamps: false, append });
      l.write(Buffer.from(`${append}\n`));
      await l.close();
    }
    expect(readFileSync(fixed, 'utf8')).toBe('false\n');
  });
});

describe('SettingsStore', () => {
  it('round-trips settings and survives a missing file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-set-'));
    const store = new SettingsStore(join(dir, 'settings.json'));
    const s = store.load();
    s.buttons.push({ id: 'b1', label: 'Uptime', text: 'uptime\\r', target: 'current' });
    store.save(s);
    expect(store.load().buttons[0].label).toBe('Uptime');
  });
});

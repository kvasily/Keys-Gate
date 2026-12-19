import { describe, expect, it } from 'vitest';
import { clampDelay, needsPasteConfirm, pasteStats, sendSlowly, slowSendSteps, toTerminalText } from '../src/shared/pasteSend';
import { DEFAULT_BEHAVIOR, normaliseBehavior } from '../src/shared/terminalPrefs';

describe('paste preview', () => {
  it('counts lines without the trailing line break', () => {
    expect(pasteStats('show run\n')).toEqual({ lines: 1, chars: 9 });
    expect(pasteStats('a\r\nb\nc')).toEqual({ lines: 3, chars: 6 });
    expect(pasteStats('')).toEqual({ lines: 0, chars: 0 });
  });
  it('asks for several lines or a long line', () => {
    const p = { confirmMultilinePaste: true, pasteConfirmChars: 10 };
    expect(needsPasteConfirm('ls -la', p)).toBe(false);
    expect(needsPasteConfirm('ls -la\n', p)).toBe(false);
    expect(needsPasteConfirm('ls\npwd', p)).toBe(true);
    expect(needsPasteConfirm('x'.repeat(10), p)).toBe(true);
    expect(needsPasteConfirm('x'.repeat(10), { ...p, pasteConfirmChars: 0 })).toBe(false);
    expect(needsPasteConfirm('ls\npwd', { ...p, confirmMultilinePaste: false })).toBe(false);
  });
  it('turns line breaks into Enter', () => {
    expect(toTerminalText('a\r\nb\nc')).toBe('a\rb\rc');
  });
});

describe('slow send', () => {
  it('sends a line at a time with the line pause between them', () => {
    expect(slowSendSteps('conf t\nhostname R1\nend\n', { lineDelay: 100, charDelay: 0 })).toEqual([
      { text: 'conf t\r', line: 1, wait: 100 },
      { text: 'hostname R1\r', line: 2, wait: 100 },
      { text: 'end\r', line: 3, wait: 0 },
    ]);
    // Without a trailing line break the last line is typed but not entered.
    expect(slowSendSteps('a\nb', { lineDelay: 50, charDelay: 0 }).map((s) => s.text)).toEqual(['a\r', 'b']);
  });
  it('sends a character at a time with a character pause', () => {
    const steps = slowSendSteps('ab\ncd', { lineDelay: 100, charDelay: 5 });
    expect(steps.map((s) => s.text).join('')).toBe('ab\rcd');
    expect(steps.map((s) => s.wait)).toEqual([5, 5, 100, 5, 0]);
  });
  it('keeps blank lines', () => {
    expect(slowSendSteps('a\n\nb', { lineDelay: 1, charDelay: 0 }).map((s) => s.text)).toEqual(['a\r', '\r', 'b']);
  });
  it('writes every piece, waits, and can be stopped', async () => {
    const out: string[] = [];
    const waits: number[] = [];
    const ok = await sendSlowly('1\n2\n3\n', { lineDelay: 20, charDelay: 0 }, {
      write: (t) => { out.push(t); return true; },
      sleep: async (ms) => { waits.push(ms); },
      cancelled: () => false,
    });
    expect(ok).toBe(true);
    expect(out).toEqual(['1\r', '2\r', '3\r']);
    expect(waits).toEqual([20, 20]);

    const sent: string[] = [];
    let stop = false;
    const done = await sendSlowly('1\n2\n3\n', { lineDelay: 20, charDelay: 0 }, {
      write: (t) => { sent.push(t); return true; },
      sleep: async () => { stop = true; },
      cancelled: () => stop,
    });
    expect(done).toBe(false);
    expect(sent).toEqual(['1\r']);
  });
  it('stops when the session goes away', async () => {
    let n = 0;
    const ok = await sendSlowly('a\nb\nc', { lineDelay: 0, charDelay: 0 }, { write: () => ++n < 2, sleep: async () => {}, cancelled: () => false });
    expect(ok).toBe(false);
    expect(n).toBe(2);
  });
  it('keeps delays in range and remembers them in settings', () => {
    expect(clampDelay('250', 0)).toBe(250);
    expect(clampDelay(-1, 7)).toBe(7);
    expect(clampDelay('x', 7)).toBe(7);
    expect(clampDelay(999999, 0)).toBe(10000);
    expect(normaliseBehavior({})).toMatchObject({ pasteConfirmChars: 1000, pasteLineDelay: 200, pasteCharDelay: 0, pasteSlowly: false });
    expect(normaliseBehavior({ pasteLineDelay: 500, pasteSlowly: true, pasteConfirmChars: 0 })).toMatchObject({ pasteLineDelay: 500, pasteSlowly: true, pasteConfirmChars: 0 });
    expect(DEFAULT_BEHAVIOR.confirmMultilinePaste).toBe(true);
  });
});

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TransferController, formatBytes, uniquePath } from '../src/main/transfers';

const hasLrzsz = spawnSync('sh', ['-c', 'command -v sz && command -v rz']).status === 0;

describe('transfer helpers', () => {
  it('picks a free file name', () => {
    const taken = new Set([join('/d', 'a.txt'), join('/d', 'a (1).txt')]);
    expect(uniquePath('/d', 'a.txt', (p) => taken.has(p))).toBe(join('/d', 'a (2).txt'));
    expect(uniquePath('/d', '../../x', () => false)).toBe(join('/d', 'x'));
  });
  it('formats sizes', () => {
    expect([formatBytes(10), formatBytes(2048), formatBytes(3 * 1024 * 1024)]).toEqual(['10 B', '2.0 KB', '3.0 MB']);
  });
  it('holds keyboard input during a transfer, and Ctrl+C cancels', () => {
    const src = mkdtempSync(join(tmpdir(), 'xs-'));
    writeFileSync(join(src, 'a.bin'), 'abc');
    const sent: number[] = [];
    const finished: { ok: boolean; error?: string }[] = [];
    const c = new TransferController({ toTerminal: () => {}, write: (b) => sent.push(...b) }, {
      downloadDir: () => tmpdir(), zmodemAuto: () => true, pickUploads: async () => null, finished: (s) => finished.push(s),
    });
    c.startXmodem('xmodem-send', [join(src, 'a.bin')], { timeoutMs: 60_000 });
    expect(c.busy).toBe(true);
    expect(c.userInput('ls\r')).toBe(true);
    expect(sent).toEqual([]);
    c.userInput('\x03');
    expect(c.busy).toBe(false);
    expect(sent.slice(0, 2)).toEqual([0x18, 0x18]);
    expect(finished).toEqual([expect.objectContaining({ ok: false, error: 'Cancelled.' })]);
  });
  it('passes data straight through when ZMODEM detection is off', () => {
    const shown: number[] = [];
    const c = new TransferController({ toTerminal: (b) => shown.push(...b), write: () => {} }, {
      downloadDir: () => tmpdir(), zmodemAuto: () => false, pickUploads: async () => null,
    });
    c.incoming(Buffer.from('hello'));
    expect(Buffer.from(shown).toString()).toBe('hello');
    expect(c.userInput('x')).toBe(false);
  });
});

/** Runs a command with its stdio wired to a TransferController, as if it ran in the remote shell. */
function remote(cmd: string, args: string[], cwd: string, opts: { pick?: string[]; onStart?: (c: TransferController) => void }) {
  return new Promise<{ shown: string; finished: { ok: boolean; files: string[] }[]; downloads: string }>((resolve, reject) => {
    const downloads = mkdtempSync(join(tmpdir(), 'dl-'));
    let shown = '';
    const finished: { ok: boolean; files: string[] }[] = [];
    const p = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
    const c = new TransferController({ toTerminal: (b) => { shown += Buffer.from(b).toString('latin1'); }, write: (b) => p.stdin.write(b) }, {
      downloadDir: () => downloads, zmodemAuto: () => true, pickUploads: async () => opts.pick ?? null,
      finished: (s) => finished.push(s),
    });
    p.stdout.on('data', (d: Buffer) => c.incoming(d));
    p.on('error', reject);
    p.on('exit', (code) => setTimeout(() => (code === 0 ? resolve({ shown, finished, downloads }) : reject(new Error(`${cmd} exited ${code}: ${shown}`))), 50));
    opts.onStart?.(c);
  });
}

describe.skipIf(!hasLrzsz)('ZMODEM with lrzsz', () => {
  const data = Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 13 + (i >> 9)) & 0xff));

  it('downloads files the remote side sends with sz', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zm-'));
    writeFileSync(join(dir, 'big.bin'), data);
    writeFileSync(join(dir, 'note.txt'), 'note\n');
    const r = await remote('sz', ['big.bin', 'note.txt'], dir, {});
    expect(r.finished).toEqual([expect.objectContaining({ ok: true })]);
    expect(readFileSync(join(r.downloads, 'big.bin')).equals(data)).toBe(true);
    expect(readFileSync(join(r.downloads, 'note.txt'), 'utf8')).toBe('note\n');
    expect(r.shown).toMatch(/ZMODEM: done, 2 files/);
  }, 30_000);

  it('uploads picked files when the remote side runs rz', async () => {
    const src = mkdtempSync(join(tmpdir(), 'zs-'));
    writeFileSync(join(src, 'up.bin'), data);
    const dest = mkdtempSync(join(tmpdir(), 'zd-'));
    const r = await remote('rz', [], dest, { pick: [join(src, 'up.bin')] });
    expect(r.finished[0]).toMatchObject({ ok: true, files: ['up.bin'] });
    expect(readFileSync(join(dest, 'up.bin')).equals(data)).toBe(true);
  }, 30_000);

  it('uploads queued files without asking', async () => {
    const src = mkdtempSync(join(tmpdir(), 'zs-'));
    writeFileSync(join(src, 'q.txt'), 'queued');
    const dest = mkdtempSync(join(tmpdir(), 'zd-'));
    const r = await remote('rz', [], dest, { onStart: (c) => c.zmodemUpload([join(src, 'q.txt')], '') });
    expect(r.finished[0]?.ok).toBe(true);
    expect(readFileSync(join(dest, 'q.txt'), 'utf8')).toBe('queued');
  }, 30_000);

});

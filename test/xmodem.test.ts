import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACK, EOT, NAK, XmodemReceiver, XmodemSender, buildBlock, crc16, decodeHeader, encodeHeader, safeName,
  type SinkFile, type SourceFile, type TransferResult,
} from '../src/main/xmodem';

const hasLrzsz = spawnSync('sh', ['-c', 'command -v sx && command -v rx && command -v sb && command -v rb']).status === 0;

function memSource(name: string, data: Buffer): SourceFile {
  return { name, size: data.length, mtime: 1700000000, read: (o, n) => data.subarray(o, o + n) };
}

function memSinks(): { files: Map<string, Buffer>; open: (h: { name: string }) => SinkFile } {
  const files = new Map<string, Buffer>();
  return {
    files,
    open: (h) => {
      const parts: Buffer[] = [];
      return { path: h.name, write: (b) => parts.push(Buffer.from(b)), close: () => files.set(h.name, Buffer.concat(parts)) };
    },
  };
}

describe('xmodem helpers', () => {
  it('computes CRC-16/XMODEM', () => {
    expect(crc16(Buffer.from('123456789'))).toBe(0x31c3);
  });
  it('builds a padded block', () => {
    const b = buildBlock(1, Buffer.from('hi'), 128, true);
    expect(b.length).toBe(133);
    expect([b[0], b[1], b[2], b[3], b[5]]).toEqual([1, 1, 254, 104, 0x1a]);
  });
  it('round-trips a YMODEM header', () => {
    const h = decodeHeader(encodeHeader({ name: 'dir/report.txt', size: 1234, mtime: 0o1234, mode: 0o644 }));
    expect(h).toEqual({ name: 'report.txt', size: 1234, mtime: 0o1234, mode: 0o644 });
    expect(decodeHeader(encodeHeader(null))).toBeNull();
  });
  it('makes remote names safe', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('C:\\x\\a:b?.txt')).toBe('a_b_.txt');
    expect(safeName('..')).toBe('received.bin');
  });
});

describe('our sender against our receiver', () => {
  for (const protocol of ['xmodem', 'xmodem-1k', 'ymodem'] as const) {
    it(`transfers with ${protocol}`, async () => {
      const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7) & 0xff));
      const sinks = memSinks();
      let rx!: XmodemReceiver, tx!: XmodemSender;
      const results: TransferResult[] = [];
      const finished = new Promise<void>((resolve) => {
        const done = (r: TransferResult) => { results.push(r); if (results.length === 2) resolve(); };
        rx = new XmodemReceiver(protocol, sinks.open, { write: (b) => setImmediate(() => tx.feed(b)), done }, 'x.bin');
        tx = new XmodemSender(protocol, [memSource('a.bin', data)], { write: (b) => setImmediate(() => rx.feed(b)), done });
      });
      tx.start();
      rx.start();
      await finished;
      expect(results.every((r) => r.ok)).toBe(true);
      expect(sinks.files.get(protocol === 'ymodem' ? 'a.bin' : 'x.bin')?.equals(data)).toBe(true);
    });
  }

  it('YMODEM receiver NAKs the first EOT and ACKs the second', () => {
    const out: number[] = [];
    const sinks = memSinks();
    const rx = new XmodemReceiver('ymodem', sinks.open, { write: (b) => out.push(...b), done: () => {} }, 'x', { timeoutMs: 60_000 });
    rx.start();
    rx.feed(buildBlock(0, encodeHeader({ name: 'f', size: 3 }), 128, true, 0));
    rx.feed(buildBlock(1, Buffer.from('abc'), 128, true));
    out.length = 0;
    rx.feed(Uint8Array.of(EOT));
    rx.feed(Uint8Array.of(EOT));
    expect(out.slice(0, 2)).toEqual([NAK, ACK]);
    expect(sinks.files.get('f')?.toString()).toBe('abc');
    rx.cancel();
  });

  it('stops when the other side cancels', async () => {
    const result = await new Promise<TransferResult>((resolve) => {
      const tx = new XmodemSender('xmodem', [memSource('a', Buffer.from('x'))], { write: () => {}, done: resolve });
      tx.start();
      tx.feed(Uint8Array.of(0x18, 0x18));
    });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/cancelled/) });
  });
});

describe.skipIf(!hasLrzsz)('interoperates with lrzsz', () => {
  function run(cmd: string, args: string[], cwd: string, start: (write: (b: Uint8Array) => void) => { feed(b: Uint8Array): void; start(): void }) {
    return new Promise<void>((resolve, reject) => {
      const p = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] });
      const t = start((b) => p.stdin.write(b));
      p.stdout.on('data', (d: Buffer) => t.feed(d));
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
      t.start();
    });
  }
  const data = Buffer.from(Array.from({ length: 70_000 }, (_, i) => (i * 31 + (i >> 8)) & 0xff));

  it('sends XMODEM-1K to rx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xm-'));
    await run('rx', ['-c', 'out.bin'], dir, (write) => new XmodemSender('xmodem-1k', [memSource('out.bin', data)], { write, done: () => {} }));
    // XMODEM pads the last block, so the file may be longer than the original.
    expect(readFileSync(join(dir, 'out.bin')).subarray(0, data.length).equals(data)).toBe(true);
  }, 30_000);

  it('receives XMODEM from sx', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'xm-'));
    writeFileSync(join(dir, 'in.bin'), data);
    const sinks = memSinks();
    let result: TransferResult | undefined;
    await run('sx', ['in.bin'], dir, (write) => new XmodemReceiver('xmodem', sinks.open, { write, done: (r) => { result = r; } }, 'got.bin'));
    expect(result?.ok).toBe(true);
    expect(sinks.files.get('got.bin')?.equals(data)).toBe(true);
  }, 30_000);

  it('sends a YMODEM batch to rb', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ym-'));
    const small = Buffer.from('hello\n');
    await run('rb', [], dir, (write) => new XmodemSender('ymodem', [memSource('one.bin', data), memSource('two.txt', small)], { write, done: () => {} }));
    expect(readdirSync(dir).sort()).toEqual(['one.bin', 'two.txt']);
    expect(readFileSync(join(dir, 'one.bin')).equals(data)).toBe(true);
    expect(readFileSync(join(dir, 'two.txt')).equals(small)).toBe(true);
  }, 30_000);

  it('receives a YMODEM batch from sb', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ym-'));
    writeFileSync(join(dir, 'a.bin'), data);
    writeFileSync(join(dir, 'b.txt'), 'second file\n');
    const sinks = memSinks();
    let result: TransferResult | undefined;
    await run('sb', ['a.bin', 'b.txt'], dir, (write) => new XmodemReceiver('ymodem', sinks.open, { write, done: (r) => { result = r; } }));
    expect(result).toMatchObject({ ok: true, files: ['a.bin', 'b.txt'] });
    expect(sinks.files.get('a.bin')?.equals(data)).toBe(true);
    expect(sinks.files.get('b.txt')?.toString()).toBe('second file\n');
  }, 30_000);
});

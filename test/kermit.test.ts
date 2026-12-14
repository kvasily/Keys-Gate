import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PacketReader, agree, attributeSize, buildPacket, check1, crcKermit, decodeData, decodeParams, encodeData, encodeParams, OUR_PARAMS,
} from '../src/main/kermit';
import { loadPty } from '../src/main/localConnection';
import { TransferController } from '../src/main/transfers';

// Kermit programs need a terminal, so they run on a pty like in a real remote shell.
const pty = process.platform === 'win32' ? null : loadPty();
const has = (cmd: string) => !!pty && spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;

describe('Kermit packets', () => {
  it('computes block checks', () => {
    // CRC-16/KERMIT of "123456789" is 0x2189.
    expect(crcKermit(Buffer.from('123456789'))).toBe(0x2189);
    expect(check1(Buffer.from('#N')).length).toBe(1);
  });
  it('round-trips packets of every check type and length', () => {
    for (const ct of [1, 2, 3]) {
      for (const len of [0, 10, 200, 3000]) {
        const data = Uint8Array.from(Buffer.alloc(len, 'a'));
        const r = new PacketReader();
        r.checkType = ct;
        const noise = Buffer.from('echo junk\r\n');
        const { packets, bad } = r.push(Buffer.concat([noise, buildPacket({ seq: 5, type: 'D', data }, ct)]));
        expect(bad).toBe(0);
        expect(packets).toEqual([{ seq: 5, type: 'D', data }]);
      }
    }
  });
  it('rejects a damaged packet', () => {
    const r = new PacketReader();
    r.checkType = 3;
    const p = buildPacket({ seq: 1, type: 'D', data: Buffer.from('hello') }, 3);
    p[6] ^= 1;
    expect(r.push(p)).toEqual({ packets: [], bad: 1 });
  });
  it('prefixes control, 8-bit and repeated bytes and decodes them back', () => {
    const all = Uint8Array.from([...Array(256).keys(), ...Array(50).fill(7), 0x23, 0x7e, 0x26]);
    for (const a of [{ qctl: 0x23, qbin: null, rept: null }, { qctl: 0x23, qbin: 0x26, rept: 0x7e }]) {
      let out: number[] = [];
      for (let i = 0; i < all.length;) {
        const { data, used } = encodeData(all.subarray(i), a, 90);
        expect(data.length).toBeLessThanOrEqual(90);
        for (const b of data) expect(b >= 32 && b < 127 || (a.qbin === null && b >= 160)).toBe(true);
        out = out.concat([...decodeData(data, a)]);
        i += used;
      }
      expect(Uint8Array.from(out)).toEqual(all);
    }
  });
  it('negotiates the Send-Init parameters', () => {
    const theirs = decodeParams(encodeParams({ ...OUR_PARAMS, chkt: 1, maxlx: 1000 }));
    expect(theirs.maxlx).toBe(1000);
    const a = agree(OUR_PARAMS, theirs);
    expect(a.checkType).toBe(1);
    expect(a.maxData).toBe(999);
    expect(a.rept).toBe(0x7e);
    expect(a.qbin).toBeNull();
    expect(attributeSize(Buffer.from('1$1234'))).toBe(1234);
  });
});

/** Runs a Kermit program with its stdio wired to a TransferController, as if in the remote shell. */
function remote(cmd: string, args: string[], cwd: string, start: (c: TransferController) => void) {
  return new Promise<{ finished: { ok: boolean; files: string[]; error?: string }[]; downloads: string }>((resolve, reject) => {
    const downloads = mkdtempSync(join(tmpdir(), 'kdl-'));
    const finished: { ok: boolean; files: string[]; error?: string }[] = [];
    const p = pty!.spawn(cmd, args, { cwd, cols: 80, rows: 24, encoding: null } as never);
    const c = new TransferController({ toTerminal: () => {}, write: (b) => p.write(Buffer.from(b) as never) }, {
      downloadDir: () => downloads, zmodemAuto: () => false, pickUploads: async () => null, finished: (s) => finished.push(s),
    });
    p.onData((d) => c.incoming(d as unknown as Buffer));
    p.onExit(() => setTimeout(() => resolve({ finished, downloads }), 200));
    void reject;
    start(c);
  });
}

describe.skipIf(!has('gkermit'))('Kermit with gkermit', () => {
  it('receives files sent by gkermit -s', async () => {
    const src = mkdtempSync(join(tmpdir(), 'ks-'));
    const a = randomBytes(70_000);
    writeFileSync(join(src, 'a.bin'), a);
    writeFileSync(join(src, 'b.txt'), 'hello\r\nworld\n');
    const r = await remote('gkermit', ['-q', '-i', '-P', '-s', 'a.bin', 'b.txt'], src, (c) => c.startKermit([], { timeoutMs: 3000 }));
    expect(r.finished).toEqual([expect.objectContaining({ ok: true })]);
    expect(readFileSync(join(r.downloads, 'a.bin'))).toEqual(a);
    expect(readFileSync(join(r.downloads, 'b.txt'), 'latin1')).toBe('hello\r\nworld\n');
  }, 30_000);
  it('sends files to gkermit -r', async () => {
    const src = mkdtempSync(join(tmpdir(), 'ks-'));
    const dest = mkdtempSync(join(tmpdir(), 'kr-'));
    const a = randomBytes(50_000);
    writeFileSync(join(src, 'up.bin'), a);
    writeFileSync(join(src, 'empty.txt'), '');
    const r = await remote('gkermit', ['-q', '-i', '-r'], dest, (c) => c.startKermit([join(src, 'up.bin'), join(src, 'empty.txt')], { timeoutMs: 3000 }));
    expect(r.finished).toEqual([expect.objectContaining({ ok: true, files: ['up.bin', 'empty.txt'] })]);
    expect(readFileSync(join(dest, 'up.bin'))).toEqual(a);
    expect(readFileSync(join(dest, 'empty.txt')).length).toBe(0);
  }, 30_000);
});

describe.skipIf(!has('kermit'))('Kermit with C-Kermit', () => {
  const ck = (args: string) => ['-Y', '-B', '-q', '-C', `set file type binary, set file names literal, set delay 0, ${args}, exit`];
  it('receives a file sent by C-Kermit', async () => {
    const src = mkdtempSync(join(tmpdir(), 'cks-'));
    const a = randomBytes(200_000);
    writeFileSync(join(src, 'big.bin'), a);
    const r = await remote('kermit', ck('send big.bin'), src, (c) => c.startKermit([], { timeoutMs: 3000 }));
    expect(r.finished).toEqual([expect.objectContaining({ ok: true })]);
    expect(readFileSync(join(r.downloads, 'big.bin'))).toEqual(a);
  }, 30_000);
  it('sends a file to C-Kermit', async () => {
    const src = mkdtempSync(join(tmpdir(), 'cks-'));
    const dest = mkdtempSync(join(tmpdir(), 'ckr-'));
    const a = randomBytes(200_000);
    writeFileSync(join(src, 'up.bin'), a);
    const r = await remote('kermit', ck('receive'), dest, (c) => c.startKermit([join(src, 'up.bin')], { timeoutMs: 3000 }));
    expect(r.finished).toEqual([expect.objectContaining({ ok: true })]);
    expect(readFileSync(join(dest, 'up.bin'))).toEqual(a);
  }, 30_000);
});

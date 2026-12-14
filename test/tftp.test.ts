import { spawnSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OP, TftpServer, fromNetascii, parseRequest, resolveInside, toNetascii, type TftpLogEntry } from '../src/main/tftpServer';

const servers: TftpServer[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.stop()); });

async function serve(opts: { allowWrite?: boolean; overwrite?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tftp-'));
  const log: TftpLogEntry[] = [];
  const s = new TftpServer({ root, port: 0, host: '127.0.0.1', allowWrite: !!opts.allowWrite, overwrite: opts.overwrite, timeoutMs: 300, retries: 3 }, (e) => log.push(e));
  servers.push(s);
  const port = await s.start();
  return { root, port, log };
}

function request(op: number, file: string, options: Record<string, string> = {}) {
  const parts = [file, 'octet', ...Object.entries(options).flat()];
  return Buffer.concat([Buffer.from([0, op]), Buffer.from(parts.join('\0') + '\0', 'latin1')]);
}

/** A minimal client: reads a file, with options, and returns the data and any OACK. */
function clientRead(port: number, file: string, options: Record<string, string> = {}) {
  return new Promise<{ data?: Buffer; oack?: string[]; error?: string }>((resolve) => {
    const sock = createSocket('udp4');
    const chunks: Buffer[] = [];
    let oack: string[] | undefined;
    let blk = 512;
    if (options.blksize) blk = Number(options.blksize);
    sock.on('message', (msg, r) => {
      const op = msg.readUInt16BE(0);
      const ack = (n: number, then?: () => void) => sock.send(Buffer.from([0, OP.ACK, n >> 8, n & 0xff]), r.port, r.address, then);
      if (op === OP.ERROR) { sock.close(); return resolve({ error: msg.subarray(4).toString().replace(/\0.*/, '') }); }
      if (op === OP.OACK) {
        oack = msg.subarray(2).toString('latin1').split('\0').filter(Boolean);
        const i = oack.indexOf('blksize');
        if (i >= 0) blk = Number(oack[i + 1]);
        return ack(0);
      }
      if (op === OP.DATA) {
        const n = msg.readUInt16BE(2);
        if (n === chunks.length + 1) chunks.push(msg.subarray(4));
        if (msg.length - 4 < blk) ack(n, () => { sock.close(); resolve({ data: Buffer.concat(chunks), oack }); });
        else ack(n);
      }
    });
    sock.send(request(OP.RRQ, file, options), port, '127.0.0.1');
  });
}

describe('TFTP helpers', () => {
  it('parses requests with options', () => {
    expect(parseRequest(request(OP.RRQ, 'a.bin', { blksize: '1024', tsize: '0' }))).toEqual({
      opcode: OP.RRQ, file: 'a.bin', mode: 'octet', options: { blksize: '1024', tsize: '0' },
    });
    expect(parseRequest(Buffer.from([0, 3, 0, 1]))).toBeNull();
  });
  it('keeps requests inside the served folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'tftp-root-'));
    const outside = mkdtempSync(join(tmpdir(), 'tftp-out-'));
    mkdirSync(join(root, 'cfg'));
    symlinkSync(outside, join(root, 'escape'), 'junction');
    expect(resolveInside(root, '/cfg/a.txt')).toBe(join(root, 'cfg', 'a.txt'));
    expect(resolveInside(root, 'cfg\\a.txt')).toBe(join(root, 'cfg', 'a.txt'));
    expect(resolveInside(root, '../etc/passwd')).toBeNull();
    expect(resolveInside(root, 'cfg/../../x')).toBeNull();
    expect(resolveInside(root, 'C:/Windows/win.ini')).toBeNull();
    expect(resolveInside(root, 'escape/new.txt')).toBeNull();
    expect(resolveInside(root, '/')).toBeNull();
  });
  it('converts netascii both ways', () => {
    const text = Buffer.from('a\nb\rc');
    expect(toNetascii(text).toString('latin1')).toBe('a\r\nb\r\0c');
    expect(fromNetascii(toNetascii(text))).toEqual(text);
  });
});

describe('TFTP server', () => {
  it('serves files with blksize and tsize, across many blocks', async () => {
    const { root, port, log } = await serve();
    const data = randomBytes(1468 * 3); // an exact multiple: ends with an empty block
    writeFileSync(join(root, 'fw.bin'), data);
    const r = await clientRead(port, 'fw.bin', { blksize: '1468', tsize: '0' });
    expect(r.oack).toEqual(['blksize', '1468', 'tsize', String(data.length)]);
    expect(r.data).toEqual(data);
    await new Promise((res) => setTimeout(res, 50));
    expect(log.some((e) => e.kind === 'read' && e.bytes === data.length)).toBe(true);
  });
  it('refuses missing files, paths outside the folder and uploads when they are off', async () => {
    const { port } = await serve();
    expect((await clientRead(port, 'nope.bin')).error).toBe('File not found.');
    expect((await clientRead(port, '../../etc/passwd')).error).toBe('Access denied.');
    const reply = await new Promise<string>((resolve) => {
      const sock = createSocket('udp4');
      sock.on('message', (msg) => { sock.close(); resolve(msg.subarray(4).toString().replace(/\0.*/, '')); });
      sock.send(request(OP.WRQ, 'up.bin'), port, '127.0.0.1');
    });
    expect(reply).toBe('Uploads are turned off on this server.');
  });
});

const hasTftp = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v tftp']).status === 0;

function tftp(port: number, cwd: string, command: string) {
  return new Promise<string>((resolve) => {
    const p = spawn('tftp', ['127.0.0.1', String(port), '-m', 'binary', '-c', ...command.split(' ')], { cwd });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', () => resolve(out));
  });
}

describe.skipIf(!hasTftp)('TFTP server with the tftp-hpa client', () => {
  it('downloads and uploads', async () => {
    const { root, port } = await serve({ allowWrite: true });
    const local = mkdtempSync(join(tmpdir(), 'tftp-cl-'));
    const data = randomBytes(100_000);
    writeFileSync(join(root, 'image.bin'), data);
    await tftp(port, local, 'get image.bin');
    expect(readFileSync(join(local, 'image.bin'))).toEqual(data);
    const up = randomBytes(30_000);
    writeFileSync(join(local, 'running-config'), up);
    await tftp(port, local, 'put running-config');
    await new Promise((res) => setTimeout(res, 100));
    expect(readFileSync(join(root, 'running-config'))).toEqual(up);
    // No temporary files left behind.
    expect(readdirSync(root).sort()).toEqual(['image.bin', 'running-config']);
    // An existing file is not replaced unless overwriting is on.
    const out = await tftp(port, local, 'put running-config');
    expect(out).toMatch(/exists/i);
    expect(existsSync(join(root, 'running-config'))).toBe(true);
  }, 20_000);
});

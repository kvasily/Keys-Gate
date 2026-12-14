// A small TFTP server (RFC 1350, with the blksize, tsize and timeout options of RFC 2347-2349)
// for loading firmware and configs onto network devices. Serves one folder; uploads are off
// unless turned on. Each transfer runs on its own UDP port, as the protocol requires.
// Electron-free.
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import type { TftpLogEntry } from '../shared/api';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export type { TftpLogEntry };

export const OP = { RRQ: 1, WRQ: 2, DATA: 3, ACK: 4, ERROR: 5, OACK: 6 } as const;
export const ERR = { NOT_DEFINED: 0, NOT_FOUND: 1, ACCESS: 2, DISK_FULL: 3, ILLEGAL: 4, UNKNOWN_TID: 5, EXISTS: 6, OPTION: 8 } as const;

export interface TftpOptions {
  root: string;
  port: number;
  /** Address to listen on; empty means all. */
  host?: string;
  allowWrite: boolean;
  /** Replace files that already exist when a device uploads. */
  overwrite?: boolean;
  timeoutMs?: number;
  retries?: number;
}


export interface TftpRequest { opcode: number; file: string; mode: string; options: Record<string, string> }

/** Parses a read or write request: opcode, file NUL, mode NUL, then option NUL value NUL pairs. */
export function parseRequest(msg: Buffer): TftpRequest | null {
  if (msg.length < 4) return null;
  const opcode = msg.readUInt16BE(0);
  if (opcode !== OP.RRQ && opcode !== OP.WRQ) return null;
  const parts = msg.subarray(2).toString('latin1').split('\0');
  if (parts.length < 3 || !parts[0]) return null;
  const options: Record<string, string> = {};
  for (let i = 2; i + 1 < parts.length; i += 2) if (parts[i]) options[parts[i].toLowerCase()] = parts[i + 1];
  return { opcode, file: parts[0], mode: parts[1].toLowerCase(), options };
}

export function errorPacket(code: number, message: string): Buffer {
  return Buffer.concat([Buffer.from([0, OP.ERROR, 0, code]), Buffer.from(message, 'latin1'), Buffer.from([0])]);
}

/**
 * Turns a requested name into a path inside the root, or null if it would leave the root.
 * Leading slashes are dropped and backslashes count as separators, so "/cfg/a.txt" and
 * "cfg\\a.txt" both mean root/cfg/a.txt.
 */
export function resolveInside(root: string, requested: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f]/.test(requested)) return null;
  const rel = requested.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || /^[a-zA-Z]:/.test(rel)) return null;
  const base = resolve(root);
  const full = resolve(base, rel);
  const r = relative(base, full);
  if (!r || r.startsWith('..') || isAbsolute(r)) return null;
  // Follow links (on the file, or the nearest folder that exists) so a link can't lead outside the root.
  if (!existsSync(base)) return null;
  let probe = full;
  while (!existsSync(probe)) probe = dirname(probe);
  const real = realpathSync(probe);
  const realBase = realpathSync(base);
  if (real !== realBase && !real.startsWith(realBase + sep)) return null;
  if (probe === full && real === realBase) return null;
  return full;
}

export function toNetascii(b: Buffer): Buffer {
  const out: number[] = [];
  for (const c of b) {
    if (c === 0x0a) out.push(0x0d, 0x0a);
    else if (c === 0x0d) out.push(0x0d, 0x00);
    else out.push(c);
  }
  return Buffer.from(out);
}

export function fromNetascii(b: Buffer): Buffer {
  const out: number[] = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0x0d && b[i + 1] === 0x0a) { out.push(0x0a); i++; }
    else if (b[i] === 0x0d && b[i + 1] === 0x00) { out.push(0x0d); i++; }
    else out.push(b[i]);
  }
  return Buffer.from(out);
}

const peerName = (r: RemoteInfo) => (r.family === 'IPv6' ? `[${r.address}]:${r.port}` : `${r.address}:${r.port}`);

export class TftpServer {
  private socket: Socket | null = null;
  private readonly transfers = new Set<Transfer>();
  boundPort = 0;

  constructor(private readonly opts: TftpOptions, private readonly log: (e: TftpLogEntry) => void = () => {}) {}

  get running(): boolean { return !!this.socket; }

  start(): Promise<number> {
    if (!existsSync(this.opts.root)) return Promise.reject(new Error(`The folder ${this.opts.root} does not exist.`));
    return new Promise((res, rej) => {
      const host = this.opts.host?.trim() || undefined;
      const s = createSocket(host?.includes(':') ? 'udp6' : 'udp4');
      s.once('error', (err: NodeJS.ErrnoException) => {
        s.close();
        if (err.code === 'EACCES') rej(new Error(`Port ${this.opts.port} needs administrator rights on this system. Choose a port above 1023, or run with the needed rights.`));
        else if (err.code === 'EADDRINUSE') rej(new Error(`Port ${this.opts.port} is already in use by another program.`));
        else rej(err);
      });
      s.bind(this.opts.port, host, () => {
        s.removeAllListeners('error');
        s.on('error', (err) => this.log({ time: Date.now(), peer: '', kind: 'error', message: err.message }));
        s.on('message', (msg, rinfo) => this.request(msg, rinfo));
        this.socket = s;
        this.boundPort = s.address().port;
        this.log({ time: Date.now(), peer: '', kind: 'info', message: `Serving ${this.opts.root} on UDP port ${this.boundPort}${this.opts.allowWrite ? ' (uploads allowed)' : ''}.` });
        res(this.boundPort);
      });
    });
  }

  stop(): void {
    for (const t of this.transfers) t.abort('The server was stopped.');
    this.transfers.clear();
    if (this.socket) {
      this.socket.close();
      this.socket = null;
      this.log({ time: Date.now(), peer: '', kind: 'info', message: 'Stopped.' });
    }
  }

  private request(msg: Buffer, rinfo: RemoteInfo): void {
    const reply = (b: Buffer) => this.socket?.send(b, rinfo.port, rinfo.address);
    const req = parseRequest(msg);
    const peer = peerName(rinfo);
    if (!req) {
      // Stray DATA/ACK to the main port, or garbage.
      reply(errorPacket(ERR.ILLEGAL, 'Not a read or write request.'));
      return;
    }
    const fail = (code: number, message: string) => {
      reply(errorPacket(code, message));
      this.log({ time: Date.now(), peer, kind: 'error', file: req.file, message });
    };
    if (req.mode !== 'octet' && req.mode !== 'netascii') return fail(ERR.ILLEGAL, `Mode ${req.mode} is not supported.`);
    const path = resolveInside(this.opts.root, req.file);
    if (!path) return fail(ERR.ACCESS, 'Access denied.');
    if (req.opcode === OP.WRQ && !this.opts.allowWrite) return fail(ERR.ACCESS, 'Uploads are turned off on this server.');
    if (req.opcode === OP.WRQ && existsSync(path) && !this.opts.overwrite) return fail(ERR.EXISTS, 'The file already exists.');
    if (req.opcode === OP.RRQ && !existsSync(path)) return fail(ERR.NOT_FOUND, 'File not found.');
    const t = new Transfer(req, path, rinfo, this.opts, (e) => this.log({ ...e, time: Date.now(), peer, file: req.file }), () => this.transfers.delete(t));
    this.transfers.add(t);
    t.begin();
  }
}

/** One read or write, on its own socket. */
class Transfer {
  private sock: Socket;
  private blksize = 512;
  private timeoutMs: number;
  private timer: NodeJS.Timeout | null = null;
  private tries = 0;
  private last: Buffer | null = null;
  private block = 0;
  private bytes = 0;
  private done = false;
  private fd: number | null = null;
  private data: Buffer | null = null; // whole file, for netascii reads
  private size = 0;
  private tmpPath = '';
  private lastFull = true;

  constructor(
    private readonly req: TftpRequest,
    private readonly path: string,
    private readonly peer: RemoteInfo,
    private readonly opts: TftpOptions,
    private readonly log: (e: Omit<TftpLogEntry, 'time' | 'peer' | 'file'>) => void,
    private readonly onEnd: () => void,
  ) {
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.sock = createSocket(peer.family === 'IPv6' ? 'udp6' : 'udp4');
    this.sock.on('message', (msg, r) => this.message(msg, r));
    this.sock.on('error', (err) => this.finish(false, err.message));
  }

  begin(): void {
    this.sock.bind(0, () => {
      try {
        if (this.req.opcode === OP.RRQ) this.openRead(); else this.openWrite();
      } catch (err) {
        this.send(errorPacket(ERR.ACCESS, 'Could not open the file.'));
        return this.finish(false, (err as Error).message);
      }
      const oack = this.negotiate();
      if (oack) return this.sendAndWait(oack);
      if (this.req.opcode === OP.RRQ) this.sendNextBlock();
      else this.sendAndWait(Buffer.from([0, OP.ACK, 0, 0]));
    });
  }

  abort(reason: string): void {
    this.send(errorPacket(ERR.NOT_DEFINED, reason));
    this.finish(false, reason);
  }

  private openRead(): void {
    const fd = openSync(this.path, 'r');
    const st = fstatSync(fd);
    if (!st.isFile()) { closeSync(fd); throw new Error('Not a file.'); }
    if (this.req.mode === 'netascii') {
      closeSync(fd);
      this.data = toNetascii(readFileSync(this.path));
      this.size = this.data.length;
    } else {
      this.fd = fd;
      this.size = st.size;
    }
  }

  private openWrite(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    // Write to a temporary name and rename at the end, so a failed upload leaves nothing behind.
    this.tmpPath = join(dirname(this.path), `.${Date.now()}-${Math.random().toString(36).slice(2)}.tftp-part`);
    this.fd = openSync(this.tmpPath, 'wx');
  }

  /** Answers the options we understand; returns the OACK packet, or null if none were asked for. */
  private negotiate(): Buffer | null {
    const o = this.req.options;
    const out: string[] = [];
    if (o.blksize) {
      const n = Math.min(Math.max(Number(o.blksize) || 512, 8), 65464);
      // Stay under a typical Ethernet MTU unless the client asks for less.
      this.blksize = Math.min(n, 1468);
      out.push('blksize', String(this.blksize));
    }
    if (o.timeout) {
      const n = Number(o.timeout);
      if (n >= 1 && n <= 255) { this.timeoutMs = n * 1000; out.push('timeout', String(n)); }
    }
    if (o.tsize !== undefined) {
      if (this.req.opcode === OP.RRQ) out.push('tsize', String(this.size));
      else out.push('tsize', o.tsize);
    }
    if (!out.length) return null;
    return Buffer.concat([Buffer.from([0, OP.OACK]), Buffer.from(out.join('\0') + '\0', 'latin1')]);
  }

  private send(b: Buffer): void {
    try { this.sock.send(b, this.peer.port, this.peer.address); } catch { /* closed */ }
  }

  private sendAndWait(b: Buffer): void {
    this.last = b;
    this.tries = 0;
    this.send(b);
    this.arm();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.done) return;
      if (++this.tries > (this.opts.retries ?? 5)) {
        // After the final ACK of an upload the client sends nothing more: that is success.
        if (this.req.opcode === OP.WRQ && !this.lastFull) return this.finish(true);
        return this.finish(false, 'The client stopped responding.');
      }
      if (this.last) this.send(this.last);
      this.arm();
    }, this.timeoutMs);
  }

  private readBlock(n: number): Buffer {
    const offset = (n - 1) * this.blksize;
    const len = Math.max(0, Math.min(this.blksize, this.size - offset));
    if (this.data) return this.data.subarray(offset, offset + len);
    const buf = Buffer.alloc(len);
    const got = len ? readSync(this.fd!, buf, 0, len, offset) : 0;
    return buf.subarray(0, got);
  }

  private sendNextBlock(): void {
    this.block++;
    const payload = this.readBlock(this.block);
    this.lastFull = payload.length === this.blksize;
    const head = Buffer.from([0, OP.DATA, (this.block >> 8) & 0xff, this.block & 0xff]);
    this.sendAndWait(Buffer.concat([head, payload]));
  }

  private message(msg: Buffer, r: RemoteInfo): void {
    if (this.done) {
      // The client didn't get our final ACK and sent its last block again.
      if (this.req.opcode === OP.WRQ && this.last && msg.length >= 4 && msg.readUInt16BE(0) === OP.DATA) this.send(this.last);
      return;
    }
    if (r.address !== this.peer.address || r.port !== this.peer.port) {
      this.sock.send(errorPacket(ERR.UNKNOWN_TID, 'Unknown transfer ID.'), r.port, r.address);
      return;
    }
    if (msg.length < 4) return;
    const op = msg.readUInt16BE(0);
    const n = msg.readUInt16BE(2);
    if (op === OP.ERROR) return this.finish(false, `The client stopped: ${msg.subarray(4).toString('latin1').replace(/\0.*$/, '') || `error ${n}`}`);
    if (this.req.opcode === OP.RRQ) {
      if (op !== OP.ACK || n !== (this.block & 0xffff)) return; // duplicate or stale ACK: wait for the timer
      if (this.block > 0) this.bytes += Math.min(this.blksize, Math.max(0, this.size - (this.block - 1) * this.blksize));
      if (this.block > 0 && !this.lastFull) return this.finish(true);
      return this.sendNextBlock();
    }
    // Upload.
    if (op !== OP.DATA) return;
    const expected = (this.block + 1) & 0xffff;
    if (n !== expected) {
      // A repeat of the previous block: our ACK was lost.
      if (n === (this.block & 0xffff) && this.last) this.send(this.last);
      return;
    }
    const payload = msg.subarray(4);
    if (payload.length > this.blksize) return this.abort('Block too large.');
    try {
      writeSync(this.fd!, this.req.mode === 'netascii' ? fromNetascii(payload) : payload);
    } catch (err) {
      this.send(errorPacket(ERR.DISK_FULL, 'Could not write the file.'));
      return this.finish(false, (err as Error).message);
    }
    this.block++;
    this.bytes += payload.length;
    this.lastFull = payload.length === this.blksize;
    const ack = Buffer.from([0, OP.ACK, (n >> 8) & 0xff, n & 0xff]);
    if (!this.lastFull) {
      this.send(ack);
      this.last = ack;
      return this.finish(true);
    }
    this.sendAndWait(ack);
  }

  private finish(ok: boolean, error?: string): void {
    if (this.done) return;
    this.done = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.fd !== null) { try { closeSync(this.fd); } catch { /* already closed */ } this.fd = null; }
    if (this.req.opcode === OP.WRQ && this.tmpPath) {
      try {
        if (ok) renameSync(this.tmpPath, this.path); else unlinkSync(this.tmpPath);
      } catch (err) {
        ok = false;
        error = (err as Error).message;
      }
    }
    // Keep the socket briefly so a lost final ACK can be answered again.
    setTimeout(() => { try { this.sock.close(); } catch { /* closed */ } }, ok && this.req.opcode === OP.WRQ ? this.timeoutMs : 0).unref();
    const kind = ok ? (this.req.opcode === OP.RRQ ? 'read' : 'write') : 'error';
    const verb = this.req.opcode === OP.RRQ ? 'Sent' : 'Received';
    this.log({ kind, bytes: this.bytes, message: ok ? `${verb} ${this.bytes} bytes.` : `${verb === 'Sent' ? 'Download' : 'Upload'} failed: ${error}` });
    this.onEnd();
  }
}

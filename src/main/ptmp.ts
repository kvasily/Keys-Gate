// A client for the protocol Packet Tracer speaks to outside applications on its IPC port
// (39000 by default). Written from the published PTMP specification and the IPC API
// reference. Frames are "<byte length as ASCII digits>\0<body>"; the body is
// NUL-terminated text fields. After a text-encoded negotiation the client signs in as a
// registered application (MD5 challenge and response), then makes IPC calls: a chain of
// methods from a root object, such as network > getDevice("R1") > getCommandLine > getPrompt.
// Electron-free, so it can be tested against a fake server.
import { createHash, randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import type { PtDevice } from '../shared/packetTracer';

/** Message types (PTMP spec): negotiation, sign-in, keep-alive, disconnect and IPC. */
export const MSG = {
  NEGOTIATE: 0, NEGOTIATED: 1, AUTH_REQUEST: 2, AUTH_CHALLENGE: 3, AUTH_RESPONSE: 4, AUTH_STATUS: 5,
  KEEP_ALIVE: 6, DISCONNECT: 7, CALL: 100, CALL_ERROR: 101, CALL_RESULT: 102, EVENT: 103, SUBSCRIBE: 104,
} as const;

/** Value type codes in IPC calls, results and events. */
export const T = {
  VOID: 0, BYTE: 1, BOOL: 2, SHORT: 3, INT: 4, LONG: 5, FLOAT: 6, DOUBLE: 7, STRING: 8, QSTRING: 9,
  IPV4: 10, IPV6: 11, MAC: 12, UUID: 13, PAIR: 14, VECTOR: 15, DATA: 16,
} as const;

export type Arg = [code: number, value: string | number | boolean];
export interface Step { name: string; args?: Arg[] }
export type Value = string | number | boolean | null | Uint8Array | Value[] | { [k: string]: Value };

export interface PtEvent { className: string; objectId: string; name: string; args: Value[] }

const MAX_FRAME = 16 * 1024 * 1024;

export function encodeFrame(fields: (string | number | boolean)[]): Buffer {
  const parts = fields.map((f) => {
    const s = typeof f === 'boolean' ? String(f) : String(f);
    if (s.includes('\0')) throw new Error('A Packet Tracer message cannot contain NUL characters.');
    return s;
  });
  const body = Buffer.from(parts.map((p) => p + '\0').join(''), 'utf8');
  return Buffer.concat([Buffer.from(`${body.length}\0`, 'ascii'), body]);
}

/** Splits a byte stream into frame bodies. */
export class FrameReader {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Buffer[] = [];
    for (;;) {
      const nul = this.buf.indexOf(0);
      if (nul < 0) {
        if (this.buf.length > 12) throw new Error('Packet Tracer sent a malformed message header.');
        break;
      }
      const head = this.buf.subarray(0, nul).toString('ascii');
      if (!/^\d{1,12}$/.test(head)) throw new Error('Packet Tracer sent a malformed message header.');
      const len = Number(head);
      if (len < 1 || len > MAX_FRAME) throw new Error('Packet Tracer sent a message that is too large.');
      if (this.buf.length < nul + 1 + len) break;
      out.push(Buffer.from(this.buf.subarray(nul + 1, nul + 1 + len)));
      this.buf = this.buf.subarray(nul + 1 + len);
    }
    return out;
  }
}

/** Reads NUL-terminated tokens and typed values from a frame body. */
export class Cursor {
  pos = 0;
  constructor(private readonly data: Buffer) {}

  get done(): boolean { return this.pos >= this.data.length; }

  token(): string {
    const end = this.data.indexOf(0, this.pos);
    if (end < 0) throw new Error('Packet Tracer sent an unterminated field.');
    const s = this.data.subarray(this.pos, end).toString('utf8');
    this.pos = end + 1;
    return s;
  }

  value(code?: number, depth = 0): Value {
    if (depth > 32) throw new Error('Packet Tracer sent a value nested too deeply.');
    const kind = code ?? Number(this.token());
    if (kind === T.VOID) return null;
    if (kind === T.PAIR) return [this.value(undefined, depth + 1), this.value(undefined, depth + 1)];
    if (kind === T.VECTOR) {
      const element = Number(this.token());
      const count = Number(this.token());
      if (!(count >= 0 && count <= 1_000_000)) throw new Error('Packet Tracer sent a bad list length.');
      if (element === T.BYTE) {
        const bytes = this.data.subarray(this.pos, this.pos + count);
        this.pos += count;
        return new Uint8Array(bytes);
      }
      return Array.from({ length: count }, () => this.value(element, depth + 1));
    }
    if (kind === T.DATA) {
      const name = this.token();
      if (name === 'CommandHistory') return { history: this.value(undefined, depth + 1), maxCount: this.value(undefined, depth + 1) };
      throw new Error(`Packet Tracer sent a value of a type this app doesn't read (${name}).`);
    }
    if (!(kind >= 1 && kind <= 13)) throw new Error(`Packet Tracer sent an unknown value type (${kind}).`);
    const text = this.token();
    if (kind === T.BOOL) return text === 'true';
    if (kind === T.BYTE || kind === T.SHORT || kind === T.INT || kind === T.LONG || kind === T.FLOAT || kind === T.DOUBLE) return Number(text);
    return text;
  }
}

/** The digest Packet Tracer expects for a sign-in challenge: uppercase hex MD5 of challenge + key. */
export function authDigest(challenge: string, key: string): string {
  // MD5 is what the protocol specifies for this challenge and response.
  return createHash('md5').update(challenge + key, 'utf8').digest('hex').toUpperCase();
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14);

export interface PtmpCredentials { appId: string; key: string; /** Packet Tracer's version, such as 9.0.1, when known. */ ptVersion?: string }

/** The version field of the negotiation. Packet Tracer 9.0.1 is known to take its own build here. */
export function versionField(v?: string): string {
  if (!v) return '';
  return `:PTVER${v === '9.0.1' ? '9.0.1.0858' : v.split('.').length === 3 ? `${v}.0000` : v}`;
}

/** One signed-in connection. Calls are answered in order; events arrive through onEvent. */
export class PtmpClient {
  private readonly reader = new FrameReader();
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (v: Value) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private waiter: { resolve: (f: Buffer) => void; reject: (e: Error) => void } | null = null;
  private backlog: Buffer[] = [];
  private closed = false;
  onEvent: (e: PtEvent) => void = () => {};
  onClose: (reason: string) => void = () => {};

  constructor(private readonly sock: Duplex, private readonly timeoutMs = 15000) {
    sock.on('data', (chunk: Buffer) => {
      let frames: Buffer[];
      try { frames = this.reader.push(chunk); } catch (e) { this.fail((e as Error).message); return; }
      for (const f of frames) this.frame(f);
    });
    sock.on('close', () => this.fail('Packet Tracer closed the connection.'));
    sock.on('error', (e: Error) => this.fail(e.message));
  }

  private send(fields: (string | number | boolean)[]): void {
    if (!this.closed) this.sock.write(encodeFrame(fields));
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(reason)); }
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.reject(new Error(reason)); }
    this.pending.clear();
    this.onClose(reason);
  }

  /** The next frame during the handshake. */
  private next(): Promise<Buffer> {
    const ready = this.backlog.shift();
    if (ready) return Promise.resolve(ready);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new Error('Packet Tracer did not answer. Is it running, with IPC turned on?')); }, this.timeoutMs);
      this.waiter = { resolve: (f) => { clearTimeout(timer); resolve(f); }, reject: (e) => { clearTimeout(timer); reject(e); } };
    });
  }

  private frame(f: Buffer): void {
    if (this.handshaking) {
      if (this.waiter) { const w = this.waiter; this.waiter = null; w.resolve(f); } else this.backlog.push(f);
      return;
    }
    const c = new Cursor(f);
    const type = Number(c.token());
    try {
      if (type === MSG.KEEP_ALIVE) { this.send([MSG.KEEP_ALIVE]); return; }
      if (type === MSG.DISCONNECT) { this.fail(c.done ? 'Packet Tracer ended the connection.' : `Packet Tracer ended the connection: ${c.token() || 'no reason given'}`); return; }
      if (type === MSG.EVENT) {
        c.token(); // event marker
        const className = c.token();
        const objectId = c.token();
        const name = c.token();
        const args: Value[] = [];
        while (!c.done) {
          const kind = Number(c.token());
          if (kind === T.VOID) break;
          args.push(c.value(kind));
        }
        this.onEvent({ className, objectId, name, args });
        return;
      }
      if (type === MSG.CALL_RESULT || type === MSG.CALL_ERROR) {
        const id = Number(c.token());
        const p = this.pending.get(id);
        if (!p) return;
        this.pending.delete(id);
        clearTimeout(p.timer);
        if (type === MSG.CALL_ERROR) {
          const parts: string[] = [];
          while (!c.done) parts.push(c.token());
          p.reject(new Error(parts.filter(Boolean).join(': ') || 'Packet Tracer refused the request.'));
        } else p.resolve(c.done ? null : c.value());
        return;
      }
    } catch (e) {
      this.fail((e as Error).message);
    }
  }

  private handshaking = false;

  /** Negotiates (text, no encryption or compression, MD5 sign-in) and signs in. */
  async signIn(cred: PtmpCredentials): Promise<{ version: string }> {
    this.handshaking = true;
    try {
      this.send([MSG.NEGOTIATE, 'PTMP', 1, `{${randomUUID()}}`, 1, 1, 1, 4, stamp(), 0, versionField(cred.ptVersion)]);
      const neg = new Cursor(await this.next());
      if (Number(neg.token()) !== MSG.NEGOTIATED || neg.token() !== 'PTMP') throw new Error('This port does not speak the Packet Tracer protocol.');
      const fields: string[] = [];
      while (!neg.done) fields.push(neg.token());
      const version = (fields.find((f) => f.startsWith(':PTVER')) ?? '').slice(6);
      this.send([MSG.AUTH_REQUEST, cred.appId]);
      const ch = new Cursor(await this.next());
      const t = Number(ch.token());
      if (t === MSG.DISCONNECT) throw new Error(`Packet Tracer does not know Key’s Gate yet. Pair them first (Tools > Packet Tracer > Pair with Packet Tracer).`);
      if (t !== MSG.AUTH_CHALLENGE) throw new Error('Packet Tracer did not accept the sign-in request.');
      this.send([MSG.AUTH_RESPONSE, cred.appId, authDigest(ch.token(), cred.key), '']);
      const st = new Cursor(await this.next());
      if (Number(st.token()) !== MSG.AUTH_STATUS || st.token() !== 'true') {
        throw new Error('Packet Tracer turned down the sign-in. Pair Key’s Gate with Packet Tracer again (Tools > Packet Tracer > Pair with Packet Tracer).');
      }
      return { version };
    } finally {
      this.handshaking = false;
      // Anything that arrived with the last handshake frame is handled now.
      for (const f of this.backlog.splice(0)) this.frame(f);
    }
  }

  /** Calls a chain of methods, starting from a root object such as "network" or "appWindow". */
  call(...steps: (string | Step)[]): Promise<Value> {
    if (this.closed) return Promise.reject(new Error('Not connected to Packet Tracer.'));
    const id = ++this.seq;
    const fields: (string | number | boolean)[] = [MSG.CALL, id];
    for (const s of steps) {
      const step = typeof s === 'string' ? { name: s } : s;
      fields.push(step.name);
      for (const [code, value] of step.args ?? []) fields.push(code, value);
      fields.push(T.VOID);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Packet Tracer did not answer in time.')); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(fields);
    });
  }

  /** Turns an event of an object on or off, such as TerminalLine outputWritten. */
  subscribe(className: string, objectId: string, event: string, on = true): void {
    this.send([MSG.SUBSCRIBE, className, objectId, event, on]);
  }

  close(): void {
    if (!this.closed) this.send([MSG.DISCONNECT, '']);
    this.fail('Disconnected.');
    this.sock.end();
  }
}

// ---------- helpers for the calls the terminal needs ----------

export const qstr = (s: string): Arg => [T.QSTRING, s];
export const str = (s: string): Arg => [T.STRING, s];
export const int = (n: number): Arg => [T.INT, n];
export const byte = (n: number): Arg => [T.BYTE, n];

/** Packet Tracer's device types that have an IOS command line. */
export const CLI_DEVICE_TYPES: Record<number, string> = {
  0: 'Router', 1: 'Switch', 16: 'Multilayer switch', 17: 'Multilayer switch', 27: 'Firewall (ASA)', 7: 'Access point', 11: 'Wireless router', 41: 'Wireless LAN controller', 33: 'Access point',
};
/** End devices with a command prompt (PCs, servers, laptops). */
export const PROMPT_DEVICE_TYPES = new Set([8, 9, 18, 19]);

export type { PtDevice } from '../shared/packetTracer';

/** The calls that reach a device's own terminal: its IOS command line, or a PC's command prompt. */
export const lineOf = (type: number): string => (PROMPT_DEVICE_TYPES.has(type) ? 'getCommandPrompt' : 'getCommandLine');

/** A stable id for a device: its own object id, or else its terminal line's. Empty if neither answers. */
async function deviceId(c: PtmpClient, at: Step, type: number): Promise<string> {
  for (const tail of [['getObjectUuid'], [lineOf(type), 'getObjectUuid']]) {
    try {
      const v = await c.call('network', at, ...tail);
      if (v) return String(v);
    } catch { /* try the next way */ }
  }
  return '';
}

export async function listDevices(c: PtmpClient): Promise<PtDevice[]> {
  const count = Number(await c.call('network', 'getDeviceCount'));
  const out: PtDevice[] = [];
  for (let i = 0; i < count; i++) {
    const at: Step = { name: 'getDeviceAt', args: [int(i)] };
    const [name, model, type] = await Promise.all([c.call('network', at, 'getName'), c.call('network', at, 'getModel'), c.call('network', at, 'getType')]);
    const t = Number(type);
    out.push({ name: String(name), model: String(model), type: t, id: await deviceId(c, at, t) });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** Renames a device in Packet Tracer and returns the name it now has. */
export async function renameDevice(c: PtmpClient, from: string, to: string): Promise<string> {
  const dev: Step = { name: 'getDevice', args: [qstr(from)] };
  await c.call('network', dev, { name: 'setName', args: [qstr(to)] });
  return String(await c.call('network', { name: 'getDevice', args: [qstr(to)] }, 'getName'));
}

/** Arrow keys for TerminalLine.enterChar, which takes (ascii, special) with ascii 0 for a special key. */
export const SPECIAL = { NONE: 0, RIGHT: 1, LEFT: 2, UP: 3, DOWN: 4 } as const;

/** Turns what the user typed (xterm input, with escape sequences) into enterChar calls. */
export function keysToChars(data: string): [ascii: number, special: number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < data.length; i++) {
    const rest = data.slice(i);
    const arrow = /^\x1b(?:\[|O)([ABCD])/.exec(rest);
    if (arrow) {
      out.push([0, { A: SPECIAL.UP, B: SPECIAL.DOWN, C: SPECIAL.RIGHT, D: SPECIAL.LEFT }[arrow[1] as 'A']]);
      i += arrow[0].length - 1;
      continue;
    }
    const seq = /^\x1b\[[0-9;]*[~A-Za-z]/.exec(rest);
    if (seq) { i += seq[0].length - 1; continue; } // other keys (Home, Delete, F-keys): not supported there
    const code = data.charCodeAt(i);
    if (code === 0x7f) out.push([8, 0]); // Backspace
    else if (code === 10) out.push([13, 0]);
    else if (code < 128) out.push([code, 0]);
    else out.push([63, 0]); // the simulated CLI takes ASCII only
  }
  return out;
}

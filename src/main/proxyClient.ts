// Client side of the SOCKS4/4a, SOCKS5 and HTTP CONNECT proxy handshakes.
// Electron-free; each function takes a connected socket to the proxy and resolves once the
// proxy has opened the tunnel, leaving the socket ready to carry the real protocol.
import { isIP } from 'node:net';
import type { Duplex } from 'node:stream';

/** Reads exact byte counts from a stream during a handshake, then hands the stream back untouched. */
class HandshakeReader {
  private buf = Buffer.alloc(0);
  private waiter: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  private failure: Error | null = null;
  private readonly onData = (d: Buffer) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); };
  private readonly onEnd = () => this.fail(new Error('The proxy closed the connection.'));
  private readonly onError = (e: Error) => this.fail(e);

  constructor(private readonly sock: Duplex) {
    sock.on('data', this.onData);
    sock.on('end', this.onEnd);
    sock.on('close', this.onEnd);
    sock.on('error', this.onError);
  }

  read(n: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      this.waiter = { n, resolve, reject };
      this.pump();
    });
  }

  /** Reads up to and including the first occurrence of `marker`. */
  async readUntil(marker: string, limit = 16384): Promise<Buffer> {
    for (;;) {
      const i = this.buf.indexOf(marker);
      if (i >= 0) return this.read(i + marker.length);
      if (this.buf.length > limit) throw new Error('The proxy sent an oversized reply.');
      await this.read(this.buf.length + 1).then((b) => { this.buf = Buffer.concat([b, this.buf]); });
    }
  }

  /** Stops listening and puts back any bytes that arrived after the handshake. */
  release(): void {
    this.sock.off('data', this.onData);
    this.sock.off('end', this.onEnd);
    this.sock.off('close', this.onEnd);
    this.sock.off('error', this.onError);
    if (this.buf.length) this.sock.unshift(this.buf);
    this.buf = Buffer.alloc(0);
  }

  private pump(): void {
    if (this.waiter && this.buf.length >= this.waiter.n) {
      const { n, resolve } = this.waiter;
      this.waiter = null;
      const out = this.buf.subarray(0, n);
      this.buf = this.buf.subarray(n);
      resolve(out);
    }
  }

  private fail(e: Error): void {
    this.failure ??= e;
    if (this.waiter) { this.waiter.reject(e); this.waiter = null; }
  }
}

export interface ProxyTarget {
  host: string;
  port: number;
  username?: string;
  password?: string;
}

const SOCKS5_ERRORS: Record<number, string> = {
  1: 'general failure', 2: 'connection not allowed by ruleset', 3: 'network unreachable', 4: 'host unreachable',
  5: 'connection refused', 6: 'TTL expired', 7: 'command not supported', 8: 'address type not supported',
};

export async function socks5Connect(sock: Duplex, t: ProxyTarget): Promise<void> {
  const r = new HandshakeReader(sock);
  try {
    const methods = t.username ? [0x00, 0x02] : [0x00];
    sock.write(Buffer.from([0x05, methods.length, ...methods]));
    const [ver, method] = await r.read(2);
    if (ver !== 0x05) throw new Error('The proxy is not a SOCKS5 server.');
    if (method === 0x02) {
      const u = Buffer.from(t.username ?? '', 'utf8');
      const p = Buffer.from(t.password ?? '', 'utf8');
      if (u.length > 255 || p.length > 255) throw new Error('Proxy username or password is too long.');
      sock.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
      const [, status] = await r.read(2);
      if (status !== 0x00) throw new Error('The proxy rejected the username or password.');
    } else if (method !== 0x00) {
      throw new Error(t.username ? 'The proxy does not accept any offered login method.' : 'The proxy requires a username and password.');
    }
    sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), encodeAddress(t.host), port16(t.port)]));
    const head = await r.read(4);
    if (head[1] !== 0x00) throw new Error(`The proxy could not connect: ${SOCKS5_ERRORS[head[1]] ?? `error ${head[1]}`}.`);
    const atyp = head[3];
    const addrLen = atyp === 0x01 ? 4 : atyp === 0x04 ? 16 : (await r.read(1))[0];
    await r.read(addrLen + 2);
  } finally {
    r.release();
  }
}

export async function socks4Connect(sock: Duplex, t: ProxyTarget): Promise<void> {
  const r = new HandshakeReader(sock);
  try {
    const user = Buffer.from((t.username ?? '') + '\0', 'utf8');
    const v4 = isIP(t.host) === 4;
    // SOCKS4a: IP 0.0.0.1 tells the proxy to resolve the hostname sent after the user id.
    const ip = v4 ? Buffer.from(t.host.split('.').map(Number)) : Buffer.from([0, 0, 0, 1]);
    const parts = [Buffer.from([0x04, 0x01]), port16(t.port), ip, user];
    if (!v4) parts.push(Buffer.from(t.host + '\0', 'utf8'));
    sock.write(Buffer.concat(parts));
    const reply = await r.read(8);
    if (reply[1] !== 0x5a) throw new Error(`The SOCKS4 proxy refused the connection (code ${reply[1]}).`);
  } finally {
    r.release();
  }
}

export async function httpConnect(sock: Duplex, t: ProxyTarget): Promise<void> {
  const r = new HandshakeReader(sock);
  try {
    const authority = `${isIP(t.host) === 6 ? `[${t.host}]` : t.host}:${t.port}`;
    const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
    if (t.username) lines.push(`Proxy-Authorization: Basic ${Buffer.from(`${t.username}:${t.password ?? ''}`).toString('base64')}`);
    sock.write(lines.join('\r\n') + '\r\n\r\n');
    const head = (await r.readUntil('\r\n\r\n')).toString('latin1');
    const status = /^HTTP\/1\.[01] (\d{3})(.*)/.exec(head);
    if (!status) throw new Error('The proxy sent an invalid reply.');
    if (status[1] === '407') throw new Error('The proxy requires a username and password, or rejected them.');
    if (status[1][0] !== '2') throw new Error(`The proxy refused the connection: ${status[1]}${status[2]}`);
  } finally {
    r.release();
  }
}

function port16(port: number): Buffer {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(port);
  return b;
}

function encodeAddress(host: string): Buffer {
  const kind = isIP(host);
  if (kind === 4) return Buffer.from([0x01, ...host.split('.').map(Number)]);
  if (kind === 6) return Buffer.concat([Buffer.from([0x04]), ipv6Bytes(host)]);
  const name = Buffer.from(host, 'utf8');
  if (name.length > 255) throw new Error('Hostname is too long for SOCKS5.');
  return Buffer.concat([Buffer.from([0x03, name.length]), name]);
}

function ipv6Bytes(host: string): Buffer {
  const [head, tail = ''] = host.split('::');
  const groups = (s: string) => (s ? s.split(':') : []);
  const h = groups(head);
  const t = groups(tail);
  const all = host.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  const out = Buffer.alloc(16);
  all.forEach((g, i) => out.writeUInt16BE(parseInt(g, 16) || 0, i * 2));
  return out;
}

/** Replaces %h, %p, %r and %% in a proxy command. */
export function expandProxyCommand(command: string, host: string, port: number, user: string): string {
  return command.replace(/%([hpr%])/g, (_m, c: string) => (c === 'h' ? host : c === 'p' ? String(port) : c === 'r' ? user : '%'));
}

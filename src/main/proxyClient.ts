// Client side of the SOCKS4/4a, SOCKS5 and HTTP CONNECT (with Basic or NTLM login) proxy handshakes.
// Electron-free; each function takes a connected socket to the proxy and resolves once the
// proxy has opened the tunnel, leaving the socket ready to carry the real protocol.
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { authenticateMessage, negotiateMessage } from './ntlm';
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

interface HttpReply {
  status: number;
  reason: string;
  headers: [string, string][];
  /** The proxy will close this connection, so another request needs a new one. */
  closing: boolean;
}

async function readHttpReply(r: HandshakeReader): Promise<HttpReply> {
  const head = (await r.readUntil('\r\n\r\n')).toString('latin1');
  const [first, ...rest] = head.split('\r\n');
  const status = /^HTTP\/1\.([01]) (\d{3}) ?(.*)/.exec(first);
  if (!status) throw new Error('The proxy sent an invalid reply.');
  const headers = rest.filter(Boolean).map((l): [string, string] => {
    const i = l.indexOf(':');
    return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()];
  });
  const get = (n: string) => headers.filter(([k]) => k === n).map(([, v]) => v);
  const conn = [...get('connection'), ...get('proxy-connection')].join(',').toLowerCase();
  let closing = status[1] === '0' ? !conn.includes('keep-alive') : conn.includes('close');
  const code = Number(status[2]);
  if (code >= 300) {
    // Skip the error page so the next request starts cleanly on the same connection.
    const len = get('content-length')[0];
    if (len !== undefined && /^\d+$/.test(len)) {
      if (Number(len) > 0) await r.read(Number(len));
    } else closing = true;
  }
  return { status: code, reason: status[3], headers, closing };
}

/** Authentication schemes a 407 reply offers, by lowercase name, with any token that follows. */
function offeredSchemes(reply: HttpReply): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of reply.headers) {
    if (k !== 'proxy-authenticate') continue;
    // Headers may list several challenges separated by commas; scheme names never contain '='.
    for (const part of v.split(/,(?=\s*[A-Za-z0-9-]+(?:\s|$))/)) {
      const m = /^\s*([A-Za-z0-9-]+)\s*(.*)$/.exec(part);
      if (m) out.set(m[1].toLowerCase(), m[2].trim());
    }
  }
  return out;
}

/**
 * HTTP CONNECT. Logs in with NTLM (also offered as Negotiate) or Basic when the proxy asks,
 * never sending the password before it does. reconnect opens a new connection to the proxy when
 * it closes one between requests. Resolves with the socket that carries the tunnel.
 */
export async function httpConnect(sock: Duplex, t: ProxyTarget, reconnect?: () => Promise<Duplex>): Promise<Duplex> {
  const authority = `${isIP(t.host) === 6 ? `[${t.host}]` : t.host}:${t.port}`;
  let cur = sock;
  let r = new HandshakeReader(cur);
  const request = (auth?: string) => {
    const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, 'Proxy-Connection: Keep-Alive'];
    if (auth) lines.push(`Proxy-Authorization: ${auth}`);
    cur.write(lines.join('\r\n') + '\r\n\r\n');
  };
  const fresh = async () => {
    r.release();
    if (!reconnect) throw new Error('The proxy closed the connection while asking for a login.');
    cur.destroy();
    cur = await reconnect();
    r = new HandshakeReader(cur);
  };
  try {
    request();
    let reply = await readHttpReply(r);
    if (reply.status === 407) {
      if (!t.username) throw new Error('The proxy requires a username and password.');
      const schemes = offeredSchemes(reply);
      const ntlmName = schemes.has('ntlm') ? 'NTLM' : schemes.has('negotiate') ? 'Negotiate' : null;
      if (ntlmName) {
        if (reply.closing) await fresh();
        request(`${ntlmName} ${negotiateMessage()}`);
        reply = await readHttpReply(r);
        if (reply.status === 407) {
          const token = offeredSchemes(reply).get(ntlmName.toLowerCase());
          if (!token) throw new Error('The proxy rejected the NTLM login.');
          if (reply.closing) throw new Error('The proxy closed the connection during the NTLM login.');
          request(`${ntlmName} ${authenticateMessage(token, t.username, t.password ?? '', hostname())}`);
          reply = await readHttpReply(r);
        }
      } else if (schemes.has('basic')) {
        if (reply.closing) await fresh();
        request(`Basic ${Buffer.from(`${t.username}:${t.password ?? ''}`).toString('base64')}`);
        reply = await readHttpReply(r);
      } else {
        throw new Error(`The proxy asks for a login method that isn't supported: ${[...schemes.keys()].join(', ') || 'none named'}.`);
      }
      if (reply.status === 407) throw new Error('The proxy rejected the username or password.');
    }
    if (reply.status < 200 || reply.status > 299) throw new Error(`The proxy refused the connection: ${reply.status} ${reply.reason}`.trim());
    return cur;
  } catch (err) {
    if (cur !== sock) cur.destroy();
    throw err;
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

// Port forwarding helpers: rule validation, descriptions and a SOCKS5 request parser.
import type { PortForward } from './types';

export function describeForward(f: PortForward): string {
  const bind = `${f.bindHost || '127.0.0.1'}:${f.bindPort}`;
  switch (f.type) {
    case 'local': return `Local ${bind} → ${f.destHost}:${f.destPort} (via server)`;
    case 'remote': return `Remote server ${bind} → ${f.destHost}:${f.destPort} (via this computer)`;
    case 'dynamic': return `SOCKS5 proxy on ${bind}`;
  }
}

/** Returns an error message, or null when the rule is valid. */
export function validateForward(f: PortForward): string | null {
  const okPort = (p: number) => Number.isInteger(p) && p >= 0 && p <= 65535;
  if (!okPort(f.bindPort) || (f.type !== 'remote' && f.bindPort === 0)) return 'Listen port must be 1 to 65535.';
  if (f.type !== 'dynamic') {
    if (!f.destHost.trim()) return 'Enter a destination host.';
    if (!okPort(f.destPort) || f.destPort === 0) return 'Destination port must be 1 to 65535.';
  }
  return null;
}

export type SocksParse =
  | { kind: 'need-more' }
  | { kind: 'error'; reply?: Uint8Array; message: string }
  | { kind: 'greeting'; consumed: number; reply: Uint8Array }
  | { kind: 'connect'; consumed: number; host: string; port: number };

const VER = 5;

/** Parses the client greeting (method negotiation). Only "no authentication" is offered. */
export function parseSocksGreeting(buf: Uint8Array): SocksParse {
  if (buf.length < 2) return { kind: 'need-more' };
  if (buf[0] !== VER) return { kind: 'error', message: 'Only SOCKS5 is supported.' };
  const n = buf[1];
  if (buf.length < 2 + n) return { kind: 'need-more' };
  const methods = buf.subarray(2, 2 + n);
  if (!methods.includes(0)) return { kind: 'error', reply: Uint8Array.of(VER, 0xff), message: 'Client requires authentication.' };
  return { kind: 'greeting', consumed: 2 + n, reply: Uint8Array.of(VER, 0) };
}

/** Parses a SOCKS5 request. Only CONNECT is supported. */
export function parseSocksRequest(buf: Uint8Array): SocksParse {
  if (buf.length < 5) return { kind: 'need-more' };
  if (buf[0] !== VER) return { kind: 'error', message: 'Bad SOCKS version.' };
  if (buf[1] !== 1) return { kind: 'error', reply: socksReply(7), message: 'Only CONNECT is supported.' };
  const atyp = buf[3];
  let host: string;
  let off: number;
  if (atyp === 1) {
    if (buf.length < 10) return { kind: 'need-more' };
    host = [...buf.subarray(4, 8)].join('.');
    off = 8;
  } else if (atyp === 3) {
    const len = buf[4];
    if (buf.length < 5 + len + 2) return { kind: 'need-more' };
    host = new TextDecoder().decode(buf.subarray(5, 5 + len));
    off = 5 + len;
  } else if (atyp === 4) {
    if (buf.length < 22) return { kind: 'need-more' };
    const parts: string[] = [];
    for (let i = 0; i < 16; i += 2) parts.push(((buf[4 + i] << 8) | buf[5 + i]).toString(16));
    host = parts.join(':');
    off = 20;
  } else {
    return { kind: 'error', reply: socksReply(8), message: 'Unsupported address type.' };
  }
  const port = (buf[off] << 8) | buf[off + 1];
  return { kind: 'connect', consumed: off + 2, host, port };
}

/** A SOCKS5 reply with the given status (0 = success) and an all-zero bound address. */
export function socksReply(status: number): Uint8Array {
  return Uint8Array.of(VER, status, 0, 1, 0, 0, 0, 0, 0, 0);
}

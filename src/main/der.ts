// A small DER encoder and reader, enough for Kerberos messages (RFC 4120 uses ASN.1 DER).
// Electron-free.

export interface Node {
  tag: number;
  /** The content bytes (without tag and length). */
  value: Buffer;
  /** The whole element. */
  raw: Buffer;
}

function lengthBytes(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) { bytes.unshift(n & 0xff); n = Math.floor(n / 256); }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), lengthBytes(content.length), content]);
}

export const seq = (...items: (Buffer | null | undefined)[]) => tlv(0x30, Buffer.concat(items.filter((x): x is Buffer => !!x)));
/** [n] EXPLICIT, context-specific constructed. */
export const ctx = (n: number, inner: Buffer) => tlv(0xa0 + n, inner);
/** [APPLICATION n] constructed. */
export const app = (n: number, inner: Buffer) => tlv(0x60 + n, inner);
export const octets = (b: Buffer) => tlv(0x04, b);
export const gstring = (s: string) => tlv(0x1b, Buffer.from(s, 'utf8'));
export const bitString = (b: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));

export function int(n: number): Buffer {
  // Minimal two's complement, enough for 32-bit values.
  const bytes: number[] = [];
  let v = n;
  do {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  } while (v !== 0 && v !== -1);
  if (n >= 0 && bytes[0] & 0x80) bytes.unshift(0);
  if (n < 0 && !(bytes[0] & 0x80)) bytes.unshift(0xff);
  return tlv(0x02, Buffer.from(bytes));
}

/** KerberosTime: GeneralizedTime YYYYMMDDHHMMSSZ. */
export function time(d: Date): Buffer {
  const s = d.toISOString().replace(/[-:T]/g, '').replace(/\.\d+Z$/, 'Z');
  return tlv(0x18, Buffer.from(s, 'ascii'));
}

export function parseTime(n: Node): Date {
  const s = n.value.toString('ascii');
  return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14)));
}

/** Reads one element at `offset`. */
export function read(buf: Buffer, offset = 0): Node & { end: number } {
  if (offset + 2 > buf.length) throw new Error('DER: truncated.');
  const tag = buf[offset];
  let len = buf[offset + 1];
  let p = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error('DER: bad length.');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p++];
  }
  if (p + len > buf.length) throw new Error('DER: truncated.');
  return { tag, value: buf.subarray(p, p + len), raw: buf.subarray(offset, p + len), end: p + len };
}

export function children(n: Node): Node[] {
  const out: Node[] = [];
  for (let p = 0; p < n.value.length;) {
    const c = read(n.value, p);
    out.push(c);
    p = c.end;
  }
  return out;
}

/** The element inside [n] of a SEQUENCE node (or of an APPLICATION wrapper's SEQUENCE). */
export function field(n: Node, tagNo: number): Node | undefined {
  let s = n;
  if ((s.tag & 0xe0) === 0x60) s = read(s.value); // APPLICATION wrapper: step into the SEQUENCE
  const c = children(s).find((x) => x.tag === 0xa0 + tagNo);
  return c ? read(c.value) : undefined;
}

export function req(n: Node, tagNo: number, what: string): Node {
  const f = field(n, tagNo);
  if (!f) throw new Error(`Kerberos: missing ${what}.`);
  return f;
}

export function toInt(n: Node): number {
  if (!n.value.length) return 0;
  if (n.value.length > 6) throw new Error('DER: integer too large.');
  return n.value.readIntBE(0, n.value.length);
}

export const toStr = (n: Node) => n.value.toString('utf8');

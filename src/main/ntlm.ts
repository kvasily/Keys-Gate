// NTLM (version 2) authentication messages, as used by corporate HTTP proxies (MS-NLMP).
// Written from the published specification; Electron-free so it can be unit-tested.
import { createHmac, randomBytes } from 'node:crypto';

const SIGNATURE = Buffer.from('NTLMSSP\0', 'latin1');
const NEGOTIATE_UNICODE = 0x00000001;
const NEGOTIATE_OEM = 0x00000002;
const REQUEST_TARGET = 0x00000004;
const NEGOTIATE_NTLM = 0x00000200;
const NEGOTIATE_ALWAYS_SIGN = 0x00008000;
const NEGOTIATE_EXTENDED_SESSIONSECURITY = 0x00080000;
const NEGOTIATE_128 = 0x20000000;
const NEGOTIATE_56 = 0x80000000;
const AV_EOL = 0;
const AV_TIMESTAMP = 7;

/** MD4 (RFC 1320). Needed for the NT password hash; not available in every OpenSSL build. */
export function md4(input: Buffer): Buffer {
  const len = input.length;
  const padded = Buffer.alloc(((len + 8) >> 6) * 64 + 64);
  input.copy(padded);
  padded[len] = 0x80;
  padded.writeUInt32LE((len * 8) >>> 0, padded.length - 8);
  padded.writeUInt32LE(Math.floor(len / 0x20000000), padded.length - 4);
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const rotl = (x: number, s: number) => (x << s) | (x >>> (32 - s));
  const x = new Array<number>(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) x[i] = padded.readUInt32LE(off + i * 4);
    const [aa, bb, cc, dd] = [a, b, c, d];
    const F = (p: number, q: number, r: number) => (p & q) | (~p & r);
    const G = (p: number, q: number, r: number) => (p & q) | (p & r) | (q & r);
    const H = (p: number, q: number, r: number) => p ^ q ^ r;
    for (const i of [0, 4, 8, 12]) {
      a = rotl((a + F(b, c, d) + x[i]) | 0, 3);
      d = rotl((d + F(a, b, c) + x[i + 1]) | 0, 7);
      c = rotl((c + F(d, a, b) + x[i + 2]) | 0, 11);
      b = rotl((b + F(c, d, a) + x[i + 3]) | 0, 19);
    }
    for (const i of [0, 1, 2, 3]) {
      a = rotl((a + G(b, c, d) + x[i] + 0x5a827999) | 0, 3);
      d = rotl((d + G(a, b, c) + x[i + 4] + 0x5a827999) | 0, 5);
      c = rotl((c + G(d, a, b) + x[i + 8] + 0x5a827999) | 0, 9);
      b = rotl((b + G(c, d, a) + x[i + 12] + 0x5a827999) | 0, 13);
    }
    for (const i of [0, 2, 1, 3]) {
      a = rotl((a + H(b, c, d) + x[i] + 0x6ed9eba1) | 0, 3);
      d = rotl((d + H(a, b, c) + x[i + 8] + 0x6ed9eba1) | 0, 9);
      c = rotl((c + H(d, a, b) + x[i + 4] + 0x6ed9eba1) | 0, 11);
      b = rotl((b + H(c, d, a) + x[i + 12] + 0x6ed9eba1) | 0, 15);
    }
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  [a, b, c, d].forEach((v, i) => out.writeInt32LE(v, i * 4));
  return out;
}

const utf16 = (s: string) => Buffer.from(s, 'utf16le');
const hmac = (key: Buffer, ...data: Buffer[]) => createHmac('md5', key).update(Buffer.concat(data)).digest();

/** The NTLMv2 one-way function of the password. */
export function ntowfv2(password: string, user: string, domain: string): Buffer {
  return hmac(md4(utf16(password)), utf16(user.toUpperCase() + domain));
}

/** "DOMAIN\user" or "user@domain.example" to its parts. */
export function splitNtlmUser(name: string): { user: string; domain: string } {
  const bs = name.indexOf('\\');
  if (bs >= 0) return { domain: name.slice(0, bs), user: name.slice(bs + 1) };
  return { user: name, domain: '' };
}

/** First message (NEGOTIATE), base64 for an HTTP header. */
export function negotiateMessage(): string {
  const b = Buffer.alloc(32);
  SIGNATURE.copy(b);
  b.writeUInt32LE(1, 8);
  b.writeUInt32LE((NEGOTIATE_UNICODE | NEGOTIATE_OEM | REQUEST_TARGET | NEGOTIATE_NTLM | NEGOTIATE_ALWAYS_SIGN | NEGOTIATE_EXTENDED_SESSIONSECURITY | NEGOTIATE_128 | NEGOTIATE_56) >>> 0, 12);
  // Domain and workstation fields are empty (length 0, offset 32).
  b.writeUInt32LE(32, 20);
  b.writeUInt32LE(32, 28);
  return b.toString('base64');
}

export interface NtlmChallenge {
  flags: number;
  serverChallenge: Buffer;
  targetInfo: Buffer;
  /** From the target info, when the server sent one (FILETIME, 8 bytes). */
  timestamp?: Buffer;
}

/** Parses the server's CHALLENGE message (base64). */
export function parseChallenge(b64: string): NtlmChallenge {
  const b = Buffer.from(b64, 'base64');
  if (b.length < 32 || !b.subarray(0, 8).equals(SIGNATURE) || b.readUInt32LE(8) !== 2) throw new Error('The proxy sent an invalid NTLM challenge.');
  const flags = b.readUInt32LE(20);
  const serverChallenge = Buffer.from(b.subarray(24, 32));
  let targetInfo = Buffer.alloc(0);
  if (b.length >= 48) {
    const len = b.readUInt16LE(40);
    const off = b.readUInt32LE(44);
    if (off + len <= b.length) targetInfo = Buffer.from(b.subarray(off, off + len));
  }
  let timestamp: Buffer | undefined;
  for (let p = 0; p + 4 <= targetInfo.length;) {
    const id = targetInfo.readUInt16LE(p);
    const l = targetInfo.readUInt16LE(p + 2);
    if (id === AV_EOL) break;
    if (id === AV_TIMESTAMP && l === 8) timestamp = Buffer.from(targetInfo.subarray(p + 4, p + 12));
    p += 4 + l;
  }
  return { flags, serverChallenge, targetInfo, timestamp };
}

function filetimeNow(): Buffer {
  const t = (BigInt(Date.now()) + 11644473600000n) * 10000n;
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(t);
  return b;
}

/** NTLMv2 responses (MS-NLMP 3.3.2). Exposed with fixed inputs for testing. */
export function ntlmv2Responses(key: Buffer, ch: NtlmChallenge, clientChallenge: Buffer, time: Buffer): { lm: Buffer; nt: Buffer } {
  const temp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), time, clientChallenge, Buffer.alloc(4), ch.targetInfo, Buffer.alloc(4)]);
  const proof = hmac(key, ch.serverChallenge, temp);
  const nt = Buffer.concat([proof, temp]);
  // With a server timestamp the LM response is all zeros (MS-NLMP 3.1.5.1.2).
  const lm = ch.timestamp ? Buffer.alloc(24) : Buffer.concat([hmac(key, ch.serverChallenge, clientChallenge), clientChallenge]);
  return { lm, nt };
}

/** Third message (AUTHENTICATE), base64. username may be "DOMAIN\user". */
export function authenticateMessage(challengeB64: string, username: string, password: string, workstation = ''): string {
  const ch = parseChallenge(challengeB64);
  const { user, domain } = splitNtlmUser(username);
  const key = ntowfv2(password, user, domain);
  const { lm, nt } = ntlmv2Responses(key, ch, randomBytes(8), ch.timestamp ?? filetimeNow());
  const fields = [lm, nt, utf16(domain), utf16(user), utf16(workstation.toUpperCase()), Buffer.alloc(0)];
  const header = Buffer.alloc(64);
  SIGNATURE.copy(header);
  header.writeUInt32LE(3, 8);
  let offset = 64;
  fields.forEach((f, i) => {
    const at = 12 + i * 8;
    header.writeUInt16LE(f.length, at);
    header.writeUInt16LE(f.length, at + 2);
    header.writeUInt32LE(offset, at + 4);
    offset += f.length;
  });
  const flags = (NEGOTIATE_UNICODE | REQUEST_TARGET | NEGOTIATE_NTLM | NEGOTIATE_ALWAYS_SIGN | NEGOTIATE_EXTENDED_SESSIONSECURITY | NEGOTIATE_128 | NEGOTIATE_56) & (ch.flags | NEGOTIATE_UNICODE | NEGOTIATE_NTLM);
  header.writeUInt32LE(flags >>> 0, 60);
  return Buffer.concat([header, ...fields]).toString('base64');
}

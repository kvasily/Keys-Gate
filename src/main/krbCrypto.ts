// Kerberos encryption types used by MIT Kerberos and Active Directory today, written from
// RFC 3961 (framework), RFC 3962 (aes*-cts-hmac-sha1-96) and RFC 8009 (aes*-cts-hmac-sha2).
// Electron-free, Node crypto only.
import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';

export const ETYPE = {
  AES128_SHA1: 17,
  AES256_SHA1: 18,
  AES128_SHA256: 19,
  AES256_SHA384: 20,
} as const;

/** Our preference order when asking the KDC. */
export const SUPPORTED_ETYPES = [ETYPE.AES256_SHA384, ETYPE.AES128_SHA256, ETYPE.AES256_SHA1, ETYPE.AES128_SHA1];

interface Profile {
  keyLen: number;
  /** RFC 8009 types; otherwise RFC 3962. */
  sha2?: { hash: 'sha256' | 'sha384'; macLen: number; name: string };
  checksumType: number;
}

const PROFILES: Record<number, Profile> = {
  17: { keyLen: 16, checksumType: 15 },
  18: { keyLen: 32, checksumType: 16 },
  19: { keyLen: 16, checksumType: 19, sha2: { hash: 'sha256', macLen: 16, name: 'aes128-cts-hmac-sha256-128' } },
  20: { keyLen: 32, checksumType: 20, sha2: { hash: 'sha384', macLen: 24, name: 'aes256-cts-hmac-sha384-192' } },
};

export function isSupported(etype: number): boolean {
  return etype in PROFILES;
}

function profile(etype: number): Profile {
  const p = PROFILES[etype];
  if (!p) throw new Error(`Kerberos encryption type ${etype} is not supported (only AES types are).`);
  return p;
}

export function checksumTypeFor(etype: number): number {
  return profile(etype).checksumType;
}

export interface Key { etype: number; value: Buffer }

// ---------- primitives ----------

function aesEcb(key: Buffer, block: Buffer, decrypt = false): Buffer {
  const algo = `aes-${key.length * 8}-ecb`;
  const c = decrypt ? createDecipheriv(algo, key, null) : createCipheriv(algo, key, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(block), c.final()]);
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(Math.min(a.length, b.length));
  for (let i = 0; i < out.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** AES in CBC mode with ciphertext stealing, the Kerberos variant (last two blocks always swapped). */
export function ctsEncrypt(key: Buffer, plain: Buffer, iv: Buffer = Buffer.alloc(16)): Buffer {
  if (plain.length < 16) throw new Error('CTS input too short.');
  const n = Math.ceil(plain.length / 16);
  const padded = Buffer.concat([plain, Buffer.alloc(n * 16 - plain.length)]);
  const blocks: Buffer[] = [];
  let prev: Buffer = iv;
  for (let i = 0; i < n; i++) {
    prev = aesEcb(key, xor(padded.subarray(i * 16, i * 16 + 16), prev));
    blocks.push(prev);
  }
  if (n === 1) return blocks[0];
  const r = plain.length - (n - 1) * 16;
  return Buffer.concat([...blocks.slice(0, n - 2), blocks[n - 1], blocks[n - 2].subarray(0, r)]);
}

export function ctsDecrypt(key: Buffer, cipher: Buffer, iv: Buffer = Buffer.alloc(16)): Buffer {
  if (cipher.length < 16) throw new Error('CTS input too short.');
  const n = Math.ceil(cipher.length / 16);
  if (n === 1) return xor(aesEcb(key, cipher, true), iv);
  const r = cipher.length - (n - 1) * 16;
  const lastFull = cipher.subarray((n - 2) * 16, (n - 1) * 16); // the original C(n)
  const partial = cipher.subarray((n - 1) * 16);
  const d = aesEcb(key, lastFull, true);
  const prevOrig = Buffer.concat([partial, d.subarray(r)]); // the original C(n-1)
  const lastPlain = xor(d, prevOrig).subarray(0, r);
  const chain = [...Array(n - 2).keys()].map((i) => cipher.subarray(i * 16, i * 16 + 16));
  chain.push(prevOrig);
  const out: Buffer[] = [];
  let prev: Buffer = iv;
  for (const c of chain) {
    out.push(xor(aesEcb(key, c, true), prev));
    prev = c;
  }
  out.push(lastPlain);
  return Buffer.concat(out);
}

/** RFC 3961 n-fold: stretches or shrinks `input` to `bits` with rotations and one's-complement addition. */
export function nfold(input: Buffer, bits: number): Buffer {
  const inBits = input.length * 8;
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const lcm = (inBits * bits) / gcd(inBits, bits);
  // Concatenate copies of the input, each rotated right by 13 bits more than the last.
  const copies = lcm / inBits;
  const big: number[] = [];
  for (let c = 0; c < copies; c++) {
    const rot = 13 * c;
    for (let i = 0; i < inBits; i++) {
      const src = ((i - rot) % inBits + inBits) % inBits;
      big.push((input[src >> 3] >> (7 - (src & 7))) & 1);
    }
  }
  // Add the bits-sized chunks with end-around carry.
  const bytes = bits / 8;
  let sum = new Array(bytes).fill(0);
  for (let off = 0; off < big.length; off += bits) {
    const chunk = new Array(bytes).fill(0);
    for (let i = 0; i < bits; i++) chunk[i >> 3] |= big[off + i] << (7 - (i & 7));
    let carry = 0;
    const next = new Array(bytes).fill(0);
    for (let i = bytes - 1; i >= 0; i--) {
      const v = sum[i] + chunk[i] + carry;
      next[i] = v & 0xff;
      carry = v >> 8;
    }
    // End-around carry.
    for (let i = bytes - 1; carry && i >= 0; i--) {
      const v = next[i] + carry;
      next[i] = v & 0xff;
      carry = v >> 8;
    }
    sum = next;
  }
  return Buffer.from(sum);
}

/** RFC 3961 DK for the AES-SHA1 types. */
function dk(base: Buffer, constant: Buffer): Buffer {
  let block = nfold(constant, 128);
  const out: Buffer[] = [];
  let have = 0;
  while (have < base.length) {
    block = aesEcb(base, block);
    out.push(block);
    have += 16;
  }
  return Buffer.concat(out).subarray(0, base.length);
}

/** RFC 8009 KDF-HMAC-SHA2. */
function kdf(base: Buffer, label: Buffer, bits: number, hash: string): Buffer {
  const k = Buffer.alloc(4);
  k.writeUInt32BE(bits);
  return createHmac(hash, base).update(Buffer.concat([Buffer.from([0, 0, 0, 1]), label, Buffer.from([0]), k])).digest().subarray(0, bits / 8);
}

function usageConst(usage: number, tail: number): Buffer {
  const b = Buffer.alloc(5);
  b.writeUInt32BE(usage);
  b[4] = tail;
  return b;
}

function derive(key: Key, usage: number, which: 0x99 | 0xaa | 0x55): Buffer {
  const p = profile(key.etype);
  const c = usageConst(usage, which);
  if (!p.sha2) return dk(key.value, c);
  const bits = which === 0xaa ? p.keyLen * 8 : p.sha2.macLen * 8;
  return kdf(key.value, c, bits, p.sha2.hash);
}

// ---------- the operations Kerberos uses ----------

export function encrypt(key: Key, usage: number, plain: Buffer, confounder = randomBytes(16)): Buffer {
  const p = profile(key.etype);
  const ke = derive(key, usage, 0xaa);
  const ki = derive(key, usage, 0x55);
  const data = Buffer.concat([confounder, plain]);
  if (!p.sha2) {
    const c = ctsEncrypt(ke, data);
    return Buffer.concat([c, createHmac('sha1', ki).update(data).digest().subarray(0, 12)]);
  }
  const c = ctsEncrypt(ke, data);
  const h = createHmac(p.sha2.hash, ki).update(Buffer.concat([Buffer.alloc(16), c])).digest().subarray(0, p.sha2.macLen);
  return Buffer.concat([c, h]);
}

export function decrypt(key: Key, usage: number, cipher: Buffer): Buffer {
  const p = profile(key.etype);
  const macLen = p.sha2 ? p.sha2.macLen : 12;
  if (cipher.length < 16 + macLen) throw new Error('Kerberos: encrypted data too short.');
  const ke = derive(key, usage, 0xaa);
  const ki = derive(key, usage, 0x55);
  const c = cipher.subarray(0, cipher.length - macLen);
  const mac = cipher.subarray(cipher.length - macLen);
  const plain = ctsDecrypt(ke, c);
  const expect = p.sha2
    ? createHmac(p.sha2.hash, ki).update(Buffer.concat([Buffer.alloc(16), c])).digest().subarray(0, macLen)
    : createHmac('sha1', ki).update(plain).digest().subarray(0, 12);
  if (!timingSafeEqual(expect, mac)) throw new Error('Kerberos: integrity check failed (wrong key or damaged data).');
  return plain.subarray(16);
}

export function checksum(key: Key, usage: number, data: Buffer): Buffer {
  const p = profile(key.etype);
  const kc = derive(key, usage, 0x99);
  if (!p.sha2) return createHmac('sha1', kc).update(data).digest().subarray(0, 12);
  return createHmac(p.sha2.hash, kc).update(data).digest().subarray(0, p.sha2.macLen);
}

/** The long-term key from a password (RFC 3962 / RFC 8009 string-to-key). */
export function stringToKey(etype: number, password: string, salt: string, params?: Buffer): Key {
  const p = profile(etype);
  const pw = Buffer.from(password, 'utf8');
  if (!p.sha2) {
    const iter = params && params.length === 4 ? params.readUInt32BE(0) : 4096;
    const tkey = pbkdf2Sync(pw, Buffer.from(salt, 'utf8'), iter, p.keyLen, 'sha1');
    return { etype, value: dk(tkey, Buffer.from('kerberos')) };
  }
  const iter = params && params.length === 4 ? params.readUInt32BE(0) : 32768;
  const saltp = Buffer.concat([Buffer.from(p.sha2.name), Buffer.from([0]), Buffer.from(salt, 'utf8')]);
  const tkey = pbkdf2Sync(pw, saltp, iter, p.keyLen, p.sha2.hash);
  return { etype, value: kdf(tkey, Buffer.from('kerberos'), p.keyLen * 8, p.sha2.hash) };
}

export function randomKey(etype: number): Key {
  return { etype, value: randomBytes(profile(etype).keyLen) };
}

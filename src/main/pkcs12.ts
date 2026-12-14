// Reads private keys from PKCS#12 (.p12 / .pfx) files, as exported by Windows, browsers and
// certificate tools, and turns them into OpenSSH keys. Written from RFC 7292 (PKCS #12), RFC 8018
// (PBES2) and RFC 5208; Electron-free.
import { createDecipheriv, createHash, createHmac, createPrivateKey, pbkdf2Sync, timingSafeEqual, type KeyObject } from 'node:crypto';
import { children, read, type Node } from './der';
import { sshString, writeOpenSshKey, type PlainKey } from './ppk';

const OID = {
  data: '1.2.840.113549.1.7.1',
  encryptedData: '1.2.840.113549.1.7.6',
  keyBag: '1.2.840.113549.1.12.10.1.1',
  shroudedKeyBag: '1.2.840.113549.1.12.10.1.2',
  certBag: '1.2.840.113549.1.12.10.1.3',
  friendlyName: '1.2.840.113549.1.9.20',
  pbes2: '1.2.840.113549.1.5.13',
  pbkdf2: '1.2.840.113549.1.5.12',
  sha1Des3: '1.2.840.113549.1.12.1.3',
  hmacSha1: '1.2.840.113549.2.7',
  hmacSha256: '1.2.840.113549.2.9',
  hmacSha384: '1.2.840.113549.2.10',
  hmacSha512: '1.2.840.113549.2.11',
} as const;

const CIPHERS: Record<string, string> = {
  '2.16.840.1.101.3.4.1.2': 'aes-128-cbc',
  '2.16.840.1.101.3.4.1.22': 'aes-192-cbc',
  '2.16.840.1.101.3.4.1.42': 'aes-256-cbc',
  '1.2.840.113549.3.7': 'des-ede3-cbc',
};
const HASHES: Record<string, string> = {
  '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512',
};
const PRF: Record<string, string> = { [OID.hmacSha1]: 'sha1', [OID.hmacSha256]: 'sha256', [OID.hmacSha384]: 'sha384', [OID.hmacSha512]: 'sha512' };

export class Pkcs12PasswordError extends Error {}

export function oidString(n: Node): string {
  const v = n.value;
  const parts = [Math.floor(v[0] / 40), v[0] % 40];
  let acc = 0;
  for (let i = 1; i < v.length; i++) {
    acc = acc * 128 + (v[i] & 0x7f);
    if (!(v[i] & 0x80)) { parts.push(acc); acc = 0; }
  }
  return parts.join('.');
}

/** Contents of an OCTET STRING, including the constructed (chunked) form. */
function octetValue(n: Node): Buffer {
  if (n.tag === 0x04 || n.tag === 0x80) return Buffer.from(n.value);
  if (n.tag === 0x24 || n.tag === 0xa0) return Buffer.concat(children(n).map(octetValue));
  throw new Error('PKCS#12: expected an octet string.');
}

/** RFC 7292 appendix B: the password as a BMPString with a trailing zero. */
function bmpPassword(password: string): Buffer {
  if (!password) return Buffer.alloc(0);
  const le = Buffer.from(password + '\0', 'utf16le');
  for (let i = 0; i < le.length; i += 2) le.writeUInt16BE(le.readUInt16LE(i), i);
  return le;
}

/** RFC 7292 appendix B.2 key derivation (id 1: key, 2: IV, 3: MAC key). */
export function pkcs12Kdf(hash: string, password: string | Buffer, salt: Buffer, id: number, iterations: number, size: number): Buffer {
  const u = createHash(hash).digest().length;
  const v = hash === 'sha384' || hash === 'sha512' ? 128 : 64;
  const fill = (b: Buffer) => {
    if (!b.length) return Buffer.alloc(0);
    const out = Buffer.alloc(v * Math.ceil(b.length / v));
    for (let i = 0; i < out.length; i++) out[i] = b[i % b.length];
    return out;
  };
  const D = Buffer.alloc(v, id);
  let I = Buffer.concat([fill(salt), fill(Buffer.isBuffer(password) ? password : bmpPassword(password))]);
  const out: Buffer[] = [];
  let have = 0;
  while (have < size) {
    let A = createHash(hash).update(Buffer.concat([D, I])).digest();
    for (let i = 1; i < iterations; i++) A = createHash(hash).update(A).digest();
    out.push(A);
    have += u;
    if (have >= size) break;
    const B = Buffer.alloc(v);
    for (let i = 0; i < v; i++) B[i] = A[i % u];
    I = Buffer.from(I);
    for (let j = 0; j < I.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) {
        const sum = I[j + k] + B[k] + carry;
        I[j + k] = sum & 0xff;
        carry = sum >> 8;
      }
    }
  }
  return Buffer.concat(out).subarray(0, size);
}

/** Decrypts with a PBES2 or PKCS#12 3DES algorithm identifier. */
function pbeDecrypt(alg: Node, data: Buffer, password: string): Buffer {
  const [oidNode, params] = children(alg);
  const oid = oidString(oidNode);
  let decipher;
  if (oid === OID.pbes2) {
    const [kdf, enc] = children(params);
    const [kdfOid, kdfParams] = children(kdf);
    if (oidString(kdfOid) !== OID.pbkdf2) throw new Error('PKCS#12: unsupported key derivation.');
    const kp = children(kdfParams);
    const salt = Buffer.from(kp[0].value);
    const iter = kp[1].value.readUIntBE(0, kp[1].value.length);
    const prfNode = kp.find((x, i) => i >= 2 && x.tag === 0x30);
    const prf = prfNode ? PRF[oidString(children(prfNode)[0])] : 'sha1';
    if (!prf) throw new Error('PKCS#12: unsupported PBKDF2 hash.');
    const [encOid, ivNode] = children(enc);
    const cipher = CIPHERS[oidString(encOid)];
    if (!cipher) throw new Error('PKCS#12: unsupported cipher.');
    const keyLen = cipher.startsWith('aes-128') ? 16 : cipher.startsWith('aes-192') || cipher === 'des-ede3-cbc' ? 24 : 32;
    const key = pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iter, keyLen, prf);
    decipher = createDecipheriv(cipher, key, Buffer.from(ivNode.value));
  } else if (oid === OID.sha1Des3) {
    const [saltNode, iterNode] = children(params);
    const salt = Buffer.from(saltNode.value);
    const iter = iterNode.value.readUIntBE(0, iterNode.value.length);
    decipher = createDecipheriv('des-ede3-cbc', pkcs12Kdf('sha1', password, salt, 1, iter, 24), pkcs12Kdf('sha1', password, salt, 2, iter, 8));
  } else {
    // Old certificate encryption (RC2-40 and similar); only keys are needed, so the caller skips it.
    throw new Error(`unsupported:${oid}`);
  }
  try {
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Pkcs12PasswordError('The password is wrong.');
  }
}

export interface Pkcs12Contents {
  keys: { key: KeyObject; name?: string }[];
  /** DER certificates that could be read. */
  certificates: Buffer[];
}

/** Parses a PFX, checking its integrity MAC when there is one. */
export function readPkcs12(file: Buffer, password: string): Pkcs12Contents {
  let pfx: Node;
  try {
    pfx = read(file);
  } catch {
    throw new Error('This is not a PKCS#12 file.');
  }
  const [version, authSafe, macData] = children(pfx);
  if (!version || version.tag !== 0x02 || version.value[0] !== 3 || !authSafe) throw new Error('This is not a PKCS#12 file.');
  const [ctOid, ctContent] = children(authSafe);
  if (oidString(ctOid) !== OID.data) throw new Error('PKCS#12 files signed with a public key are not supported.');
  const content = octetValue(read(ctContent.value));
  if (macData) {
    const [digestInfo, saltNode, iterNode] = children(macData);
    const [algId, digest] = children(digestInfo);
    const hash = HASHES[oidString(children(algId)[0])];
    if (!hash) throw new Error('PKCS#12: unsupported integrity check.');
    const iter = iterNode ? iterNode.value.readUIntBE(0, iterNode.value.length) : 1;
    const salt = Buffer.from(saltNode.value);
    const macKeyLen = createHash(hash).digest().length;
    const expected = Buffer.from(digest.value);
    const check = (pw: string | Buffer) => {
      const mac = createHmac(hash, pkcs12Kdf(hash, pw, salt, 3, iter, macKeyLen)).update(content).digest();
      return mac.length === expected.length && timingSafeEqual(mac, expected);
    };
    // Some tools use an empty password where others use none at all; both mean "no password".
    if (!check(password) && !(password === '' && check(Buffer.alloc(2)))) throw new Pkcs12PasswordError('The password is wrong.');
  }
  const out: Pkcs12Contents = { keys: [], certificates: [] };
  for (const ci of children(read(content))) {
    const [oidNode, inner] = children(ci);
    const kind = oidString(oidNode);
    let safeContents: Buffer | null = null;
    if (kind === OID.data) safeContents = octetValue(read(inner.value));
    else if (kind === OID.encryptedData) {
      const [, eci] = children(read(inner.value));
      const [, alg, enc] = children(eci);
      try {
        safeContents = pbeDecrypt(alg, octetValue(enc), password);
      } catch (err) {
        if (err instanceof Pkcs12PasswordError) throw err;
        if ((err as Error).message.startsWith('unsupported:')) continue; // e.g. certificates under RC2
        throw err;
      }
    } else continue;
    for (const bag of children(read(safeContents))) {
      const [bagId, bagValue, attrs] = children(bag);
      const bagOid = oidString(bagId);
      const value = read(bagValue.value);
      const name = attrs ? friendlyName(attrs) : undefined;
      if (bagOid === OID.keyBag) out.keys.push({ key: createPrivateKey({ key: value.raw, format: 'der', type: 'pkcs8' }), name });
      else if (bagOid === OID.shroudedKeyBag) {
        const [alg, enc] = children(value);
        const pkcs8 = pbeDecrypt(alg, Buffer.from(enc.value), password);
        out.keys.push({ key: createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }), name });
      } else if (bagOid === OID.certBag) {
        const [, certValue] = children(value);
        out.certificates.push(octetValue(read(certValue.value)));
      }
    }
  }
  if (!out.keys.length) throw new Error('The file has no private key (only certificates).');
  return out;
}

function friendlyName(attrs: Node): string | undefined {
  for (const a of children(attrs)) {
    const [oid, set] = children(a);
    if (oidString(oid) !== OID.friendlyName) continue;
    const v = children(set)[0];
    if (v?.tag !== 0x1e) continue; // BMPString
    const b = Buffer.from(v.value);
    for (let i = 0; i + 1 < b.length; i += 2) b.writeUInt16LE(b.readUInt16BE(i), i);
    return b.toString('utf16le');
  }
  return undefined;
}

const b64u = (s: string) => Buffer.from(s, 'base64url');
function mpint(raw: Buffer): Buffer {
  let i = 0;
  while (i < raw.length - 1 && raw[i] === 0) i++;
  let v = raw.subarray(i);
  if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return sshString(v);
}

const CURVES: Record<string, [string, string]> = { 'P-256': ['ecdsa-sha2-nistp256', 'nistp256'], 'P-384': ['ecdsa-sha2-nistp384', 'nistp384'], 'P-521': ['ecdsa-sha2-nistp521', 'nistp521'] };

/** An OpenSSH key from a Node private key (RSA, ECDSA P-256/384/521 or Ed25519). */
export function plainKeyFrom(key: KeyObject, comment = ''): PlainKey {
  const jwk = key.export({ format: 'jwk' }) as Record<string, string>;
  if (jwk.kty === 'RSA') {
    const n = b64u(jwk.n), e = b64u(jwk.e);
    return {
      type: 'ssh-rsa', comment,
      publicBlob: Buffer.concat([sshString('ssh-rsa'), mpint(e), mpint(n)]),
      privateFields: Buffer.concat([mpint(n), mpint(e), mpint(b64u(jwk.d)), mpint(b64u(jwk.qi)), mpint(b64u(jwk.p)), mpint(b64u(jwk.q))]),
    };
  }
  if (jwk.kty === 'EC' && CURVES[jwk.crv]) {
    const [type, curve] = CURVES[jwk.crv];
    const q = Buffer.concat([Buffer.from([4]), b64u(jwk.x), b64u(jwk.y)]);
    return {
      type, comment,
      publicBlob: Buffer.concat([sshString(type), sshString(curve), sshString(q)]),
      privateFields: Buffer.concat([sshString(curve), sshString(q), mpint(b64u(jwk.d))]),
    };
  }
  if (jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
    const pub = b64u(jwk.x);
    return {
      type: 'ssh-ed25519', comment,
      publicBlob: Buffer.concat([sshString('ssh-ed25519'), sshString(pub)]),
      privateFields: Buffer.concat([sshString(pub), sshString(Buffer.concat([b64u(jwk.d), pub]))]),
    };
  }
  throw new Error(`Keys of this kind (${jwk.kty}${jwk.crv ? ' ' + jwk.crv : ''}) can't be used for SSH.`);
}

/** The first usable key of a PFX as an OpenSSH private key file, encrypted with newPassphrase if given. */
export function pkcs12ToOpenSsh(file: Buffer, password: string, newPassphrase = password): { text: string; key: PlainKey } {
  const c = readPkcs12(file, password);
  const errors: string[] = [];
  for (const k of c.keys) {
    try {
      const plain = plainKeyFrom(k.key, k.name ?? '');
      return { text: writeOpenSshKey(plain, newPassphrase), key: plain };
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  throw new Error(errors[0] ?? 'No usable key.');
}

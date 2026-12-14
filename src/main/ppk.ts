// Reads PuTTY private key files (.ppk, versions 2 and 3) and writes keys in the OpenSSH
// private key format, optionally passphrase-protected the way ssh-keygen does it
// (bcrypt KDF, aes256-ctr). Electron-free and written from the published file format
// descriptions; no third-party code.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { pbkdf as bcryptPbkdf } from 'bcrypt-pbkdf';
import { argon2d, argon2i, argon2id } from 'hash-wasm';

export class PassphraseError extends Error {
  constructor(readonly needed: boolean) {
    super(needed ? 'This key is protected by a passphrase.' : 'The passphrase is not correct.');
  }
}

export interface PlainKey {
  type: string; // ssh-rsa, ssh-ed25519, ecdsa-sha2-nistp256 ...
  comment: string;
  /** SSH wire-format public key blob */
  publicBlob: Buffer;
  /** The OpenSSH private-section fields after the key type, each already length-prefixed. */
  privateFields: Buffer;
}

// ---------- SSH wire helpers ----------

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

export function sshString(data: Buffer | string): Buffer {
  const b = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return Buffer.concat([u32(b.length), b]);
}

/** Splits a buffer of consecutive length-prefixed fields. */
export function readFields(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let p = 0;
  while (p + 4 <= buf.length) {
    const len = buf.readUInt32BE(p);
    if (p + 4 + len > buf.length) break; // trailing padding
    out.push(buf.subarray(p + 4, p + 4 + len));
    p += 4 + len;
  }
  return out;
}

// ---------- PPK reading ----------

interface PpkFile {
  version: 2 | 3;
  type: string;
  encryption: string;
  comment: string;
  publicBlob: Buffer;
  privateBlob: Buffer;
  mac: Buffer;
  kdf: Record<string, string>;
}

export function isPpk(text: string): boolean {
  return /^PuTTY-User-Key-File-[23]:/.test(text.trimStart());
}

function parsePpkFile(text: string): PpkFile {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const head = /^PuTTY-User-Key-File-([23]): (\S+)$/.exec(lines[0]?.trim() ?? '');
  if (!head) throw new Error('This is not a PuTTY key file this app can read (versions 2 and 3 are supported).');
  const fields: Record<string, string> = {};
  let i = 1;
  const takeBlock = (count: number) => {
    const b64 = lines.slice(i, i + count).join('');
    i += count;
    return Buffer.from(b64, 'base64');
  };
  let publicBlob = Buffer.alloc(0);
  let privateBlob = Buffer.alloc(0);
  while (i < lines.length) {
    const m = /^([A-Za-z0-9-]+): ?(.*)$/.exec(lines[i]);
    i++;
    if (!m) continue;
    if (m[1] === 'Public-Lines') publicBlob = takeBlock(Number(m[2]));
    else if (m[1] === 'Private-Lines') privateBlob = takeBlock(Number(m[2]));
    else fields[m[1]] = m[2].trim();
  }
  return {
    version: Number(head[1]) as 2 | 3,
    type: head[2],
    encryption: fields.Encryption ?? 'none',
    comment: fields.Comment ?? '',
    publicBlob,
    privateBlob,
    mac: Buffer.from(fields['Private-MAC'] ?? '', 'hex'),
    kdf: fields,
  };
}

function macInput(f: PpkFile, privatePlain: Buffer): Buffer {
  return Buffer.concat([sshString(f.type), sshString(f.encryption), sshString(f.comment), sshString(f.publicBlob), sshString(privatePlain)]);
}

async function v3Keys(f: PpkFile, passphrase: string): Promise<{ key: Buffer; iv: Buffer; macKey: Buffer }> {
  if (f.encryption === 'none') return { key: Buffer.alloc(32), iv: Buffer.alloc(16), macKey: Buffer.alloc(0) };
  // Electron's crypto library has no Argon2, so this uses a WebAssembly implementation.
  const fn = ({ Argon2id: argon2id, Argon2i: argon2i, Argon2d: argon2d } as Record<string, typeof argon2id>)[f.kdf['Key-Derivation']];
  if (!fn) throw new Error(`Unknown key derivation "${f.kdf['Key-Derivation']}".`);
  const out = Buffer.from(await fn({
    password: Buffer.from(passphrase, 'utf8'),
    salt: Buffer.from(f.kdf['Argon2-Salt'] ?? '', 'hex'),
    parallelism: Number(f.kdf['Argon2-Parallelism']),
    memorySize: Number(f.kdf['Argon2-Memory']),
    iterations: Number(f.kdf['Argon2-Passes']),
    hashLength: 80,
    outputType: 'binary',
  }));
  return { key: out.subarray(0, 32), iv: out.subarray(32, 48), macKey: out.subarray(48, 80) };
}

function v2Keys(passphrase: string): { key: Buffer; iv: Buffer; macKey: Buffer } {
  const sha1 = (...parts: Buffer[]) => createHash('sha1').update(Buffer.concat(parts)).digest();
  const pass = Buffer.from(passphrase, 'utf8');
  const key = Buffer.concat([sha1(u32(0), pass), sha1(u32(1), pass)]).subarray(0, 32);
  const macKey = sha1(Buffer.from('putty-private-key-file-mac-key'), pass);
  return { key, iv: Buffer.alloc(16), macKey };
}

/** Decodes a .ppk file. Throws PassphraseError when a passphrase is needed or wrong. */
export async function readPpk(text: string, passphrase = ''): Promise<PlainKey> {
  const f = parsePpkFile(text);
  const encrypted = f.encryption !== 'none';
  if (encrypted && f.encryption !== 'aes256-cbc') throw new Error(`Unsupported PuTTY key encryption "${f.encryption}".`);
  if (encrypted && !passphrase) throw new PassphraseError(true);
  const { key, iv, macKey } = f.version === 3 ? await v3Keys(f, passphrase) : v2Keys(encrypted ? passphrase : '');
  let privatePlain = f.privateBlob;
  if (encrypted) {
    const d = createDecipheriv('aes-256-cbc', key, iv);
    d.setAutoPadding(false);
    privatePlain = Buffer.concat([d.update(f.privateBlob), d.final()]);
  }
  const mac = createHmac(f.version === 3 ? 'sha256' : 'sha1', macKey).update(macInput(f, privatePlain)).digest();
  if (mac.length !== f.mac.length || !timingSafeEqual(mac, f.mac)) {
    if (encrypted) throw new PassphraseError(false);
    throw new Error('The PuTTY key file is damaged (its checksum does not match).');
  }
  return { type: f.type, comment: f.comment, publicBlob: f.publicBlob, privateFields: opensshPrivateFields(f.type, f.publicBlob, privatePlain) };
}

/** Rearranges PuTTY's public and private parts into the OpenSSH private-section layout. */
function opensshPrivateFields(type: string, publicBlob: Buffer, privatePlain: Buffer): Buffer {
  const pub = readFields(publicBlob).slice(1); // drop the key type
  const priv = readFields(privatePlain);
  if (type === 'ssh-rsa') {
    const [e, n] = pub;
    const [d, p, q, iqmp] = priv;
    return Buffer.concat([n, e, d, iqmp, p, q].map(sshString));
  }
  if (type === 'ssh-ed25519') {
    const [pk] = pub;
    const [seed] = priv;
    return Buffer.concat([sshString(pk), sshString(Buffer.concat([seed, pk]))]);
  }
  if (type.startsWith('ecdsa-sha2-')) {
    const [curve, q] = pub;
    const [d] = priv;
    return Buffer.concat([sshString(curve), sshString(q), sshString(d)]);
  }
  throw new Error(`PuTTY keys of type ${type} are not supported. Use an RSA, ECDSA or Ed25519 key.`);
}

// ---------- OpenSSH writing ----------

const BCRYPT_ROUNDS = 16;

/** Encodes a key in the OpenSSH private key format, encrypted when a passphrase is given. */
export function writeOpenSshKey(k: PlainKey, passphrase = ''): string {
  const check = randomBytes(4);
  const encrypt = passphrase.length > 0;
  const block = encrypt ? 16 : 8;
  let body = Buffer.concat([check, check, sshString(k.type), k.privateFields, sshString(k.comment)]);
  const padLen = (block - (body.length % block)) % block;
  body = Buffer.concat([body, Buffer.from(Array.from({ length: padLen }, (_, i) => i + 1))]);

  let kdfOptions = Buffer.alloc(0);
  if (encrypt) {
    const salt = randomBytes(16);
    kdfOptions = Buffer.concat([sshString(salt), u32(BCRYPT_ROUNDS)]);
    const pass = Buffer.from(passphrase, 'utf8');
    const derived = Buffer.alloc(48);
    if (bcryptPbkdf(pass, pass.length, salt, salt.length, derived, derived.length, BCRYPT_ROUNDS) !== 0) throw new Error('Key derivation failed.');
    const c = createCipheriv('aes-256-ctr', derived.subarray(0, 32), derived.subarray(32, 48));
    body = Buffer.concat([c.update(body), c.final()]);
  }
  const blob = Buffer.concat([
    Buffer.from('openssh-key-v1\0', 'latin1'),
    sshString(encrypt ? 'aes256-ctr' : 'none'),
    sshString(encrypt ? 'bcrypt' : 'none'),
    sshString(kdfOptions),
    u32(1),
    sshString(k.publicBlob),
    sshString(body),
  ]);
  const b64 = blob.toString('base64').replace(/.{1,70}/g, '$&\n');
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}-----END OPENSSH PRIVATE KEY-----\n`;
}

/** The one-line OpenSSH public key for a decoded key. */
export function publicLine(k: PlainKey): string {
  return `${k.type} ${k.publicBlob.toString('base64')}${k.comment ? ' ' + k.comment : ''}`;
}

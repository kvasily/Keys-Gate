// Smart cards and hardware tokens (PIV, CAC, YubiKey PIV, HSMs) through a PKCS#11 library such
// as OpenSC. The private key never leaves the card: the card signs the SSH login challenge.
// `pkcs11js` is an optional native module loaded on first use; without it this feature reports
// that it isn't available and the rest of the app is unaffected. Electron-free.
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { BaseAgent, utils, type ParsedKey } from 'ssh2';
import { wireString, type SignatureBlob } from './sshKeys';

// The parts of pkcs11js used here (kept local so the app builds when the module is missing).
type Handle = Buffer;
interface Attr { type: number; value?: Buffer | number | boolean | string }
interface Pkcs11Api {
  load(path: string): void;
  C_Initialize(): void;
  C_GetSlotList(tokenPresent?: boolean): Handle[];
  C_GetTokenInfo(slot: Handle): { label: string; flags: number; serialNumber: string };
  C_OpenSession(slot: Handle, flags: number): Handle;
  C_CloseSession(session: Handle): void;
  C_Login(session: Handle, userType: number, pin?: string): void;
  C_Logout(session: Handle): void;
  C_FindObjectsInit(session: Handle, template: Attr[]): void;
  C_FindObjects(session: Handle, max: number): Handle[];
  C_FindObjectsFinal(session: Handle): void;
  C_GetAttributeValue(session: Handle, object: Handle, template: Attr[]): Attr[];
  C_SignInit(session: Handle, mechanism: { mechanism: number }, key: Handle): void;
  C_Sign(session: Handle, data: Buffer, out: Buffer): Buffer;
}

const CKO_CERTIFICATE = 1, CKO_PUBLIC_KEY = 2, CKO_PRIVATE_KEY = 3;
const CKA_CLASS = 0x0, CKA_LABEL = 0x3, CKA_VALUE = 0x11, CKA_KEY_TYPE = 0x100, CKA_ID = 0x102;
const CKA_MODULUS = 0x120, CKA_PUBLIC_EXPONENT = 0x122, CKA_EC_PARAMS = 0x180, CKA_EC_POINT = 0x181;
const CKK_RSA = 0, CKK_EC = 3;
const CKU_USER = 1;
const CKF_SERIAL_SESSION = 4;
const CKF_LOGIN_REQUIRED = 4; // token flag
const CKR_USER_ALREADY_LOGGED_IN = 0x100, CKR_CRYPTOKI_ALREADY_INITIALIZED = 0x191, CKR_PIN_INCORRECT = 0xa0, CKR_PIN_LOCKED = 0xa4;
const CKM_RSA_PKCS = 0x1, CKM_ECDSA = 0x1041;

/** Where common PKCS#11 libraries are installed, tried in order when a session names none. */
export function defaultLibraries(platform = process.platform): string[] {
  if (platform === 'win32') return ['C:\\Windows\\System32\\opensc-pkcs11.dll', 'C:\\Program Files\\OpenSC Project\\OpenSC\\pkcs11\\opensc-pkcs11.dll', 'C:\\Program Files\\Yubico\\Yubico PIV Tool\\bin\\libykcs11.dll'];
  if (platform === 'darwin') return ['/Library/OpenSC/lib/opensc-pkcs11.so', '/opt/homebrew/lib/opensc-pkcs11.so', '/usr/local/lib/opensc-pkcs11.so', '/usr/local/lib/libykcs11.dylib'];
  return ['/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so', '/usr/lib/aarch64-linux-gnu/opensc-pkcs11.so', '/usr/lib/opensc-pkcs11.so', '/usr/lib64/opensc-pkcs11.so', '/usr/lib/x86_64-linux-gnu/libykcs11.so'];
}

export function findLibrary(configured?: string): string | null {
  if (configured?.trim()) return configured.trim();
  return defaultLibraries().find((p) => existsSync(p)) ?? null;
}

let mod: { PKCS11: new () => Pkcs11Api } | null | undefined;
/** The native module, or null when it isn't installed or doesn't load on this system. */
export function loadPkcs11Module(): { PKCS11: new () => Pkcs11Api } | null {
  if (mod !== undefined) return mod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('pkcs11js') as { PKCS11: new () => Pkcs11Api };
  } catch {
    mod = null;
  }
  return mod;
}

// One loaded and initialised library per path, shared by every connection.
const libraries = new Map<string, Pkcs11Api>();
function library(path: string): Pkcs11Api {
  const cached = libraries.get(path);
  if (cached) return cached;
  const m = loadPkcs11Module();
  if (!m) throw new Error('Smart card support is not available in this build (the pkcs11js module is missing). You can still use the card through an SSH agent that supports it.');
  if (!existsSync(path)) throw new Error(`The PKCS#11 library ${path} does not exist. Install OpenSC or your card vendor's middleware, or set the library in the session's Authentication page.`);
  const p = new m.PKCS11();
  p.load(path);
  try { p.C_Initialize(); } catch (err) { if (codeOf(err) !== CKR_CRYPTOKI_ALREADY_INITIALIZED) throw err; }
  libraries.set(path, p);
  return p;
}

const codeOf = (err: unknown) => (err as { code?: number })?.code;

export interface CardKey {
  /** SSH public key blob. */
  blob: Buffer;
  type: string;
  label: string;
  id: string;
  tokenLabel: string;
  /** "ssh-rsa AAAA... label" for authorized_keys. */
  openssh: string;
}

function mpint(b: Buffer): Buffer {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  let v = b.subarray(i);
  if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return wireString(v);
}

const CURVES: Record<string, { name: string; hash: string }> = {
  '06082a8648ce3d030107': { name: 'nistp256', hash: 'sha256' },
  '06052b81040022': { name: 'nistp384', hash: 'sha384' },
  '06052b81040023': { name: 'nistp521', hash: 'sha512' },
};
const JWK_CURVES: Record<string, string> = { 'P-256': '06082a8648ce3d030107', 'P-384': '06052b81040022', 'P-521': '06052b81040023' };

/** CKA_EC_POINT is usually a DER OCTET STRING around the point; take the point out. */
export function unwrapEcPoint(v: Buffer): Buffer {
  if (v[0] !== 0x04) return v;
  if (v.length > 2 && v[1] === v.length - 2 && v[2] === 0x04) return v.subarray(2);
  if (v.length > 3 && v[1] === 0x81 && v[2] === v.length - 3 && v[3] === 0x04) return v.subarray(3);
  return v;
}

export function rsaBlob(n: Buffer, e: Buffer): Buffer {
  return Buffer.concat([wireString(Buffer.from('ssh-rsa')), mpint(e), mpint(n)]);
}

export function ecBlob(paramsHex: string, point: Buffer): Buffer | null {
  const c = CURVES[paramsHex];
  if (!c) return null;
  const type = `ecdsa-sha2-${c.name}`;
  return Buffer.concat([wireString(Buffer.from(type)), wireString(Buffer.from(c.name)), wireString(point)]);
}

function blobFromCertificate(der: Buffer): Buffer | null {
  const jwk = new X509Certificate(der).publicKey.export({ format: 'jwk' }) as { kty: string; n?: string; e?: string; crv?: string; x?: string; y?: string };
  if (jwk.kty === 'RSA') return rsaBlob(Buffer.from(jwk.n!, 'base64url'), Buffer.from(jwk.e!, 'base64url'));
  if (jwk.kty === 'EC' && jwk.crv && JWK_CURVES[jwk.crv]) {
    return ecBlob(JWK_CURVES[jwk.crv], Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]));
  }
  return null;
}

const DIGEST_INFO: Record<string, string> = {
  sha1: '3021300906052b0e03021a05000414',
  sha256: '3031300d060960864801650304020105000420',
  sha512: '3051300d060960864801650304020305000440',
};

/** An open session on one token: lists its keys and signs with them. */
export class CardSession {
  private keys: (CardKey & { handle: Handle; keyType: number; curveHash?: string })[] = [];

  private constructor(private readonly p: Pkcs11Api, private readonly session: Handle, readonly tokenLabel: string, readonly needsLogin: boolean) {}

  /**
   * Opens the first token with a matching label (or the first token at all). Call login() with
   * the PIN when needsLogin is true, then loadKeys().
   */
  static open(libraryPath: string, tokenLabel?: string): CardSession {
    const p = library(libraryPath);
    const slots = p.C_GetSlotList(true);
    if (!slots.length) throw new Error('No smart card or token was found. Is it inserted?');
    for (const slot of slots) {
      const info = p.C_GetTokenInfo(slot);
      const label = info.label.trim();
      if (tokenLabel && label !== tokenLabel.trim()) continue;
      const session = p.C_OpenSession(slot, CKF_SERIAL_SESSION);
      return new CardSession(p, session, label, !!(info.flags & CKF_LOGIN_REQUIRED));
    }
    throw new Error(`No token named "${tokenLabel}" was found.`);
  }

  login(pin: string): void {
    try {
      this.p.C_Login(this.session, CKU_USER, pin);
    } catch (err) {
      const code = codeOf(err);
      if (code === CKR_USER_ALREADY_LOGGED_IN) return;
      if (code === CKR_PIN_INCORRECT) throw new Error('Wrong PIN.');
      if (code === CKR_PIN_LOCKED) throw new Error('The card is locked: too many wrong PINs. Unblock it with your PUK or administrator.');
      throw err;
    }
  }

  private find(cls: number): Handle[] {
    this.p.C_FindObjectsInit(this.session, [{ type: CKA_CLASS, value: cls }]);
    try {
      return this.p.C_FindObjects(this.session, 256);
    } finally {
      this.p.C_FindObjectsFinal(this.session);
    }
  }

  private attrs(obj: Handle, types: number[]): Map<number, Buffer> {
    const out = new Map<number, Buffer>();
    for (const t of types) {
      // One at a time: a token may refuse an attribute it doesn't have.
      try {
        const [a] = this.p.C_GetAttributeValue(this.session, obj, [{ type: t }]);
        if (Buffer.isBuffer(a.value)) out.set(t, a.value);
      } catch { /* not present */ }
    }
    return out;
  }

  /** Public keys on the card, by CKA_ID (hex), from public key objects or certificates. No PIN needed. */
  private publicBlobs(): Map<string, { blob: Buffer; label: string }> {
    const publics = new Map<string, { blob: Buffer; label: string }>();
    for (const o of this.find(CKO_PUBLIC_KEY)) {
      const a = this.attrs(o, [CKA_ID, CKA_LABEL, CKA_KEY_TYPE, CKA_MODULUS, CKA_PUBLIC_EXPONENT, CKA_EC_PARAMS, CKA_EC_POINT]);
      const id = a.get(CKA_ID)?.toString('hex') ?? '';
      let blob: Buffer | null = null;
      if (a.get(CKA_MODULUS) && a.get(CKA_PUBLIC_EXPONENT)) blob = rsaBlob(a.get(CKA_MODULUS)!, a.get(CKA_PUBLIC_EXPONENT)!);
      else if (a.get(CKA_EC_PARAMS) && a.get(CKA_EC_POINT)) blob = ecBlob(a.get(CKA_EC_PARAMS)!.toString('hex'), unwrapEcPoint(a.get(CKA_EC_POINT)!));
      if (blob && !publics.has(id)) publics.set(id, { blob, label: a.get(CKA_LABEL)?.toString('utf8') || `key ${id}` });
    }
    for (const o of this.find(CKO_CERTIFICATE)) {
      const a = this.attrs(o, [CKA_ID, CKA_LABEL, CKA_VALUE]);
      const id = a.get(CKA_ID)?.toString('hex') ?? '';
      if (publics.has(id) || !a.get(CKA_VALUE)) continue;
      try {
        const b = blobFromCertificate(a.get(CKA_VALUE)!);
        if (b) publics.set(id, { blob: b, label: a.get(CKA_LABEL)?.toString('utf8') || `key ${id}` });
      } catch { /* not X.509 */ }
    }
    return publics;
  }

  private describe(blob: Buffer, label: string, id: string): CardKey {
    const type = blob.subarray(4, 4 + blob.readUInt32BE(0)).toString();
    return { blob, type, label, id, tokenLabel: this.tokenLabel, openssh: `${type} ${blob.toString('base64')} ${label.replace(/\s+/g, '_')}@${this.tokenLabel.replace(/\s+/g, '_') || 'card'}` };
  }

  /** The card's public keys in OpenSSH form, for a server's authorized_keys. Works without the PIN on most cards. */
  publicKeys(): CardKey[] {
    return [...this.publicBlobs()].map(([id, p]) => this.describe(p.blob, p.label, id));
  }

  /** Finds private keys (needs the PIN on most cards) and pairs them with their public halves. */
  loadKeys(): CardKey[] {
    const publics = this.publicBlobs();
    this.keys = [];
    for (const o of this.find(CKO_PRIVATE_KEY)) {
      const a = this.attrs(o, [CKA_ID, CKA_LABEL, CKA_KEY_TYPE, CKA_EC_PARAMS]);
      const id = a.get(CKA_ID)?.toString('hex') ?? '';
      const blob = publics.get(id)?.blob;
      if (!blob) continue;
      const keyType = a.get(CKA_KEY_TYPE)?.readUIntLE(0, Math.min(6, a.get(CKA_KEY_TYPE)!.length)) ?? -1;
      if (keyType !== CKK_RSA && keyType !== CKK_EC) continue;
      const info = this.describe(blob, a.get(CKA_LABEL)?.toString('utf8') || `key ${id}`, id);
      const curveHash = keyType === CKK_EC ? CURVES[(a.get(CKA_EC_PARAMS) ?? Buffer.alloc(0)).toString('hex')]?.hash ?? curveFor(info.type) : undefined;
      this.keys.push({ ...info, handle: o, keyType, curveHash });
    }
    return this.keys.map(({ blob, type, label, id, tokenLabel, openssh }) => ({ blob, type, label, id, tokenLabel, openssh }));
  }

  /**
   * Signs SSH data with the key whose public blob is `blob`. Returns the full SSH signature blob.
   * hash: 'sha512' / 'sha256' pick rsa-sha2-512 / -256 for RSA; anything else means ssh-rsa (SHA-1).
   */
  sign(blob: Buffer, data: Buffer, hash?: string): Buffer {
    const k = this.keys.find((x) => x.blob.equals(blob));
    if (!k) throw new Error('That key is not on the card.');
    if (k.keyType === CKK_RSA) {
      const h = hash === 'sha512' || hash === 'sha256' ? hash : 'sha1';
      const algo = h === 'sha512' ? 'rsa-sha2-512' : h === 'sha256' ? 'rsa-sha2-256' : 'ssh-rsa';
      const input = Buffer.concat([Buffer.from(DIGEST_INFO[h], 'hex'), createHash(h).update(data).digest()]);
      this.p.C_SignInit(this.session, { mechanism: CKM_RSA_PKCS }, k.handle);
      const sig = this.p.C_Sign(this.session, input, Buffer.alloc(1024));
      return Buffer.concat([wireString(Buffer.from(algo)), wireString(sig)]);
    }
    const digest = createHash(k.curveHash ?? 'sha256').update(data).digest();
    this.p.C_SignInit(this.session, { mechanism: CKM_ECDSA }, k.handle);
    const raw = this.p.C_Sign(this.session, digest, Buffer.alloc(200));
    const half = raw.length / 2;
    const inner = Buffer.concat([mpint(raw.subarray(0, half)), mpint(raw.subarray(half))]);
    return Buffer.concat([wireString(Buffer.from(k.type)), wireString(inner)]);
  }

  close(): void {
    try { this.p.C_Logout(this.session); } catch { /* not logged in */ }
    try { this.p.C_CloseSession(this.session); } catch { /* already closed */ }
  }
}

function curveFor(type: string): string {
  return type.endsWith('nistp384') ? 'sha384' : type.endsWith('nistp521') ? 'sha512' : 'sha256';
}

/** Offers the card's keys to the SSH library like an agent would; the card does the signing. */
export class CardAgent extends BaseAgent<ParsedKey> {
  constructor(private readonly card: CardSession, private readonly keys: CardKey[]) {
    super();
  }

  getIdentities(cb: (err: Error | undefined, keys?: ParsedKey[]) => void): void {
    const out: ParsedKey[] = [];
    for (const k of this.keys) {
      const parsed = utils.parseKey(k.blob);
      if (parsed instanceof Error) continue;
      const one = Array.isArray(parsed) ? parsed[0] : parsed;
      one.comment = k.label;
      out.push(one);
    }
    cb(undefined, out);
  }

  sign(pubKey: ParsedKey, data: Buffer, options: { hash?: string } | ((err: Error | undefined, sig?: Buffer) => void), cb?: (err: Error | undefined, sig?: Buffer) => void): boolean {
    if (typeof options === 'function') { cb = options; options = {}; }
    const done = cb ?? (() => {});
    try {
      const full = this.card.sign(pubKey.getPublicSSH(), data, options?.hash);
      done(undefined, { sshSignatureBlob: full } satisfies SignatureBlob as unknown as Buffer);
    } catch (err) {
      done(err as Error);
    }
    return true;
  }
}

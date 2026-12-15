// OpenPGP key manager: a keyring of public keys and (sealed) private keys, plus encrypt, decrypt,
// sign and verify. Electron-free so it can be unit-tested; the OpenPGP work is done by openpgp.js.
//
// Storage: one JSON file. Public keys are stored as armored text. Private keys are stored only
// sealed by the app's secret vault (the OS keychain, or the master password when one is set), on
// top of any OpenPGP passphrase the key has, so a key without a passphrase is never on disk in
// plain text.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as openpgp from 'openpgp';

type GenerateKeyOptions = Parameters<typeof openpgp.generateKey>[0];
type VerificationResult = Awaited<ReturnType<typeof openpgp.verify>>['signatures'][number];
import type { PgpAlgorithm, PgpGenerateRequest, PgpKeyInfo, PgpSignatureInfo } from '../shared/types';

/** What seals private keys: the app's SecretVault. */
export interface Sealer {
  /** null when secrets can't be saved right now (locked, or no keychain). */
  encrypt(plain: string): string | null;
  /** null when the value can't be read here (locked, another computer, damaged). */
  decrypt(sealed: string): string | null;
  readonly locked?: boolean;
}

interface StoredKey {
  fingerprint: string;
  publicKey: string;
  /** The armored private key, sealed by the vault. */
  encryptedPrivateKey?: string;
  /** Whether the private key also has its own OpenPGP passphrase. */
  passphrase?: boolean;
  added: string;
}

interface KeyringFile {
  version: 1;
  keys: StoredKey[];
}

/** Thrown when a private key needs its passphrase; the UI asks and tries again. */
export class PgpPassphraseNeeded extends Error {
  constructor(readonly fingerprint: string, readonly userId: string, readonly wrong: boolean) {
    super(wrong ? `The passphrase for ${userId} is not right.` : `Enter the passphrase for ${userId}.`);
  }
}

export const LOCKED_MESSAGE = 'Private keys are protected by your master password. Unlock it first.';
const NO_KEYCHAIN = 'This computer has no keychain to protect private keys. Set a master password first (Tools > Master Password).';
const MAX_IMPORT = 4 * 1024 * 1024;

const ALGORITHM: Record<PgpAlgorithm, Partial<GenerateKeyOptions>> = {
  curve25519: { type: 'ecc', curve: 'curve25519Legacy' },
  rsa4096: { type: 'rsa', rsaBits: 4096 },
  rsa3072: { type: 'rsa', rsaBits: 3072 },
};

function describeAlgorithm(key: openpgp.Key): string {
  const info = key.getAlgorithmInfo() as { algorithm: string; bits?: number; curve?: string };
  if (info.bits) return `RSA ${info.bits}`;
  const curve = (info.curve ?? '').replace(/Legacy$/, '');
  return curve === 'ed25519' || info.algorithm.startsWith('eddsa') || info.algorithm === 'ed25519' ? 'Ed25519' : curve ? `ECC ${curve}` : info.algorithm;
}

export function formatFingerprint(fp: string): string {
  return fp.toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}

const isArmored = (data: Uint8Array | string) =>
  typeof data === 'string' || Buffer.from(data.subarray(0, 64)).toString('latin1').includes('-----BEGIN PGP');

const asText = (data: Uint8Array | string) => (typeof data === 'string' ? data : Buffer.from(data).toString('utf8'));

export class PgpKeyring {
  private file: KeyringFile;

  constructor(private readonly path: string, private readonly sealer: Sealer) {
    this.file = { version: 1, keys: [] };
    try {
      if (existsSync(path)) {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<KeyringFile>;
        if (Array.isArray(raw.keys)) this.file.keys = raw.keys.filter((k) => k && typeof k.fingerprint === 'string' && typeof k.publicKey === 'string');
      }
    } catch { /* unreadable: start empty rather than refuse to open */ }
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.file, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  /** For the master password change: every sealed private key, converted. */
  reencrypt(convert: (old: string) => string | undefined): void {
    for (const k of this.file.keys) {
      if (!k.encryptedPrivateKey) continue;
      const next = convert(k.encryptedPrivateKey);
      if (next === undefined) { delete k.encryptedPrivateKey; delete k.passphrase; } else k.encryptedPrivateKey = next;
    }
    this.save();
  }

  private find(fp: string): StoredKey {
    const k = this.file.keys.find((x) => x.fingerprint === fp.toLowerCase());
    if (!k) throw new Error('That key is no longer in the keyring.');
    return k;
  }

  private async describe(k: StoredKey): Promise<PgpKeyInfo> {
    const key = await openpgp.readKey({ armoredKey: k.publicKey });
    const expires = await key.getExpirationTime().catch(() => null);
    const revoked = await key.isRevoked().catch(() => false);
    const canEncrypt = !!(await key.getEncryptionKey().catch(() => null));
    const userIds = key.getUserIDs();
    return {
      fingerprint: k.fingerprint,
      keyId: key.getKeyID().toHex().toUpperCase(),
      userIds,
      primaryUserId: userIds[0] ?? '(no user ID)',
      algorithm: describeAlgorithm(key),
      created: key.getCreationTime().toISOString(),
      expires: expires instanceof Date ? expires.toISOString() : null,
      expired: expires instanceof Date && expires.getTime() < Date.now(),
      revoked,
      canEncrypt,
      hasPrivate: !!k.encryptedPrivateKey,
      passphrase: !!k.passphrase,
    };
  }

  async list(): Promise<PgpKeyInfo[]> {
    const out: PgpKeyInfo[] = [];
    for (const k of this.file.keys) {
      try { out.push(await this.describe(k)); } catch { /* skip a damaged entry */ }
    }
    return out.sort((a, b) => Number(b.hasPrivate) - Number(a.hasPrivate) || a.primaryUserId.localeCompare(b.primaryUserId));
  }

  private seal(armoredPrivate: string): string {
    const sealed = this.sealer.encrypt(armoredPrivate);
    if (sealed === null) throw new Error(this.sealer.locked ? LOCKED_MESSAGE : NO_KEYCHAIN);
    return sealed;
  }

  /** The stored private key, still protected by its own passphrase if it has one. */
  private async privateKey(k: StoredKey): Promise<openpgp.PrivateKey> {
    if (!k.encryptedPrivateKey) throw new Error('Only the public part of this key is in the keyring.');
    const armored = this.sealer.decrypt(k.encryptedPrivateKey);
    if (armored === null) throw new Error(this.sealer.locked ? LOCKED_MESSAGE : 'This private key was saved on another computer or is damaged, so it cannot be read here.');
    return openpgp.readPrivateKey({ armoredKey: armored });
  }

  /** The private key ready to use: unlocked with its passphrase when it has one. */
  private async unlocked(k: StoredKey, passphrase?: string): Promise<openpgp.PrivateKey> {
    const key = await this.privateKey(k);
    if (key.isDecrypted()) return key;
    const userId = key.getUserIDs()[0] ?? formatFingerprint(k.fingerprint);
    if (!passphrase) throw new PgpPassphraseNeeded(k.fingerprint, userId, false);
    try {
      return await openpgp.decryptKey({ privateKey: key, passphrase });
    } catch {
      throw new PgpPassphraseNeeded(k.fingerprint, userId, true);
    }
  }

  async generate(req: PgpGenerateRequest): Promise<PgpKeyInfo> {
    const name = req.name.trim(), email = req.email.trim();
    if (!name && !email) throw new Error('Enter a name or an email address.');
    if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('That email address does not look right.');
    const algo = ALGORITHM[req.algorithm];
    if (!algo) throw new Error('Unknown key type.');
    const days = Math.max(0, Math.floor(req.expiresDays ?? 0));
    const { privateKey, publicKey } = await openpgp.generateKey({
      ...algo,
      userIDs: [{ name: name || undefined, email: email || undefined, comment: req.comment?.trim() || undefined }],
      passphrase: req.passphrase || undefined,
      keyExpirationTime: days ? days * 86400 : 0,
      format: 'armored',
    } as GenerateKeyOptions & { format: 'armored' });
    const fingerprint = (await openpgp.readKey({ armoredKey: publicKey })).getFingerprint();
    this.file.keys.push({ fingerprint, publicKey, encryptedPrivateKey: this.seal(privateKey), passphrase: !!req.passphrase, added: new Date().toISOString() });
    this.save();
    return this.describe(this.find(fingerprint));
  }

  /** Imports every key in an armored or binary block. Existing keys are merged. */
  async import(data: Uint8Array | string): Promise<{ added: string[]; updated: string[] }> {
    if ((typeof data === 'string' ? data.length : data.byteLength) > MAX_IMPORT) throw new Error('That file is too big to be a key.');
    let keys: openpgp.Key[];
    try {
      keys = isArmored(data)
        ? await openpgp.readKeys({ armoredKeys: asText(data) })
        : await openpgp.readKeys({ binaryKeys: data as Uint8Array });
    } catch {
      throw new Error('No OpenPGP keys were found in that text or file.');
    }
    const added: string[] = [], updated: string[] = [];
    for (const key of keys) {
      const fingerprint = key.getFingerprint();
      const pub = key.toPublic();
      const existing = this.file.keys.find((k) => k.fingerprint === fingerprint);
      if (existing) {
        // Merge new user IDs, subkeys and signatures (revocations too) into the stored key.
        const merged = await (await openpgp.readKey({ armoredKey: existing.publicKey })).update(pub);
        existing.publicKey = merged.armor();
        if (key.isPrivate() && !existing.encryptedPrivateKey) {
          existing.encryptedPrivateKey = this.seal(key.armor());
          existing.passphrase = !(key as openpgp.PrivateKey).isDecrypted();
        }
        updated.push(fingerprint);
      } else {
        this.file.keys.push({
          fingerprint,
          publicKey: pub.armor(),
          encryptedPrivateKey: key.isPrivate() ? this.seal(key.armor()) : undefined,
          passphrase: key.isPrivate() ? !(key as openpgp.PrivateKey).isDecrypted() : undefined,
          added: new Date().toISOString(),
        });
        added.push(fingerprint);
      }
    }
    this.save();
    return { added, updated };
  }

  exportPublic(fp: string): string {
    return this.find(fp).publicKey;
  }

  /** Armored private key; protected by its passphrase when it has one. */
  async exportPrivate(fp: string): Promise<string> {
    return (await this.privateKey(this.find(fp))).armor();
  }

  /** Removes the whole key, or with privateOnly just its private part. */
  remove(fp: string, privateOnly = false): void {
    const k = this.find(fp);
    if (privateOnly) { delete k.encryptedPrivateKey; delete k.passphrase; } else this.file.keys = this.file.keys.filter((x) => x !== k);
    this.save();
  }

  /** Sets, changes or (with an empty next) removes a key's own passphrase. */
  async changePassphrase(fp: string, current: string | undefined, next: string): Promise<void> {
    const k = this.find(fp);
    const key = await this.unlocked(k, current);
    const out = next ? await openpgp.encryptKey({ privateKey: key, passphrase: next }) : key;
    k.encryptedPrivateKey = this.seal(out.armor());
    k.passphrase = !!next;
    this.save();
  }

  private async publicKeys(fps: string[]): Promise<openpgp.Key[]> {
    return Promise.all(fps.map((fp) => openpgp.readKey({ armoredKey: this.find(fp).publicKey })));
  }

  private async allPublicKeys(): Promise<openpgp.Key[]> {
    const out: openpgp.Key[] = [];
    for (const k of this.file.keys) {
      try { out.push(await openpgp.readKey({ armoredKey: k.publicKey })); } catch { /* skip */ }
    }
    return out;
  }

  private async describeSignatures(sigs: VerificationResult[]): Promise<PgpSignatureInfo[]> {
    const keys = await this.allPublicKeys();
    return Promise.all(sigs.map(async (s) => {
      const keyId = s.keyID.toHex().toUpperCase();
      const signer = keys.find((k) => k.getKeys(s.keyID).length > 0);
      let valid = false, problem: string | undefined;
      try { valid = await s.verified; } catch (err) { problem = (err as Error).message; }
      if (!signer) problem = 'The signer\'s public key is not in the keyring.';
      return { keyId, fingerprint: signer?.getFingerprint(), signer: signer?.getUserIDs()[0], valid: valid && !!signer, problem };
    }));
  }

  /** Encrypts to the recipients' keys; signs too when a signer is given. */
  async encrypt(opts: { data: Uint8Array | string; recipients: string[]; signer?: string; passphrase?: string; armor: boolean }): Promise<Uint8Array | string> {
    if (!opts.recipients.length) throw new Error('Choose at least one recipient.');
    const encryptionKeys = await this.publicKeys(opts.recipients);
    for (const key of encryptionKeys) {
      if (!(await key.getEncryptionKey().catch(() => null))) throw new Error(`${key.getUserIDs()[0] ?? formatFingerprint(key.getFingerprint())} cannot be used for encryption (expired, revoked or sign-only).`);
    }
    const signingKeys = opts.signer ? [await this.unlocked(this.find(opts.signer), opts.passphrase)] : undefined;
    const message = typeof opts.data === 'string' ? await openpgp.createMessage({ text: opts.data }) : await openpgp.createMessage({ binary: opts.data });
    return opts.armor
      ? await openpgp.encrypt({ message, encryptionKeys, signingKeys, format: 'armored' })
      : await openpgp.encrypt({ message, encryptionKeys, signingKeys, format: 'binary' }) as Uint8Array;
  }

  /** Decrypts with whichever private key in the keyring the message was encrypted to. */
  async decrypt(opts: { data: Uint8Array | string; passphrases?: Record<string, string>; binary?: boolean }): Promise<{ data: Uint8Array | string; signatures: PgpSignatureInfo[] }> {
    let message: openpgp.Message<Uint8Array | string>;
    try {
      message = isArmored(opts.data)
        ? await openpgp.readMessage({ armoredMessage: asText(opts.data) })
        : await openpgp.readMessage({ binaryMessage: opts.data as Uint8Array });
    } catch {
      throw new Error('That is not an OpenPGP message.');
    }
    const wanted = message.getEncryptionKeyIDs();
    if (!wanted.length) throw new Error('That message is not encrypted. Use Verify for signed messages.');
    const candidates = this.file.keys.filter((k) => k.encryptedPrivateKey);
    const matching: StoredKey[] = [];
    for (const k of candidates) {
      const pub = await openpgp.readKey({ armoredKey: k.publicKey });
      if (wanted.some((id) => pub.getKeys(id).length > 0)) matching.push(k);
    }
    if (!matching.length) throw new Error('None of your private keys can decrypt this message.');
    // Use a key that needs no passphrase, or one whose passphrase we were given, before asking.
    let lastNeed: PgpPassphraseNeeded | undefined;
    for (const k of matching) {
      let key: openpgp.PrivateKey;
      try {
        key = await this.unlocked(k, opts.passphrases?.[k.fingerprint]);
      } catch (err) {
        if (err instanceof PgpPassphraseNeeded) { lastNeed ??= err; if (err.wrong) lastNeed = err; continue; }
        throw err;
      }
      const verificationKeys = await this.allPublicKeys();
      const result = opts.binary
        ? await openpgp.decrypt({ message, decryptionKeys: key, verificationKeys, format: 'binary' })
        : await openpgp.decrypt({ message, decryptionKeys: key, verificationKeys });
      return { data: result.data as Uint8Array | string, signatures: await this.describeSignatures(result.signatures) };
    }
    throw lastNeed!;
  }

  /** cleartext: readable text with a signature block; detached: only the signature; inline: a signed message. */
  async sign(opts: { data: Uint8Array | string; signer: string; passphrase?: string; mode: 'cleartext' | 'detached' | 'inline'; armor: boolean }): Promise<Uint8Array | string> {
    const signingKeys = await this.unlocked(this.find(opts.signer), opts.passphrase);
    if (opts.mode === 'cleartext') {
      const message = await openpgp.createCleartextMessage({ text: asText(opts.data) });
      return openpgp.sign({ message, signingKeys });
    }
    const message = typeof opts.data === 'string' ? await openpgp.createMessage({ text: opts.data }) : await openpgp.createMessage({ binary: opts.data });
    const detached = opts.mode === 'detached';
    return opts.armor
      ? await openpgp.sign({ message, signingKeys, detached, format: 'armored' })
      : await openpgp.sign({ message, signingKeys, detached, format: 'binary' }) as Uint8Array;
  }

  /** Checks a clear-signed or signed message, or data against a detached signature. */
  async verify(opts: { data: Uint8Array | string; signature?: Uint8Array | string }): Promise<{ data?: Uint8Array | string; signatures: PgpSignatureInfo[] }> {
    const verificationKeys = await this.allPublicKeys();
    if (opts.signature) {
      const signature = isArmored(opts.signature)
        ? await openpgp.readSignature({ armoredSignature: asText(opts.signature) })
        : await openpgp.readSignature({ binarySignature: opts.signature as Uint8Array });
      const message = typeof opts.data === 'string' ? await openpgp.createMessage({ text: opts.data }) : await openpgp.createMessage({ binary: opts.data });
      const r = await openpgp.verify({ message, signature, verificationKeys });
      return { signatures: await this.describeSignatures(r.signatures) };
    }
    const text = isArmored(opts.data) ? asText(opts.data) : null;
    if (text?.includes('-----BEGIN PGP SIGNED MESSAGE-----')) {
      const message = await openpgp.readCleartextMessage({ cleartextMessage: text });
      const r = await openpgp.verify({ message, verificationKeys });
      return { data: r.data as string, signatures: await this.describeSignatures(r.signatures) };
    }
    let message: openpgp.Message<Uint8Array | string>;
    try {
      message = text !== null ? await openpgp.readMessage({ armoredMessage: text }) : await openpgp.readMessage({ binaryMessage: opts.data as Uint8Array });
    } catch {
      throw new Error('No signed message was found. For a detached signature, give the signature too.');
    }
    if (message.getEncryptionKeyIDs().length) throw new Error('That message is encrypted. Use Decrypt; it checks the signature too.');
    const r = await openpgp.verify({ message, verificationKeys, format: 'binary' });
    const data = r.data as Uint8Array;
    if (!r.signatures.length) throw new Error('That message has no signature.');
    return { data, signatures: await this.describeSignatures(r.signatures) };
  }
}

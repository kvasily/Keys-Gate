// Where saved secrets (session and proxy passwords, secret logon steps, saved logins) are
// encrypted. By default the OS keychain does it (Electron safeStorage, passed in as `keychain`).
// With a master password set, secrets are encrypted with AES-256-GCM under a key derived from the
// password with scrypt, and stay unreadable until the password is entered. Electron-free.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export interface Keychain {
  available(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export interface VaultFile {
  version: 1;
  /** scrypt salt, base64 */
  salt: string;
  /** scrypt cost parameter */
  N: number;
  /** A known value encrypted with the key, to check the password. */
  check: string;
}

const PREFIX = 'mp1:';
// Fixed text from before the rename: changing it would lock existing vaults.
const CHECK_TEXT = 'securekeyrt-master-password-check';
export const DEFAULT_SCRYPT_N = 1 << 15;

export function deriveKey(password: string, salt: Buffer, N = DEFAULT_SCRYPT_N): Buffer {
  return scryptSync(password.normalize('NFC'), salt, 32, { N, r: 8, p: 1, maxmem: 128 * N * 8 * 2 });
}

export function sealWithKey(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return PREFIX + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}

export function openWithKey(key: Buffer, sealed: string): string | null {
  if (!sealed.startsWith(PREFIX)) return null;
  try {
    const raw = Buffer.from(sealed.slice(PREFIX.length), 'base64');
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function isMasterSealed(value: string): boolean {
  return value.startsWith(PREFIX);
}

export class SecretVault {
  private key: Buffer | null = null;

  constructor(private readonly keychain: Keychain, private file: VaultFile | null, private readonly scryptN = DEFAULT_SCRYPT_N) {}

  get hasMaster(): boolean {
    return !!this.file;
  }

  get locked(): boolean {
    return this.hasMaster && !this.key;
  }

  get config(): VaultFile | null {
    return this.file;
  }

  /** Checks the master password and keeps the key in memory. */
  unlock(password: string): boolean {
    if (!this.file) return true;
    const key = deriveKey(password, Buffer.from(this.file.salt, 'base64'), this.file.N);
    const check = openWithKey(key, this.file.check);
    if (check === null || !timingSafeEqual(Buffer.from(check), Buffer.from(CHECK_TEXT))) return false;
    this.key = key;
    return true;
  }

  /** Checks the master password without changing whether the vault is unlocked. */
  verify(password: string): boolean {
    if (!this.file) return false;
    const key = deriveKey(password, Buffer.from(this.file.salt, 'base64'), this.file.N);
    const check = openWithKey(key, this.file.check);
    key.fill(0);
    return check !== null && timingSafeEqual(Buffer.from(check), Buffer.from(CHECK_TEXT));
  }

  lock(): void {
    this.key?.fill(0);
    this.key = null;
  }

  /** Can new secrets be saved right now? */
  get canEncrypt(): boolean {
    return this.hasMaster ? !!this.key : this.keychain.available();
  }

  encrypt(plain: string): string | null {
    if (this.hasMaster) return this.key ? sealWithKey(this.key, plain) : null;
    if (!this.keychain.available()) return null;
    return this.keychain.encrypt(plain).toString('base64');
  }

  /** null when the value can't be read here: locked, another computer, or damaged. */
  decrypt(value: string): string | null {
    if (isMasterSealed(value)) return this.key ? openWithKey(this.key, value) : null;
    try {
      return this.keychain.available() ? this.keychain.decrypt(Buffer.from(value, 'base64')) : null;
    } catch {
      return null;
    }
  }

  /**
   * Sets, changes or (with null) removes the master password. `reencrypt` is called with a
   * function that turns each stored secret into its new form; it must apply it to every store.
   * A secret that can't be read is dropped (it would be unreadable afterwards anyway), and the
   * count is returned so the user can be told.
   */
  setMaster(password: string | null, reencrypt: (convert: (old: string) => string | undefined) => void): { file: VaultFile | null; dropped: number } {
    if (this.locked) throw new Error('Enter the current master password first.');
    let newKey: Buffer | null = null;
    let file: VaultFile | null = null;
    if (password !== null) {
      if (password.length < 8) throw new Error('Use at least 8 characters.');
      const salt = randomBytes(16);
      newKey = deriveKey(password, salt, this.scryptN);
      file = { version: 1, salt: salt.toString('base64'), N: this.scryptN, check: sealWithKey(newKey, CHECK_TEXT) };
    } else if (!this.keychain.available()) {
      throw new Error('This computer has no keychain, so saved passwords need a master password.');
    }
    let dropped = 0;
    reencrypt((old) => {
      const plain = this.decrypt(old);
      if (plain === null) { dropped++; return undefined; }
      return newKey ? sealWithKey(newKey, plain) : this.keychain.encrypt(plain).toString('base64');
    });
    this.lock();
    this.file = file;
    this.key = newKey;
    return { file, dropped };
  }
}

const SECRET_KEYS = new Set(['encryptedPassword', 'encryptedSend']);

/**
 * Rewrites every saved secret in a stored object (sessions, logins, settings...). A secret the
 * converter can't handle is removed. Secret logon steps that lose their secret keep their other text.
 */
export function mapSecrets<T>(value: T, convert: (old: string) => string | undefined): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (SECRET_KEYS.has(k) && typeof x === 'string') {
        const next = convert(x);
        if (next !== undefined) out[k] = next;
      } else {
        out[k] = walk(x);
      }
    }
    return out;
  };
  return walk(value) as T;
}

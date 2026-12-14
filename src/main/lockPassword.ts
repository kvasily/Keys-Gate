// The password that unlocks locked tabs when no master password is set. Only a salted scrypt
// hash is stored. Electron-free.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

interface LockFile { version: 1; salt: string; N: number; hash: string }

const DEFAULT_N = 1 << 15;

export class LockPassword {
  private data: LockFile | null = null;
  private failures = 0;
  private blockedUntil = 0;

  constructor(private readonly path: string | null, private readonly N = DEFAULT_N, private readonly now = () => Date.now()) {
    if (path && existsSync(path)) {
      try {
        const d = JSON.parse(readFileSync(path, 'utf8')) as LockFile;
        if (d && d.version === 1 && d.salt && d.hash) this.data = d;
      } catch { /* unreadable: treated as not set */ }
    }
  }

  get isSet(): boolean {
    return !!this.data;
  }

  set(password: string): void {
    if (password.length < 4) throw new Error('Use at least 4 characters.');
    const salt = randomBytes(16);
    this.data = { version: 1, salt: salt.toString('base64'), N: this.N, hash: this.derive(password, salt, this.N).toString('base64') };
    if (this.path) writeFileSync(this.path, JSON.stringify(this.data), { mode: 0o600 });
  }

  /**
   * Checks a password with `check` (for example the master password) or the stored hash.
   * After five wrong tries in a row, each further try waits longer (up to a minute).
   */
  verify(password: string, check?: (p: string) => boolean): { ok: boolean; waitMs?: number } {
    const t = this.now();
    if (t < this.blockedUntil) return { ok: false, waitMs: this.blockedUntil - t };
    let ok = false;
    if (check) ok = check(password);
    else if (this.data) {
      const want = Buffer.from(this.data.hash, 'base64');
      const got = this.derive(password, Buffer.from(this.data.salt, 'base64'), this.data.N);
      ok = got.length === want.length && timingSafeEqual(got, want);
    }
    if (ok) { this.failures = 0; return { ok }; }
    this.failures++;
    if (this.failures >= 5) this.blockedUntil = t + Math.min(60000, 2000 * 2 ** (this.failures - 5));
    return { ok: false };
  }

  private derive(password: string, salt: Buffer, N: number): Buffer {
    return scryptSync(password.normalize('NFC'), salt, 32, { N, r: 8, p: 1, maxmem: 128 * N * 8 * 2 });
  }
}

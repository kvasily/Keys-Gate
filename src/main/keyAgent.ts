// Remembers key passphrases in memory for a while, so an encrypted key is unlocked once per
// app session instead of on every connection. Nothing is written to disk. Electron-free.

export class PassphraseCache {
  private entries = new Map<string, { passphrase: string; expires: number }>();

  /** minutes: 0 keeps passphrases until the app closes; a negative value turns the cache off. */
  constructor(private minutes = 0, private readonly now = () => Date.now()) {}

  setLifetime(minutes: number): void {
    this.minutes = minutes;
    if (minutes < 0) this.clear();
  }

  get(path: string): string | undefined {
    const e = this.entries.get(path);
    if (!e) return undefined;
    if (e.expires && this.now() > e.expires) {
      this.entries.delete(path);
      return undefined;
    }
    return e.passphrase;
  }

  set(path: string, passphrase: string): void {
    if (this.minutes < 0) return;
    this.entries.set(path, { passphrase, expires: this.minutes > 0 ? this.now() + this.minutes * 60_000 : 0 });
  }

  forget(path: string): void {
    this.entries.delete(path);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

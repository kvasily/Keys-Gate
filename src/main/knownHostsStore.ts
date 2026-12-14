import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hostId, type ImportedHostKey, type KnownHosts } from '../shared/knownHosts';

export function fingerprintOfBlob(blob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

export class KnownHostsStore {
  private data: KnownHosts;

  constructor(private readonly file: string) {
    this.data = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as KnownHosts) : {};
  }

  all(): KnownHosts {
    return this.data;
  }

  trust(host: string, port: number, keyType: string, fingerprint: string, key?: Buffer): void {
    this.data[hostId(host, port)] = { keyType, fingerprint, addedAt: new Date().toISOString(), ...(key ? { key: key.toString('base64') } : {}) };
    this.save();
  }

  remove(ids: string[]): number {
    let n = 0;
    for (const id of ids) if (id in this.data) { delete this.data[id]; n++; }
    if (n) this.save();
    return n;
  }

  /** Adds imported keys. Hosts already trusted with a different key are kept unless replace is set. */
  import(entries: ImportedHostKey[], replace: boolean): { added: number; replaced: number; conflicts: string[] } {
    const r = { added: 0, replaced: 0, conflicts: [] as string[] };
    for (const e of entries) {
      const fingerprint = fingerprintOfBlob(Buffer.from(e.key, 'base64'));
      const cur = this.data[e.id];
      if (cur && cur.fingerprint === fingerprint && cur.keyType === e.keyType) { if (!cur.key) cur.key = e.key; continue; }
      if (cur && !replace) { r.conflicts.push(e.id); continue; }
      if (cur) r.replaced++; else r.added++;
      this.data[e.id] = { keyType: e.keyType, fingerprint, addedAt: new Date().toISOString(), key: e.key };
    }
    this.save();
    return r;
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

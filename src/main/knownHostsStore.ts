import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { hostId, type KnownHosts } from '../shared/knownHosts';

export class KnownHostsStore {
  private data: KnownHosts;

  constructor(private readonly file: string) {
    this.data = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as KnownHosts) : {};
  }

  all(): KnownHosts {
    return this.data;
  }

  trust(host: string, port: number, keyType: string, fingerprint: string): void {
    this.data[hostId(host, port)] = { keyType, fingerprint, addedAt: new Date().toISOString() };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

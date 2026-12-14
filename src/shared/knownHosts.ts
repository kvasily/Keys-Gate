// Trust-on-first-use host key bookkeeping. Pure logic; persistence lives in the main process.

export interface KnownHostEntry {
  keyType: string;
  fingerprint: string;
  addedAt: string;
  /** The SSH public key blob, base64 (kept so the entry can be exported to OpenSSH known_hosts). */
  key?: string;
}

export type KnownHosts = Record<string, KnownHostEntry>;

export type HostKeyVerdict =
  | { kind: 'trusted' }
  | { kind: 'unknown' }
  | { kind: 'changed'; previous: KnownHostEntry };

export function hostId(host: string, port: number): string {
  return port === 22 ? host.toLowerCase() : `[${host.toLowerCase()}]:${port}`;
}

export function checkHostKey(
  known: KnownHosts,
  host: string,
  port: number,
  keyType: string,
  fingerprint: string,
): HostKeyVerdict {
  const entry = known[hostId(host, port)];
  if (!entry) return { kind: 'unknown' };
  if (entry.fingerprint === fingerprint && entry.keyType === keyType) return { kind: 'trusted' };
  return { kind: 'changed', previous: entry };
}

/** Reads the key algorithm name from an SSH wire-format public key blob. */
export function keyTypeFromBlob(blob: Uint8Array): string {
  if (blob.length < 4) return 'unknown';
  const len = (blob[0] << 24) | (blob[1] << 16) | (blob[2] << 8) | blob[3];
  if (len <= 0 || len > 64 || 4 + len > blob.length) return 'unknown';
  return new TextDecoder().decode(blob.subarray(4, 4 + len));
}

/** "host" or "[host]:port" back to its parts. */
export function parseHostId(id: string): { host: string; port: number } {
  const m = /^\[(.+)\]:(\d+)$/.exec(id);
  return m ? { host: m[1], port: Number(m[2]) } : { host: id, port: 22 };
}

export interface ImportedHostKey {
  id: string;
  keyType: string;
  key: string;
}

export interface KnownHostsImport {
  entries: ImportedHostKey[];
  /** Lines whose host names are hashed (HashKnownHosts): the names can't be read back. */
  hashed: number;
  /** @revoked and @cert-authority lines, wildcards and lines that could not be read. */
  skipped: number;
}

/**
 * Reads an OpenSSH known_hosts file. Each host name on a line becomes an entry; the last key
 * for a host wins, like the app keeps one key per host.
 */
export function parseOpenSshKnownHosts(text: string): KnownHostsImport {
  const out: KnownHostsImport = { entries: [], hashed: 0, skipped: 0 };
  const byId = new Map<string, ImportedHostKey>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts[0].startsWith('@')) { out.skipped++; continue; }
    if (parts.length < 3) { out.skipped++; continue; }
    const [hosts, keyType, key] = parts;
    if (hosts.startsWith('|1|')) { out.hashed++; continue; }
    let blob: Buffer;
    try { blob = Buffer.from(key, 'base64'); } catch { out.skipped++; continue; }
    if (keyTypeFromBlob(blob) !== keyType) { out.skipped++; continue; }
    for (const h of hosts.split(',')) {
      if (!h || /[*?!]/.test(h)) { out.skipped++; continue; }
      const { host, port } = parseHostId(h);
      const id = hostId(host, port);
      byId.set(id, { id, keyType, key: blob.toString('base64') });
    }
  }
  out.entries = [...byId.values()];
  return out;
}

/** OpenSSH known_hosts lines for the entries that have their key (TLS certificates are left out). */
export function formatOpenSshKnownHosts(known: KnownHosts): string {
  return Object.entries(known)
    .filter(([, e]) => e.key && e.keyType !== 'tls-certificate')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, e]) => `${id} ${e.keyType} ${e.key}`)
    .join('\n') + '\n';
}

// Trust-on-first-use host key bookkeeping. Pure logic; persistence lives in the main process.

export interface KnownHostEntry {
  keyType: string;
  fingerprint: string;
  addedAt: string;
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

// Finds, generates and imports SSH keys. Electron-free so it can be unit-tested.
import { certificateProblem, formatCertTime, parseCertificateLine } from './sshKeys';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { utils } from 'ssh2';
import type { GenerateKeyRequest, KeyInfo } from '../shared/types';
import { children as derChildren, read as derRead } from './der';
import { pkcs12ToOpenSsh } from './pkcs12';
import { publicLine } from './ppk';

const MAX_KEY_FILE = 64 * 1024;
const PRIVATE_MARKERS = ['-----BEGIN OPENSSH PRIVATE KEY-----', '-----BEGIN RSA PRIVATE KEY-----', '-----BEGIN EC PRIVATE KEY-----', '-----BEGIN PRIVATE KEY-----', '-----BEGIN ENCRYPTED PRIVATE KEY-----', 'PuTTY-User-Key-File-'];

export function fingerprintOfPublicLine(line: string): string | undefined {
  const b64 = line.trim().split(/\s+/)[1];
  if (!b64) return undefined;
  const blob = Buffer.from(b64, 'base64');
  if (!blob.length) return undefined;
  return 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

function isPrivateKeyText(text: string): boolean {
  return PRIVATE_MARKERS.some((m) => text.startsWith(m));
}

/** Reads one private key file; returns null if the file is not a private key. */
export function describeKey(path: string): KeyInfo | null {
  const info = describeKeyOnly(path);
  if (info && existsSync(`${path}-cert.pub`)) {
    try {
      const c = parseCertificateLine(readFileSync(`${path}-cert.pub`, 'utf8'));
      info.certificate = { keyId: c.keyId, principals: c.principals, validUntil: formatCertTime(c.validBefore), problem: certificateProblem(c) ?? undefined };
    } catch (err) {
      info.certificate = { keyId: '', principals: [], validUntil: '', problem: (err as Error).message };
    }
  }
  return info;
}

function describeKeyOnly(path: string): KeyInfo | null {
  let text: string;
  try {
    if (statSync(path).size > MAX_KEY_FILE) return null;
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  if (!isPrivateKeyText(text.trimStart())) return null;

  let publicKey: string | undefined;
  if (existsSync(`${path}.pub`)) {
    publicKey = readFileSync(`${path}.pub`, 'utf8').trim().split('\n')[0];
  }
  const parsed = utils.parseKey(text);
  const encrypted = parsed instanceof Error && /passphrase|encrypted/i.test(parsed.message);
  if (!(parsed instanceof Error)) {
    const key = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!publicKey) publicKey = `${key.type} ${key.getPublicSSH().toString('base64')}${key.comment ? ' ' + key.comment : ''}`;
    return { path, publicKey, type: key.type, comment: key.comment || (publicKey.split(/\s+/)[2] ?? ''), fingerprint: fingerprintOfPublicLine(publicKey), encrypted: false };
  }
  const [type = 'unknown', , ...rest] = (publicKey ?? '').split(/\s+/);
  return { path, publicKey, type, comment: rest.join(' '), fingerprint: publicKey ? fingerprintOfPublicLine(publicKey) : undefined, encrypted };
}

/** Lists private keys in the given folders (non-recursive). Missing folders are skipped. */
export function listKeys(dirs: string[]): KeyInfo[] {
  const out: KeyInfo[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    let names: string[];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names.sort()) {
      if (name.endsWith('.pub') || name.startsWith('known_hosts') || name === 'config' || name === 'authorized_keys') continue;
      const p = join(dir, name);
      if (seen.has(p)) continue;
      seen.add(p);
      const info = describeKey(p);
      if (info) out.push(info);
    }
  }
  return out;
}

/**
 * ssh2's key generator drops a leading zero byte from Ed25519 public keys, so about 1 in 256 keys
 * it makes cannot be read back. Check each key before saving it and make another if needed.
 */
function generatePair(algorithm: string, opts: { passphrase?: string }): { private: string; public: string } {
  const gen = utils.generateKeyPairSync as (t: string, o: object) => { private: string; public: string };
  for (let i = 0; i < 20; i++) {
    const pair = gen(algorithm, opts);
    if (!(utils.parseKey(pair.private, opts.passphrase) instanceof Error)) return pair;
  }
  throw new Error('Could not generate a valid key. Please try again.');
}

export function generateKey(req: GenerateKeyRequest): KeyInfo {
  if (existsSync(req.path) || existsSync(`${req.path}.pub`)) throw new Error(`${basename(req.path)} already exists.`);
  const opts: { bits?: number; comment?: string; passphrase?: string; cipher?: string } = { comment: req.comment };
  if (req.algorithm !== 'ed25519') opts.bits = req.bits ?? (req.algorithm === 'rsa' ? 4096 : 256);
  if (req.passphrase) { opts.passphrase = req.passphrase; opts.cipher = 'aes256-ctr'; }
  const pair = generatePair(req.algorithm, opts);
  mkdirSync(dirname(req.path), { recursive: true, mode: 0o700 });
  writeFileSync(req.path, pair.private, { mode: 0o600, flag: 'wx' });
  writeFileSync(`${req.path}.pub`, pair.public.trim() + '\n', { mode: 0o644, flag: 'wx' });
  const info = describeKey(req.path);
  if (!info) throw new Error('The new key could not be read back.');
  return info;
}

/** Copies a private key (and its .pub if present) into destDir. */
export function importKey(src: string, destDir: string): KeyInfo {
  if (!describeKey(src)) throw new Error(`${basename(src)} is not a private key file this app can read.`);
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const dest = join(destDir, basename(src));
  if (existsSync(dest)) throw new Error(`${basename(src)} is already in the key folder.`);
  copyFileSync(src, dest);
  try { chmodSync(dest, 0o600); } catch { /* Windows */ }
  if (existsSync(`${src}.pub`)) copyFileSync(`${src}.pub`, `${dest}.pub`);
  return describeKey(dest)!;
}

/** A .p12 / .pfx file, by name or by its PKCS#12 structure. */
export function isPkcs12File(path: string): boolean {
  if (/\.(p12|pfx)$/i.test(path)) return true;
  try {
    const head = readFileSync(path);
    if (head[0] !== 0x30) return false;
    const pfx = derRead(head);
    const [version, authSafe] = derChildren(pfx);
    return version?.tag === 0x02 && version.value.length === 1 && version.value[0] === 3 && authSafe?.tag === 0x30;
  } catch {
    return false;
  }
}

/**
 * Converts the private key in a PKCS#12 file to an OpenSSH key in destDir, protected by the same
 * password (unprotected only when the file had none).
 */
export function importPkcs12(src: string, password: string, destDir: string): KeyInfo {
  const { text, key } = pkcs12ToOpenSsh(readFileSync(src), password, password);
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const stem = basename(src).replace(/\.(p12|pfx)$/i, '') || 'imported-key';
  let dest = join(destDir, stem);
  for (let i = 2; existsSync(dest); i++) dest = join(destDir, `${stem}-${i}`);
  writeFileSync(dest, text, { mode: 0o600 });
  writeFileSync(`${dest}.pub`, publicLine(key) + '\n');
  const info = describeKey(dest);
  if (!info) throw new Error('The converted key could not be read back.');
  return info;
}

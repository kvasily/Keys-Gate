// Password vault types shared by main and the window, plus search and the password generator.
// Pure functions: the generator takes its random source as an argument so it can be tested.

export interface VaultGroup {
  id: string;
  name: string;
  /** null for the top group. */
  parentId: string | null;
  isRecycleBin: boolean;
}

export interface VaultEntry {
  id: string;
  groupId: string;
  /** Group names from the top, "Servers / Lab"; empty for the top group. */
  groupPath: string;
  title: string;
  username: string;
  url: string;
  notes: string;
  hasPassword: boolean;
  tags: string[];
  /** Extra fields other password managers may have added; protected ones carry no value here. */
  custom: { name: string; protected: boolean; value?: string }[];
  modified: number;
  expires?: number;
  inRecycleBin: boolean;
}

export interface VaultSnapshot {
  path: string;
  name: string;
  rootId: string;
  recycleBinId: string | null;
  groups: VaultGroup[];
  entries: VaultEntry[];
}

export interface VaultEntryInput {
  title: string;
  username: string;
  url: string;
  notes: string;
  /** undefined keeps the current password. */
  password?: string;
  tags?: string[];
}

/** Only the fields that are set change. */
export interface VaultEntryPatch {
  title?: string;
  username?: string;
  password?: string;
}

/**
 * The fields to change when a session's username changes from `oldUser` to `newUser`:
 * the entry's username, and its title when the title names the old user ("old@host").
 */
export function usernamePatch(entry: { title: string; username: string }, newUser: string): VaultEntryPatch {
  const patch: VaultEntryPatch = { username: newUser };
  const old = entry.username;
  if (old && entry.title.includes(old + '@')) patch.title = entry.title.split(old + '@').join(newUser + '@');
  return patch;
}

export interface PasswordVaultStatus {
  /** A vault file is open and unlocked. */
  open: boolean;
  /** The file that is open, or was last open (locked). */
  path: string | null;
  /** The key file used with it last time, if any. */
  keyFile: string | null;
}

export interface PasswordVaultSettings {
  /** The vault opened last; offered first next time. */
  lastFile?: string;
  /** Its key file, if it uses one (only the path is kept, never the contents). */
  lastKeyFile?: string;
  /** Lock after this many minutes without using the computer; 0 never. */
  autoLockMinutes: number;
  /** Clear a copied password from the clipboard after this many seconds; 0 never. */
  clipboardSeconds: number;
  /** Lock when the computer locks or sleeps. */
  lockOnSleep: boolean;
}

export const DEFAULT_PASSWORD_VAULT: PasswordVaultSettings = { autoLockMinutes: 10, clipboardSeconds: 20, lockOnSleep: true };

export function normalisePasswordVault(raw: unknown): PasswordVaultSettings {
  const r = (raw ?? {}) as Partial<PasswordVaultSettings>;
  const num = (v: unknown, d: number, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), max) : d);
  return {
    lastFile: typeof r.lastFile === 'string' && r.lastFile ? r.lastFile : undefined,
    lastKeyFile: typeof r.lastKeyFile === 'string' && r.lastKeyFile ? r.lastKeyFile : undefined,
    autoLockMinutes: num(r.autoLockMinutes, DEFAULT_PASSWORD_VAULT.autoLockMinutes, 24 * 60),
    clipboardSeconds: num(r.clipboardSeconds, DEFAULT_PASSWORD_VAULT.clipboardSeconds, 3600),
    lockOnSleep: r.lockOnSleep !== false,
  };
}

/**
 * Entries matching every word of the query in the title, username, URL, notes, tags, group or a
 * plain custom field. Passwords are never searched. Entries in the recycle bin only match when
 * `includeRecycleBin` is set.
 */
export function searchEntries(entries: VaultEntry[], query: string, includeRecycleBin = false): VaultEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const pool = includeRecycleBin ? entries : entries.filter((e) => !e.inRecycleBin);
  if (!words.length) return pool;
  return pool.filter((e) => {
    const hay = [e.title, e.username, e.url, e.notes, e.groupPath, ...e.tags, ...e.custom.map((c) => c.value ?? '')].join('\n').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Sorts entries for display: by title, then username, ignoring case. */
export function sortEntries(entries: VaultEntry[]): VaultEntry[] {
  return [...entries].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.username.localeCompare(b.username, undefined, { sensitivity: 'base' }));
}

/** Groups from the top down, each with its depth, for an indented list. Children sorted by name; the recycle bin last. */
export function groupTree(groups: VaultGroup[]): { group: VaultGroup; depth: number }[] {
  const kids = new Map<string | null, VaultGroup[]>();
  for (const g of groups) kids.set(g.parentId, [...(kids.get(g.parentId) ?? []), g]);
  const out: { group: VaultGroup; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    const list = (kids.get(parent) ?? []).sort((a, b) => Number(a.isRecycleBin) - Number(b.isRecycleBin) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    for (const g of list) { out.push({ group: g, depth }); walk(g.id, depth + 1); }
  };
  walk(null, 0);
  return out;
}

/** Links for the app's own passwords. */
export const APP_MASTER_LINK = 'app:master-password';
export const APP_TAB_LOCK_LINK = 'app:tab-lock';

/** Link from a vault entry to the SSH key file it unlocks. */
export function sshKeyLink(path: string): string {
  return `ssh-key:${path}`;
}

/** Link from a vault entry to a sign-in on a server ("login:ssh://admin@10.0.0.5:22"). */
export function loginLink(protocol: string, host: string, port: number | undefined, username?: string): string {
  const who = username ? `${username}@` : '';
  return `login:${protocol}://${who}${host.toLowerCase()}${port ? `:${port}` : ''}`;
}

/** Link from a vault entry to the PGP key it unlocks. */
export function pgpKeyLink(fingerprint: string): string {
  return `pgp:${fingerprint.toUpperCase()}`;
}

// ---------- password generator ----------

export interface GeneratorOptions {
  length: number;
  upper: boolean;
  lower: boolean;
  digits: boolean;
  symbols: boolean;
  /** Leave out characters that are easy to mix up: 0 O o 1 l I | ` ' " */
  avoidAmbiguous: boolean;
  /** Characters to always leave out. */
  exclude?: string;
}

export const DEFAULT_GENERATOR: GeneratorOptions = { length: 20, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: false };

const SETS = {
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  digits: '0123456789',
  symbols: '!#$%&()*+,-./:;<=>?@[]^_{}~|`\'"\\',
};
const AMBIGUOUS = new Set('0Oo1lI|`\'"');

/** Fills a buffer with random bytes. */
export type RandomBytes = (n: number) => Uint8Array;

export const cryptoRandom: RandomBytes = (n) => {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
};

/** A random whole number below `max`, without modulo bias. */
function randomBelow(max: number, rnd: RandomBytes): number {
  const limit = Math.floor(0x100000000 / max) * max;
  for (;;) {
    const b = rnd(4);
    const n = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
    if (n < limit) return n % max;
  }
}

function pools(o: GeneratorOptions): string[] {
  const drop = new Set(o.exclude ?? '');
  const keep = (s: string) => [...s].filter((c) => !drop.has(c) && !(o.avoidAmbiguous && AMBIGUOUS.has(c))).join('');
  return (['upper', 'lower', 'digits', 'symbols'] as const).filter((k) => o[k]).map((k) => keep(SETS[k])).filter((s) => s.length > 0);
}

/**
 * Makes a password with at least one character from each chosen set (when the length allows),
 * the rest drawn from all of them, in a shuffled order.
 */
export function generatePassword(o: GeneratorOptions, rnd: RandomBytes = cryptoRandom): string {
  const sets = pools(o);
  if (!sets.length) throw new Error('Pick at least one kind of character.');
  const length = Math.max(1, Math.min(Math.floor(o.length) || 1, 1024));
  const all = sets.join('');
  const chars: string[] = [];
  for (const s of sets.slice(0, length)) chars.push(s[randomBelow(s.length, rnd)]);
  while (chars.length < length) chars.push(all[randomBelow(all.length, rnd)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1, rnd);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Roughly how many bits of randomness a generated password has. */
export function generatorBits(o: GeneratorOptions): number {
  const n = pools(o).join('').length;
  return n ? Math.floor(Math.max(1, o.length) * Math.log2(n)) : 0;
}

/** A rough strength label for any password, from its length and the kinds of characters in it. */
export function passwordStrength(pw: string): { bits: number; label: 'weak' | 'fair' | 'good' | 'strong' } {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
  const unique = new Set(pw).size;
  const bits = pool ? Math.floor(Math.min(pw.length, unique * 2) * Math.log2(pool)) : 0;
  return { bits, label: bits < 40 ? 'weak' : bits < 64 ? 'fair' : bits < 96 ? 'good' : 'strong' };
}

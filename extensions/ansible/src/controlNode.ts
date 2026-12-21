// What the panel knows about the control node, and the shell lines built from it: a read-only
// check of the folder the terminal is in, the lines that point Ansible at the working folder from
// ~/.bashrc, hosts given on the command line instead of an inventory file, and the lines a run
// starts with (mkdir, cd, writing files), leaving out each one that isn't needed.
// Pure, so testable.
import { allHosts, type InvHost, type Inventory } from './inventory';
import { shQuote, writeFileLines } from './playbooks';

/** Where the hosts of a run come from. */
export type InventoryMode = 'write' | 'existing' | 'inline';

// ---------- checking the folder the terminal is in ----------

/** What the check found. */
export interface FolderReport {
  /** The folder the shell is in ($PWD). */
  dir: string;
  home: string;
  /** The inventory file is there. */
  hasInventory: boolean;
  /** $ANSIBLE_INVENTORY in that shell. */
  envInventory: string;
  /** ~/.bashrc has the lines this panel adds. */
  bashrcBlock: boolean;
  /** Where the ansible command is, or '' when it isn't installed. */
  ansible: string;
  /** What is in the folder (ls -1Ap: folders end in /), at most 60 names. */
  files: string[];
}

const PROBE_KEYS = ['DIR', 'HOME', 'INV', 'ENV', 'BRC', 'ANS'] as const;

/**
 * One line that prints what the panel needs to know about the folder the shell is in. It changes
 * nothing. The format string 'KG%s=%s' keeps the echo of the line itself from looking like its
 * answer, which reads KGDIR=/home/... .
 */
export function probeLine(inventoryFile: string): string {
  const inv = shQuote(inventoryFile || 'inventory.ini');
  return `printf 'KG%s=%s\\n' DIR "$PWD" HOME "$HOME" INV "$(test -f ${inv} && echo y)" ENV "$ANSIBLE_INVENTORY" BRC "$(grep -c '^# >>> keysgate ansible' ~/.bashrc 2>/dev/null)" ANS "$(command -v ansible)"; ls -1Ap | head -60; printf 'KG%s\\n' END`;
}

/** Strips colors and other escape sequences, and carriage returns. */
function plain(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][\w]|\r/g, '');
}

/** Reads the answer to probeLine from the terminal's output, or null while it isn't all there. */
export function parseProbe(output: string): FolderReport | null {
  const lines = plain(output).split('\n');
  const end = lines.findIndex((l) => l.trim() === 'KGEND');
  if (end < 0) return null;
  const vals: Record<string, string> = {};
  let last = -1;
  for (let i = 0; i < end; i++) {
    const m = /^KG(DIR|HOME|INV|ENV|BRC|ANS)=(.*)$/.exec(lines[i]);
    if (m) { vals[m[1]] = m[2]; last = i; }
  }
  if (!PROBE_KEYS.every((k) => k in vals) || !vals.DIR) return null;
  return {
    dir: vals.DIR,
    home: vals.HOME,
    hasInventory: vals.INV.trim() === 'y',
    envInventory: vals.ENV,
    bashrcBlock: Number(vals.BRC) > 0,
    ansible: vals.ANS.trim(),
    files: lines.slice(last + 1, end).map((l) => l.trimEnd()).filter((l) => l && !/^KG/.test(l)),
  };
}

/** The folder as the panel shows it: under the home folder it starts with ~/. */
export function tildeFolder(dir: string, home: string): string {
  const h = home.replace(/\/+$/, '');
  if (h && dir === h) return '~';
  if (h && dir.startsWith(`${h}/`)) return `~/${dir.slice(h.length + 1)}`;
  return dir;
}

/** The full path of a file in a folder; a leading ~ is turned into `home` when given. */
export function joinPath(folder: string, file: string, home?: string): string {
  let f = (folder.trim() || '~/ansible').replace(/\/+$/, '') || '/';
  if (home && (f === '~' || f.startsWith('~/'))) f = home.replace(/\/+$/, '') + f.slice(1);
  if (file.startsWith('/') || file.startsWith('~/')) return file;
  return f === '/' ? `/${file}` : `${f}/${file}`;
}

// ---------- ~/.bashrc ----------

const BEGIN = '# >>> keysgate ansible';
const END = '# <<< keysgate ansible';
const REMOVE = `sed -i.kgbak '/^${BEGIN}/,/^${END}/d' ~/.bashrc`;

/**
 * Lines that make ~/.bashrc point Ansible at the inventory file in the working folder, replacing
 * what an earlier run of these lines added (the old file is kept as ~/.bashrc.kgbak), and do the
 * same in the shell that is open now.
 */
export function bashrcLines(folder: string, inventoryFile: string): string[] {
  const exp = `export ANSIBLE_INVENTORY=${shQuote(joinPath(folder, inventoryFile || 'inventory.ini'))}`;
  return [
    `touch ~/.bashrc && ${REMOVE}`,
    `cat >> ~/.bashrc <<'KG_END_BASHRC'`,
    `${BEGIN}: added by the Ansible panel of Key's Gate >>>`,
    exp,
    `${END} <<<`,
    'KG_END_BASHRC',
    exp,
  ];
}

/** Lines that take the panel's lines out of ~/.bashrc again, and out of the open shell. */
export function bashrcRemoveLines(): string[] {
  return [`${REMOVE} && unset ANSIBLE_INVENTORY`];
}

/** Whether the shell's $ANSIBLE_INVENTORY is the inventory file in this folder. */
export function envPointsAt(env: string, folder: string, inventoryFile: string, home: string): boolean {
  const norm = (p: string) => p.trim().replace(/\/{2,}/g, '/');
  return !!env && norm(env) === norm(joinPath(folder, inventoryFile || 'inventory.ini', home));
}

// ---------- hosts on the command line ----------

export interface InlineHosts {
  /** For -i: names separated by commas, with a comma at the end so Ansible reads it as a list. */
  list: string;
  /** The SSH user, when every host has the same one; for -u. */
  user?: string;
  /** Some hosts have a user and others another one (or none): -u can only give one. */
  mixedUsers: boolean;
  count: number;
}

/**
 * The hosts for -i on the command line instead of an inventory file. `pattern` (all, a group or a
 * host) picks them, so the command itself then runs on all. Each host goes by its address when it
 * has one, with :port when the port isn't 22. Group variables can't come along.
 */
export function inlineHosts(inv: Inventory, pattern = 'all'): InlineHosts {
  const p = pattern.trim() || 'all';
  const group = inv.groups.find((g) => g.name === p);
  let hosts: InvHost[];
  if (p === 'all') hosts = inv.groups.flatMap((g) => g.hosts);
  else if (group) hosts = group.hosts;
  else hosts = inv.groups.flatMap((g) => g.hosts).filter((h) => h.name === p);
  if (!hosts.length && p !== 'all' && !group && !allHosts(inv).includes(p)) hosts = [{ name: p }];
  const seen = new Set<string>();
  const names: string[] = [];
  const users = new Set<string>();
  for (const h of hosts.filter((x) => x.name)) {
    const addr = h.address || h.name;
    const n = h.port && h.port !== 22 ? (addr.includes(':') ? `[${addr}]:${h.port}` : `${addr}:${h.port}`) : addr;
    if (seen.has(n)) continue;
    seen.add(n);
    names.push(n);
    users.add(h.user ?? '');
  }
  const only = users.size === 1 ? [...users][0] : undefined;
  return { list: names.length ? `${names.join(',')},` : '', user: only || undefined, mixedUsers: users.size > 1, count: names.length };
}

// ---------- the lines a run starts with ----------

/** A file a run needs in the working folder. */
export interface NeededFile {
  /** File name, relative to the working folder. */
  file: string;
  text: string;
  /** It was written with this text before, so it isn't written again. */
  upToDate: boolean;
}

export interface Place {
  folder: string;
  /** The folder is known to be there on the control node: no mkdir. */
  exists: boolean;
  /** ~/.bashrc points Ansible at this folder's inventory: no cd, and files go by their full path. */
  inBashrc: boolean;
}

/** How the command names a file in the working folder. */
export function fileArg(place: Place, file: string): string {
  return place.inBashrc ? joinPath(place.folder, file) : file;
}

/**
 * The lines before the command: make the folder if it may not be there, go into it unless
 * ~/.bashrc makes that unneeded, and write each file that isn't up to date. `usesFolder` says
 * the command names files in the folder; without that and with nothing to write, there are none.
 */
export function setupLines(place: Place, files: NeededFile[], usesFolder: boolean): string[] {
  const pending = files.filter((f) => !f.upToDate);
  if (!pending.length && !usesFolder) return [];
  const f = shQuote(place.folder.trim() || '~/ansible');
  const out: string[] = [];
  if (!place.inBashrc) out.push(place.exists ? `cd ${f}` : `mkdir -p ${f} && cd ${f}`);
  else if (!place.exists && pending.length) out.push(`mkdir -p ${f}`);
  for (const p of pending) out.push(...writeFileLines(fileArg(place, p.file), p.text));
  return out;
}

/** A short fingerprint of a file's text, to tell whether it changed since it was written. */
export function fingerprint(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${(h >>> 0).toString(36)}.${text.length}`;
}

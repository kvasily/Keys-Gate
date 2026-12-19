// The inventory the Ansible panel keeps: groups of hosts with their login details and group
// variables, written out as an INI inventory file. Hosts can be added from Key's Gate's saved
// sessions. Pure, so testable.
import type { SavedSessionInfo } from '../../../src/shared/extensionApi';

export interface InvHost {
  /** The name Ansible uses for it (inventory_hostname). */
  name: string;
  /** Address to connect to, when it is not the name (ansible_host). */
  address?: string;
  /** SSH user (ansible_user). */
  user?: string;
  /** SSH port, when not 22 (ansible_port). */
  port?: number;
}

export interface InvGroup {
  name: string;
  hosts: InvHost[];
  /** Group variables, one "key=value" per line, written under [name:vars]. */
  vars: string;
}

export interface Inventory {
  groups: InvGroup[];
}

export const EMPTY_INVENTORY: Inventory = { groups: [] };

const GROUP = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST = /^[A-Za-z0-9_.:[\]-]+$/;

/** Why a group name won't do, or null. Ansible warns about dashes and spaces in group names. */
export function groupNameProblem(name: string, inv: Inventory, except?: InvGroup): string | null {
  if (!name) return 'Type a name.';
  if (!GROUP.test(name)) return 'Use letters, digits and _ only, starting with a letter (no spaces or dashes).';
  if (name === 'all' || name === 'ungrouped') return 'That name is taken by Ansible itself.';
  if (inv.groups.some((g) => g !== except && g.name === name)) return 'There is already a group with that name.';
  return null;
}

/** Why a host name won't do, or null. */
export function hostNameProblem(name: string): string | null {
  if (!name) return 'Type a name.';
  if (!HOST.test(name)) return 'Use letters, digits, dots and dashes only, with no spaces.';
  return null;
}

/** A host name made from a session name: spaces and odd characters become dashes. */
export function hostNameFrom(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'host';
}

/** A group name made from free text. */
export function groupNameFrom(text: string): string {
  const s = text.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return /^[a-z_]/.test(s) ? s : `group_${s || '1'}`;
}

/** Hosts for the saved SSH sessions: the session name as the host name, its address, user and port. */
export function hostsFromSessions(sessions: SavedSessionInfo[]): { session: SavedSessionInfo; host: InvHost }[] {
  const used = new Set<string>();
  return sessions.filter((s) => s.protocol === 'ssh2' && s.host).map((s) => {
    let name = hostNameFrom(s.name);
    for (let i = 2; used.has(name); i++) name = `${hostNameFrom(s.name)}-${i}`;
    used.add(name);
    const host: InvHost = { name };
    if (s.host !== name) host.address = s.host;
    if (s.username) host.user = s.username;
    if (s.port && s.port !== 22) host.port = s.port;
    return { session: s, host };
  });
}

/** Adds hosts to a group, skipping names the group already has. Returns how many were added. */
export function addHosts(group: InvGroup, hosts: InvHost[]): number {
  let n = 0;
  for (const h of hosts) {
    if (group.hosts.some((x) => x.name === h.name)) continue;
    group.hosts.push({ ...h });
    n++;
  }
  return n;
}

const quoteVal = (v: string) => (/[\s#;"'=]/.test(v) ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : v);

function hostLine(h: InvHost): string {
  const parts = [h.name];
  if (h.address) parts.push(`ansible_host=${quoteVal(h.address)}`);
  if (h.user) parts.push(`ansible_user=${quoteVal(h.user)}`);
  if (h.port) parts.push(`ansible_port=${h.port}`);
  return parts.join(' ');
}

/** The variables of a group as key=value lines; blank lines and # comments are kept out. */
export function parseVars(text: string): { vars: [string, string][]; bad: string[] } {
  const vars: [string, string][] = [];
  const bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*(.*)$/.exec(line);
    if (m) vars.push([m[1], m[2]]);
    else bad.push(line);
  }
  return { vars, bad };
}

/** The inventory as an INI file. Hosts in no group can't exist here: every host is in a group. */
export function inventoryIni(inv: Inventory): string {
  const out: string[] = ['# Written by the Ansible extension of Key’s Gate.'];
  for (const g of inv.groups) {
    out.push('', `[${g.name}]`, ...g.hosts.map(hostLine));
    const { vars } = parseVars(g.vars);
    if (vars.length) out.push('', `[${g.name}:vars]`, ...vars.map(([k, v]) => `${k}=${v}`));
  }
  return out.join('\n') + '\n';
}

/** Every host name, each once, in order. */
export function allHosts(inv: Inventory): string[] {
  return [...new Set(inv.groups.flatMap((g) => g.hosts.map((h) => h.name)))];
}

/** A problem: a fixed English sentence (translated for display) and the name or line it is about. */
export interface Problem { text: string; value?: string }

/** Things worth fixing before a run. */
export function inventoryProblems(inv: Inventory): Problem[] {
  const out: Problem[] = [];
  if (!inv.groups.some((g) => g.hosts.length)) out.push({ text: 'The inventory has no hosts yet.' });
  for (const g of inv.groups) {
    if (groupNameProblem(g.name, { groups: inv.groups.filter((x) => x !== g) })) out.push({ text: 'This group name needs fixing:', value: g.name });
    for (const h of g.hosts) if (hostNameProblem(h.name)) out.push({ text: 'This host name needs fixing:', value: h.name });
    for (const b of parseVars(g.vars).bad) out.push({ text: 'This variable line is not key=value:', value: b });
  }
  return out;
}

/** Reads stored data back, dropping anything malformed. */
export function loadInventory(raw: unknown): Inventory {
  const groups: InvGroup[] = [];
  const r = (raw ?? {}) as { groups?: unknown };
  for (const g of Array.isArray(r.groups) ? r.groups : []) {
    const gg = (g ?? {}) as Record<string, unknown>;
    if (typeof gg.name !== 'string') continue;
    const hosts: InvHost[] = [];
    for (const h of Array.isArray(gg.hosts) ? gg.hosts : []) {
      const hh = (h ?? {}) as Record<string, unknown>;
      if (typeof hh.name !== 'string') continue;
      hosts.push({
        name: hh.name,
        address: typeof hh.address === 'string' && hh.address ? hh.address : undefined,
        user: typeof hh.user === 'string' && hh.user ? hh.user : undefined,
        port: typeof hh.port === 'number' && hh.port > 0 && hh.port < 65536 ? hh.port : undefined,
      });
    }
    groups.push({ name: gg.name, hosts, vars: typeof gg.vars === 'string' ? gg.vars : '' });
  }
  return { groups };
}

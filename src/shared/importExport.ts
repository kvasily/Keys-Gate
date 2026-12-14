// Settings export/import and OpenSSH config import. Pure functions.
import { fromOpenSshList, type AlgoKind, type AlgorithmCatalog, type SshAlgorithmPrefs } from './sshAlgorithms';
import { stripSecrets } from './terminalPrefs';
import type { AppSettings } from './productivity';
import { normaliseSettings } from './productivity';
import { parseTree } from './tree';
import { parseLogins, type SavedLogin } from './logins';
import { newSession, type FolderNode, type PortForward, type SessionConfig, type SessionTree, type TreeNode } from './types';

export interface ExportFile {
  format: 'keysgate-export';
  version: 1;
  exportedAt: string;
  sessions: SessionTree;
  settings: AppSettings;
  /** Saved logins without their passwords (added in Phase 8; older files have none). */
  logins?: SavedLogin[];
}

/** Builds the export. Saved passwords are left out: they are encrypted for this computer only. */
export function buildExport(tree: SessionTree, settings: AppSettings, now = new Date(), logins: SavedLogin[] = []): ExportFile {
  const strip = (n: TreeNode): TreeNode =>
    n.type === 'folder'
      ? { ...n, children: n.children.map(strip) }
      : { ...n, session: withoutSecrets(n.session) };
  return {
    format: 'keysgate-export',
    version: 1,
    exportedAt: now.toISOString(),
    sessions: { ...tree, root: strip(tree.root) as FolderNode },
    settings: { ...settings, defaultSession: settings.defaultSession && withoutSecrets(settings.defaultSession) },
    logins: logins.map((l) => ({ ...l, encryptedPassword: undefined })),
  };
}

export function parseExport(raw: unknown): ExportFile {
  const f = raw as ExportFile;
  if (!f || f.format !== 'keysgate-export' || f.version !== 1) throw new Error('This is not a Key’s Gate export file.');
  return { ...f, sessions: parseTree(f.sessions), settings: normaliseSettings(f.settings), logins: parseLogins(f.logins ?? []) };
}

const withoutSecrets = stripSecrets;

/**
 * Copies a folder's contents with fresh ids so imports never collide with existing nodes.
 * Jump host references between imported sessions follow the new ids.
 */
export function reidentify(folder: FolderNode, newId: (prefix: string) => string): TreeNode[] {
  const ids = new Map<string, string>();
  const copy = (f: FolderNode): TreeNode[] => f.children.map((c) => {
    if (c.type === 'folder') return { ...c, id: newId('f'), children: copy(c) };
    const id = newId('s');
    ids.set(c.session.id, id);
    return { ...c, id, session: { ...withoutSecrets(c.session), id } };
  });
  const out = copy(folder);
  const relink = (nodes: TreeNode[]): void => nodes.forEach((n) => {
    if (n.type === 'folder') return relink(n.children);
    const jump = n.session.proxy?.jumpSessionId;
    if (jump) n.session.proxy!.jumpSessionId = ids.get(jump) ?? jump;
  });
  relink(out);
  return out;
}

/** Adds imported buttons and keywords that are not already present. Other settings stay as they are. */
export function mergeSettings(current: AppSettings, incoming: AppSettings): AppSettings {
  const buttons = [...current.buttons];
  for (const b of incoming.buttons) if (!buttons.some((x) => x.label === b.label && x.text === b.text)) buttons.push(b);
  const keywords = [...current.keywords];
  for (const k of incoming.keywords) if (!keywords.some((x) => x.pattern === k.pattern && x.regex === k.regex)) keywords.push(k);
  const commands = [...(current.commands ?? [])];
  for (const c of incoming.commands ?? []) if (!commands.some((x) => x.name === c.name && x.text === c.text)) commands.push(c);
  const { list: customSchemes } = mergeSchemes(current, incoming);
  return { ...current, buttons, keywords, commands, customSchemes, defaultSession: current.defaultSession ?? incoming.defaultSession };
}

/**
 * Adds imported color schemes that are not already present. Ids are numbered per computer
 * (custom-1, custom-2...), so an imported scheme often needs a new id, or turns out to be one
 * already here under another id; `ids` maps each imported id to the id it has after the import.
 */
export function mergeSchemes(current: AppSettings, incoming: AppSettings): { list: AppSettings['customSchemes']; ids: Map<string, string> } {
  const list = [...(current.customSchemes ?? [])];
  const ids = new Map<string, string>();
  for (const c of incoming.customSchemes ?? []) {
    const same = list.find((x) => x.name === c.name && JSON.stringify(x.ansi) === JSON.stringify(c.ansi));
    if (same) { ids.set(c.id, same.id); continue; }
    let id = c.id;
    for (let n = 2; list.some((x) => x.id === id); n++) id = `${c.id}-${n}`;
    list.push({ ...c, id });
    ids.set(c.id, id);
  }
  return { list, ids };
}

/** Points imported sessions at their color schemes' ids after an import (see mergeSchemes). */
export function remapSchemes(nodes: TreeNode[], ids: Map<string, string>): void {
  for (const n of nodes) {
    if (n.type === 'folder') { remapSchemes(n.children, ids); continue; }
    const scheme = n.session.terminal?.scheme;
    if (scheme && ids.has(scheme)) n.session.terminal = { ...n.session.terminal, scheme: ids.get(scheme) };
  }
}

// ---------- OpenSSH client config ----------

interface HostBlock {
  patterns: string[];
  options: [string, string][];
}

function tokenize(line: string): [string, string] | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9]*)\s*(?:=\s*|\s+)(.*?)\s*$/.exec(line);
  if (!m) return null;
  let value = m[2];
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
  return [m[1].toLowerCase(), value];
}

function parseForward(type: PortForward['type'], value: string, id: string): PortForward | null {
  const [bind, dest] = value.split(/\s+/);
  const splitHostPort = (s: string): [string, number] => {
    const v6 = /^\[([^\]]+)\]:(\d+)$/.exec(s);
    if (v6) return [v6[1], Number(v6[2])];
    const i = s.lastIndexOf(':');
    return i < 0 ? ['', Number(s)] : [s.slice(0, i), Number(s.slice(i + 1))];
  };
  const [bindHost, bindPort] = splitHostPort(bind ?? '');
  if (!Number.isInteger(bindPort) || bindPort <= 0) return null;
  if (type === 'dynamic') return { id, type, enabled: true, bindHost: bindHost || '127.0.0.1', bindPort, destHost: '', destPort: 0 };
  const [destHost, destPort] = splitHostPort(dest ?? '');
  if (!destHost || !Number.isInteger(destPort)) return null;
  return { id, type, enabled: true, bindHost: bindHost || '127.0.0.1', bindPort, destHost, destPort };
}

/**
 * Turns each concrete Host alias in an OpenSSH config into a session. Wildcard blocks
 * (like `Host *`) supply defaults; for each option the first value found wins, as in ssh.
 * `~` in IdentityFile is left for the caller to expand.
 */
/** Ciphers, MACs, KexAlgorithms, HostKeyAlgorithms and Compression from an OpenSSH Host block. */
function algorithmsFrom(opts: Map<string, string>, catalog?: AlgorithmCatalog): SshAlgorithmPrefs | undefined {
  const out: SshAlgorithmPrefs = {};
  if (catalog) {
    const keys: [string, AlgoKind][] = [['ciphers', 'cipher'], ['macs', 'hmac'], ['kexalgorithms', 'kex'], ['hostkeyalgorithms', 'serverHostKey']];
    for (const [k, kind] of keys) {
      const v = opts.get(k);
      const list = v ? fromOpenSshList(v, catalog, kind) : undefined;
      if (list) out[kind] = list;
    }
  }
  if (opts.get('compression')?.toLowerCase() === 'yes') out.compression = true;
  return Object.keys(out).length ? out : undefined;
}

export function parseSshConfig(text: string, newId: (prefix: string) => string, catalog?: AlgorithmCatalog): SessionConfig[] {
  const blocks: HostBlock[] = [];
  let current: HostBlock | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line) continue;
    const kv = tokenize(line);
    if (!kv) continue;
    const [key, value] = kv;
    if (key === 'host') {
      current = { patterns: value.split(/\s+/).filter(Boolean), options: [] };
      blocks.push(current);
    } else if (key === 'match') {
      current = null; // Match blocks are conditional; skip them
    } else if (current) {
      current.options.push([key, value]);
    }
  }

  const matches = (pattern: string, alias: string) =>
    new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i').test(alias);

  const aliases: string[] = [];
  for (const b of blocks) for (const p of b.patterns) if (!/[*?!]/.test(p) && !aliases.includes(p)) aliases.push(p);

  const idOf = new Map<string, string>();
  const jumps: [SessionConfig, string][] = [];
  const sessions = aliases.map((alias) => {
    const opts = new Map<string, string>();
    const forwards: PortForward[] = [];
    for (const b of blocks) {
      const applies = b.patterns.some((p) => !p.startsWith('!') && matches(p, alias)) && !b.patterns.some((p) => p.startsWith('!') && matches(p.slice(1), alias));
      if (!applies) continue;
      for (const [k, v] of b.options) {
        if (k === 'localforward' || k === 'remoteforward' || k === 'dynamicforward') {
          const type = k === 'localforward' ? 'local' : k === 'remoteforward' ? 'remote' : 'dynamic';
          const f = parseForward(type, v, newId('fw'));
          if (f) forwards.push(f);
        } else if (!opts.has(k)) {
          opts.set(k, v);
        }
      }
    }
    const port = Number(opts.get('port'));
    const id = newId('s');
    idOf.set(alias.toLowerCase(), id);
    const proxyCommand = opts.get('proxycommand');
    const proxyJump = opts.get('proxyjump');
    const session = newSession({
      id,
      name: alias,
      host: opts.get('hostname')?.replace(/%h/g, alias) ?? alias,
      port: Number.isInteger(port) && port > 0 ? port : 22,
      username: opts.get('user') ?? '',
      privateKeyPath: opts.get('identityfile'),
      certificatePath: opts.get('certificatefile'),
      sshAlgorithms: algorithmsFrom(opts, catalog),
      agentForwarding: opts.get('forwardagent')?.toLowerCase() === 'yes' || undefined,
      x11: ['yes', 'true'].includes(opts.get('forwardx11')?.toLowerCase() ?? '') ? { enabled: true } : undefined,
      forwards: forwards.length ? forwards : undefined,
      proxy: proxyCommand && proxyCommand.toLowerCase() !== 'none' ? { type: 'command', command: proxyCommand } : undefined,
      description: 'Imported from OpenSSH config',
    });
    if (proxyJump && proxyJump.toLowerCase() !== 'none' && !session.proxy) jumps.push([session, proxyJump]);
    return session;
  });

  // ProxyJump a,b means a then b then the target, so the target's jump host is the last hop.
  // Only hops that are themselves Host aliases in the file can be linked.
  for (const [session, value] of jumps) {
    const last = value.split(',').at(-1)!.trim().replace(/^[^@]*@/, '').replace(/:\d+$/, '').toLowerCase();
    const jumpId = idOf.get(last);
    if (jumpId && jumpId !== session.id) session.proxy = { type: 'jump', jumpSessionId: jumpId };
    else session.description += `. ProxyJump ${value} was not imported: add it as a session and pick it under Proxy.`;
  }
  return sessions;
}

/**
 * Adds imported logins under fresh ids and points the imported sessions at them. A login
 * identical to an existing one (same name and username) is reused instead of duplicated.
 */
export function mergeLogins(current: SavedLogin[], incoming: SavedLogin[], importedNodes: TreeNode[], newId: (prefix: string) => string): SavedLogin[] {
  const out = [...current];
  const map = new Map<string, string>();
  for (const l of incoming) {
    const same = out.find((x) => x.name === l.name && x.username === l.username);
    if (same) { map.set(l.id, same.id); continue; }
    const id = newId('login');
    map.set(l.id, id);
    out.push({ ...l, id, encryptedPassword: undefined });
  }
  const relink = (nodes: TreeNode[]): void => nodes.forEach((n) => {
    if (n.type === 'folder') return relink(n.children);
    if (n.session.loginId) n.session.loginId = map.get(n.session.loginId);
  });
  relink(importedNodes);
  return out;
}

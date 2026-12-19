// Pairing Key's Gate with Cisco Packet Tracer. Packet Tracer only talks to applications it has
// been told about: a registration file (.pta) made by the "meta" tool that ships with Packet
// Tracer, from a small XML description with the application's id and a key. The user adds that
// file once in Packet Tracer (Extensions > IPC > Configure Apps > Add). The key is kept
// encrypted like other saved secrets. Electron-free.
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';

/** Joins paths the way the given platform writes them (so the Mac search is testable anywhere). */
const joinFor = (platform: string) => (platform === 'win32' ? win32.join : posix.join);

export const PT_APP_ID = 'net.keysgate.terminal';

export interface PacketTracerInstall { home: string; version: string; meta: string }

/** "Cisco Packet Tracer 9.0.1" to [9, 0, 1], for picking the newest. */
const versionOf = (name: string) => (/(\d+(?:\.\d+)*)\s*$/.exec(name)?.[1] ?? '0').split('.').map(Number);
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d > 0; } return false; };

type Exists = (p: string) => boolean;
type List = (d: string) => string[];

/** Where meta usually is, relative to the install folder or the app bundle's Contents. */
const META_PLACES = (win: boolean) => win
  ? ['bin/meta.exe', 'meta.exe', 'extensions/meta.exe']
  // On macOS (Packet Tracer 9) it is Contents/extensions/meta inside the app.
  : ['extensions/meta', 'bin/meta', 'meta', 'MacOS/meta', 'MacOS/bin/meta', 'Resources/bin/meta', 'Resources/meta', 'Frameworks/bin/meta'];
const META_NAME = (win: boolean) => (win ? /^meta\.exe$/i : /^meta$/);
// Folders that never hold the tool; skipping them keeps the search inside a big app quick.
const SKIP_DIR = /\.(framework|lproj|qml|dSYM)$/i;

/** Looks for the meta tool in one install folder: the usual places first, then a short search. */
function metaIn(home: string, win: boolean, exists: Exists, list: List, join = joinFor(win ? 'win32' : 'posix')): string | null {
  // The tool is a file; a folder of the same name may hold it.
  const tool = (p: string): string | null => {
    if (!exists(p)) return null;
    if (win) return p;
    let inside: string[];
    try { inside = list(p); } catch { return p; }
    const hit = inside.find((n) => META_NAME(win).test(n)) ?? (inside.includes('bin') ? 'bin' : undefined);
    return hit ? tool(join(p, hit)) : null;
  };
  for (const rel of META_PLACES(win)) {
    const meta = tool(join(home, rel));
    if (meta) return meta;
  }
  // Then search the whole install, like `find <app> -name meta`, within reason.
  let budget = 60000;
  const walk = (dir: string, depth: number): string | null => {
    let names: string[];
    try { names = list(dir); } catch { return null; }
    const hit = names.find((n) => META_NAME(win).test(n));
    const found = hit ? tool(join(dir, hit)) : null;
    if (found) return found;
    if (depth <= 0) return null;
    for (const n of names) {
      if (--budget <= 0) return null;
      if (n.startsWith('.') || SKIP_DIR.test(n)) continue;
      const found = walk(join(dir, n), depth - 1);
      if (found) return found;
    }
    return null;
  };
  return walk(home, 8);
}

/** Apps Spotlight knows about with "Packet Tracer" in their name (macOS), wherever they are. */
function spotlightApps(): string[] {
  try {
    const out = execFileSync('/usr/bin/mdfind', ["kMDItemContentType == 'com.apple.application-bundle' && kMDItemFSName == '*Packet Tracer*'c"], { encoding: 'utf8', timeout: 5000 });
    return out.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 20);
  } catch { return []; }
}

const versionText = (...names: string[]) => names.map((n) => versionOf(n.replace(/\.app$/i, '')).join('.')).filter((v) => v !== '0').sort((a, b) => b.length - a.length)[0] ?? '';

/**
 * The Packet Tracer install at a place the user picked: an install folder, a macOS app bundle, a
 * folder holding the app, or the meta tool itself.
 */
export function installAt(picked: string, platform = process.platform, exists: Exists = existsSync, list: List = (d) => readdirSync(d)): PacketTracerInstall | null {
  const win = platform === 'win32';
  const join = joinFor(platform);
  const base = picked.replace(/[\\/]+$/, '');
  const name = base.split(/[\\/]/).pop() ?? '';
  if (META_NAME(win).test(name) && exists(base)) {
    const home = join(base, '..', /^bin$/i.test(base.split(/[\\/]/).slice(-2, -1)[0] ?? '') ? '..' : '');
    return { home, version: versionText(...base.split(/[\\/]/).slice(-6)), meta: base };
  }
  if (platform === 'darwin') {
    const apps = /\.app$/i.test(name) ? [base] : (() => { try { return list(base).filter((n) => /\.app$/i.test(n) && /packet\s*tracer/i.test(n)).map((n) => join(base, n)); } catch { return []; } })();
    for (const a of apps) {
      const meta = metaIn(join(a, 'Contents'), false, exists, list);
      if (meta) return { home: a, version: versionText(...a.split('/').slice(-2)), meta };
    }
  }
  const meta = metaIn(base, win, exists, list);
  return meta ? { home: base, version: versionText(name), meta } : null;
}

/** Finds Packet Tracer installs with their meta tool, newest first. `remembered` is a place the user picked earlier. */
export function findPacketTracer(env: NodeJS.ProcessEnv = process.env, platform = process.platform, exists: Exists = existsSync, list: List = (d) => readdirSync(d), remembered?: string | null, spotlight: () => string[] = () => (platform === 'darwin' && exists === existsSync ? spotlightApps() : [])): PacketTracerInstall[] {
  const join = joinFor(platform);
  const found: PacketTracerInstall[] = [];
  const add = (i: PacketTracerInstall | null) => { if (i) found.push(i); };
  if (remembered) add(installAt(remembered, platform, exists, list));
  const isPt = (n: string) => /packet\s*tracer/i.test(n);
  if (platform === 'win32') {
    for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs')].filter((x): x is string => !!x)) {
      let names: string[] = [];
      try { names = list(root); } catch { continue; }
      for (const n of names) if (isPt(n)) add(installAt(join(root, n), platform, exists, list));
    }
  } else if (platform === 'darwin') {
    // Any app with "Packet Tracer" in its name, in /Applications or ~/Applications or a folder
    // there (the installer makes "Cisco Packet Tracer 9.0.1/Cisco Packet Tracer 9.0.1.app"),
    // plus whatever Spotlight knows about elsewhere.
    const apps = new Set<string>();
    const look = (dir: string, depth: number) => {
      let names: string[] = [];
      try { names = list(dir); } catch { return; }
      for (const n of names) {
        if (/\.app$/i.test(n)) { if (isPt(n)) apps.add(join(dir, n)); continue; }
        if (depth > 0 && !n.startsWith('.')) look(join(dir, n), depth - 1);
      }
    };
    for (const root of ['/Applications', env.HOME ? join(env.HOME, 'Applications') : ''].filter(Boolean)) look(root, 2);
    for (const a of spotlight()) if (/\.app$/i.test(a) && isPt(a.split('/').pop() ?? '')) apps.add(a);
    for (const a of apps) add(installAt(a, platform, exists, list));
  } else {
    for (const home of ['/opt/pt', '/opt/packettracer']) add(installAt(home, platform, exists, list));
  }
  const seen = new Set<string>();
  return found.filter((f) => !seen.has(f.meta) && seen.add(f.meta)).sort((a, b) => (newer(versionOf(a.version), versionOf(b.version)) ? -1 : 1));
}

const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The description meta turns into a .pta: who we are, our key, and what we may do. */
export function manifestXml(o: { appId: string; key: string; ptVersion: string; appVersion: string; executable: string }): string {
  const major = o.ptVersion.split('.').slice(0, 2).join('.') || '9.0';
  const fields: [string, string][] = [
    ['PT_VERSION', major], ['IPC_VERSION', '1.0'], ['NAME', 'Key’s Gate'], ['VERSION', o.appVersion], ['ID', o.appId],
    ['DESCRIPTION', 'Free, source-available terminal. Opens the command line of devices in the network as terminal tabs.'],
    ['AUTHOR', 'Key’s Gate project'], ['CONTACT', ''], ['EXECUTABLE_PATH', o.executable], ['KEY', o.key],
  ];
  // Reading the network finds the devices; changing it is needed to type into their command lines.
  const privileges = ['GET_NETWORK_INFO', 'CHANGE_NETWORK_INFO', 'APPLICATION'];
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PT_APP_META>',
    ...fields.map(([k, v]) => `  <${k}>${xmlText(v)}</${k}>`),
    '  <SECURITY_SETTINGS>',
    ...privileges.map((p) => `    <PRIVILEGE>${p}</PRIVILEGE>`),
    '  </SECURITY_SETTINGS>',
    '  <LOADING>ON_DEMAND</LOADING>',
    '  <SAVING>NEVER</SAVING>',
    '  <INSTANCES>8</INSTANCES>',
    '</PT_APP_META>',
    '',
  ].join('\n');
}

/** Runs Packet Tracer's meta tool: meta <output.pta> <input.xml>. */
export function makePta(meta: string, xml: string, out: string): Promise<void> {
  const dir = join(tmpdir(), `keysgate-pt-${randomBytes(6).toString('hex')}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const input = join(dir, 'manifest.xml');
  writeFileSync(input, xml, { mode: 0o600 });
  return new Promise<void>((resolve, reject) => {
    // Run from its own folder: on macOS it loads libraries that sit next to it in the app.
    execFile(meta, [out, input], { timeout: 30000, windowsHide: true, cwd: dirname(meta) }, (err, _stdout, stderr) => {
      rmSync(dir, { recursive: true, force: true }); // the key must not stay behind in plain text
      if (err || !existsSync(out)) reject(new Error(`Packet Tracer's meta tool could not make the registration file${err ? `: ${String(stderr || '').trim() || err.message}` : '.'}`));
      else resolve();
    });
  });
}

export const newKey = () => randomBytes(32).toString('hex');

export interface PairingRecord {
  appId: string;
  /** The key, encrypted with the app's secret store. */
  encryptedKey: string;
  ptaPath: string;
  ptVersion: string;
  pairedAt: string;
}

export class PairingStore {
  constructor(private readonly file: string) {}

  load(): PairingRecord | null {
    try {
      const r = JSON.parse(readFileSync(this.file, 'utf8')) as PairingRecord;
      return r.appId && r.encryptedKey ? r : null;
    } catch { return null; }
  }

  save(r: PairingRecord): void {
    writeFileSync(this.file, JSON.stringify(r, null, 2), { mode: 0o600 });
  }
}

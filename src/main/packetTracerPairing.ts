// Pairing Key's Gate with Cisco Packet Tracer. Packet Tracer only talks to applications it has
// been told about: a registration file (.pta) made by the "meta" tool that ships with Packet
// Tracer, from a small XML description with the application's id and a key. The user adds that
// file once in Packet Tracer (Extensions > IPC > Configure Apps > Add). The key is kept
// encrypted like other saved secrets. Electron-free.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PT_APP_ID = 'net.keysgate.terminal';

export interface PacketTracerInstall { home: string; version: string; meta: string }

/** "Cisco Packet Tracer 9.0.1" to [9, 0, 1], for picking the newest. */
const versionOf = (name: string) => (/(\d+(?:\.\d+)*)\s*$/.exec(name)?.[1] ?? '0').split('.').map(Number);
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d > 0; } return false; };

/** Finds Packet Tracer installs with their meta tool, newest first. */
export function findPacketTracer(env: NodeJS.ProcessEnv = process.env, platform = process.platform, exists = existsSync, list = (d: string) => readdirSync(d)): PacketTracerInstall[] {
  const found: PacketTracerInstall[] = [];
  const consider = (home: string, version: string) => {
    for (const rel of platform === 'win32' ? ['bin/meta.exe', 'meta.exe'] : ['bin/meta', 'meta']) {
      const meta = join(home, rel);
      if (exists(meta)) { found.push({ home, version, meta }); return; }
    }
  };
  if (platform === 'win32') {
    for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432].filter((x): x is string => !!x)) {
      let names: string[] = [];
      try { names = list(root); } catch { continue; }
      for (const n of names) if (/^Cisco Packet Tracer/i.test(n)) consider(join(root, n), versionOf(n).join('.'));
    }
  } else if (platform === 'darwin') {
    let names: string[] = [];
    try { names = list('/Applications'); } catch { /* none */ }
    for (const n of names) if (/^Cisco Packet Tracer/i.test(n)) consider(join('/Applications', n, 'Contents'), versionOf(n.replace(/\.app$/, '')).join('.'));
  } else {
    for (const home of ['/opt/pt', '/opt/packettracer']) consider(home, '');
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
    ['DESCRIPTION', 'Free, open-source terminal. Opens the command line of devices in the network as terminal tabs.'],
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
    execFile(meta, [out, input], { timeout: 30000, windowsHide: true }, (err) => {
      rmSync(dir, { recursive: true, force: true }); // the key must not stay behind in plain text
      if (err || !existsSync(out)) reject(new Error(`Packet Tracer's meta tool could not make the registration file${err ? `: ${err.message}` : '.'}`));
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

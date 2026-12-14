// Remote Desktop launcher: starts the system's RDP client for a saved session and shows its
// progress in the tab. The desktop itself opens in that client's own window. Electron-free.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { SessionConfig } from '../shared/types';
import { BaseConnection } from './connection';

export interface RdpPlan {
  /** What the tab says is being used. */
  label: string;
  command: string;
  args: string[];
  /** A connection file to write first (Windows .rdp), removed when the client exits. */
  file?: { name: string; content: string };
  /** Run through the shell (a custom command line). */
  shell?: boolean;
}

/** Finds a program on PATH. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE').split(';') : [''];
  return (env.PATH ?? '').split(delimiter).some((dir) => dir && exts.some((e) => existsSync(join(dir, name + e))));
}

/** Chooses the client and its arguments. No password is ever put on a command line or in a file. */
export function rdpPlan(s: SessionConfig, platform: NodeJS.Platform, has: (cmd: string) => boolean): RdpPlan | string {
  const host = s.host;
  const port = s.port || 3389;
  const addr = port === 3389 ? host : `${host}:${port}`;
  const full = !!s.rdp?.fullScreen;
  if (s.rdp?.command?.trim()) {
    const line = s.rdp.command.replace(/%([hpu%])/g, (_m, c: string) => (c === 'h' ? host : c === 'p' ? String(port) : c === 'u' ? s.username : '%'));
    return { label: 'your command', command: line, args: [], shell: true };
  }
  if (platform === 'win32') {
    const lines = [`full address:s:${addr}`, `screen mode id:i:${full ? 2 : 1}`, 'prompt for credentials:i:1'];
    if (s.username) lines.push(`username:s:${s.username}`);
    return { label: 'Remote Desktop Connection (mstsc)', command: 'mstsc.exe', args: ['{file}'], file: { name: 'session.rdp', content: lines.join('\r\n') + '\r\n' } };
  }
  if (platform === 'darwin') {
    const q = [`full%20address=s:${encodeURIComponent(addr)}`];
    if (s.username) q.push(`username=s:${encodeURIComponent(s.username)}`);
    return { label: 'the Microsoft Remote Desktop app', command: 'open', args: [`rdp://${q.join('&')}`] };
  }
  for (const name of ['xfreerdp3', 'xfreerdp', 'wlfreerdp']) {
    if (!has(name)) continue;
    const args = [`/v:${addr}`, '/cert:tofu', '/dynamic-resolution'];
    if (s.username) args.push(`/u:${s.username}`);
    if (full) args.push('/f');
    return { label: `FreeRDP (${name})`, command: name, args };
  }
  if (has('remmina')) return { label: 'Remmina', command: 'remmina', args: ['-c', `rdp://${s.username ? encodeURIComponent(s.username) + '@' : ''}${addr}`] };
  return 'No Remote Desktop client was found. Install FreeRDP (xfreerdp) or Remmina, or set a client command in the session.';
}

export class RdpConnection extends BaseConnection {
  private child: ChildProcess | null = null;
  private dir: string | null = null;

  connect(): void {
    const plan = rdpPlan(this.session, process.platform, (c) => onPath(c));
    if (typeof plan === 'string') return this.finish(plan);
    this.connecting(`Starting ${plan.label} for ${this.session.host}...`);
    let args = plan.args;
    if (plan.file) {
      this.dir = mkdtempSync(join(tmpdir(), 'skrt-rdp-'));
      const path = join(this.dir, plan.file.name);
      writeFileSync(path, plan.file.content, { mode: 0o600 });
      args = args.map((a) => (a === '{file}' ? path : a));
    }
    const child: ChildProcess = spawn(plan.command, plan.shell ? [] : args, { shell: !!plan.shell, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false, detached: false });
    this.child = child;
    const out = (d: Buffer) => this.progress(d.toString('utf8').replace(/\r?\n$/, ''));
    child.stdout?.on('data', out);
    child.stderr?.on('data', out);
    child.once('spawn', () => this.connected(`Remote Desktop to ${this.session.host} opened in ${plan.label}. Close its window to end the session.`));
    child.once('error', (err) => { this.cleanup(); this.finish(`Could not start ${plan.label}: ${err.message}`); });
    child.once('close', (code) => {
      this.cleanup();
      // macOS "open" returns at once; the session lives on in the other app.
      if (plan.command === 'open' && !code) return this.finish(undefined, 'Handed over to the Remote Desktop app.');
      this.finish(code && !this.closedByUser ? `${plan.label} ended with code ${code}.` : undefined, 'Remote Desktop closed.');
    });
  }

  private cleanup(): void {
    // Give mstsc a moment to read the file before it is removed.
    const dir = this.dir;
    this.dir = null;
    if (dir) setTimeout(() => rmSync(dir, { recursive: true, force: true }), 5000).unref();
  }

  write(): void { /* the desktop is in the client's own window */ }
  writeBytes(): void { /* nothing to send */ }

  close(): void {
    this.closedByUser = true;
    if (this.child && this.child.exitCode === null) this.child.kill();
    else this.finish();
  }
}


// A local shell (PowerShell, cmd, WSL, bash, zsh...) in a pseudo-terminal via node-pty.
// node-pty is a native module loaded lazily so the app still runs where it is unavailable.
import { isDefaultEncoding } from '../shared/encodings';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LocalShellOptions, ShellInfo } from '../shared/types';
import { BaseConnection } from './connection';

type PtyModule = typeof import('node-pty');
type Pty = import('node-pty').IPty;
let ptyModule: PtyModule | null | undefined;

export function loadPty(): PtyModule | null {
  if (ptyModule === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      ptyModule = require('node-pty') as PtyModule;
    } catch {
      ptyModule = null;
    }
  }
  return ptyModule;
}

/** Shells installed on this computer, the default first. */
export function listShells(platform = process.platform, env = process.env, exists = existsSync): ShellInfo[] {
  const out: ShellInfo[] = [];
  const add = (name: string, shell: string, args: string[] = []) => {
    if (!out.some((s) => s.shell.toLowerCase() === shell.toLowerCase())) out.push({ name, shell, args });
  };
  if (platform === 'win32') {
    const sys = join(env.SystemRoot ?? 'C:\\Windows', 'System32');
    const pf = env.ProgramFiles ?? 'C:\\Program Files';
    const pwsh = join(pf, 'PowerShell', '7', 'pwsh.exe');
    if (exists(pwsh)) add('PowerShell 7', pwsh, ['-NoLogo']);
    add('Windows PowerShell', join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo']);
    add('Command Prompt', env.ComSpec ?? join(sys, 'cmd.exe'));
    if (exists(join(sys, 'wsl.exe'))) add('WSL', join(sys, 'wsl.exe'), ['~']);
    const gitBash = join(pf, 'Git', 'bin', 'bash.exe');
    if (exists(gitBash)) add('Git Bash', gitBash, ['--login', '-i']);
    return out;
  }
  const preferred = env.SHELL;
  if (preferred && exists(preferred)) add(shellName(preferred), preferred, ['-l']);
  let listed: string[] = [];
  try {
    listed = readFileSync('/etc/shells', 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/'));
  } catch { /* no /etc/shells */ }
  for (const sh of listed) {
    if (/\/(bash|zsh|fish|sh|ksh|tcsh|dash|nu|pwsh)$/.test(sh) && exists(sh)) add(shellName(sh), sh, sh.endsWith('/sh') || sh.endsWith('/dash') ? [] : ['-l']);
  }
  if (!out.length) add('sh', '/bin/sh');
  return out;
}

function shellName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function defaultShell(): LocalShellOptions {
  const first = listShells()[0];
  return { shell: first?.shell ?? '/bin/sh', args: first?.args ?? [] };
}

export class LocalConnection extends BaseConnection {
  private pty: Pty | null = null;

  connect(): void {
    const mod = loadPty();
    if (!mod) return this.finish('Local shells are not available: the terminal support module failed to load.');
    const opts = this.session.local?.shell ? this.session.local : defaultShell();
    const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir();
    this.connecting(`Starting ${opts.shell}...`);
    try {
      this.pty = mod.spawn(opts.shell, opts.args ?? [], {
        name: this.session.terminal.terminalType,
        cols: this.cols,
        rows: this.rows,
        cwd,
        env: { ...process.env, TERM: this.session.terminal.terminalType, COLORTERM: 'truecolor' } as Record<string, string>,
        // Raw bytes on Unix so binary file transfers (ZMODEM etc.) survive; Windows always gives text.
        ...(process.platform === 'win32' ? {} : { encoding: null }),
      });
    } catch (err) {
      return this.finish(`Could not start ${opts.shell}: ${(err as Error).message}`);
    }
    this.pty.onData((d: string | Buffer) => this.data(typeof d === 'string' ? Buffer.from(d, 'utf8') : d));
    this.pty.onExit(({ exitCode }) => {
      this.pty = null;
      this.finish(undefined, exitCode ? `The shell exited with code ${exitCode}.` : 'The shell exited.');
    });
    this.connected(`Local shell: ${shellName(opts.shell)}`);
  }

  writeBytes(data: Uint8Array): void {
    if (process.platform === 'win32') this.pty?.write(Buffer.from(data).toString('latin1'));
    else this.pty?.write(Buffer.from(data));
  }

  write(data: string): void {
    if (isDefaultEncoding(this.session.terminal?.encoding)) this.pty?.write(data);
    else this.writeBytes(this.encodeText(data));
  }

  resize(cols: number, rows: number): void {
    super.resize(cols, rows);
    try { this.pty?.resize(cols, rows); } catch { /* already exited */ }
  }

  close(): void {
    this.closedByUser = true;
    if (!this.pty) return this.finish();
    this.pty.kill();
  }
}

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

/** Lists WSL distributions (wsl.exe -l -q prints UTF-16). Empty if WSL is missing or slow to answer. */
export function wslDistros(wsl: string): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { execFileSync } = require('node:child_process') as typeof import('node:child_process');
    const raw = execFileSync(wsl, ['-l', '-q'], { timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return parseWslList(raw);
  } catch {
    return [];
  }
}

/** Distribution names from `wsl -l -q` output, which is UTF-16 on most Windows versions. */
export function parseWslList(raw: Buffer): string[] {
  const text = raw.length > 1 && raw[1] === 0 ? raw.toString('utf16le') : raw.toString('utf8');
  return text.replace(/\0/g, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^docker-desktop/i.test(l));
}

export interface ShellProbe {
  exists?: (p: string) => boolean;
  /** WSL distribution names; by default asks wsl.exe. */
  distros?: (wsl: string) => string[];
}

/** Shells installed on this computer, the default first. */
export function listShells(platform = process.platform, env = process.env, probe: ShellProbe | ((p: string) => boolean) = {}): ShellInfo[] {
  const { exists = existsSync, distros = wslDistros } = typeof probe === 'function' ? { exists: probe } : probe;
  const out: ShellInfo[] = [];
  const add = (name: string, shell: string, args: string[] = [], extra?: Record<string, string>) => {
    if (!out.some((s) => s.shell.toLowerCase() === shell.toLowerCase() && s.args.join(' ') === args.join(' ') && JSON.stringify(s.env) === JSON.stringify(extra))) out.push({ name, shell, args, ...(extra ? { env: extra } : {}) });
  };
  if (platform === 'win32') {
    const w = (...p: string[]) => p.join('\\').replace(/\\+/g, '\\');
    const sys = w(env.SystemRoot ?? 'C:\\Windows', 'System32');
    const pf = env.ProgramFiles ?? 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA ?? (env.USERPROFILE ? w(env.USERPROFILE, 'AppData', 'Local') : '');
    const home = env.USERPROFILE ?? '';
    const path = (env.PATH ?? env.Path ?? '').split(';').map((d) => d.trim().replace(/[\\/]+$/, '')).filter(Boolean);
    const onPath = (exe: string) => path.map((d) => w(d, exe)).find((f) => exists(f));

    const pwsh = [w(pf, 'PowerShell', '7', 'pwsh.exe'), w(pf, 'PowerShell', '7-preview', 'pwsh.exe'), onPath('pwsh.exe')].find((f) => f && exists(f));
    if (pwsh) add('PowerShell 7', pwsh, ['-NoLogo']);
    add('Windows PowerShell', w(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo']);
    add('Command Prompt', env.ComSpec ?? w(sys, 'cmd.exe'));

    // Git for Windows: the usual install folders, a per-user or Scoop install, or wherever git.exe is on PATH.
    const gitRoots = [w(pf, 'Git'), w(pf86, 'Git'), local && w(local, 'Programs', 'Git'), home && w(home, 'scoop', 'apps', 'git', 'current')];
    const gitExe = onPath('git.exe');
    if (gitExe) gitRoots.push(gitExe.replace(/\\(mingw64\\|usr\\)?(cmd|bin)\\git\.exe$/i, ''));
    const gitBash = gitRoots.filter(Boolean).map((r) => w(r, 'bin', 'bash.exe')).find((f) => exists(f));
    if (gitBash) add('Git Bash', gitBash, ['--login', '-i']);

    if (exists(w(sys, 'wsl.exe'))) {
      const names = distros(w(sys, 'wsl.exe'));
      if (names.length) for (const d of names) add(`WSL: ${d}`, w(sys, 'wsl.exe'), ['-d', d, '--cd', '~']);
      else add('WSL', w(sys, 'wsl.exe'), ['--cd', '~']);
    }

    for (const root of ['C:\\msys64', w(home, 'scoop', 'apps', 'msys2', 'current')]) {
      const bash = w(root, 'usr', 'bin', 'bash.exe');
      if (root && exists(bash)) {
        add('MSYS2 UCRT64', bash, ['--login', '-i'], { MSYSTEM: 'UCRT64', CHERE_INVOKING: '1' });
        add('MSYS2 MSYS', bash, ['--login', '-i'], { MSYSTEM: 'MSYS', CHERE_INVOKING: '1' });
        break;
      }
    }
    const cygwin = ['C:\\cygwin64\\bin\\bash.exe', 'C:\\cygwin\\bin\\bash.exe'].find((f) => exists(f));
    if (cygwin) add('Cygwin', cygwin, ['--login', '-i'], { CHERE_INVOKING: '1' });
    const nu = onPath('nu.exe');
    if (nu) add('Nushell', nu);
    return out;
  }
  const preferred = env.SHELL;
  if (preferred && exists(preferred)) add(shellName(preferred), preferred, loginArgs(preferred));
  let listed: string[] = [];
  try {
    listed = readFileSync('/etc/shells', 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.startsWith('/'));
  } catch { /* no /etc/shells */ }
  // Shells installed by a package manager are not always in /etc/shells.
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin']) {
    for (const n of ['bash', 'zsh', 'fish', 'nu', 'pwsh']) listed.push(`${dir}/${n}`);
  }
  const seen = new Set(out.map((s) => shellName(s.shell)));
  for (const sh of listed) {
    if (!/\/(bash|zsh|fish|sh|ksh|mksh|tcsh|csh|dash|nu|pwsh|xonsh|elvish)$/.test(sh) || !exists(sh)) continue;
    // /bin/bash and /usr/bin/bash are usually the same program: list each shell name once.
    const n = shellName(sh);
    if (seen.has(n) && !sh.includes('brew') && !sh.startsWith('/usr/local/')) continue;
    seen.add(n);
    add(n, sh, loginArgs(sh));
  }
  if (!out.length) add('sh', '/bin/sh');
  return out;
}

function loginArgs(sh: string): string[] {
  return /\/(sh|dash|nu|pwsh|xonsh|elvish)$/.test(sh) ? [] : ['-l'];
}

function shellName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function defaultShell(): LocalShellOptions {
  const first = listShells(process.platform, process.env, { distros: () => [] })[0];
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
        env: { ...process.env, ...(opts.env ?? {}), TERM: this.session.terminal.terminalType, COLORTERM: 'truecolor' } as Record<string, string>,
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

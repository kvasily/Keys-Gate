import { describe, expect, it } from 'vitest';
import { LocalConnection, listShells, loadPty, parseWslList } from '../src/main/localConnection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus } from '../src/shared/types';

describe('listShells', () => {
  it('finds Windows shells that exist', () => {
    const present = new Set(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\wsl.exe']);
    const shells = listShells('win32', { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      { exists: (p) => present.has(String(p).replace(/\//g, '\\')), distros: () => [] });
    expect(shells.map((s) => s.name)).toEqual(['PowerShell 7', 'Windows PowerShell', 'Command Prompt', 'WSL']);
  });

  it('finds Git Bash wherever git is installed, each WSL distribution, MSYS2 and Cygwin', () => {
    const present = new Set(['D:\\Tools\\Git\\cmd\\git.exe', 'D:\\Tools\\Git\\bin\\bash.exe', 'C:\\Windows\\System32\\wsl.exe',
      'C:\\msys64\\usr\\bin\\bash.exe', 'C:\\cygwin64\\bin\\bash.exe']);
    const shells = listShells('win32', { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Windows;D:\\Tools\\Git\\cmd\\' },
      { exists: (p) => present.has(p), distros: () => ['Ubuntu-24.04', 'Debian'] });
    expect(shells.map((s) => s.name)).toEqual(['Windows PowerShell', 'Command Prompt', 'Git Bash', 'WSL: Ubuntu-24.04', 'WSL: Debian', 'MSYS2 UCRT64', 'MSYS2 MSYS', 'Cygwin']);
    expect(shells.find((s) => s.name === 'Git Bash')).toMatchObject({ shell: 'D:\\Tools\\Git\\bin\\bash.exe', args: ['--login', '-i'] });
    expect(shells.find((s) => s.name === 'WSL: Debian')?.args).toEqual(['-d', 'Debian', '--cd', '~']);
    expect(shells.find((s) => s.name === 'MSYS2 UCRT64')?.env).toEqual({ MSYSTEM: 'UCRT64', CHERE_INVOKING: '1' });
  });

  it('finds a per-user Git install', () => {
    const shells = listShells('win32', { LOCALAPPDATA: 'C:\\Users\\v\\AppData\\Local' },
      { exists: (p) => p === 'C:\\Users\\v\\AppData\\Local\\Programs\\Git\\bin\\bash.exe', distros: () => [] });
    expect(shells.map((s) => s.name)).toContain('Git Bash');
  });

  it('reads the UTF-16 list wsl.exe prints', () => {
    expect(parseWslList(Buffer.from('Ubuntu\r\ndocker-desktop\r\nkali-linux\r\n', 'utf16le'))).toEqual(['Ubuntu', 'kali-linux']);
    expect(parseWslList(Buffer.from('Ubuntu\n'))).toEqual(['Ubuntu']);
  });

  it('puts $SHELL first on Unix', () => {
    const shells = listShells('linux', { SHELL: '/bin/sh' }, () => true);
    expect(shells[0]).toMatchObject({ shell: '/bin/sh', name: 'sh' });
  });
});

describe.skipIf(!loadPty())('LocalConnection', () => {
  it('runs a shell command and reports its exit', async () => {
    const win = process.platform === 'win32';
    const session = newSession({ id: 'l', name: 'local', protocol: 'local',
      local: win ? { shell: 'cmd.exe', args: ['/c', 'echo local-ok'] } : { shell: '/bin/sh', args: ['-c', 'echo local-ok; exit 3'] } });
    let output = '';
    const statuses: [ConnectionStatus, string | undefined][] = [];
    const host = {
      onData: (_id: string, d: Uint8Array) => { output += Buffer.from(d).toString(); },
      onStatus: (_id: string, s: ConnectionStatus, m?: string) => statuses.push([s, m]),
    } as unknown as ConnectionHost;
    new LocalConnection('c', session, host).connect();
    const t0 = Date.now();
    while (statuses.at(-1)?.[0] !== 'disconnected' && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 20));
    expect(output).toContain('local-ok');
    expect(statuses[1][0]).toBe('connected');
    expect(statuses.at(-1)).toEqual(['disconnected', win ? 'The shell exited.' : 'The shell exited with code 3.']);
  });
});

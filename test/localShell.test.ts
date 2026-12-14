import { describe, expect, it } from 'vitest';
import { LocalConnection, listShells, loadPty } from '../src/main/localConnection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus } from '../src/shared/types';

describe('listShells', () => {
  it('finds Windows shells that exist', () => {
    const present = new Set(['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'C:\\Windows\\System32\\wsl.exe']);
    const shells = listShells('win32', { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      (p) => present.has(String(p).replace(/\//g, '\\')));
    expect(shells.map((s) => s.name)).toEqual(['PowerShell 7', 'Windows PowerShell', 'Command Prompt', 'WSL']);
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

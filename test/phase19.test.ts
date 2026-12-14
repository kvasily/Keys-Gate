import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { RdpConnection, rdpPlan } from '../src/main/rdpConnection';
import { encodePng, trayIconPng } from '../src/main/trayIcon';
import type { ConnectionHost } from '../src/main/connection';
import { parseLaunchArgs } from '../src/shared/launchArgs';
import { parseConnectTarget } from '../src/shared/sessionTools';
import { DEFAULT_WEB_SEARCH, fontForColumns, normaliseBehavior, webSearchLink } from '../src/shared/terminalPrefs';
import { hasHostPort, isNetworkProtocol, newSession, type ConnectionStatus } from '../src/shared/types';

describe('search the web', () => {
  it('fills the selection into the address, encoded', () => {
    expect(webSearchLink(DEFAULT_WEB_SEARCH, '  error  code\n0x80090303 ')).toBe('https://duckduckgo.com/?q=error%20code%200x80090303');
    expect(webSearchLink('https://www.example.com/search?q=%s&lang=en', 'a&b')).toBe('https://www.example.com/search?q=a%26b&lang=en');
    expect(webSearchLink('https://example.com/find?q=', 'x y')).toBe('https://example.com/find?q=x%20y');
  });

  it('refuses anything but http(s) addresses', () => {
    expect(webSearchLink('file:///etc/passwd?%s', 'x')).toBeNull();
    expect(webSearchLink('javascript:alert(%s)', 'x')).toBeNull();
    expect(normaliseBehavior({ webSearchUrl: 'ftp://x/%s' }).webSearchUrl).toBe(DEFAULT_WEB_SEARCH);
    expect(normaliseBehavior({}).hostColumnSwitch).toBe(true);
  });
});

describe('132 columns', () => {
  it('shrinks the font only when 132 columns do not fit', () => {
    expect(fontForColumns(14, 160, 132)).toBe(14);
    expect(fontForColumns(14, 100, 132)).toBe(10.5);
    expect(fontForColumns(14, 80, 132)).toBe(8);
    expect(fontForColumns(6, 10, 132)).toBe(4);
  });
});

describe('tray icon', () => {
  it('is a valid PNG with the requested size and some transparent corners', () => {
    for (const size of [16, 32]) {
      const png = trayIconPng(size);
      expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
      const idatLen = png.readUInt32BE(33);
      expect(png.subarray(37, 41).toString()).toBe('IDAT');
      const raw = inflateSync(png.subarray(41, 41 + idatLen));
      expect(raw.length).toBe((size * 4 + 1) * size);
      expect(raw[1 + 3]).toBe(0); // top-left corner pixel is transparent
      expect(raw[(size * 4 + 1) * (size / 2) + 1 + (size / 2) * 4 + 3]).toBe(255); // middle is drawn
    }
    expect(encodePng(1, Uint8Array.of(1, 2, 3, 4)).length).toBeGreaterThan(40);
  });
});

describe('remote desktop launcher', () => {
  const s = newSession({ id: 'r', name: 'desk', protocol: 'rdp', host: 'desk.example.com', port: 3389, username: 'CORP\\ann' });

  it('is a host and port protocol that does not go through proxies', () => {
    expect(hasHostPort('rdp')).toBe(true);
    expect(isNetworkProtocol('rdp')).toBe(false);
    expect(parseConnectTarget('rdp://ann@desk:3390')).toMatchObject({ protocol: 'rdp', host: 'desk', port: 3390, username: 'ann' });
  });

  it('writes a connection file for mstsc on Windows, without a password', () => {
    const p = rdpPlan({ ...s, rdp: { fullScreen: true } }, 'win32', () => false);
    if (typeof p === 'string') throw new Error(p);
    expect(p.command).toBe('mstsc.exe');
    expect(p.file?.content).toBe('full address:s:desk.example.com\r\nscreen mode id:i:2\r\nprompt for credentials:i:1\r\nusername:s:CORP\\ann\r\n');
    expect(p.file?.content).not.toMatch(/password/i);
  });

  it('uses FreeRDP, then Remmina, on Linux, and says when neither is installed', () => {
    const p = rdpPlan({ ...s, port: 3390 }, 'linux', (c) => c === 'xfreerdp');
    expect(p).toMatchObject({ command: 'xfreerdp', args: ['/v:desk.example.com:3390', '/cert:tofu', '/dynamic-resolution', '/u:CORP\\ann'] });
    expect(rdpPlan(s, 'linux', (c) => c === 'remmina')).toMatchObject({ command: 'remmina', args: ['-c', 'rdp://CORP%5Cann@desk.example.com'] });
    expect(rdpPlan(s, 'linux', () => false)).toMatch(/No Remote Desktop client was found/);
    expect(rdpPlan(s, 'darwin', () => false)).toMatchObject({ command: 'open', args: ['rdp://full%20address=s:desk.example.com&username=s:CORP%5Cann'] });
  });

  it('runs a custom client command and reports when it ends', async () => {
    const statuses: [ConnectionStatus, string | undefined][] = [];
    let out = '';
    const host = {
      knownHosts: () => ({}), trustHostKey: () => {}, askHostKey: async () => 'reject', askCredentials: async () => null, decryptPassword: () => null,
      onData: (_id: string, d: Uint8Array) => { out += Buffer.from(d).toString(); },
      onStatus: (_id: string, st: ConnectionStatus, m?: string) => { statuses.push([st, m]); },
    } as ConnectionHost;
    const conn = new RdpConnection('r', { ...s, rdp: { command: 'echo client for %u at %h port %p' } }, host);
    conn.connect();
    for (let i = 0; i < 100 && !statuses.some(([st]) => st === 'disconnected' || st === 'error'); i++) await new Promise((r) => setTimeout(r, 30));
    expect(statuses.map(([st]) => st)).toEqual(['connecting', 'connected', 'disconnected']);
    expect(out).toContain('client for CORP');
    expect(out).toContain('at desk.example.com port 3389');
  });
});

describe('tray launch requests', () => {
  it('keeps the command line format unchanged', () => {
    expect(parseLaunchArgs(['-s', 'Router']).requests).toEqual([{ kind: 'session', name: 'Router' }]);
  });
});

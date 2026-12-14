import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LogonRunner, applyBulk, commandKeymaps, filterCommands, normaliseCommands, parseConnectTarget, searchSessions, sessionFromTemplate,
  type SavedCommand,
} from '../src/shared/sessionTools';
import { DEFAULT_SETTINGS, normaliseSettings } from '../src/shared/productivity';
import { buildExport } from '../src/shared/importExport';
import { newSession } from '../src/shared/types';

describe('default session', () => {
  const template = newSession({
    id: 'default', name: 'Default', host: 'ignored', username: 'ops', port: 2222, keepAliveSeconds: 5,
    terminal: { fontSize: 16 } as never, forwards: [{ id: 'f', type: 'local', bindHost: '127.0.0.1', bindPort: 1, destHost: 'x', destPort: 2, enabled: true }],
    reconnect: { enabled: true, maxAttempts: 3 }, x11: { enabled: true },
  });
  it('gives new sessions the template settings but not its host details', () => {
    const s = sessionFromTemplate(template, { id: 'n1', host: 'web' });
    expect(s).toMatchObject({ id: 'n1', host: 'web', username: 'ops', port: 2222, keepAliveSeconds: 5, reconnect: { enabled: true }, x11: { enabled: true } });
    expect(s.terminal.fontSize).toBe(16);
    expect(s.terminal.terminalType).toBe('xterm-256color');
    expect(s.forwards).toBeUndefined();
    expect(s.name).toBe('web');
  });
  it('uses the protocol default port when the protocol differs', () => {
    expect(sessionFromTemplate(template, { id: 'n2', protocol: 'telnet', host: 'sw' }).port).toBe(23);
    expect(sessionFromTemplate(undefined, { id: 'n3', host: 'h' }).port).toBe(22);
  });
});

describe('bulk edit', () => {
  const ssh = newSession({ id: 'a', host: 'a', username: 'old' });
  const telnet = newSession({ id: 'b', host: 'b', protocol: 'telnet', port: 23 });
  it('changes only the fields given, where they apply', () => {
    const p = { username: 'new', x11: true, fontSize: 18, jumpSessionId: 'a' };
    const [a, b] = [ssh, telnet].map((s) => applyBulk(s, p));
    expect(a).toMatchObject({ username: 'new', x11: { enabled: true } });
    expect(a.proxy).toBeUndefined(); // a session can't jump through itself
    expect(a.terminal.fontSize).toBe(18);
    expect(b.username).toBe('');
    expect(b.x11).toBeUndefined();
    expect(b.proxy).toEqual({ type: 'jump', jumpSessionId: 'a' });
    expect(ssh.username).toBe('old'); // not mutated
  });
  it('clears with null and turns on logging with defaults', () => {
    const s = applyBulk({ ...ssh, loginId: 'l1', privateKeyPath: '/k' }, { loginId: null, privateKeyPath: null, logAuto: true });
    expect(s.loginId).toBeUndefined();
    expect(s.privateKeyPath).toBeUndefined();
    expect(s.logging?.auto).toBe(true);
    expect(s.logging?.pathTemplate).toBeTruthy();
  });
});

describe('connect bar', () => {
  it.each([
    ['web01', { protocol: 'ssh2', host: 'web01', port: 22, username: '' }],
    ['root@10.0.0.5:2200', { protocol: 'ssh2', host: '10.0.0.5', port: 2200, username: 'root' }],
    ['user@[::1]:2022', { host: '::1', port: 2022, username: 'user' }],
    ['ssh://me@host.example.com:22/', { host: 'host.example.com', port: 22, username: 'me' }],
    ['telnet://switch1', { protocol: 'telnet', host: 'switch1', port: 23 }],
    ['telnet router 2323', { protocol: 'telnet', host: 'router', port: 2323 }],
    ['ssh -p 2222 -l admin box', { protocol: 'ssh2', host: 'box', port: 2222, username: 'admin' }],
  ])('parses %s', (text, expected) => {
    expect(parseConnectTarget(text)).toMatchObject(expected);
  });
  it.each(['', 'two words', 'gopher://x', 'host:99999', 'bad host!'])('rejects %j', (text) => {
    expect(parseConnectTarget(text)).toBeNull();
  });
  it('finds saved sessions, best match first', () => {
    const list = ['prod-web', 'web', 'db-prod', 'staging'].map((n, i) => newSession({ id: String(i), name: n, host: `${n}.lan` }));
    expect(searchSessions(list, 'web').map((s) => s.name)).toEqual(['web', 'prod-web']);
    expect(searchSessions(list, 'pweb').map((s) => s.name)).toEqual(['prod-web']);
    expect(searchSessions(list, '')).toEqual([]);
  });
});

describe('logon actions', () => {
  afterEach(() => vi.useRealTimers());
  const enc = (s: string) => Buffer.from(s);
  it('waits for each prompt in turn and sends', () => {
    const sent: string[] = [];
    let result: string | undefined | null = null;
    const r = new LogonRunner(
      [{ expect: '', send: 'hello\\r' }, { expect: 'login:', send: 'admin\\r' }, { expect: 'Password:', encryptedSend: 'enc', send: '\\r' }, { expect: '#', send: 'terminal length 0\\r' }],
      { send: (t) => sent.push(t), decrypt: (e) => (e === 'enc' ? 's3cret' : null), done: (e) => { result = e; } },
    );
    r.start();
    expect(sent).toEqual(['hello\r']);
    r.feed(enc('Welcome\r\n\x1b[1mlog'));
    expect(sent).toHaveLength(1);
    r.feed(enc('in:\x1b[0m '));
    r.feed(enc('Password: '));
    expect(sent).toEqual(['hello\r', 'admin\r', 's3cret\r']);
    r.feed(enc('\r\nswitch#'));
    expect(sent[3]).toBe('terminal length 0\r');
    expect(result).toBeUndefined();
    expect(r.running).toBe(false);
  });
  it('does not match text from before the previous step', () => {
    const sent: string[] = [];
    const r = new LogonRunner([{ expect: '$', send: 'a\\r' }, { expect: '$', send: 'b\\r' }], { send: (t) => sent.push(t), decrypt: () => null, done: () => {} });
    r.start();
    r.feed(enc('host $ '));
    expect(sent).toEqual(['a\r']);
    r.feed(enc('$'));
    expect(sent).toEqual(['a\r', 'b\r']);
  });
  it('gives up when a prompt never comes', () => {
    vi.useFakeTimers();
    let result: string | undefined;
    const r = new LogonRunner([{ expect: 'never', send: 'x' }], { send: () => {}, decrypt: () => null, done: (e) => { result = e; } }, 1000);
    r.start();
    vi.advanceTimersByTime(1001);
    expect(result).toMatch(/did not appear within 1 seconds/);
  });
  it('stops when a secret cannot be decrypted', () => {
    let result: string | undefined;
    new LogonRunner([{ expect: '', encryptedSend: 'x' }], { send: () => {}, decrypt: () => null, done: (e) => { result = e; } }).start();
    expect(result).toMatch(/could not be decrypted/);
  });
});

describe('command library', () => {
  const cmds: SavedCommand[] = [
    { id: '1', name: 'Show interfaces', folder: 'cisco', text: 'show ip int brief\\r', key: 'Ctrl+Shift+F1' },
    { id: '2', name: 'Disk usage', folder: 'linux', text: 'df -h\\r' },
    { id: '3', name: 'Uptime', folder: '', text: 'uptime\\r' },
  ];
  it('filters by name, folder and text', () => {
    expect(filterCommands(cmds, 'disk').map((c) => c.id)).toEqual(['2']);
    expect(filterCommands(cmds, 'cisco').map((c) => c.id)).toEqual(['1']);
    expect(filterCommands(cmds, 'df').map((c) => c.id)).toEqual(['2']);
    expect(filterCommands(cmds, '').map((c) => c.id)).toEqual(['3', '1', '2']);
  });
  it('turns command keys into key mappings', () => {
    expect(commandKeymaps(cmds)).toEqual([{ id: 'cmd-1', key: 'Ctrl+Shift+F1', kind: 'send', text: 'show ip int brief\\r' }]);
  });
  it('cleans saved data', () => {
    expect(normaliseCommands([{ id: 'x', name: 'n', text: 't', folder: '/a/b/' }, { bad: 1 }, null])).toEqual([{ id: 'x', name: 'n', text: 't', folder: 'a/b' }]);
    expect(normaliseSettings({}).commands).toEqual([]);
  });
});

describe('secrets stay out of exports', () => {
  it('drops secret logon steps and the default session password', () => {
    const s = newSession({ id: 's', host: 'h', logonActions: [{ expect: 'Password:', encryptedSend: 'ENC', send: '\\r' }, { expect: '$', send: 'ls\\r' }] });
    const tree = { version: 1 as const, root: { type: 'folder' as const, id: 'root', name: '', children: [{ type: 'session' as const, id: 's', session: s }] } };
    const out = buildExport(tree as never, { ...DEFAULT_SETTINGS, defaultSession: { ...s, encryptedPassword: 'PW' } });
    const text = JSON.stringify(out);
    expect(text).not.toContain('ENC');
    expect(text).not.toContain('PW');
    expect(text).toContain('ls\\\\r');
  });
});

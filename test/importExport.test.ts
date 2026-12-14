import { describe, expect, it } from 'vitest';
import { buildExport, mergeSettings, parseExport, parseSshConfig, reidentify } from '../src/shared/importExport';
import { DEFAULT_SETTINGS } from '../src/shared/productivity';
import { schemeById, toXtermTheme, SCHEMES } from '../src/shared/themes';
import { addFolder, emptyTree, listSessions, upsertSession } from '../src/shared/tree';
import { newSession } from '../src/shared/types';

let n = 0;
const id = (p: string) => `${p}-${++n}`;

describe('export and import', () => {
  it('strips saved passwords, round-trips, and re-identifies nodes', () => {
    const t = emptyTree();
    addFolder(t, 'root', 'f1', 'Prod');
    upsertSession(t, 'f1', newSession({ id: 's1', name: 'web', host: 'web', encryptedPassword: 'SECRET' }));
    const file = JSON.parse(JSON.stringify(buildExport(t, DEFAULT_SETTINGS, new Date(0))));
    expect(JSON.stringify(file)).not.toContain('SECRET');
    const parsed = parseExport(file);
    expect(listSessions(parsed.sessions.root).map((s) => s.name)).toEqual(['web']);
    const copy = reidentify(parsed.sessions.root, id);
    expect(copy[0].id).not.toBe('f1');
    expect(copy[0].type === 'folder' && copy[0].children[0].id).not.toBe('s1');
    expect(() => parseExport({ format: 'other' })).toThrow(/not a SecureKeyRT export/);
  });

  it('merges buttons and keywords without duplicates', () => {
    const a = { ...DEFAULT_SETTINGS, buttons: [{ id: '1', label: 'Up', text: 'uptime\\r', target: 'current' as const }] };
    const b = { ...DEFAULT_SETTINGS, buttons: [{ id: '2', label: 'Up', text: 'uptime\\r', target: 'current' as const }, { id: '3', label: 'Df', text: 'df\\r', target: 'all' as const }], terminalScheme: 'amber' };
    const m = mergeSettings(a, b);
    expect(m.buttons.map((x) => x.label)).toEqual(['Up', 'Df']);
    expect(m.keywords).toHaveLength(DEFAULT_SETTINGS.keywords.length);
    expect(m.terminalScheme).toBe('slate');
  });
});

describe('OpenSSH config import', () => {
  const config = `
# my servers
Host web prod-web
    HostName 10.0.0.5
    User deploy
    Port 2200
    IdentityFile ~/.ssh/id_ed25519
    LocalForward 8080 localhost:80
    LocalForward 127.0.0.1:5433 db.internal:5432
    DynamicForward 1080

Host bastion
  HostName=bastion.example.com
  ForwardAgent yes
  ForwardX11 yes
  RemoteForward 9000 [::1]:9001

Host *.internal !secret.internal
  User ops

Host db.internal secret.internal

Match host foo
  User nobody

Host *
  User fallback
  Port 22
`;
  it('creates one session per concrete alias with forwards and defaults', () => {
    const sessions = parseSshConfig(config, id);
    expect(sessions.map((s) => s.name)).toEqual(['web', 'prod-web', 'bastion', 'db.internal', 'secret.internal']);
    const web = sessions[0];
    expect(web).toMatchObject({ host: '10.0.0.5', port: 2200, username: 'deploy', privateKeyPath: '~/.ssh/id_ed25519' });
    expect(web.forwards?.map((f) => [f.type, f.bindHost, f.bindPort, f.destHost, f.destPort])).toEqual([
      ['local', '127.0.0.1', 8080, 'localhost', 80],
      ['local', '127.0.0.1', 5433, 'db.internal', 5432],
      ['dynamic', '127.0.0.1', 1080, '', 0],
    ]);
    const bastion = sessions[2];
    expect(bastion).toMatchObject({ host: 'bastion.example.com', username: 'fallback', agentForwarding: true, port: 22, x11: { enabled: true } });
    expect(web.x11).toBeUndefined();
    expect(bastion.forwards?.[0]).toMatchObject({ type: 'remote', bindPort: 9000, destHost: '::1', destPort: 9001 });
    expect(sessions[3].username).toBe('ops');
    expect(sessions[4].username).toBe('fallback'); // negated pattern
  });
});

describe('themes', () => {
  it('maps schemes to xterm themes and falls back to the default', () => {
    expect(schemeById('nope').id).toBe('slate');
    for (const s of SCHEMES) {
      expect(s.ansi).toHaveLength(16);
      const t = toXtermTheme(s);
      expect(t.brightWhite).toBe(s.ansi[15]);
      expect(t.black).toBe(s.ansi[0]);
    }
  });
});

describe('Phase 7 import details', () => {
  it('links ProxyJump to an imported alias and keeps ProxyCommand', () => {
    let n = 0;
    const out = parseSshConfig([
      'Host bastion', '  HostName 10.0.0.1',
      'Host db', '  HostName db.internal', '  ProxyJump admin@bastion',
      'Host legacy', '  ProxyCommand nc -X 5 -x gw:1080 %h %p',
      'Host lost', '  ProxyJump nowhere.example',
    ].join('\n'), (p) => `${p}${++n}`);
    const by = Object.fromEntries(out.map((s) => [s.name, s]));
    expect(by.db.proxy).toEqual({ type: 'jump', jumpSessionId: by.bastion.id });
    expect(by.legacy.proxy).toEqual({ type: 'command', command: 'nc -X 5 -x gw:1080 %h %p' });
    expect(by.lost.proxy).toBeUndefined();
    expect(by.lost.description).toMatch(/ProxyJump nowhere.example was not imported/);
  });

  it('drops proxy passwords from exports and relinks jump hosts on import', () => {
    const tree = emptyTree();
    const a = newSession({ id: 'a', name: 'a', host: 'a', proxy: { type: 'socks5', host: 'p', port: 1080, encryptedPassword: 'xx' } });
    const b = newSession({ id: 'b', name: 'b', host: 'b', proxy: { type: 'jump', jumpSessionId: 'a' } });
    tree.root.children.push({ type: 'session', id: 'a', session: a }, { type: 'session', id: 'b', session: b });
    const exported = buildExport(tree, DEFAULT_SETTINGS);
    const sessions = exported.sessions.root.children.map((c) => (c as { session: typeof a }).session);
    expect(sessions[0].proxy?.encryptedPassword).toBeUndefined();
    let n = 0;
    const fresh = reidentify(exported.sessions.root, (p) => `${p}-new${++n}`) as { session: typeof a }[];
    expect(fresh[1].session.proxy?.jumpSessionId).toBe(fresh[0].session.id);
  });
});

// Phase 21: the headless command line, admin policy, custom menus and kiosk mode.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server } from 'ssh2';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { serveSftp } from '../scripts/lib/fs-sftp.mjs';
import { Cli, type CliDeps, type CliIo } from '../src/main/cli';
import { loadPolicy, policyFiles } from '../src/main/policy';
import { findSession, parseCliArgs, splitRemote, type CliParse } from '../src/shared/cliArgs';
import { isAccelerator, itemAllowed, normaliseCustomization, toolbarVisible } from '../src/shared/customMenu';
import type { KnownHosts } from '../src/shared/knownHosts';
import { applySessionPolicy, mergePolicies, normalisePolicy, policyFromRegistry, sessionBlocked, stripTreePasswords, type Policy } from '../src/shared/policy';
import { newSession, type SessionConfig, type SessionTree } from '../src/shared/types';
import { keyPair } from './helpers/keys';

const ok = (p: CliParse) => { if (!p.ok) throw new Error(p.error); return p; };

describe('command-line arguments', () => {
  it('reads commands and options', () => {
    expect(ok(parseCliArgs([])).command).toEqual({ cmd: 'help' });
    expect(ok(parseCliArgs(['list', '--json'])).command).toEqual({ cmd: 'list', json: true });
    const e = ok(parseCliArgs(['--no-sandbox', '--accept-new', 'exec', 'Lab/Core switch', 'ls', '-la', '/tmp']));
    expect(e.command).toEqual({ cmd: 'exec', target: 'Lab/Core switch', command: 'ls -la /tmp' });
    expect(e.options.acceptNew).toBe(true);
    const r = ok(parseCliArgs(['run', '--quiet', '--timeout', '30', '-l', 'ann', '-p', '2200', 'box', 'backup.js', 'one', '--two']));
    expect(r.command).toEqual({ cmd: 'run', target: 'box', script: 'backup.js', args: ['one', '--two'], quiet: true, timeoutSec: 30 });
    expect(r.options).toEqual({ acceptNew: false, user: 'ann', port: 2200 });
    expect(ok(parseCliArgs(['get', 'box:/etc/hosts'])).command).toEqual({ cmd: 'get', remote: 'box:/etc/hosts', local: '.' });
    expect(ok(parseCliArgs(['put', 'a.txt', 'box:up/'])).command).toEqual({ cmd: 'put', local: 'a.txt', remote: 'box:up/' });
    expect(ok(parseCliArgs(['--data-dir=/x', 'list'])).command.cmd).toBe('list');
  });

  it('reports mistakes', () => {
    expect(parseCliArgs(['exec', 'box'])).toEqual({ ok: false, error: 'Usage: keysgate exec SESSION COMMAND...' });
    expect(parseCliArgs(['get', 'box'])).toMatchObject({ ok: false, error: expect.stringMatching(/SESSION:PATH/) });
    expect(parseCliArgs(['-p', '99999', 'list'])).toMatchObject({ ok: false });
    expect(parseCliArgs(['frob'])).toMatchObject({ ok: false, error: expect.stringMatching(/Unknown command/) });
  });

  it('splits SESSION:PATH where the session part is known', () => {
    const known = new Set(['box', 'my:odd name', 'ann@h:2222']);
    expect(splitRemote('box:/etc/hosts', (s) => known.has(s))).toEqual({ session: 'box', path: '/etc/hosts' });
    expect(splitRemote('my:odd name:file.txt', (s) => known.has(s))).toEqual({ session: 'my:odd name', path: 'file.txt' });
    expect(splitRemote('ann@h:2222:', (s) => known.has(s))).toEqual({ session: 'ann@h:2222', path: '.' });
    expect(splitRemote('nope:x', (s) => known.has(s))).toBeNull();
  });

  it('finds sessions by name or folder path', () => {
    const entries = [
      { path: ['Lab'], session: { name: 'Core switch' } },
      { path: ['Prod'], session: { name: 'Core switch' } },
      { path: ['Prod', 'DB'], session: { name: 'db1' } },
    ];
    expect(findSession(entries, 'db1').session?.name).toBe('db1');
    expect(findSession(entries, 'prod/core SWITCH').session).toBe(entries[1].session);
    expect(findSession(entries, 'DB/db1').session).toBe(entries[2].session);
    expect(findSession(entries, 'Core switch').error).toMatch(/matches 2 sessions/);
    expect(findSession(entries, 'nothing')).toEqual({});
  });
});

describe('admin policy', () => {
  it('reads policy values loosely and merges sources', () => {
    expect(normalisePolicy({ disableScripts: 1, kiosk: 'true', strictHostKeys: false, allowedProtocols: 'ssh, Serial, bogus', junk: true }))
      .toEqual({ disableScripts: true, kiosk: true, allowedProtocols: ['ssh2', 'serial'] });
    expect(normalisePolicy('nonsense')).toEqual({});
    expect(mergePolicies({ disableScripts: true, allowedProtocols: ['ssh2'] }, { kiosk: true, allowedProtocols: ['telnet'] }))
      .toEqual({ disableScripts: true, kiosk: true, allowedProtocols: ['telnet'] });
  });

  it('reads reg query output', () => {
    const out = [
      '',
      'HKEY_LOCAL_MACHINE\\Software\\Policies\\KeysGate',
      '    DisableSavedPasswords    REG_DWORD    0x1',
      '    DisableScripts    REG_DWORD    0x0',
      '    AllowedProtocols    REG_SZ    ssh2,telnet',
      '    Unknown    REG_DWORD    0x1',
      '',
    ].join('\r\n');
    expect(policyFromRegistry(out)).toEqual({ disableSavedPasswords: true, allowedProtocols: ['ssh2', 'telnet'] });
  });

  it('blocks and trims sessions', () => {
    const s = newSession({ id: 's', name: 'x', host: 'h', protocol: 'ssh2', agentForwarding: true, logonScript: '/a.js', forwards: [{ id: 'f', type: 'local', bindHost: '127.0.0.1', bindPort: 1, destHost: 'd', destPort: 2, enabled: true }] as SessionConfig['forwards'] });
    expect(sessionBlocked(s, {})).toBeNull();
    expect(sessionBlocked({ protocol: 'local' }, { disableLocalShell: true })).toMatch(/Local shells/);
    expect(sessionBlocked({ protocol: 'telnet' }, { allowedProtocols: ['ssh2'] })).toMatch(/telnet/);
    const t = applySessionPolicy(s, { disablePortForwarding: true, disableAgentForwarding: true, disableScripts: true });
    expect(t.forwards).toEqual([]);
    expect(t.agentForwarding).toBe(false);
    expect(t.logonScript).toBeUndefined();
    expect(applySessionPolicy(s, {})).toBe(s);
  });

  it('drops saved passwords from a session tree', () => {
    const tree: SessionTree = { version: 1, root: { type: 'folder', id: 'r', name: 'r', children: [
      { type: 'folder', id: 'f', name: 'f', children: [{ type: 'session', id: 'a', session: newSession({ id: 'a', host: 'h', encryptedPassword: 'xx' }) }] },
    ] } } as SessionTree;
    const out = stripTreePasswords(tree);
    const inner = (out.root.children[0] as { children: { session: SessionConfig }[] }).children[0].session;
    expect(inner.encryptedPassword).toBeUndefined();
    expect((tree.root.children[0] as { children: { session: SessionConfig }[] }).children[0].session.encryptedPassword).toBe('xx');
  });

  it('loads a policy file named by KEYSGATE_POLICY_FILE and reports broken ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-policy-'));
    try {
      const file = join(dir, 'policy.json');
      writeFileSync(file, JSON.stringify({ disableUpdateCheck: true, allowedProtocols: ['ssh2'] }));
      expect(policyFiles('linux', { KEYSGATE_POLICY_FILE: file })).toEqual(['/etc/keysgate/policy.json', file]);
      expect(policyFiles('win32', { ProgramData: 'D:\\PD' })[0]).toMatch(/^D:\\PD[\\/]KeysGate[\\/]policy\.json$/);
      const loaded = loadPolicy('linux', { KEYSGATE_POLICY_FILE: file });
      expect(loaded.policy).toEqual({ disableUpdateCheck: true, allowedProtocols: ['ssh2'] });
      expect(loaded.sources).toContain(file);
      writeFileSync(file, '{ broken');
      expect(loadPolicy('linux', { KEYSGATE_POLICY_FILE: file }).problems[0]).toContain(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('custom menus and kiosk mode', () => {
  it('keeps only usable items', () => {
    const c = normaliseCustomization({
      menuTitle: '  Ops  ',
      items: [
        { id: '1', kind: 'send', label: 'Show version', value: 'show version\\r' },
        { id: '2', kind: 'action', label: '', value: 'reconnect' },
        { id: '3', kind: 'separator', label: '', value: '' },
        { id: '4', kind: 'script', label: 'Backup', value: '/s/backup.js', args: 'a b', accelerator: 'Ctrl+Alt+B' },
        { id: '5', kind: 'action', label: 'Bad key', value: 'find', accelerator: 'Hyper+Q' },
        { id: '6', kind: 'weird', label: 'x', value: 'y' },
      ],
      hiddenToolbar: ['sftp', 'not-a-button'],
      kiosk: true,
    });
    expect(c.menuTitle).toBe('Ops');
    expect(c.items.map((i) => i.id)).toEqual(['1', '3', '4', '5']);
    expect(c.items[0].target).toBe('current');
    expect(c.items[2]).toMatchObject({ args: 'a b', accelerator: 'Ctrl+Alt+B' });
    expect(c.items[3].accelerator).toBeUndefined();
    expect(c.hiddenToolbar).toEqual(['sftp']);
    expect(c.kiosk).toBe(true);
    expect(normaliseCustomization(undefined)).toEqual({ menuTitle: 'Custom', items: [], hiddenToolbar: [], kiosk: false });
  });

  it('checks shortcuts, toolbar buttons and what kiosk mode allows', () => {
    expect(isAccelerator('CmdOrCtrl+Shift+F5')).toBe(true);
    expect(isAccelerator('Alt+1')).toBe(true);
    expect(isAccelerator('Ctrl+')).toBe(false);
    const c = normaliseCustomization({ hiddenToolbar: ['copy'] });
    expect(toolbarVisible('sftp', c, false)).toBe(true);
    expect(toolbarVisible('copy', c, false)).toBe(false);
    expect(toolbarVisible('sftp', c, true)).toBe(false);
    expect(toolbarVisible('connect', c, true)).toBe(true);
    expect(itemAllowed({ id: 'a', kind: 'action', label: 'a', value: 'new-local-shell' }, true, false)).toBe(false);
    expect(itemAllowed({ id: 'a', kind: 'action', label: 'a', value: 'reconnect' }, true, false)).toBe(true);
    expect(itemAllowed({ id: 'a', kind: 'script', label: 'a', value: '/x.js' }, true, true)).toBe(false);
    expect(itemAllowed({ id: 'a', kind: 'send', label: 'a', value: 'x' }, true, true)).toBe(true);
  });
});

// ---------- the command line against an in-process server ----------

const hostKey = keyPair('ed25519').private;
let server: Server;
let port = 0;
let root = '';

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'keysgate-cli-root-'));
  writeFileSync(join(root, 'motd.txt'), 'hello from the server\n');
  mkdirSync(join(root, 'up'));
  server = new Server({ hostKeys: [hostKey] }, (client) => {
    client
      .on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'ann' && ctx.password === 'pw' ? ctx.accept() : ctx.reject(['password'])))
      .on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('sftp', (acc) => serveSftp(acc(), root));
          session.on('exec', (acc, _rej, info) => {
            const ch = acc();
            if (info.command === 'fail') { ch.stderr.write('it went wrong\n'); ch.exit(3); return ch.end(); }
            ch.write(`ran: ${info.command}\n`);
            ch.exit(0);
            ch.end();
          });
          session.on('pty', (acc) => acc?.());
          session.on('shell', (acc) => {
            const sh = acc();
            sh.write('router> ');
            sh.on('data', (d: Buffer) => {
              const line = d.toString().trim();
              if (line === 'exit') { sh.exit(0); sh.end(); return; }
              sh.write(`\r\nyou said ${line}\r\nrouter> `);
            });
          });
        });
      })
      .on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

let work = '';
afterEach(() => { if (work) rmSync(work, { recursive: true, force: true }); work = ''; });

function setup(opts: { policy?: Policy; known?: KnownHosts; answers?: (string | null)[]; password?: boolean } = {}) {
  work = mkdtempSync(join(tmpdir(), 'keysgate-cli-'));
  const known: KnownHosts = opts.known ?? {};
  const session = newSession({ id: 's1', name: 'Router', host: '127.0.0.1', port, username: 'ann', authMethods: ['password'], ...(opts.password === false ? {} : { encryptedPassword: 'enc:pw' }) });
  const tree = { version: 1, root: { type: 'folder', id: 'root', name: 'Sessions', children: [{ type: 'folder', id: 'f', name: 'Lab', children: [{ type: 'session', id: 's1', session }] }] } } as SessionTree;
  const out: string[] = [];
  const err: string[] = [];
  const answers = [...(opts.answers ?? [])];
  const asked: string[] = [];
  const io: CliIo = {
    out: (d) => { out.push(Buffer.from(d).toString()); },
    err: (t) => { err.push(t); },
    prompt: async (q) => { asked.push(q); return answers.length ? answers.shift()! : null; },
  };
  const deps: CliDeps = {
    sessions: () => tree,
    logins: () => [],
    decrypt: (enc) => (enc.startsWith('enc:') ? enc.slice(4) : null),
    knownHosts: () => known,
    trustHostKey: (h, p, keyType, fingerprint) => { known[p === 22 ? h : `[${h}]:${p}`] = { keyType, fingerprint, addedAt: '' }; },
    policy: opts.policy ?? {},
    cwd: work,
  };
  const cli = new Cli(deps, io);
  const go = async (...argv: string[]) => { const p = ok(parseCliArgs(argv)); return cli.run(p.command, p.options); };
  return { go, out: () => out.join(''), err: () => err.join(''), known, asked };
}

describe('keysgate command line', () => {
  it('lists sessions as text and JSON', async () => {
    const t = setup();
    expect(await t.go('list')).toBe(0);
    expect(t.out()).toMatch(new RegExp(`^Lab/Router\\s+ssh2\\s+ann@127\\.0\\.0\\.1:${port}\\n$`));
    const j = setup();
    await j.go('list', '--json');
    expect(JSON.parse(j.out())).toEqual([{ name: 'Lab/Router', protocol: 'ssh2', host: '127.0.0.1', port, username: 'ann' }]);
  });

  it('refuses an unknown host key without a terminal, and trusts it with --accept-new', async () => {
    const t = setup();
    expect(await t.go('exec', 'Router', 'uptime')).toBe(1);
    expect(t.err()).toMatch(/not known yet .*--accept-new/s);
    expect(Object.keys(t.known)).toHaveLength(0);

    const a = setup();
    expect(await a.go('--accept-new', 'exec', 'Lab/Router', 'uptime')).toBe(0);
    expect(a.out()).toBe('ran: uptime\n');
    expect(Object.keys(a.known)).toEqual([`[127.0.0.1]:${port}`]);
  });

  it('asks on the terminal for a new host key and a password', async () => {
    const t = setup({ answers: ['yes', 'pw'], password: false });
    expect(await t.go('exec', `ann@127.0.0.1:${port}`, 'whoami')).toBe(0);
    expect(t.out()).toBe('ran: whoami\n');
    expect(t.asked[0]).toMatch(/Trust it\?/);
    expect(t.asked[1]).toMatch(/Password/);
  });

  it('passes on the remote exit status and stderr', async () => {
    const t = setup();
    expect(await t.go('--accept-new', 'exec', 'Router', 'fail')).toBe(3);
    expect(t.err()).toContain('it went wrong');
  });

  it('refuses a changed host key, and follows the strict host key policy', async () => {
    const t = setup({ known: { [`[127.0.0.1]:${port}`]: { keyType: 'ssh-ed25519', fingerprint: 'SHA256:somethingelse', addedAt: '' } } });
    expect(await t.go('--accept-new', 'exec', 'Router', 'x')).toBe(1);
    expect(t.err()).toMatch(/has changed/);

    const s = setup({ policy: { strictHostKeys: true } });
    expect(await s.go('--accept-new', 'exec', 'Router', 'x')).toBe(1);
    expect(s.err()).toMatch(/only allows trusted keys/);
  });

  it('follows the protocol and script policies', async () => {
    const t = setup({ policy: { allowedProtocols: ['telnet'] } });
    expect(await t.go('exec', 'Router', 'x')).toBe(1);
    expect(t.err()).toMatch(/does not allow SSH2/);
    const s = setup({ policy: { disableScripts: true } });
    expect(await s.go('run', 'Router', 'x.js')).toBe(1);
    expect(s.err()).toMatch(/Scripts are turned off/);
  });

  it('downloads and uploads files over SFTP', async () => {
    const t = setup();
    expect(await t.go('--accept-new', 'get', 'Router:/motd.txt')).toBe(0);
    expect(readFileSync(join(work, 'motd.txt'), 'utf8')).toBe('hello from the server\n');
    writeFileSync(join(work, 'report.txt'), 'uploaded');
    expect(await t.go('put', 'report.txt', 'Lab/Router:/up')).toBe(0);
    expect(readFileSync(join(root, 'up', 'report.txt'), 'utf8')).toBe('uploaded');
    expect(await t.go('put', 'report.txt', 'Router:/up/renamed.txt')).toBe(0);
    expect(existsSync(join(root, 'up', 'renamed.txt'))).toBe(true);
    expect(await t.go('get', 'Router:/missing.txt', 'x')).toBe(1);
    expect(await t.go('get', 'no such/session:/x')).toBe(1);
    expect(t.err()).toMatch(/No saved session or host/);
  });

  it('runs a script against a session and prints its output', async () => {
    const t = setup();
    writeFileSync(join(work, 'show.js'), [
      "await kg.waitFor('router>', 5000);",
      "await kg.sendLine('show ' + kg.args.join(' '));",
      "await kg.waitFor('you said show clock now', 5000);",
      "kg.log('done with ' + kg.session.name);",
      "await kg.sendLine('exit');",
    ].join('\n'));
    expect(await t.go('--accept-new', 'run', 'Router', 'show.js', 'clock', 'now')).toBe(0);
    expect(t.out()).toContain('you said show clock now');
    expect(t.err()).toContain('done with Router');

    const q = setup({ known: t.known });
    writeFileSync(join(work, 'boom.js'), "await kg.waitFor('never', 300);");
    expect(await q.go('run', '--quiet', 'Router', 'boom.js')).toBe(1);
    expect(q.out()).toBe('');
    expect(q.err()).toMatch(/boom\.js/);
  });
});

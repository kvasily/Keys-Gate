// Phase 14: settings folder choice (portable mode), the tab lock password, and SFTP from scripts.
import { keyPair } from './helpers/keys';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Server } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { serveSftp } from '../scripts/lib/fs-sftp.mjs';
import { LockPassword } from '../src/main/lockPassword';
import { AUTO_LOCK_CHOICES, checkAppLockForm } from '../src/shared/productivity';
import { hasTranslation } from '../src/shared/i18n';
import { ScriptRun } from '../src/main/scriptRunner';
import { runSftpOp, type ScriptSftpOp } from '../src/main/scriptSftp';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { SecretVault } from '../src/main/vault';
import { chooseDataDir } from '../src/shared/portable';
import { newSession, type ConnectionStatus } from '../src/shared/types';

describe('settings folder', () => {
  const base = { env: {}, exeDir: '/apps/kg', exists: () => false, join, resolve };
  it('prefers --data-dir, then KEYSGATE_DATA_DIR, then a portable marker', () => {
    expect(chooseDataDir({ ...base, argv: ['kg', '--data-dir=/srv/share/kg'] })).toEqual({ dir: resolve('/srv/share/kg'), reason: 'command-line' });
    expect(chooseDataDir({ ...base, argv: [], env: { KEYSGATE_DATA_DIR: '/x' } })).toEqual({ dir: resolve('/x'), reason: 'environment' });
    expect(chooseDataDir({ ...base, argv: [], exists: (p) => p === join('/apps/kg', 'portable.txt') })).toEqual({ dir: join('/apps/kg', 'data'), reason: 'portable' });
    expect(chooseDataDir({ ...base, argv: ['kg', '--data-dir'] })).toBeNull();
  });
});

describe('tab lock password', () => {
  it('stores only a hash, checks it and slows down guessing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-lock-'));
    const file = join(dir, 'lock.json');
    let now = 1000;
    const lp = new LockPassword(file, 1 << 10, () => now);
    expect(lp.isSet).toBe(false);
    expect(() => lp.set('abc')).toThrow(/4 characters/);
    lp.set('open sesame');
    expect(readFileSync(file, 'utf8')).not.toContain('sesame');
    const again = new LockPassword(file, 1 << 10, () => now);
    expect(again.verify('open sesame').ok).toBe(true);
    for (let i = 0; i < 5; i++) expect(again.verify('wrong').ok).toBe(false);
    const blocked = again.verify('open sesame');
    expect(blocked.ok).toBe(false);
    expect(blocked.waitMs).toBeGreaterThan(0);
    now += 60000;
    expect(again.verify('open sesame').ok).toBe(true);
    // With a master password, that is what unlocks.
    expect(again.verify('anything', (p) => p === 'master pw').ok).toBe(false);
    expect(again.verify('master pw', (p) => p === 'master pw').ok).toBe(true);
  });

  it('checks the master password without unlocking the vault', () => {
    const keychain = { available: () => true, encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() };
    const v = new SecretVault(keychain, null, 1 << 10);
    const { file } = v.setMaster('long enough pw', () => {});
    const fresh = new SecretVault(keychain, file, 1 << 10);
    expect(fresh.verify('long enough pw')).toBe(true);
    expect(fresh.verify('nope')).toBe(false);
    expect(fresh.locked).toBe(true);
  });
});

// ---------- SFTP from scripts ----------

let server: Server | null = null;
const conns: SshConnection[] = [];
afterEach(() => { conns.splice(0).forEach((c) => c.close()); server?.close(); server = null; });

async function shellWithSftp(root: string): Promise<SshConnection> {
  const hostKey = keyPair('ed25519').private;
  const port = await new Promise<number>((res) => {
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => ctx.accept()).on('ready', () => {
        client.on('session', (accept) => {
          const s = accept();
          s.on('pty', (ok) => ok?.());
          s.on('shell', (ok) => { ok().write('$ '); });
          s.on('sftp', (ok) => serveSftp(ok(), root));
        });
      }).on('error', () => {});
    }).listen(0, '127.0.0.1', () => res((server!.address() as AddressInfo).port));
  });
  const statuses: ConnectionStatus[] = [];
  const host: ConnectionHost = {
    knownHosts: () => ({}), trustHostKey: () => {}, askHostKey: async () => 'accept-once',
    askCredentials: async () => ['x'], decryptPassword: () => null, onData: () => {},
    onStatus: (_id, s) => statuses.push(s),
  };
  const conn = new SshConnection('c1', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['password'] }), host, { cols: 80, rows: 24 });
  conns.push(conn);
  conn.connect();
  const start = Date.now();
  while (!statuses.includes('connected')) {
    if (Date.now() - start > 4000) throw new Error(`not connected: ${statuses}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  return conn;
}

describe('kg.sftp', () => {
  it('lists, uploads, downloads, renames and removes over the shell connection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kg-remote-'));
    const local = mkdtempSync(join(tmpdir(), 'kg-local-'));
    mkdirSync(join(root, 'etc'));
    writeFileSync(join(root, 'etc', 'app.conf'), 'port=22\n');
    writeFileSync(join(local, 'up.txt'), 'hello server');
    const conn = await shellWithSftp(root);
    const logs: string[] = [];
    const finished = new Promise<string | undefined>((done) => {
      new ScriptRun('sftp.js', `
        const l = await kg.sftp.list('/etc');
        kg.log(l.map((e) => e.name + ':' + e.type + ':' + e.size).join(','));
        await kg.sftp.download('/etc/app.conf', ${JSON.stringify(join(local, 'app.conf'))});
        await kg.sftp.mkdir('/backup');
        await kg.sftp.upload(${JSON.stringify(join(local, 'up.txt'))}, '/backup/up.txt');
        await kg.sftp.rename('/backup/up.txt', '/backup/renamed.txt');
        kg.log(await kg.sftp.exists('/backup/renamed.txt'), (await kg.sftp.stat('/backup/renamed.txt')).size);
        await kg.sftp.remove('/etc');
        kg.log(await kg.sftp.exists('/etc'));
        try { await kg.sftp.download('/nope', 'x'); } catch (e) { kg.log('error ok'); }
      `, { name: 's', host: 'h', protocol: 'ssh2', username: 'u' }, {
        send: () => true, prompt: async () => null, log: (l) => logs.push(l), done,
        sftp: async (op, args) => runSftpOp(await conn.sftpChannel(), op as ScriptSftpOp, args),
      }, 'c1');
    });
    expect(await finished).toBeUndefined();
    expect(logs).toEqual(['app.conf:file:8', 'true 12', 'false', 'error ok']);
    expect(readFileSync(join(local, 'app.conf'), 'utf8')).toBe('port=22\n');
    expect(readFileSync(join(root, 'backup', 'renamed.txt'), 'utf8')).toBe('hello server');
    expect(existsSync(join(root, 'etc'))).toBe(false);
  });
});

describe('app lock', () => {
  it('changes and removes the lock password only with the current one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-applock-'));
    const file = join(dir, 'lock.json');
    const lp = new LockPassword(file, 1 << 10);
    lp.change(null, 'first pw'); // nothing set yet: no current password needed
    expect(() => lp.change('wrong', 'second pw')).toThrow(/not right/);
    lp.change('first pw', 'second pw');
    expect(new LockPassword(file, 1 << 10).verify('second pw').ok).toBe(true);
    expect(() => lp.change('first pw', null)).toThrow(/not right/);
    lp.change('second pw', null);
    expect(lp.isSet).toBe(false);
    expect(existsSync(file)).toBe(false);
    expect(new LockPassword(file, 1 << 10).isSet).toBe(false);
  });

  it('checks the App Lock form', () => {
    const options = { onStart: false, onSleep: false, autoLockMinutes: 0 };
    expect(checkAppLockForm({ hasPassword: false, next: '', again: '', options })).toBeNull();
    expect(checkAppLockForm({ hasPassword: false, next: '', again: '', options: { ...options, onStart: true } })).toMatch(/password first/);
    expect(checkAppLockForm({ hasPassword: false, next: '', again: '', options: { ...options, autoLockMinutes: 5 } })).toMatch(/password first/);
    expect(checkAppLockForm({ hasPassword: true, next: '', again: '', options: { ...options, onSleep: true } })).toBeNull();
    expect(checkAppLockForm({ hasPassword: false, next: 'abc', again: 'abc', options })).toMatch(/4 characters/);
    expect(checkAppLockForm({ hasPassword: false, next: 'abcd', again: 'abce', options })).toMatch(/different/);
    expect(checkAppLockForm({ hasPassword: false, next: 'abcd', again: 'abcd', options: { ...options, onStart: true } })).toBeNull();
  });

  it('holds everything back until unlocked and is offered on first run', () => {
    const renderer = readFileSync(join(__dirname, '../src/renderer/renderer.ts'), 'utf8');
    const appLock = readFileSync(join(__dirname, '../src/renderer/appLock.ts'), 'utf8');
    // Menu commands, launches and other dialogs wait for the unlock.
    expect(renderer).toMatch(/async function run\(action: MenuAction\): Promise<void> \{\r?\n  if \(isAppLocked\(\)\) return;/);
    expect(renderer).toContain('await whenUnlocked();');
    expect(appLock).toContain('setDialogGate(whenUnlocked);');
    // The start-up lock comes before the master password prompt, restored tabs and the first-run offers.
    const start = renderer.indexOf('await lockAtStart(productivity);');
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(renderer.indexOf('if (!(await unlockPrompt()))'));
    expect(renderer.indexOf('firstRunAppLockDialog(productivity)')).toBeLessThan(renderer.indexOf('firstRunExtensionsDialog(onExtensionInstalled)'));
    // Escape does not close the lock screen.
    expect(appLock).toContain('d.oncancel = (e) => e.preventDefault();');
  });

  it('has its text in Japanese', () => {
    const appLock = readFileSync(join(__dirname, '../src/renderer/appLock.ts'), 'utf8');
    const texts = [...appLock.matchAll(/(?:h\('[a-z]+', \{[^}]*\}, |tr\(|reason: )'([A-Z][^'\n]*)'/g)].map((m) => m[1]);
    expect(texts.length).toBeGreaterThan(15);
    for (const t of [...texts, ...AUTO_LOCK_CHOICES.map(([, l]) => l), 'Lock Key’s Gate', 'App Lock', 'The current password is not right.', 'Key’s Gate unlocks with your master password.', 'Choose a password first. Without one there is nothing to unlock with.']) {
      expect(hasTranslation('ja', t), t).toBe(true);
    }
  });
});

// Saved logins, passphrase cache, and installing a public key over SFTP.
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Server, utils } from 'ssh2';
import { serveSftp } from '../scripts/lib/fs-sftp.mjs';
import { applyLogin, loginUsage, parseLogins } from '../src/shared/logins';
import { mergeLogins } from '../src/shared/importExport';
import { PassphraseCache } from '../src/main/keyAgent';
import { installPublicKey, keyBlob } from '../src/main/keyInstall';
import { SshConnection } from '../src/main/sshConnection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus } from '../src/shared/types';

const hostKey = utils.generateKeyPairSync('ed25519').private;
const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

describe('saved logins', () => {
  const login = { id: 'L1', name: 'Lab', username: 'admin', encryptedPassword: 'ENC', privateKeyPath: '/k' };
  it('fills a session from its login and leaves others alone', () => {
    const s = newSession({ id: 's', host: 'h', username: 'old', loginId: 'L1' });
    expect(applyLogin(s, [login])).toMatchObject({ username: 'admin', encryptedPassword: 'ENC', privateKeyPath: '/k' });
    expect(applyLogin({ ...s, loginId: 'gone' }, [login]).username).toBe('old');
    expect(applyLogin({ ...s, loginId: undefined }, [login])).toEqual({ ...s, loginId: undefined });
  });
  it('drops malformed entries and counts usage', () => {
    expect(parseLogins([login, null, { id: 3 }, 'x'])).toHaveLength(1);
    const usage = loginUsage([newSession({ id: 'a', loginId: 'L1' }), newSession({ id: 'b', loginId: 'L1' }), newSession({ id: 'c' })]);
    expect(usage.get('L1')).toBe(2);
  });
  it('merges imported logins and relinks sessions', () => {
    let n = 0;
    const nodes = [{ type: 'session' as const, id: 's1', session: newSession({ id: 's1', loginId: 'old1' }) }, { type: 'session' as const, id: 's2', session: newSession({ id: 's2', loginId: 'old2' }) }];
    const merged = mergeLogins([{ id: 'mine', name: 'Lab', username: 'admin' }],
      [{ id: 'old1', name: 'Lab', username: 'admin' }, { id: 'old2', name: 'Prod', username: 'root', encryptedPassword: 'x' }], nodes, (p) => `${p}-${++n}`);
    expect(merged.map((l) => l.id)).toEqual(['mine', 'login-1']);
    expect(merged[1].encryptedPassword).toBeUndefined();
    expect(nodes.map((x) => x.session.loginId)).toEqual(['mine', 'login-1']);
  });
});

describe('passphrase cache', () => {
  it('keeps, expires and clears passphrases', () => {
    let now = 0;
    const c = new PassphraseCache(10, () => now);
    c.set('/k', 'pw');
    expect(c.get('/k')).toBe('pw');
    now = 11 * 60_000;
    expect(c.get('/k')).toBeUndefined();
    c.setLifetime(0);
    c.set('/k', 'pw');
    now = 1e12;
    expect(c.get('/k')).toBe('pw');
    c.setLifetime(-1);
    expect(c.size).toBe(0);
    c.set('/k', 'pw');
    expect(c.get('/k')).toBeUndefined();
  });
});

/** SSH server with password (alice/s3cret) and publickey auth, a shell, and SFTP rooted at `root`. */
async function server(root: string, allowedKey?: Buffer): Promise<number> {
  const srv = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 's3cret') return ctx.accept();
      if (ctx.method === 'publickey' && allowedKey && ctx.key.data.equals(allowedKey)) {
        if (!ctx.signature) return ctx.accept();
        const pub = utils.parseKey(allowedKey);
        if (!(pub instanceof Error) && !Array.isArray(pub) && pub.verify(ctx.blob!, ctx.signature, ctx.hashAlgo)) return ctx.accept();
      }
      ctx.reject(['password', 'publickey']);
    }).on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (a) => a?.());
        session.on('shell', (a) => { const st = a(); st.write('hello\r\n'); });
        session.on('sftp', (a) => serveSftp(a(), root));
      });
    }).on('error', () => {});
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  closers.push(() => srv.close());
  return (srv.address() as AddressInfo).port;
}

function host(answers: string[], cache?: PassphraseCache) {
  const statuses: ConnectionStatus[] = [];
  const asked: string[] = [];
  const h: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async (p) => { asked.push(`${p.title}|${p.instructions}`); const a = answers.shift(); return a === undefined ? null : [a]; },
    decryptPassword: () => null,
    cachedPassphrase: cache && ((p) => cache.get(p)),
    rememberPassphrase: cache && ((p, v) => cache.set(p, v)),
    onData: () => {},
    onStatus: (_id, s, m) => { statuses.push(s); if (s === "error") statuses.push(m as ConnectionStatus); },
  };
  const until = async (pred: () => boolean) => { const t = Date.now(); while (!pred()) { if (Date.now() - t > 15000) throw new Error(`timeout ${statuses}`); await new Promise((r) => setTimeout(r, 20)); } };
  return { h, statuses, asked, until };
}

describe('install public key', () => {
  it('adds the key once, creating .ssh, and keeps existing lines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'skrt-home-'));
    const port = await server(root);
    const t = host(['s3cret']);
    const conn = new SshConnection('c', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), t.h, undefined, 'sftp');
    conn.connect();
    await t.until(() => !!conn.sftp);
    const pub = utils.generateKeyPairSync('ed25519', { comment: 'me@laptop' }).public;
    const first = await installPublicKey(conn.sftp!, pub);
    expect(first).toMatchObject({ added: true, path: '/.ssh/authorized_keys' });
    expect(readFileSync(join(root, '.ssh/authorized_keys'), 'utf8')).toBe(pub.trim() + '\n');
    if (process.platform !== 'win32') expect(statSync(join(root, '.ssh')).mode & 0o777).toBe(0o700);
    expect((await installPublicKey(conn.sftp!, pub)).added).toBe(false);
    // A file without a final newline gets one before the new key.
    writeFileSync(join(root, '.ssh/authorized_keys'), 'ssh-rsa AAAAother old');
    await installPublicKey(conn.sftp!, pub);
    expect(readFileSync(join(root, '.ssh/authorized_keys'), 'utf8')).toBe(`ssh-rsa AAAAother old\n${pub.trim()}\n`);
    conn.close();
  });

  it('finds the key blob even with options in front', () => {
    expect(keyBlob('from="10.0.0.0/8",no-pty ssh-ed25519 AAAAC3x me')).toBe('AAAAC3x');
    expect(keyBlob('garbage')).toBe('');
  });
});

describe('encrypted keys', () => {
  it('asks for a passphrase once, retries a wrong one, then uses the cache', { timeout: 30000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-keys-'));
    mkdirSync(dir, { recursive: true });
    const pair = utils.generateKeyPairSync('ed25519', { passphrase: 'open sesame', cipher: 'aes256-ctr', rounds: 4 });
    const keyPath = join(dir, 'id_ed25519');
    writeFileSync(keyPath, pair.private);
    const pubBlob = Buffer.from(pair.public.split(' ')[1], 'base64');
    const port = await server(mkdtempSync(join(tmpdir(), 'skrt-root-')), pubBlob);
    const cache = new PassphraseCache(0);
    const session = newSession({ id: 's', host: '127.0.0.1', port, username: 'bob', authMethods: ['publickey'], privateKeyPath: keyPath });

    const a = host(['wrong', 'open sesame'], cache);
    const c1 = new SshConnection('c1', session, a.h);
    c1.connect();
    await a.until(() => a.statuses.includes('connected'));
    expect(a.asked).toHaveLength(2);
    expect(a.asked[1]).toMatch(/Wrong passphrase/);
    c1.close();

    const b = host([], cache);
    const c2 = new SshConnection('c2', session, b.h);
    c2.connect();
    await b.until(() => b.statuses.includes('connected'));
    expect(b.asked).toHaveLength(0);
    c2.close();
  });
});

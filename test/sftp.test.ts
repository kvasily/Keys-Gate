// SFTP: SshConnection in sftp mode, RemoteFs, local ops and TransferQueue against an
// in-process ssh2 server that serves a temp folder.
import { keyPair } from './helpers/keys';
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server, utils } from 'ssh2';
import { serveSftp } from '../scripts/lib/fs-sftp.mjs';
import { RemoteFs, TransferQueue, listLocal, localMkdir, localRemove, localRename } from '../src/main/fileOps';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { formatMode, formatSize, isSafeName, joinRemote, parentRemote, type TransferProgress } from '../src/shared/sftp';
import { newSession, type ConnectionStatus } from '../src/shared/types';

describe('sftp helpers', () => {
  it('joins and splits remote paths', () => {
    expect(joinRemote('/', 'a')).toBe('/a');
    expect(joinRemote('/home/u/', 'a')).toBe('/home/u/a');
    expect(parentRemote('/home/u')).toBe('/home');
    expect(parentRemote('/home')).toBe('/');
    expect(parentRemote('/')).toBe('/');
  });
  it('formats sizes and modes and rejects unsafe names', () => {
    expect(formatSize(512)).toBe('512 B');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(50 * 1024 * 1024)).toBe('50 MB');
    expect(formatMode(0o755, 'dir')).toBe('drwxr-xr-x');
    expect(formatMode(0o640, 'file')).toBe('-rw-r-----');
    expect(isSafeName('ok.txt')).toBe(true);
    for (const bad of ['', '.', '..', 'a/b', 'a\\b']) expect(isSafeName(bad)).toBe(false);
  });
});

let server: Server | null = null;
const conns: SshConnection[] = [];
afterEach(() => { conns.splice(0).forEach((c) => c.close()); server?.close(); server = null; });

async function connectSftp(root: string) {
  const hostKey = keyPair('ed25519').private;
  const port = await new Promise<number>((resolve) => {
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on('authentication', (ctx) => ctx.accept()).on('ready', () => {
        client.on('session', (accept) => accept().on('sftp', (ok) => serveSftp(ok(), root)));
      }).on('error', () => {});
    }).listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port));
  });
  const statuses: ConnectionStatus[] = [];
  const host: ConnectionHost = {
    knownHosts: () => ({}), trustHostKey: () => {}, askHostKey: async () => 'accept-once',
    askCredentials: async () => ['x'], decryptPassword: () => null, onData: () => {},
    onStatus: (_id, s) => statuses.push(s),
  };
  const conn = new SshConnection('f1', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['password'] }), host, undefined, 'sftp');
  conns.push(conn);
  conn.connect();
  const start = Date.now();
  while (!conn.sftp) {
    if (Date.now() - start > 4000) throw new Error(`no sftp; statuses=${statuses}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  expect(statuses).toContain('connected');
  return conn.sftp;
}

function waitFor(progress: TransferProgress[], id: string): Promise<TransferProgress> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('transfer timeout ' + JSON.stringify(progress.at(-1)))), 4000);
    const i = setInterval(() => {
      const last = [...progress].reverse().find((p) => p.id === id);
      if (last && ['done', 'error', 'cancelled'].includes(last.state)) { clearTimeout(t); clearInterval(i); resolve(last); }
    }, 10);
  });
}

describe('SFTP over SshConnection', () => {
  it('lists, creates, renames, uploads, downloads and deletes', async () => {
    const remoteRoot = mkdtempSync(join(tmpdir(), 'skrt-remote-'));
    const localRoot = mkdtempSync(join(tmpdir(), 'skrt-local-'));
    mkdirSync(join(remoteRoot, 'zdir'));
    writeFileSync(join(remoteRoot, 'b.txt'), 'remote file');
    writeFileSync(join(remoteRoot, 'A.txt'), 'x');

    const sftp = await connectSftp(remoteRoot);
    const fs = new RemoteFs(sftp);
    const top = await fs.list('.');
    expect(top.path).toBe('/');
    expect(top.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(['dir:zdir', 'file:A.txt', 'file:b.txt']);

    await fs.mkdir('/new');
    await fs.rename('/A.txt', '/new/a.txt');
    expect((await fs.list('/new')).entries.map((e) => e.name)).toEqual(['a.txt']);

    const progress: TransferProgress[] = [];
    const q = new TransferQueue('f1', fs, sftp, (p) => progress.push(p));

    // Upload a folder tree with a file big enough for several chunks.
    const big = Buffer.alloc(300_000, 7);
    mkdirSync(join(localRoot, 'up', 'inner'), { recursive: true });
    writeFileSync(join(localRoot, 'up', 'inner', 'big.bin'), big);
    writeFileSync(join(localRoot, 'up', 'small.txt'), 'hi');
    const up = await waitFor(progress, q.enqueue({ direction: 'upload', source: join(localRoot, 'up'), targetDir: '/new' }));
    expect(up.state).toBe('done');
    expect(up.total).toBe(300_002);
    expect(readFileSync(join(remoteRoot, 'new', 'up', 'inner', 'big.bin')).equals(big)).toBe(true);

    // Download a single file and a folder.
    const dl = mkdtempSync(join(tmpdir(), 'skrt-dl-'));
    expect((await waitFor(progress, q.enqueue({ direction: 'download', source: '/b.txt', targetDir: dl }))).state).toBe('done');
    expect(readFileSync(join(dl, 'b.txt'), 'utf8')).toBe('remote file');
    expect((await waitFor(progress, q.enqueue({ direction: 'download', source: '/new', targetDir: dl }))).state).toBe('done');
    expect(readFileSync(join(dl, 'new', 'up', 'small.txt'), 'utf8')).toBe('hi');

    // Errors are reported, not thrown.
    const bad = await waitFor(progress, q.enqueue({ direction: 'download', source: '/missing.txt', targetDir: dl }));
    expect(bad.state).toBe('error');

    await fs.remove('/new');
    expect(existsSync(join(remoteRoot, 'new'))).toBe(false);
  });

  it('cancels queued transfers', async () => {
    const remoteRoot = mkdtempSync(join(tmpdir(), 'skrt-remote-'));
    writeFileSync(join(remoteRoot, 'f.txt'), 'x');
    const sftp = await connectSftp(remoteRoot);
    const fs = new RemoteFs(sftp);
    const progress: TransferProgress[] = [];
    const q = new TransferQueue('f1', fs, sftp, (p) => progress.push(p));
    const dl = mkdtempSync(join(tmpdir(), 'skrt-dl-'));
    const a = q.enqueue({ direction: 'download', source: '/f.txt', targetDir: dl });
    const b = q.enqueue({ direction: 'download', source: '/f.txt', targetDir: join(dl) });
    q.cancel(b);
    expect((await waitFor(progress, a)).state).toBe('done');
    expect((await waitFor(progress, b)).state).toBe('cancelled');
  });
});

describe('local file ops', () => {
  it('lists, makes, renames and removes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'skrt-lfs-'));
    await localMkdir(join(root, 'd'));
    writeFileSync(join(root, 'd', 'x.txt'), 'x');
    await localRename(join(root, 'd'), join(root, 'e'));
    const l = await listLocal(root);
    expect(l.entries.map((e) => `${e.kind}:${e.name}`)).toEqual(['dir:e']);
    await localRemove(join(root, 'e'));
    expect((await listLocal(root)).entries).toEqual([]);
  });
});

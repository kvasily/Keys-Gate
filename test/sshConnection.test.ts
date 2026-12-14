// Integration test: drives SshConnection against an in-process ssh2 server.
import { keyPair } from './helpers/keys';
import { afterEach, describe, expect, it } from 'vitest';
import { Server, utils } from 'ssh2';
import type { AddressInfo } from 'node:net';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { newSession, type ConnectionStatus } from '../src/shared/types';
import type { KnownHosts } from '../src/shared/knownHosts';

const hostKey = keyPair('ed25519').private;
let server: Server | null = null;

function startServer(): Promise<{ port: number; resizes: number[][] }> {
  const resizes: number[][] = [];
  return new Promise((resolve) => {
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client
        .on('authentication', (ctx) => {
          if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 's3cret') ctx.accept();
          else ctx.reject(['password']);
        })
        .on('ready', () => {
          client.on('session', (accept) => {
            const session = accept();
            session.on('pty', (acc, _rej, info) => { resizes.push([info.cols, info.rows]); acc?.(); });
            session.on('window-change', (acc, _rej, info) => { resizes.push([info.cols, info.rows]); acc?.(); });
            session.on('shell', (acc) => {
              const stream = acc();
              stream.write('welcome\r\n');
              stream.on('data', (d: Buffer) => {
                if (d.toString() === 'exit\r') return stream.exit(0), stream.end();
                stream.write(`echo:${d.toString()}`);
              });
            });
          });
        })
        .on('error', () => {});
    }).listen(0, '127.0.0.1', () => resolve({ port: (server!.address() as AddressInfo).port, resizes }));
  });
}

afterEach(() => { server?.close(); server = null; });

function makeHost(opts: { password: string | null; decision?: 'accept-save' | 'accept-once' | 'reject' }) {
  const known: KnownHosts = {};
  const statuses: ConnectionStatus[] = [];
  let output = '';
  const waiters: (() => void)[] = [];
  const host: ConnectionHost = {
    knownHosts: () => known,
    trustHostKey: (h, p, keyType, fingerprint) => { known[`${h}:${p}`] = { keyType, fingerprint, addedAt: '' }; },
    askHostKey: async () => opts.decision ?? 'accept-save',
    askCredentials: async (p) => (opts.password === null ? null : p.prompts.map(() => opts.password!)),
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString(); waiters.forEach((w) => w()); },
    onStatus: (_id, s) => { statuses.push(s); waiters.forEach((w) => w()); },
  };
  const until = (pred: () => boolean) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(poll); reject(new Error(`timeout; statuses=${statuses} output=${JSON.stringify(output)}`)); }, 3000);
      const poll = setInterval(() => check(), 20); // some conditions change on the server side
      const check = () => { if (pred()) { clearTimeout(t); clearInterval(poll); resolve(); } };
      waiters.push(check);
      check();
    });
  return { host, known, statuses, out: () => output, until };
}

describe('SshConnection', () => {
  it('connects with a prompted password, runs a shell, resizes and disconnects', async () => {
    const { port, resizes } = await startServer();
    const h = makeHost({ password: 's3cret' });
    const conn = new SshConnection('c1', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), h.host, { cols: 100, rows: 30 });
    conn.connect();
    await h.until(() => h.out().includes('welcome'));
    expect(h.statuses).toContain('connected');
    expect(Object.keys(h.known)).toHaveLength(1);
    conn.write('ls');
    await h.until(() => h.out().includes('echo:ls'));
    conn.resize(120, 40);
    await h.until(() => resizes.length >= 2);
    expect(resizes).toEqual([[100, 30], [120, 40]]);
    conn.write('exit\r');
    await h.until(() => h.statuses.includes('disconnected'));
  });

  it('reports an error on a wrong password', async () => {
    const { port } = await startServer();
    const h = makeHost({ password: 'nope' });
    new SshConnection('c2', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), h.host).connect();
    await h.until(() => h.statuses.includes('error'));
    expect(h.statuses).not.toContain('connected');
  });

  it('asks again after a wrong password', async () => {
    const { port } = await startServer();
    const h = makeHost({ password: null });
    const answers = ['nope', 's3cret'];
    const asked: string[] = [];
    h.host.askCredentials = async (p) => { asked.push(p.instructions); return [answers.shift()!]; };
    const conn = new SshConnection('c4', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), h.host);
    conn.connect();
    await h.until(() => h.out().includes('welcome'));
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatch(/^Wrong password/);
    conn.close();
  });

  it('gives up after three wrong passwords', async () => {
    const { port } = await startServer();
    const h = makeHost({ password: null });
    let asked = 0;
    h.host.askCredentials = async () => { asked++; return ['nope']; };
    new SshConnection('c5', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), h.host).connect();
    await h.until(() => h.statuses.includes('error'));
    expect(asked).toBe(3);
  });

  it('does not connect when the host key is rejected', async () => {
    const { port } = await startServer();
    const h = makeHost({ password: 's3cret', decision: 'reject' });
    new SshConnection('c3', newSession({ id: 's', host: '127.0.0.1', port, username: 'alice', authMethods: ['password'] }), h.host).connect();
    await h.until(() => h.statuses.includes('disconnected') || h.statuses.includes('error'));
    expect(h.statuses).not.toContain('connected');
    expect(Object.keys(h.known)).toHaveLength(0);
  });
});

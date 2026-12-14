// Proxies, jump hosts and dropped connections, against in-process servers.
import { keyPair } from './helpers/keys';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, connect, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { Server, utils, type Connection as ServerConn } from 'ssh2';
import { SshConnection } from '../src/main/sshConnection';
import type { ConnectionHost } from '../src/main/connection';
import { TelnetConnection } from '../src/main/telnetConnection';
import { expandProxyCommand } from '../src/main/proxyClient';
import { newSession, reconnectDelay, type ConnectionStatus, type SessionConfig } from '../src/shared/types';
import type { KnownHosts } from '../src/shared/knownHosts';

const hostKey = keyPair('ed25519').private;
const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function listen(server: NetServer | Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
}

/** SSH server: user alice / s3cret, a shell that echoes, and direct-tcpip forwarding. */
async function sshServer(opts: { onClient?: (c: ServerConn) => void } = {}): Promise<{ port: number; forwards: string[] }> {
  const forwards: string[] = [];
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    opts.onClient?.(client);
    client
      .on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 's3cret' ? ctx.accept() : ctx.reject(['password'])))
      .on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (acc) => acc?.());
          session.on('shell', (acc) => {
            const stream = acc();
            stream.write('welcome\r\n');
            stream.on('data', (d: Buffer) => {
              if (d.toString() === 'exit\r') return stream.exit(0), stream.end();
              if (d.toString() === 'close\r') return stream.end(); // closes the channel without an exit status
              stream.write(`echo:${d.toString()}`);
            });
          });
        });
        client.on('tcpip', (accept, _reject, info) => {
          forwards.push(`${info.destIP}:${info.destPort}`);
          const out = connect(info.destPort, info.destIP);
          const ch = accept();
          out.pipe(ch).pipe(out);
          out.on('error', () => ch.close());
        });
      })
      .on('error', () => {});
  });
  const port = await listen(server);
  closers.push(() => server.close());
  return { port, forwards };
}

/** Minimal SOCKS5 server (no auth or user/pass) that records what it was asked for. */
async function socks5Server(requireAuth: boolean): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((c) => {
    let stage = 0;
    let buf = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 + buf[1]) {
        const methods = [...buf.subarray(2, 2 + buf[1])];
        buf = buf.subarray(2 + methods.length);
        if (requireAuth && !methods.includes(2)) return c.end(Buffer.from([5, 0xff]));
        c.write(Buffer.from([5, requireAuth ? 2 : 0]));
        stage = requireAuth ? 1 : 2;
      }
      if (stage === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
        const u = buf.subarray(2, 2 + buf[1]).toString();
        const p = buf.subarray(3 + buf[1], 3 + buf[1] + buf[2 + buf[1]]).toString();
        buf = buf.subarray(3 + buf[1] + buf[2 + buf[1]]);
        seen.push(`auth ${u}:${p}`);
        c.write(Buffer.from([1, u === 'bob' && p === 'pw' ? 0 : 1]));
        stage = 2;
      }
      if (stage === 2 && buf.length >= 7 && buf[3] === 3 && buf.length >= 7 + buf[4]) {
        const host = buf.subarray(5, 5 + buf[4]).toString();
        const port = buf.readUInt16BE(5 + buf[4]);
        seen.push(`${host}:${port}`);
        c.off('data', onData);
        const out = connect(port, host === 'localhost' ? '127.0.0.1' : host, () => {
          c.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          out.pipe(c).pipe(out);
        });
        out.on('error', () => c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])));
      }
    };
    c.on('data', onData);
    c.on('error', () => {});
  });
  const port = await listen(server);
  closers.push(() => server.close());
  return { port, seen };
}

/** HTTP CONNECT proxy. */
async function httpProxy(): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const server = createServer((c) => {
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      c.off('data', onData);
      const [line] = buf.split('\r\n');
      seen.push(line);
      const m = /^CONNECT ([^:]+):(\d+)/.exec(line)!;
      const out = connect(Number(m[2]), m[1] === 'localhost' ? '127.0.0.1' : m[1], () => {
        c.write('HTTP/1.1 200 Connection established\r\n\r\n');
        const rest = buf.slice(end + 4);
        if (rest) out.write(Buffer.from(rest, 'latin1'));
        out.pipe(c).pipe(out);
      });
      out.on('error', () => c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    };
    c.on('data', onData);
    c.on('error', () => {});
  });
  const port = await listen(server);
  closers.push(() => server.close());
  return { port, seen };
}

function makeHost(sessions: SessionConfig[] = []) {
  const known: KnownHosts = {};
  const statuses: { s: ConnectionStatus; m?: string }[] = [];
  const prompts: string[] = [];
  let output = '';
  const host: ConnectionHost = {
    knownHosts: () => known,
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async (p) => { prompts.push(p.instructions); return p.prompts.map(() => 's3cret'); },
    decryptPassword: (enc) => (enc === 'ENC(pw)' ? 'pw' : null),
    resolveSession: (id) => sessions.find((s) => s.id === id),
    onData: (_id, d) => { output += Buffer.from(d).toString(); },
    onStatus: (_id, s, m) => { statuses.push({ s, m }); },
  };
  const until = async (pred: () => boolean, ms = 4000) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error(`timeout; statuses=${JSON.stringify(statuses)} output=${JSON.stringify(output)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { host, statuses, prompts, until, output: () => output, last: () => statuses.at(-1)?.s };
}

const ssh = (id: string, port: number, extra: Partial<SessionConfig> = {}) =>
  newSession({ id, name: id, host: '127.0.0.1', port, username: 'alice', authMethods: ['password'], keepAliveSeconds: 0, ...extra });

describe('proxies', () => {
  it('connects SSH through a SOCKS5 proxy with a username and password', async () => {
    const target = await sshServer();
    const proxy = await socks5Server(true);
    const h = makeHost();
    const conn = new SshConnection('c1', ssh('t', target.port, {
      host: 'localhost',
      proxy: { type: 'socks5', host: '127.0.0.1', port: proxy.port, username: 'bob', encryptedPassword: 'ENC(pw)' },
    }), h.host);
    conn.connect();
    await h.until(() => h.output().includes('welcome'));
    expect(proxy.seen).toEqual(['auth bob:pw', `localhost:${target.port}`]);
    expect(h.output()).toContain('SOCKS5 proxy');
    conn.close();
  });

  it('reports a SOCKS5 login failure as an error', async () => {
    const target = await sshServer();
    const proxy = await socks5Server(true);
    const h = makeHost();
    const conn = new SshConnection('c1', ssh('t', target.port, { host: 'localhost', proxy: { type: 'socks5', host: '127.0.0.1', port: proxy.port } }), h.host);
    conn.connect();
    await h.until(() => h.last() === 'error');
    expect(h.statuses.at(-1)?.m).toMatch(/requires a username/);
  });

  it('connects Telnet through an HTTP CONNECT proxy', async () => {
    const echo = createServer((c) => { c.write('hello from telnet\r\n'); c.on('error', () => {}); });
    const echoPort = await listen(echo);
    closers.push(() => echo.close());
    const proxy = await httpProxy();
    const h = makeHost();
    const s = newSession({ id: 't', name: 't', protocol: 'telnet', host: 'localhost', port: echoPort, proxy: { type: 'http', host: '127.0.0.1', port: proxy.port } });
    const conn = new TelnetConnection('c1', s, h.host);
    conn.connect();
    await h.until(() => h.output().includes('hello from telnet'));
    expect(h.last()).toBe('connected');
    expect(proxy.seen[0]).toBe(`CONNECT localhost:${echoPort} HTTP/1.1`);
    conn.close();
  });

  it('connects SSH through a proxy command', async () => {
    const target = await sshServer();
    const h = makeHost();
    const relay = `"${process.execPath}" -e "const s=require('net').connect(+process.argv[1],'127.0.0.1');process.stdin.pipe(s).pipe(process.stdout)" %p`;
    const conn = new SshConnection('c1', ssh('t', target.port, { proxy: { type: 'command', command: relay } }), h.host);
    conn.connect();
    await h.until(() => h.output().includes('welcome'));
    conn.close();
  });

  it('expands proxy command placeholders', () => {
    expect(expandProxyCommand('nc %h %p # %r 100%%', 'db', 22, 'al')).toBe('nc db 22 # al 100%');
  });
});

describe('jump hosts', () => {
  it('reaches a target through a chain of two jump hosts', async () => {
    const target = await sshServer();
    const jump2 = await sshServer();
    const jump1 = await sshServer();
    const j1 = ssh('j1', jump1.port);
    const j2 = ssh('j2', jump2.port, { proxy: { type: 'jump', jumpSessionId: 'j1' } });
    const t = ssh('t', target.port, { proxy: { type: 'jump', jumpSessionId: 'j2' } });
    const h = makeHost([j1, j2, t]);
    const conn = new SshConnection('c1', t, h.host);
    conn.connect();
    await h.until(() => h.output().includes('welcome'));
    expect(jump1.forwards).toEqual([`127.0.0.1:${jump2.port}`]);
    expect(jump2.forwards).toEqual([`127.0.0.1:${target.port}`]);
    expect(h.prompts).toHaveLength(3); // one password prompt per hop
    expect(h.statuses.map((x) => x.s)).toEqual(['connecting', 'connected']);
    conn.write('hi');
    await h.until(() => h.output().includes('echo:hi'));
    conn.close();
  });

  it('refuses a loop of jump hosts', async () => {
    const a = ssh('a', 1, { proxy: { type: 'jump', jumpSessionId: 'b' } });
    const b = ssh('b', 1, { proxy: { type: 'jump', jumpSessionId: 'a' } });
    const h = makeHost([a, b]);
    new SshConnection('c1', a, h.host).connect();
    await h.until(() => h.last() === 'error');
    expect(h.statuses.at(-1)?.m).toMatch(/loop/);
  });

  it('explains a missing jump session', async () => {
    const h = makeHost();
    new SshConnection('c1', ssh('t', 1, { proxy: { type: 'jump', jumpSessionId: 'gone' } }), h.host).connect();
    await h.until(() => h.last() === 'error');
    expect(h.statuses.at(-1)?.m).toMatch(/no longer exists/);
  });
});

describe('dropped connections', () => {
  it('reports a dropped link as an error but a closed shell as a normal disconnect', async () => {
    const clients: ServerConn[] = [];
    const srv = await sshServer({ onClient: (c) => clients.push(c) });

    const a = makeHost();
    const c1 = new SshConnection('c1', ssh('t', srv.port), a.host);
    c1.connect();
    await a.until(() => a.output().includes('welcome'));
    ((clients[0] as unknown as { _sock: Socket })._sock).destroy();
    await a.until(() => a.last() === 'error');
    expect(a.statuses.at(-1)?.m).toBe('Connection lost.');

    const b = makeHost();
    const c2 = new SshConnection('c2', ssh('t', srv.port), b.host);
    c2.connect();
    await b.until(() => b.output().includes('welcome'));
    c2.write('close\r');
    await b.until(() => b.last() === 'disconnected');
  });

  it('backs off between reconnect attempts', () => {
    expect([1, 2, 3, 4, 5, 9].map(reconnectDelay)).toEqual([2, 4, 8, 16, 30, 30]);
  });
});

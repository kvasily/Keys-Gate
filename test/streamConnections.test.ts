// Integration tests for Telnet, RLogin and Serial connections against local servers.
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { ConnectionHost } from '../src/main/connection';
import { createConnection } from '../src/main/connectionFactory';
import { DO, IAC, OPT_NAWS, OPT_TTYPE, SB, SE, WILL, OPT_ECHO } from '../src/shared/telnet';
import { newSession, type ConnectionStatus } from '../src/shared/types';

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

function listen(onSocket: (s: Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    server = createServer(onSocket).listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port));
  });
}

function makeHost() {
  const statuses: ConnectionStatus[] = [];
  const messages: string[] = [];
  let output = '';
  const host: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'reject',
    askCredentials: async () => null,
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString('latin1'); },
    onStatus: (_id, s, m) => { statuses.push(s); messages.push(m ?? ''); },
  };
  const until = (pred: () => boolean, what = '') =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(i); reject(new Error(`timeout ${what}; statuses=${statuses} messages=${messages} output=${JSON.stringify(output)}`)); }, 3000);
      const i = setInterval(() => { if (pred()) { clearTimeout(t); clearInterval(i); resolve(); } }, 10);
    });
  return { host, statuses, messages, out: () => output, until };
}

describe('TelnetConnection', () => {
  it('negotiates, exchanges data, reports window size and closes', async () => {
    const received: number[] = [];
    let sock: Socket | null = null;
    const port = await listen((s) => {
      sock = s;
      s.on("data", (d: Buffer) => received.push(...d));
      s.write(Buffer.from([IAC, DO, OPT_NAWS, IAC, DO, OPT_TTYPE, IAC, SB, OPT_TTYPE, 1, IAC, SE, IAC, WILL, OPT_ECHO]));
      s.write('login: ');
    });
    const h = makeHost();
    const conn = createConnection('t1', newSession({ id: 's', protocol: 'telnet', host: '127.0.0.1', port }), h.host, { cols: 100, rows: 30 });
    conn.connect();
    await h.until(() => h.out().includes('login: '), 'login prompt');
    expect(h.out()).toBe('login: ');
    expect(h.statuses).toContain('connected');
    await h.until(() => Buffer.from(received).includes(Buffer.from([IAC, SB, OPT_NAWS, 0, 100, 0, 30, IAC, SE])), 'NAWS');
    await h.until(() => Buffer.from(received).includes(Buffer.from('XTERM-256COLOR')), 'TTYPE');
    conn.write('root\r');
    await h.until(() => Buffer.from(received).includes(Buffer.from([114, 111, 111, 116, 13, 0])), 'input');
    conn.resize(120, 40);
    await h.until(() => Buffer.from(received).includes(Buffer.from([IAC, SB, OPT_NAWS, 0, 120, 0, 40, IAC, SE])), 'resize');
    sock!.end();
    await h.until(() => h.statuses.includes('disconnected'), 'close');
  });

  it('reports a refused connection as an error', async () => {
    const port = await listen(() => {});
    server!.close();
    await new Promise((r) => setTimeout(r, 50));
    const h = makeHost();
    createConnection('t2', newSession({ id: 's', protocol: 'telnet', host: '127.0.0.1', port }), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => h.statuses.includes('error'), 'error');
    expect(h.messages.join(' ')).toMatch(/ECONNREFUSED/);
  });
});

describe('RloginConnection', () => {
  it('sends the handshake, strips the ack and sends the window size', async () => {
    const received: number[] = [];
    const port = await listen((s) => {
      s.on("data", (d: Buffer) => {
        const first = received.length === 0;
        received.push(...d);
        if (first) s.write(Buffer.concat([Buffer.from([0]), Buffer.from('Password: ')]));
      });
    });
    const h = makeHost();
    const conn = createConnection('r1', newSession({ id: 's', protocol: 'rlogin', host: '127.0.0.1', port, username: 'root' }), h.host, { cols: 90, rows: 33 });
    conn.connect();
    await h.until(() => h.out() === 'Password: ', 'prompt');
    const text = Buffer.from(received).toString('latin1');
    expect(text).toMatch(/^\0[^\0]+\0root\0xterm-256color\/38400\0/);
    await h.until(() => Buffer.from(received).includes(Buffer.from([0xff, 0xff, 0x73, 0x73, 0, 33, 0, 90])), 'winsize');
    conn.close();
    await h.until(() => h.statuses.includes('disconnected'), 'close');
  });
});

describe('SerialConnection', () => {
  it('reports an error when no port is chosen, and for a missing device', async () => {
    const h = makeHost();
    createConnection('p1', newSession({ id: 's', protocol: 'serial', host: '' }), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => h.statuses.includes('error'), 'no port');
    expect(h.messages.at(-1)).toMatch(/No serial port/);

    const h2 = makeHost();
    createConnection('p2', newSession({ id: 's', protocol: 'serial', host: '', serial: { path: '/dev/does-not-exist', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' } }), h2.host, { cols: 80, rows: 24 }).connect();
    await h2.until(() => h2.statuses.includes('error'), 'missing device');
  });
});

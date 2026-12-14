// Phase 15: Raw TCP, Telnet and Raw over TLS, the connect bar schemes, and printer pass-through.
// (Kermit and the TFTP server have their own test files.)
import { readFileSync } from 'node:fs';
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net';
import { join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import type { ConnectionHost } from '../src/main/connection';
import { createConnection } from '../src/main/connectionFactory';
import { certificateFingerprint, TLS_KEY_TYPE } from '../src/main/tlsWrap';
import type { KnownHosts } from '../src/shared/knownHosts';
import { hostId } from '../src/shared/knownHosts';
import { PrintCapture, printableText } from '../src/shared/printCapture';
import { parseConnectTarget } from '../src/shared/sessionTools';
import { newSession, type ConnectionStatus, type HostKeyDecision, type HostKeyPrompt, type SessionConfig } from '../src/shared/types';

// A self-signed certificate made for these tests only (CN skrt-test.local).
const cert = readFileSync(join(__dirname, 'fixtures', 'tls-test-cert.pem'));
const key = readFileSync(join(__dirname, 'fixtures', 'tls-test-key.pem'));

let servers: Server[] = [];
afterEach(() => { servers.forEach((s) => s.close()); servers = []; });

/** An echo server, plain or TLS, that greets each client first. */
function echo(tls: boolean): Promise<number> {
  return new Promise((resolve) => {
    const onSocket = (s: import('node:net').Socket) => { s.write('hello\xff\r\n', 'latin1'); s.on('data', (d) => s.write(d)); s.on('error', () => {}); };
    const server = tls ? createTlsServer({ cert, key }, onSocket) : createTcpServer(onSocket);
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function makeHost(decision: HostKeyDecision = 'reject', known: KnownHosts = {}) {
  const statuses: ConnectionStatus[] = [];
  const messages: string[] = [];
  const prompts: HostKeyPrompt[] = [];
  const trusted: string[][] = [];
  const infos: unknown[] = [];
  let output = Buffer.alloc(0);
  const host: ConnectionHost = {
    knownHosts: () => known,
    trustHostKey: (h, p, t, f) => { trusted.push([h, String(p), t, f]); known[hostId(h, p)] = { keyType: t, fingerprint: f, addedAt: '' }; },
    askHostKey: async (p) => { prompts.push(p); return decision; },
    askCredentials: async () => null,
    decryptPassword: () => null,
    onData: (_id, d) => { output = Buffer.concat([output, Buffer.from(d)]); },
    onStatus: (_id, s, m) => { statuses.push(s); messages.push(m ?? ''); },
    onInfo: (_id, i) => infos.push(i),
  };
  const until = (pred: () => boolean, what = '') =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(i); reject(new Error(`timeout ${what}; statuses=${statuses} messages=${messages}`)); }, 4000);
      const i = setInterval(() => { if (pred()) { clearTimeout(t); clearInterval(i); resolve(); } }, 10);
    });
  return { host, statuses, messages, prompts, trusted, infos, out: () => output, until };
}

const session = (over: Partial<SessionConfig>) => newSession({ id: 's', host: '127.0.0.1', ...over });

describe('Raw TCP', () => {
  it('passes bytes through unchanged', async () => {
    const port = await echo(false);
    const h = makeHost();
    const c = createConnection('r1', session({ protocol: 'raw', port }), h.host, { cols: 80, rows: 24 });
    c.connect();
    await h.until(() => h.out().includes(Buffer.from('hello\xff\r\n', 'latin1')), 'greeting');
    c.writeBytes(Uint8Array.of(0xff, 0xfd, 0x01, 0x00));
    await h.until(() => h.out().includes(Buffer.from([0xff, 0xfd, 0x01, 0x00])), 'echo');
    expect(h.messages.find((m) => m.startsWith('Connected'))).toMatch(/Raw TCP\)/);
    c.close();
    await h.until(() => h.statuses.includes('disconnected'), 'close');
  });
});

describe('TLS for Raw TCP and Telnet', () => {
  it('refuses an untrusted certificate unless the session allows it', async () => {
    const port = await echo(true);
    const h = makeHost();
    createConnection('t1', session({ protocol: 'raw', port, tls: { enabled: true } }), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => h.statuses.includes('error'), 'error');
    expect(h.messages.at(-1)).toMatch(/not trusted/);
    expect(h.prompts).toHaveLength(0);
  });

  it('asks about an untrusted certificate, remembers it, then trusts it silently', async () => {
    const port = await echo(true);
    const known: KnownHosts = {};
    const h = makeHost('accept-save', known);
    const s = session({ protocol: 'raw', port, tls: { enabled: true, allowUntrusted: true } });
    const c = createConnection('t2', s, h.host, { cols: 80, rows: 24 });
    c.connect();
    await h.until(() => h.out().includes(Buffer.from('hello')), 'greeting');
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]).toMatchObject({ keyType: TLS_KEY_TYPE, certificate: { subject: 'skrt-test.local' } });
    const der = Buffer.from(cert.toString().replace(/-----[^-]+-----|\s/g, ''), 'base64');
    expect(h.prompts[0].fingerprint).toBe(certificateFingerprint(der));
    expect(h.trusted).toHaveLength(1);
    expect(h.infos[0]).toMatchObject({ tls: { protocol: expect.stringMatching(/^TLS/), subject: 'skrt-test.local', trusted: false } });
    c.write('ping');
    await h.until(() => h.out().includes(Buffer.from('ping')), 'echo over TLS');
    c.close();

    const again = makeHost('reject', known);
    createConnection('t3', s, again.host, { cols: 80, rows: 24 }).connect();
    await again.until(() => again.out().includes(Buffer.from('hello')), 'second greeting');
    expect(again.prompts).toHaveLength(0);
  });

  it('disconnects when the user rejects the certificate', async () => {
    const port = await echo(true);
    const h = makeHost('reject');
    createConnection('t4', session({ protocol: 'raw', port, tls: { enabled: true, allowUntrusted: true } }), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => h.statuses.includes('error'), 'error');
    expect(h.messages.at(-1)).toMatch(/rejected/);
  });

  it('runs Telnet over TLS', async () => {
    const port = await echo(true);
    const h = makeHost('accept-once');
    const c = createConnection('t5', session({ protocol: 'telnet', port, tls: { enabled: true, allowUntrusted: true } }), h.host, { cols: 80, rows: 24 });
    c.connect();
    await h.until(() => h.statuses.includes('connected'), 'connected');
    expect(h.messages.find((m) => m.startsWith('Connected'))).toMatch(/Telnet over TLS/);
    expect(h.trusted).toHaveLength(0);
    c.close();
  });
});

describe('connect bar schemes', () => {
  it('reads raw:// and telnets://', () => {
    expect(parseConnectTarget('raw://10.0.0.5:4001')).toEqual({ protocol: 'raw', host: '10.0.0.5', port: 4001, username: '' });
    expect(parseConnectTarget('telnets://router')).toEqual({ protocol: 'telnet', host: 'router', port: 992, username: '', tls: { enabled: true } });
    expect(parseConnectTarget('telnets router 2992')).toMatchObject({ port: 2992, tls: { enabled: true } });
  });
});

describe('printer pass-through', () => {
  const ESC = '\x1b';
  const run = (chunks: string[], enabled = true) => {
    const jobs: [string, string][] = [];
    const pc = new PrintCapture((b, kind) => jobs.push([Buffer.from(b).toString('latin1'), kind]), enabled);
    const screen = chunks.map((c) => Buffer.from(pc.filter(Buffer.from(c, 'latin1'))).toString('latin1')).join('');
    return { jobs, screen, pc };
  };
  it('sends controller-mode data to the printer, not the screen, even when split', () => {
    const r = run([`before ${ESC}[`, `5iline 1\r\n${ESC}[31mred${ESC}[0m\fpage 2${ESC}`, `[4i after`]);
    expect(r.screen).toBe('before  after');
    expect(r.jobs).toEqual([[`line 1\r\n${ESC}[31mred${ESC}[0m\fpage 2`, 'controller']]);
    expect(printableText(Buffer.from(r.jobs[0][0], 'latin1')).pages).toEqual(['line 1\nred', 'page 2']);
  });
  it('auto print copies lines shown on screen', () => {
    const r = run([`${ESC}[?5ia\r\nb\r\n${ESC}[?4ic`]);
    expect(r.screen).toBe('a\r\nb\r\nc');
    expect(r.jobs).toEqual([['a\r\nb\r\n', 'auto']]);
  });
  it('leaves other escape sequences alone, and does nothing when turned off', () => {
    const r = run([`${ESC}[5;1H${ESC}[4h${ESC}[?25l`]);
    expect(r.screen).toBe(`${ESC}[5;1H${ESC}[4h${ESC}[?25l`);
    const off = run([`${ESC}[5ix${ESC}[4i`], false);
    expect(off.screen).toBe(`${ESC}[5ix${ESC}[4i`);
    expect(off.jobs).toEqual([]);
  });
  it('prints what was captured when the connection drops mid-job', () => {
    const r = run([`${ESC}[5ipartial`]);
    r.pc.flush();
    expect(r.jobs).toEqual([['partial', 'controller']]);
  });
});

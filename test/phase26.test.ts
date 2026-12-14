// Phase 26: FTP and FTPS in the file browser (against a small FTP server written for the
// test, plain and with explicit and implicit TLS), and TN3270 printer sessions.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket, createSecureContext } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { parseFtpList, parseMlsd } from '../src/shared/ftpList';
import { FtpConnection, resolveFtpPath } from '../src/main/ftpConnection';
import { TransferQueue } from '../src/main/fileOps';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus, type SessionConfig } from '../src/shared/types';
import type { TransferProgress } from '../src/shared/sftp';
import { parseConnectTarget } from '../src/shared/sessionTools';

const cert = readFileSync(join(__dirname, 'fixtures', 'tls-test-cert.pem'));
const key = readFileSync(join(__dirname, 'fixtures', 'tls-test-key.pem'));
const ctx = createSecureContext({ cert, key });

describe('FTP listings', () => {
  it('parses MLSD facts', () => {
    const e = parseMlsd('type=cdir;modify=20240101000000; .\r\ntype=dir;modify=20240102030405;UNIX.mode=0o755; docs\r\ntype=file;size=1234;modify=20231231235959.123; read me.txt\r\n');
    expect(e).toEqual([
      { name: 'docs', kind: 'dir', size: 0, mtime: Date.UTC(2024, 0, 2, 3, 4, 5), mode: 0o755 },
      { name: 'read me.txt', kind: 'file', size: 1234, mtime: Date.UTC(2023, 11, 31, 23, 59, 59), mode: undefined },
    ]);
  });

  it('parses Unix and DOS style LIST output', () => {
    const now = new Date(Date.UTC(2024, 5, 15));
    const e = parseFtpList([
      'total 12',
      'drwxr-xr-x    2 ftp      ftp          4096 Mar  1 10:20 pub',
      '-rw-r--r--    1 ftp      ftp      10485760 Dec 31  2023 big file.iso',
      'lrwxrwxrwx    1 ftp      ftp             3 Jun 10 08:00 latest -> pub',
      '-rw-r--r--    1 0        0              12 Dec 25 09:00 future.txt',
      '01-05-24  01:34PM       <DIR>          Reports',
      '12-31-23  09:05AM                 2048 notes.txt',
    ].join('\r\n'), now);
    expect(e.map((x) => [x.name, x.kind, x.size])).toEqual([
      ['pub', 'dir', 4096], ['big file.iso', 'file', 10485760], ['latest', 'link', 3], ['future.txt', 'file', 12], ['Reports', 'dir', 0], ['notes.txt', 'file', 2048],
    ]);
    expect(e[0].mtime).toBe(Date.UTC(2024, 2, 1, 10, 20));
    expect(e[0].mode).toBe(0o755);
    expect(e[3].mtime).toBe(Date.UTC(2023, 11, 25, 9, 0)); // no year and in the future: last year
    expect(e[4].mtime).toBe(Date.UTC(2024, 0, 5, 13, 34));
    expect(e[5].mtime).toBe(Date.UTC(2023, 11, 31, 9, 5));
  });

  it('resolves paths and reads ftp:// links', () => {
    expect(resolveFtpPath('/home/u', 'docs/../x/./y')).toBe('/home/u/x/y');
    expect(resolveFtpPath('/home/u', '/etc')).toBe('/etc');
    expect(resolveFtpPath('/', '..')).toBe('/');
    expect(parseConnectTarget('ftp://anonymous@mirror.example')).toMatchObject({ protocol: 'ftp', port: 21, username: 'anonymous' });
    expect(parseConnectTarget('ftps://files.example')).toMatchObject({ protocol: 'ftp', port: 990, tls: { enabled: true }, ftp: { implicit: true } });
    expect(parseConnectTarget('ftpes://files.example')).toMatchObject({ protocol: 'ftp', port: 21, tls: { enabled: true } });
    expect(parseConnectTarget('ftpes://files.example')?.ftp).toBeUndefined();
  });
});

// ---------- a test FTP server ----------

type Node = { dir: true } | { dir: false; data: Buffer };

interface FakeOptions { tls?: 'explicit' | 'implicit'; mlsd?: boolean }

let servers: Server[] = [];
afterEach(() => { for (const s of servers) s.close(); servers = []; });

function startFtp(opts: FakeOptions = {}): Promise<{ port: number; files: Map<string, Node>; log: string[] }> {
  const files = new Map<string, Node>([['/', { dir: true }], ['/pub', { dir: true }], ['/pub/hello.txt', { dir: false, data: Buffer.from('hello over ftp\n') }]]);
  const log: string[] = [];
  return new Promise((resolve) => {
    const server = createServer((raw: Socket) => {
      let sock: Socket | TLSSocket = raw;
      let protect = false;
      let user = '';
      let cwd = '/';
      let renameFrom = '';
      let pasv: Server | null = null;
      let pending: Promise<Socket> | null = null;
      const say = (line: string) => sock.write(`${line}\r\n`);
      const abs = (p: string) => resolveFtpPath(cwd, p || '.');
      const children = (dir: string) => [...files.keys()].filter((k) => k !== dir && k.startsWith(dir === '/' ? '/' : `${dir}/`) && !k.slice(dir === '/' ? 1 : dir.length + 1).includes('/'));
      const fact = (path: string) => {
        const n = files.get(path)!;
        return `type=${n.dir ? 'dir' : 'file'};size=${n.dir ? 0 : n.data.length};modify=20240102030405; ${path.split('/').pop()}`;
      };
      const openPasv = (): Promise<number> => new Promise((r) => {
        pasv?.close();
        const ps = createServer();
        pasv = ps;
        servers.push(ps);
        pending = new Promise<Socket>((got) => ps.once('connection', (d: Socket) => {
          if (!protect) return got(d);
          const t = new TLSSocket(d, { isServer: true, secureContext: ctx });
          t.once('secure', () => got(t as unknown as Socket));
        }));
        ps.listen(0, '127.0.0.1', () => r((ps.address() as AddressInfo).port));
      });
      const withData = async (fn: (d: Socket) => Promise<void> | void) => {
        if (!pending) return say('425 Use EPSV first');
        const p = pending;
        pending = null;
        say('150 Opening data connection');
        const d = await p;
        await fn(d);
        say('226 Transfer complete');
      };
      const lineHandler = (buf: { s: string }) => (chunk: Buffer) => {
        buf.s += chunk.toString('utf8');
        let i: number;
        while ((i = buf.s.indexOf('\r\n')) >= 0) {
          const line = buf.s.slice(0, i);
          buf.s = buf.s.slice(i + 2);
          void handle(line);
        }
      };
      const handle = async (line: string) => {
        const sp = line.indexOf(' ');
        const cmd = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
        const arg = sp < 0 ? '' : line.slice(sp + 1);
        log.push(cmd === 'PASS' ? 'PASS ****' : line);
        switch (cmd) {
          case 'AUTH': {
            if (opts.tls !== 'explicit') return say('502 No TLS here');
            say('234 Proceed with negotiation');
            sock.removeAllListeners('data');
            const t = new TLSSocket(sock as Socket, { isServer: true, secureContext: ctx });
            sock = t;
            t.on('data', lineHandler({ s: '' }));
            return;
          }
          case 'PBSZ': return say('200 PBSZ=0');
          case 'PROT': protect = arg.toUpperCase() === 'P'; return say('200 Protection set');
          case 'USER': user = arg; return say('331 Password required');
          case 'PASS': return user === 'demo' && arg === 'secret' ? say('230 Logged in') : say('530 Login incorrect');
          case 'FEAT': return opts.mlsd ? sock.write('211-Features:\r\n MLST type*;size*;modify*;\r\n UTF8\r\n EPSV\r\n211 End\r\n') : sock.write('211-Features:\r\n EPSV\r\n211 End\r\n');
          case 'OPTS': return say('200 OK');
          case 'TYPE': return say('200 Type set to I');
          case 'PWD': return say(`257 "${cwd}" is the current directory`);
          case 'CWD': { const p = abs(arg); const n = files.get(p); if (n?.dir) { cwd = p; return say('250 OK'); } return say('550 No such folder'); }
          case 'EPSV': return say(`229 Entering Extended Passive Mode (|||${await openPasv()}|)`);
          case 'SIZE': { const n = files.get(abs(arg)); return n && !n.dir ? say(`213 ${n.data.length}`) : say('550 Not a file'); }
          case 'MLST': { const p = abs(arg); return files.has(p) ? sock.write(`250-Listing ${p}\r\n ${fact(p)}\r\n250 End\r\n`) : say('550 Not found'); }
          case 'MLSD': return withData((d) => { d.end(children(abs(arg)).map((c) => `${fact(c)}\r\n`).join('')); });
          case 'LIST': return withData((d) => {
            const dir = abs(arg.replace(/^-a\s*/, ''));
            d.end(children(dir).map((c) => {
              const n = files.get(c)!;
              return `${n.dir ? 'drwxr-xr-x' : '-rw-r--r--'}    1 ftp ftp ${String(n.dir ? 4096 : n.data.length).padStart(8)} Jan  2  2024 ${c.split('/').pop()}\r\n`;
            }).join(''));
          });
          case 'RETR': { const n = files.get(abs(arg)); if (!n || n.dir) return say('550 No such file'); return withData((d) => { d.end(n.data); }); }
          case 'STOR': return withData(async (d) => {
            const chunks: Buffer[] = [];
            for await (const c of d) chunks.push(c as Buffer);
            files.set(abs(arg), { dir: false, data: Buffer.concat(chunks) });
          });
          case 'MKD': files.set(abs(arg), { dir: true }); return say(`257 "${abs(arg)}" created`);
          case 'RNFR': renameFrom = abs(arg); return files.has(renameFrom) ? say('350 Ready') : say('550 Not found');
          case 'RNTO': { const n = files.get(renameFrom)!; files.delete(renameFrom); files.set(abs(arg), n); return say('250 Renamed'); }
          case 'DELE': return files.delete(abs(arg)) ? say('250 Deleted') : say('550 Not found');
          case 'RMD': return children(abs(arg)).length ? say('550 Not empty') : (files.delete(abs(arg)), say('250 Removed'));
          case 'QUIT': say('221 Bye'); return sock.end();
          default: return say('502 Not implemented');
        }
      };
      const start = () => { sock.on('data', lineHandler({ s: '' })); say('220 Test FTP server ready'); };
      if (opts.tls === 'implicit') {
        const t = new TLSSocket(raw, { isServer: true, secureContext: ctx });
        sock = t;
        protect = true;
        t.once('secure', start);
      } else start();
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, files, log }));
  });
}

function makeHost() {
  const statuses: ConnectionStatus[] = [];
  const messages: string[] = [];
  let asked = 0;
  const host = {
    knownHosts: () => ({}),
    trustHostKey: () => undefined,
    askHostKey: async () => 'accept-once' as const,
    askCredentials: async () => { asked++; return ['secret']; },
    decryptPassword: () => null,
    onData: () => undefined,
    onStatus: (_id: string, s: ConnectionStatus, m?: string) => { statuses.push(s); messages.push(m ?? ''); },
  } as unknown as ConnectionHost;
  const until = async (pred: () => boolean) => { for (let i = 0; i < 250 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); expect(pred(), messages.join(' | ')).toBe(true); };
  return { host, statuses, messages, until, asked: () => asked };
}

async function exercise(over: Partial<SessionConfig>, opts: FakeOptions) {
  const { port, files, log } = await startFtp(opts);
  const h = makeHost();
  const conn = new FtpConnection('f', newSession({ id: 's', protocol: 'ftp', host: '127.0.0.1', port, username: 'demo', ...over }), h.host);
  conn.connect();
  await h.until(() => h.statuses.includes('connected') || h.statuses.includes('error'));
  expect(h.statuses).toContain('connected');
  const fs = conn.fs!;
  const root = await fs.list('');
  expect(root.path).toBe('/');
  expect(root.entries.map((e) => [e.name, e.kind])).toEqual([['pub', 'dir']]);
  expect((await fs.list('pub')).entries.map((e) => [e.name, e.size])).toEqual([['hello.txt', 15]]);
  expect(await fs.info('/pub')).toEqual({ kind: 'dir', size: 0 });
  expect(await fs.info('/pub/hello.txt')).toEqual({ kind: 'file', size: 15 });
  expect(await fs.exists('/nope')).toBe(false);

  // Transfers through the same queue the SFTP browser uses.
  const dir = mkdtempSync(join(tmpdir(), 'kg-ftp-'));
  const progress: TransferProgress[] = [];
  const q = new TransferQueue('f', fs, (p) => progress.push(p));
  q.enqueue({ direction: 'download', source: '/pub/hello.txt', targetDir: dir });
  writeFileSync(join(dir, 'up.bin'), Buffer.alloc(100_000, 7));
  q.enqueue({ direction: 'upload', source: join(dir, 'up.bin'), targetDir: '/pub' });
  await h.until(() => progress.filter((p) => p.state === 'done').length === 2);
  expect(readFileSync(join(dir, 'hello.txt'), 'utf8')).toBe('hello over ftp\n');
  const up = files.get('/pub/up.bin');
  expect(up && !up.dir && up.data.length).toBe(100_000);

  await fs.mkdir('/pub/new');
  await fs.rename('/pub/up.bin', '/pub/new/moved.bin');
  expect(files.has('/pub/new/moved.bin')).toBe(true);
  await fs.remove('/pub/new');
  expect(files.has('/pub/new')).toBe(false);
  expect(files.has('/pub/new/moved.bin')).toBe(false);

  conn.close();
  await h.until(() => h.statuses.includes('disconnected'));
  return { log, messages: h.messages, asked: h.asked() };
}

describe('FTP sessions', () => {
  it('browses and transfers over plain FTP (LIST)', async () => {
    const r = await exercise({}, {});
    expect(r.log).toContain('LIST -a /');
    expect(r.log).not.toContain('AUTH TLS');
    expect(r.asked).toBe(1); // the password was asked once
    expect(r.messages.join(' ')).toMatch(/FTP, not encrypted/);
  });

  it('uses explicit TLS (AUTH TLS) with protected data connections and MLSD', async () => {
    const r = await exercise({ tls: { enabled: true, allowUntrusted: true } }, { tls: 'explicit', mlsd: true });
    expect(r.log.slice(0, 3)).toEqual(['AUTH TLS', 'PBSZ 0', 'PROT P']);
    expect(r.log).toContain('MLSD /');
    expect(r.messages.join(' ')).toMatch(/FTPS, explicit TLS/);
  });

  it('uses implicit TLS', async () => {
    const r = await exercise({ tls: { enabled: true, allowUntrusted: true }, ftp: { implicit: true } }, { tls: 'implicit' });
    expect(r.log[0]).toBe('PBSZ 0');
    expect(r.messages.join(' ')).toMatch(/FTPS, implicit TLS/);
  });

  it('refuses an untrusted certificate unless the session allows it, and reports a bad password', async () => {
    const { port } = await startFtp({ tls: 'explicit' });
    const a = makeHost();
    new FtpConnection('a', newSession({ id: 's', protocol: 'ftp', host: '127.0.0.1', port, username: 'demo', tls: { enabled: true } }), a.host).connect();
    await a.until(() => a.statuses.includes('error'));
    expect(a.messages.join(' ')).toMatch(/not trusted/);

    const { port: p2 } = await startFtp({});
    const b = makeHost();
    (b.host as { askCredentials: unknown }).askCredentials = async () => ['wrong'];
    new FtpConnection('b', newSession({ id: 's', protocol: 'ftp', host: '127.0.0.1', port: p2, username: 'demo' }), b.host).connect();
    await b.until(() => b.statuses.includes('error'));
    expect(b.messages.join(' ')).toMatch(/Login failed: Login incorrect/);
  });
});

// ---------- TN3270 printer sessions ----------

import { ScsPrinter } from '../src/shared/scs';
import { DT, E, FN, OPT_EOR as T_EOR, OPT_TN3270E, Tn3270Telnet, EOR as T_EORB } from '../src/shared/tn3270Telnet';
import { DO as T_DO, IAC as T_IAC, SB as T_SB, SE as T_SE, WILL as T_WILL } from '../src/shared/telnet';
import { charToEbcdic } from '../src/shared/ebcdic';
import { Tn3270PrinterConnection } from '../src/main/tn3270PrinterConnection';
import type { PrintJob } from '../src/main/connection';
import { encodeAddress } from '../src/shared/tn3270';

const eb = (s: string) => Array.from(s, (c) => charToEbcdic(c) ?? 0x40);

describe('SCS printing', () => {
  it('turns SCS controls into lines and pages', () => {
    const p = new ScsPrinter();
    p.feed(Uint8Array.from([...eb('REPORT'), 0x15, ...eb('A'), 0x05, ...eb('B'), 0x15, 0x34, 0xc0, 5, ...eb('X'), 0x0d, ...eb('Y'), 0x15]));
    p.feed(Uint8Array.from([0x0c, ...eb('PAGE TWO'), 0x25, ...eb('NEXT')]));
    expect(p.take()).toEqual(['REPORT\nA       B\nY   X', 'PAGE TWO\n        NEXT']);
    expect(p.hasContent).toBe(false);
  });

  it('applies the page width and length from SHF and SVF, and handles controls split across records', () => {
    const p = new ScsPrinter();
    p.feed(Uint8Array.from([0x2b, 0xc1, 0x02, 10, 0x2b])); // SHF: 10 columns; SVF starts in this record
    p.feed(Uint8Array.from([0xc2, 0x02, 2, ...eb('ABCDEFGHIJKL'), 0x15, ...eb('THIRD')])); // SVF: 2 lines a page
    expect(p.take()).toEqual(['ABCDEFGHIJ\nKL', 'THIRD']);
  });

  it('passes transparent data through', () => {
    const p = new ScsPrinter();
    p.feed(Uint8Array.from([0x35, 3, 0x41, 0x42, 0x43, 0x15]));
    expect(p.take()).toEqual(['ABC']);
  });
});

describe('TN3270E for printers', () => {
  it('asks for a 3287 on a named LU and agrees functions', () => {
    const t = new Tn3270Telnet('IBM-3287-1', undefined, { lu: 'PRT01' });
    t.receive(Uint8Array.from([T_IAC, T_DO, OPT_TN3270E, T_IAC, T_SB, OPT_TN3270E, E.SEND, E.DEVICE_TYPE, T_IAC, T_SE]));
    const out = Array.from(t.takeOutgoing());
    expect(out.slice(0, 3)).toEqual([T_IAC, T_WILL, OPT_TN3270E]);
    expect(Buffer.from(out).toString('latin1')).toContain('IBM-3287-1\x01PRT01');
    t.receive(Uint8Array.from([T_IAC, T_SB, OPT_TN3270E, E.DEVICE_TYPE, E.IS, ...Buffer.from('IBM-3287-1'), E.CONNECT, ...Buffer.from('PRT01'), T_IAC, T_SE]));
    expect(t.connectedLu).toBe('PRT01');
    expect(Array.from(t.takeOutgoing())).toEqual([T_IAC, T_SB, OPT_TN3270E, E.FUNCTIONS, E.REQUEST, FN.BIND_IMAGE, FN.DATA_STREAM_CTL, FN.RESPONSES, FN.SCS_CTL_CODES, T_IAC, T_SE]);
    t.receive(Uint8Array.from([T_IAC, T_SB, OPT_TN3270E, E.FUNCTIONS, E.REQUEST, FN.RESPONSES, FN.SCS_CTL_CODES, T_IAC, T_SE]));
    expect(Array.from(t.takeOutgoing())).toEqual([T_IAC, T_SB, OPT_TN3270E, E.FUNCTIONS, E.IS, FN.RESPONSES, FN.SCS_CTL_CODES, T_IAC, T_SE]);
    expect(t.in3270).toBe(true);
    expect(t.functions).toEqual([FN.RESPONSES, FN.SCS_CTL_CODES]);
  });

  it('reports a refused device, and display sessions still decline TN3270E', () => {
    const t = new Tn3270Telnet('IBM-3287-1', undefined, { lu: 'NOPE' });
    t.receive(Uint8Array.from([T_IAC, T_DO, OPT_TN3270E, T_IAC, T_SB, OPT_TN3270E, E.DEVICE_TYPE, E.REJECT, E.REASON, 2, T_IAC, T_SE]));
    expect(t.rejected).toBe('the device does not exist');
    const d = new Tn3270Telnet('IBM-3278-2');
    d.receive(Uint8Array.from([T_IAC, T_DO, OPT_TN3270E]));
    expect(Array.from(d.takeOutgoing())).toEqual([T_IAC, 252, OPT_TN3270E]);
  });
});

function startPrinterHost(): Promise<{ port: number; responses: number[][] }> {
  const responses: number[][] = [];
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const send = (rec: number[]) => { const o: number[] = []; for (const b of rec) { o.push(b); if (b === T_IAC) o.push(T_IAC); } sock.write(Uint8Array.from([...o, T_IAC, T_EORB])); };
      sock.write(Uint8Array.from([T_IAC, T_DO, OPT_TN3270E]));
      let buf: number[] = [];
      let stage = 0;
      sock.on('data', (d: Buffer) => {
        buf.push(...d);
        const text = Buffer.from(buf).toString('latin1');
        if (stage === 0 && text.includes(String.fromCharCode(T_IAC, T_WILL, OPT_TN3270E))) {
          stage = 1; buf = [];
          sock.write(Uint8Array.from([T_IAC, T_SB, OPT_TN3270E, E.SEND, E.DEVICE_TYPE, T_IAC, T_SE]));
        } else if (stage === 1 && text.includes('IBM-3287-1')) {
          stage = 2; buf = [];
          sock.write(Uint8Array.from([T_IAC, T_SB, OPT_TN3270E, E.DEVICE_TYPE, E.IS, ...Buffer.from('IBM-3287-1'), E.CONNECT, ...Buffer.from('LU42'), T_IAC, T_SE]));
        } else if (stage === 2 && buf.includes(E.FUNCTIONS)) {
          stage = 3; buf = [];
          sock.write(Uint8Array.from([T_IAC, T_SB, OPT_TN3270E, E.FUNCTIONS, E.IS, FN.DATA_STREAM_CTL, FN.RESPONSES, FN.SCS_CTL_CODES, T_IAC, T_SE]));
          // Job 1: SCS in two records (the first wants a response), then end of job.
          send([DT.SCS, 0, 0x02, 0, 1, ...eb('INVOICE 1001'), 0x15, ...eb('TOTAL 42.00'), 0x15]);
          send([DT.SCS, 0, 0x00, 0, 2, 0x0c, ...eb('PAGE 2'), 0x15]);
          send([DT.PRINT_EOJ, 0, 0, 0, 3]);
          // Job 2: a 3270 data stream write that starts the printer (WCC bit 0x08), ended by the idle timer.
          send([DT.DATA_3270, 0, 0, 0, 4, 0xf5, 0x48, 0x11, ...encodeAddress(0, 1920), ...eb('LU3 LINE ONE'), 0x11, ...encodeAddress(80, 1920), ...eb('LINE TWO')]);
        } else if (stage === 3) {
          // Responses: header type 2.
          let rec: number[] = [];
          for (let i = 0; i < buf.length; i++) {
            if (buf[i] === T_IAC && buf[i + 1] === T_EORB) { responses.push(rec); rec = []; i++; } else rec.push(buf[i]);
          }
          buf = rec;
        }
      });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as AddressInfo).port, responses }));
  });
}

describe('TN3270 printer sessions', () => {
  it('prints SCS and 3270 jobs and answers the host', async () => {
    const { port, responses } = await startPrinterHost();
    const jobs: PrintJob[] = [];
    let out = '';
    const statuses: ConnectionStatus[] = [];
    const host = {
      onData: (_: string, d: Uint8Array) => { out += Buffer.from(d).toString(); },
      onStatus: (_: string, s: ConnectionStatus) => statuses.push(s),
      onPrintJob: async (_: string, j: PrintJob) => { jobs.push(j); return '/tmp/x.txt'; },
    } as unknown as ConnectionHost;
    const conn = new Tn3270PrinterConnection('p', newSession({ id: 's', name: 'Mainframe printer', protocol: 'tn3270', host: '127.0.0.1', port, tn3270: { model: 2, printer: { output: 'file', idleSeconds: 1 } } }), host);
    conn.connect();
    const until = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); expect(pred(), out).toBe(true); };
    await until(() => jobs.length === 2);
    expect(out).toContain('Printer ready as LU42');
    expect(jobs[0]).toEqual({ title: 'Mainframe printer job 1', pages: ['INVOICE 1001\nTOTAL 42.00', 'PAGE 2'] });
    expect(jobs[1].pages).toEqual(['LU3 LINE ONE\nLINE TWO']);
    await until(() => out.includes('Job 2'));
    expect(out).toMatch(/Job 1: 2 pages, 3 lines, saved to \/tmp\/x\.txt/);
    expect(responses).toEqual([[DT.RESPONSE, 0, 0, 0, 1, 0]]); // only the record that asked
    conn.close();
    await until(() => statuses.includes('disconnected'));
    // Two jobs each end after a 1 s idle wait, and Windows timers tick at about 16 ms, so the
    // polling above can take longer than vitest's default 5 s on a slow runner.
  }, 20_000);
});

// A small FTP client (RFC 959, with RFC 2428 EPSV, RFC 3659 MLSD/MLST/SIZE and RFC 4217 FTPS)
// for the file browser. Control and data connections both come from openTransport, so proxies
// and jump hosts work; the data connection goes to the session's host (the address in a PASV
// reply is ignored, which also gets past NAT). With TLS, data connections reuse the control
// connection's TLS session, which most servers require. Electron-free.
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import type { Duplex, Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SessionConfig } from '../shared/types';
import type { ConnectionHost } from './connection';
import { openTransport, type Transport } from './transport';
import { wrapTls } from './tlsWrap';
import { parseFtpList, parseMlsd, type FtpEntry } from '../shared/ftpList';

export interface FtpReply {
  code: number;
  text: string;
}

export class FtpError extends Error {
  constructor(readonly reply: FtpReply, what: string) {
    super(`${what}: ${reply.text.replace(/^\d{3}[ -]/gm, '').trim() || reply.code}`);
  }
}

export type FtpSecurity = 'none' | 'explicit' | 'implicit';

export interface FtpLogin {
  user: string;
  password: string;
}

/** The FTP security mode a session asks for. */
export function ftpSecurity(s: SessionConfig): FtpSecurity {
  if (!s.tls?.enabled) return 'none';
  return s.ftp?.implicit ? 'implicit' : 'explicit';
}

/** Reads FTP replies (single and multi-line) from the control connection. */
class ReplyReader {
  private buf = '';
  private lines: string[] = [];
  private waiting: ((r: FtpReply | Error) => void)[] = [];
  private replies: (FtpReply | Error)[] = [];

  feed(chunk: Buffer): void {
    this.buf += chunk.toString('utf8');
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.line(line);
    }
  }

  private line(line: string): void {
    this.lines.push(line);
    const first = this.lines[0];
    const code = /^(\d{3})([ -])/.exec(first);
    if (!code) { this.lines = []; return; } // stray text outside a reply
    // A multi-line reply ("123-") ends with a line that starts "123 ".
    if (code[2] === '-' && !(this.lines.length > 1 && line.startsWith(`${code[1]} `))) return;
    const reply = { code: Number(code[1]), text: this.lines.join('\n') };
    this.lines = [];
    this.push(reply);
  }

  fail(err: Error): void {
    this.push(err);
  }

  private push(r: FtpReply | Error): void {
    const w = this.waiting.shift();
    if (w) w(r);
    else this.replies.push(r);
  }

  next(): Promise<FtpReply> {
    const r = this.replies.shift();
    if (r) return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    return new Promise((resolve, reject) => this.waiting.push((x) => (x instanceof Error ? reject(x) : resolve(x))));
  }
}

export class FtpClient {
  private reader = new ReplyReader();
  private chain: Promise<unknown> = Promise.resolve();
  private features = new Set<string>();
  private tlsSock: TLSSocket | null = null;
  private closed = false;

  private constructor(
    private t: Transport,
    private readonly session: SessionConfig,
    private readonly host: ConnectionHost,
    private readonly trace?: (line: string) => void,
  ) {
    this.attach();
  }

  get secure(): boolean {
    return this.tlsSock !== null;
  }

  /** Connects, starts TLS if asked, and logs in. */
  static async connect(session: SessionConfig, host: ConnectionHost, login: () => Promise<FtpLogin | null>, progress: (m: string) => void, trace?: (line: string) => void): Promise<FtpClient> {
    const security = ftpSecurity(session);
    let t = await openTransport(session, host, { progress });
    let tlsDetails: string | null = null;
    if (security === 'implicit') {
      const w = await wrapTls(t, session, host, progress);
      t = w.transport;
      tlsDetails = `${w.details.protocol} ${w.details.cipher}`;
    }
    const c = new FtpClient(t, session, host, trace);
    if (t.sock instanceof Object && 'getSession' in t.sock) c.tlsSock = t.sock as TLSSocket;
    try {
      c.expect(await c.reader.next(), [220], 'The server did not greet');
      if (security === 'explicit') {
        c.expect(await c.raw('AUTH TLS'), [234], 'The server refused TLS (AUTH TLS)');
        c.detach();
        const w = await wrapTls(c.t, session, host, progress);
        c.t = w.transport;
        c.tlsSock = w.transport.sock as TLSSocket;
        c.attach();
        tlsDetails = `${w.details.protocol} ${w.details.cipher}`;
      }
      if (c.tlsSock) {
        await c.raw('PBSZ 0');
        c.expect(await c.raw('PROT P'), [200], 'The server refused to protect file transfers (PROT P)');
        progress(`Secured with ${tlsDetails}`);
      }
      const creds = await login();
      if (!creds) throw new Error('Login cancelled.');
      let r = await c.raw(`USER ${creds.user}`, `USER ${creds.user}`);
      if (r.code === 331) r = await c.raw(`PASS ${creds.password}`, 'PASS ********');
      c.expect(r, [230, 202], 'Login failed');
      const feat = await c.raw('FEAT');
      if (feat.code === 211) for (const l of feat.text.split('\n').slice(1, -1)) c.features.add(l.trim().split(/\s/)[0].toUpperCase());
      if (c.features.has('UTF8')) await c.raw('OPTS UTF8 ON');
      if (c.features.has('MLST')) await c.raw('OPTS MLST type;size;modify;unix.mode;'); // ask for permissions too
      c.expect(await c.raw('TYPE I'), [200], 'Binary mode was refused');
      return c;
    } catch (err) {
      c.destroy();
      throw err;
    }
  }

  private onData = (d: Buffer) => this.reader.feed(d);
  private onEnd = () => { if (!this.closed) this.reader.fail(new Error('The server closed the connection.')); };
  private onError = (e: Error) => this.reader.fail(e);

  private attach(): void {
    this.t.sock.on('data', this.onData);
    this.t.sock.on('end', this.onEnd);
    this.t.sock.on('close', this.onEnd);
    this.t.sock.on('error', this.onError);
  }

  private detach(): void {
    this.t.sock.off('data', this.onData);
    this.t.sock.off('end', this.onEnd);
    this.t.sock.off('close', this.onEnd);
    this.t.sock.off('error', this.onError);
  }

  private expect(r: FtpReply, codes: number[], what: string): FtpReply {
    if (!codes.includes(r.code)) throw new FtpError(r, what);
    return r;
  }

  /** Sends a command and reads its reply (no queueing: callers hold the lock). */
  private async raw(cmd: string, shown = cmd): Promise<FtpReply> {
    if (/[\r\n]/.test(cmd)) throw new Error('Names cannot contain line breaks.');
    this.trace?.(`> ${shown}`);
    this.t.sock.write(`${cmd}\r\n`);
    const r = await this.reader.next();
    this.trace?.(`< ${r.text.split('\n')[0]}`);
    return r;
  }

  /** Runs one operation at a time on the control connection. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  command(cmd: string): Promise<FtpReply> {
    return this.lock(() => this.raw(cmd));
  }

  async pwd(): Promise<string> {
    const r = this.expect(await this.command('PWD'), [257], 'Could not read the current folder');
    const m = /"((?:[^"]|"")*)"/.exec(r.text);
    return m ? m[1].replace(/""/g, '"') : '/';
  }

  /** Opens a passive data connection (EPSV, falling back to PASV). */
  private async openData(): Promise<Duplex> {
    let port: number | null = null;
    const e = await this.raw('EPSV');
    if (e.code === 229) port = Number(/\(\|\|\|(\d+)\|\)/.exec(e.text)?.[1]);
    else {
      const p = this.expect(await this.raw('PASV'), [227], 'Passive mode was refused');
      const m = /(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(p.text);
      if (m) port = Number(m[5]) * 256 + Number(m[6]);
    }
    if (!port) throw new Error('The server did not say where to connect for data.');
    const dt = await openTransport(this.session, this.host, { progress: () => undefined, target: { host: this.session.host, port } });
    if (!this.tlsSock) return dt.sock;
    const servername = this.session.tls?.serverName?.trim() || this.session.host;
    const control = this.tlsSock;
    return new Promise<Duplex>((resolve, reject) => {
      const s = tlsConnect({
        socket: dt.sock as import('node:net').Socket,
        servername: /^[\d.]+$|:/.test(servername) ? undefined : servername,
        session: control.getSession(),
        rejectUnauthorized: false,
      });
      s.once('secureConnect', () => {
        // The data connection must be the same server: a resumed TLS session proves that; otherwise
        // it must show the same certificate as the control connection (already checked by the user).
        const a = control.getPeerCertificate()?.fingerprint256, b = s.getPeerCertificate()?.fingerprint256;
        if (!s.isSessionReused() && (!a || a !== b)) { s.destroy(); reject(new Error('The data connection presented a different TLS certificate.')); return; }
        resolve(s);
      });
      s.once('error', (err) => reject(new Error(`TLS on the data connection failed: ${err.message}`)));
    });
  }

  /** Runs a data command: `io` reads or writes the data connection. */
  private transfer(cmd: string, io: (data: Duplex) => Promise<void>, what: string): Promise<void> {
    return this.lock(async () => {
      const data = await this.openData();
      try {
        const start = await this.raw(cmd);
        if (start.code !== 150 && start.code !== 125) throw new FtpError(start, what);
        await io(data);
      } catch (err) {
        data.destroy();
        throw err;
      }
      this.expect(await this.reader.next(), [226, 250], what);
    });
  }

  private async readAll(path: string, cmd: 'MLSD' | 'LIST'): Promise<string> {
    const chunks: Buffer[] = [];
    await this.transfer(cmd === 'MLSD' ? `MLSD ${path}` : `LIST -a ${path}`, async (d) => {
      for await (const c of d as AsyncIterable<Buffer>) chunks.push(c);
    }, 'Could not list the folder');
    return Buffer.concat(chunks).toString('utf8');
  }

  async list(path: string): Promise<FtpEntry[]> {
    if (this.features.has('MLST')) return parseMlsd(await this.readAll(path, 'MLSD'));
    return parseFtpList(await this.readAll(path, 'LIST'));
  }

  /** What a path is: a folder, a file (with its size), or null if it doesn't exist. */
  async info(path: string): Promise<{ kind: 'dir' | 'file'; size: number } | null> {
    return this.lock(async () => {
      if (this.features.has('MLST')) {
        const r = await this.raw(`MLST ${path}`);
        if (r.code !== 250) return null;
        const facts = r.text.split('\n').find((l) => l.startsWith(' '));
        const e = facts ? parseMlsd(facts.trim())[0] : undefined;
        if (e) return { kind: e.kind === 'dir' ? 'dir' : 'file', size: e.size };
      }
      const here = await this.raw('PWD');
      if ((await this.raw(`CWD ${path}`)).code === 250) {
        const m = /"((?:[^"]|"")*)"/.exec(here.text);
        if (m) await this.raw(`CWD ${m[1].replace(/""/g, '"')}`);
        return { kind: 'dir', size: 0 };
      }
      const size = await this.raw(`SIZE ${path}`);
      if (size.code === 213) return { kind: 'file', size: Number(size.text.slice(4)) || 0 };
      return null;
    });
  }

  download(path: string, out: Writable, onBytes: (n: number) => void): Promise<void> {
    return this.transfer(`RETR ${path}`, async (d) => {
      let n = 0;
      d.on('data', (c: Buffer) => { n += c.length; onBytes(n); });
      await pipeline(d, out);
    }, `Could not download ${path}`);
  }

  upload(input: Readable, path: string, onBytes: (n: number) => void): Promise<void> {
    return this.transfer(`STOR ${path}`, async (d) => {
      let n = 0;
      input.on('data', (c: Buffer) => { n += c.length; onBytes(n); });
      await pipeline(input, d);
    }, `Could not upload ${path}`);
  }

  async mkdir(path: string): Promise<void> {
    this.expect(await this.command(`MKD ${path}`), [257, 250], `Could not create ${path}`);
  }

  async rename(from: string, to: string): Promise<void> {
    await this.lock(async () => {
      this.expect(await this.raw(`RNFR ${from}`), [350], `Could not rename ${from}`);
      this.expect(await this.raw(`RNTO ${to}`), [250], `Could not rename ${from}`);
    });
  }

  async deleteFile(path: string): Promise<void> {
    this.expect(await this.command(`DELE ${path}`), [250], `Could not delete ${path}`);
  }

  async rmdir(path: string): Promise<void> {
    this.expect(await this.command(`RMD ${path}`), [250], `Could not delete ${path}`);
  }

  async quit(): Promise<void> {
    if (this.closed) return;
    try { await Promise.race([this.command('QUIT'), new Promise((r) => setTimeout(r, 1000))]); } catch { /* closing anyway */ }
    this.destroy();
  }

  destroy(): void {
    this.closed = true;
    this.t.close();
  }

  onClose(cb: () => void): void {
    this.t.sock.once('close', () => { if (!this.closed) cb(); });
  }
}

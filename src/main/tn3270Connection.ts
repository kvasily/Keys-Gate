// TN3270: a 3270 display session over Telnet (optionally TLS, e.g. port 992). The screen model
// lives here (shared/tn3270.ts) and is drawn into the tab as ANSI text; keys from the tab become
// 3270 keyboard actions and AID replies.
import type { Duplex } from 'node:stream';
import { BaseConnection } from './connection';
import { wrapTls } from './tlsWrap';
import { describeRoute, openTransport, type Transport } from './transport';
import { Screen3270, modelInfo, parseKeys, terminalTypeFor } from '../shared/tn3270';
import { Tn3270Telnet } from '../shared/tn3270Telnet';
import { closeSync, openSync, readSync, writeSync } from 'node:fs';
import { IndFileTransfer, indFileCommand, type IndFileOptions, type IndFileResult } from '../shared/indFile';

export class Tn3270Connection extends BaseConnection {
  private socket: Duplex | null = null;
  private transport: Transport | null = null;
  private telnet = new Tn3270Telnet(terminalTypeFor(this.session.tn3270?.model), this.session.trace ? (l) => this.trace(l) : undefined);
  readonly screen = new Screen3270(modelInfo(this.session.tn3270?.model));
  private drawPending = false;
  private started3270 = false;
  private transfer: { t: IndFileTransfer; fd: number; done: (r: IndFileResult) => void; reported: boolean } | null = null;

  /**
   * Starts an IND$FILE transfer: types the command at the cursor (the host's command line,
   * such as TSO READY or the CMS prompt) and presses Enter. `done` is called once, at the end.
   */
  startIndFile(o: IndFileOptions, localPath: string, done: (r: IndFileResult) => void): void {
    if (!this.started3270 || !this.socket) throw new Error('Wait for the host screen before starting a transfer.');
    if (this.transfer) throw new Error('A transfer is already running in this tab.');
    if (this.screen.locked) throw new Error('The keyboard is locked. Press Esc (Reset) or wait for the host.');
    const fd = openSync(localPath, o.direction === 'get' ? (o.append ? 'a' : 'w') : 'r');
    const io = {
      write: (d: Uint8Array) => { writeSync(fd, d); },
      read: (max: number) => { const b = Buffer.alloc(max); return b.subarray(0, readSync(fd, b, 0, max, null)); },
    };
    const t = new IndFileTransfer(o, io, process.platform === 'win32', (n) => { this.screen.note = `Transfer ${n.toLocaleString('en-US')} bytes`; });
    const entry = { t, fd, done, reported: false };
    this.transfer = entry;
    this.screen.note = 'Transfer starting';
    this.screen.dft = (sf) => {
      let r: Uint8Array | null;
      try { r = t.handle(sf); } catch (err) { t.abort(`Local file error: ${(err as Error).message}`); r = t.handle(sf); }
      if (t.result) this.reportTransfer(entry);
      if (t.finished) this.endTransfer(entry);
      return r;
    };
    this.screen.key('eraseeof');
    for (const ch of indFileCommand(o)) this.screen.type(ch);
    const r = this.screen.key('enter');
    if (r.send) this.telnet.sendRecord(r.send);
    this.flush();
    this.draw();
  }

  /** Stops a running IND$FILE transfer. Returns false if none is running. */
  cancelIndFile(): boolean {
    const e = this.transfer;
    if (!e) return false;
    e.t.abort('Cancelled.');
    this.reportTransfer(e);
    // Keep answering the host (with errors) until it closes the transfer; give up after a while.
    setTimeout(() => { if (this.transfer === e) this.endTransfer(e); }, 10000).unref();
    return true;
  }

  private reportTransfer(e: NonNullable<Tn3270Connection['transfer']>): void {
    if (e.reported || !e.t.result) return;
    e.reported = true;
    try { closeSync(e.fd); } catch { /* already closed */ }
    this.screen.note = e.t.result.ok ? 'Transfer complete' : 'Transfer failed';
    e.done(e.t.result);
  }

  private endTransfer(e: NonNullable<Tn3270Connection['transfer']>): void {
    this.reportTransfer(e);
    if (this.transfer === e) { this.transfer = null; this.screen.dft = null; }
    this.draw();
  }

  connect(): void {
    const { host, port } = this.session;
    this.connecting(`Connecting to ${host}:${port}...`);
    this.open().catch((err: Error) => this.finish(err.message));
  }

  private async open(): Promise<void> {
    const progress = (m: string) => this.progress(m);
    let t = await openTransport(this.session, this.host, { progress });
    if (this.session.tls?.enabled) {
      if (this.closedByUser) { t.close(); return this.finish(); }
      const wrapped = await wrapTls(t, this.session, this.host, progress);
      t = wrapped.transport;
      this.host.onInfo?.(this.id, { cipher: wrapped.details.cipher, tls: wrapped.details });
    }
    if (this.closedByUser) { t.close(); return this.finish(); }
    this.transport = t;
    const socket = t.sock;
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    socket.on('error', (err) => this.finish(err.message));
    socket.on('close', () => { t.close(); this.finish(); });
    const via = describeRoute(this.session.proxy);
    const m = modelInfo(this.session.tn3270?.model);
    this.connected(`Connected to ${this.session.host} (TN3270, model ${m.model}, ${m.cols}x${m.rows}${this.session.tls?.enabled ? ', TLS' : ''})${via ? ' ' + via : ''}`);
  }

  private receive(chunk: Uint8Array): void {
    const { records, nvt } = this.telnet.receive(chunk);
    if (nvt.length) this.data(nvt); // a banner before 3270 mode starts
    for (const rec of records) {
      const r = this.screen.process(rec);
      if (r.reply) this.telnet.sendRecord(r.reply);
      if (r.bell) this.data(Uint8Array.of(7));
      this.started3270 = true;
    }
    this.flush();
    if (records.length) this.draw();
  }

  /** Redraws the whole 3270 screen (batched). */
  private draw(): void {
    if (this.drawPending) return;
    this.drawPending = true;
    setImmediate(() => {
      this.drawPending = false;
      this.data(Buffer.from(this.screen.render(this.cols, this.rows), 'utf8'));
    });
  }

  write(data: string): void {
    if (!this.started3270) { this.telnet.sendText(Buffer.from(data, 'latin1')); this.flush(); return; }
    let bell = false;
    for (const k of parseKeys(data)) {
      const r = k.ch !== undefined ? this.screen.type(k.ch) : this.screen.key(k.key!);
      if (r.send) this.telnet.sendRecord(r.send);
      if (r.bell) bell = true;
    }
    if (bell) this.data(Uint8Array.of(7));
    this.flush();
    this.draw();
  }

  writeBytes(_data: Uint8Array): void {
    // File transfers over 3270 (IND$FILE) are not supported.
  }

  resize(cols: number, rows: number): void {
    super.resize(cols, rows);
    if (this.started3270) this.draw();
  }

  close(): void {
    this.closedByUser = true;
    if (!this.socket) return this.finish();
    this.socket.end();
    setTimeout(() => this.transport?.close(), 2000).unref();
  }

  protected finish(error?: string, closedMessage?: string): void {
    const e = this.transfer;
    if (e) { e.t.abort('The connection closed.'); this.reportTransfer(e); this.transfer = null; this.screen.dft = null; }
    super.finish(error, closedMessage);
  }

  private flush(): void {
    const out = this.telnet.takeOutgoing();
    if (out.length && this.socket && !this.socket.destroyed) this.socket.write(out);
  }
}

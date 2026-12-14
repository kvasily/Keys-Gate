// TN3270: a 3270 display session over Telnet (optionally TLS, e.g. port 992). The screen model
// lives here (shared/tn3270.ts) and is drawn into the tab as ANSI text; keys from the tab become
// 3270 keyboard actions and AID replies.
import type { Duplex } from 'node:stream';
import { BaseConnection } from './connection';
import { wrapTls } from './tlsWrap';
import { describeRoute, openTransport, type Transport } from './transport';
import { Screen3270, modelInfo, parseKeys, terminalTypeFor } from '../shared/tn3270';
import { Tn3270Telnet } from '../shared/tn3270Telnet';

export class Tn3270Connection extends BaseConnection {
  private socket: Duplex | null = null;
  private transport: Transport | null = null;
  private telnet = new Tn3270Telnet(terminalTypeFor(this.session.tn3270?.model), this.session.trace ? (l) => this.trace(l) : undefined);
  readonly screen = new Screen3270(modelInfo(this.session.tn3270?.model));
  private drawPending = false;
  private started3270 = false;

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

  private flush(): void {
    const out = this.telnet.takeOutgoing();
    if (out.length && this.socket && !this.socket.destroyed) this.socket.write(out);
  }
}

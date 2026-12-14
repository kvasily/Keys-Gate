import type { Duplex } from 'node:stream';
import { BRK, IAC, TelnetCodec } from '../shared/telnet';
import { BaseConnection } from './connection';
import { wrapTls } from './tlsWrap';
import { describeRoute, openTransport, type Transport } from './transport';

export class TelnetConnection extends BaseConnection {
  private socket: Duplex | null = null;
  private transport: Transport | null = null;
  private codec = new TelnetCodec({ terminalType: this.session.terminal.terminalType, cols: this.cols, rows: this.rows, trace: this.session.trace ? (l) => this.trace(l) : undefined });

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
    this.attach(t);
  }

  private attach(t: Transport): void {
    if (this.closedByUser) { t.close(); return this.finish(); }
    this.transport = t;
    const socket = t.sock;
    this.socket = socket;
    const { host } = this.session;
    if ('setKeepAlive' in socket && this.session.keepAliveSeconds > 0) {
      (socket as import('node:net').Socket).setKeepAlive(true, this.session.keepAliveSeconds * 1000);
    }
    this.codec = new TelnetCodec({ terminalType: this.session.terminal.terminalType, cols: this.cols, rows: this.rows, trace: this.session.trace ? (l) => this.trace(l) : undefined });
    this.codec.start();
    socket.on('data', (chunk: Buffer) => {
      this.data(this.codec.receive(chunk));
      this.flush();
    });
    socket.on('error', (err) => this.finish(err.message));
    socket.on('close', () => { t.close(); this.finish(); });
    this.flush();
    const via = describeRoute(this.session.proxy);
    this.connected(`Connected to ${host} (Telnet${this.session.tls?.enabled ? ' over TLS' : ''})${via ? ' ' + via : ''}`);
  }

  write(data: string): void {
    this.socket?.write(this.codec.encode(this.encodeText(data)));
  }

  writeBytes(data: Uint8Array): void {
    this.socket?.write(this.codec.encodeBinary(data));
  }

  sendBreak(): string | null {
    if (!this.socket || this.socket.destroyed) return 'Not connected.';
    this.socket.write(Uint8Array.of(IAC, BRK));
    return null;
  }

  resize(cols: number, rows: number): void {
    super.resize(cols, rows);
    this.codec.resize(cols, rows);
    this.flush();
  }

  close(): void {
    this.closedByUser = true;
    if (!this.socket) return;
    this.socket.end();
    setTimeout(() => this.transport?.close(), 2000).unref();
  }

  private flush(): void {
    const out = this.codec.takeOutgoing();
    if (out.length && this.socket && !this.socket.destroyed) this.socket.write(out);
  }
}

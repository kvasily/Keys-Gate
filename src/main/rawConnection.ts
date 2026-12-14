// Raw TCP: bytes go to and from the socket unchanged, with no Telnet negotiation. Useful for
// device consoles behind terminal servers, network test ports and simple line protocols.
// Optionally wrapped in TLS. Electron-free.
import type { Duplex } from 'node:stream';
import { BaseConnection } from './connection';
import { wrapTls } from './tlsWrap';
import { describeRoute, openTransport, type Transport } from './transport';

export class RawConnection extends BaseConnection {
  private socket: Duplex | null = null;
  private transport: Transport | null = null;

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
    if ('setKeepAlive' in socket && this.session.keepAliveSeconds > 0) {
      (socket as import('node:net').Socket).setKeepAlive(true, this.session.keepAliveSeconds * 1000);
    }
    socket.on('data', (chunk: Buffer) => this.data(chunk));
    socket.on('error', (err: Error) => this.finish(err.message));
    socket.on('close', () => { t.close(); this.finish(); });
    const via = describeRoute(this.session.proxy);
    this.connected(`Connected to ${this.session.host}:${this.session.port} (Raw TCP${this.session.tls?.enabled ? ' over TLS' : ''})${via ? ' ' + via : ''}`);
  }

  write(data: string): void {
    this.socket?.write(Buffer.from(data, 'utf8'));
  }

  writeBytes(data: Uint8Array): void {
    this.socket?.write(data);
  }

  close(): void {
    this.closedByUser = true;
    if (!this.socket) return;
    this.socket.end();
    setTimeout(() => this.transport?.close(), 2000).unref();
  }
}

import { Socket, connect } from 'node:net';
import { userInfo } from 'node:os';
import type { Duplex } from 'node:stream';
import { rloginHandshake, rloginWindowSize } from '../shared/telnet';
import { BaseConnection } from './connection';
import { CONNECT_TIMEOUT_MS, describeRoute, openTransport, usesProxy } from './transport';

/**
 * RLogin (RFC 1282). Servers expect a source port below 1024; we try a few reserved ports
 * (allowed on Windows, or when running with privileges) and fall back to any port.
 */
export class RloginConnection extends BaseConnection {
  private socket: Duplex | null = null;
  private gotAck = false;

  connect(): void {
    const { host, port } = this.session;
    this.connecting(`Connecting to ${host}:${port}...`);
    if (!usesProxy(this.session)) return this.open(1023);
    // Through a proxy the source port is the proxy's, so reserved ports do not apply.
    openTransport(this.session, this.host, { progress: (m) => this.progress(m) }).then((t) => {
      if (this.closedByUser) { t.close(); return this.finish(); }
      this.socket = t.sock;
      this.wire(t.sock, ` ${describeRoute(this.session.proxy)}`);
      t.sock.on('error', (err: Error) => this.finish(err.message));
      t.sock.on('close', () => { t.close(); this.finish(); });
    }, (err: Error) => this.finish(err.message));
  }

  /** Sends the handshake and handles incoming data on an open stream. */
  private wire(socket: Duplex, via = ''): void {
    const local = safeLocalUser();
    socket.write(rloginHandshake(local, this.session.username || local, this.session.terminal.terminalType));
    this.connected(`Connected to ${this.session.host} (RLogin)${via.trimEnd()}`);
    socket.on('data', (chunk: Buffer) => {
      let bytes: Uint8Array = chunk;
      if (!this.gotAck) {
        // The server acknowledges the handshake with one zero byte.
        if (bytes[0] === 0) bytes = bytes.subarray(1);
        this.gotAck = true;
        socket.write(rloginWindowSize(this.cols, this.rows));
      }
      this.data(bytes);
    });
  }

  private open(localPort: number | null): void {
    const { host, port } = this.session;
    const socket = connect(localPort ? { host, port, localPort } : { host, port });
    this.socket = socket;
    let established = false;
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!this.opened) socket.destroy(new Error('Connection timed out.'));
    });
    socket.on('connect', () => {
      established = true;
      socket.setTimeout(0);
      this.wire(socket);
    });
    socket.on('error', (err: NodeJS.ErrnoException) => {
      const retryable = err.code === 'EACCES' || err.code === 'EADDRINUSE' || err.code === 'EPERM';
      if (!established && localPort && retryable) {
        socket.removeAllListeners('close');
        // Try the next reserved port a few times, then give up on reserved ports.
        return this.open(localPort > 1015 && err.code === 'EADDRINUSE' ? localPort - 1 : null);
      }
      this.finish(err.message);
    });
    socket.on('close', () => this.finish());
  }

  writeBytes(data: Uint8Array): void {
    this.socket?.write(data);
  }

  write(data: string): void {
    this.socket?.write(Buffer.from(data, 'utf8'));
  }

  resize(cols: number, rows: number): void {
    super.resize(cols, rows);
    if (this.gotAck) this.socket?.write(rloginWindowSize(cols, rows));
  }

  close(): void {
    this.closedByUser = true;
    this.socket?.end();
    setTimeout(() => this.socket?.destroy(), 2000).unref();
    if (!this.socket) this.finish();
  }
}

function safeLocalUser(): string {
  try {
    return userInfo().username;
  } catch {
    return 'user';
  }
}

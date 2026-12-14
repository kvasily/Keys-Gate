import { Socket, connect } from 'node:net';
import { TelnetCodec } from '../shared/telnet';
import { BaseConnection } from './connection';

const CONNECT_TIMEOUT_MS = 30000;

export class TelnetConnection extends BaseConnection {
  private socket: Socket | null = null;
  private codec = new TelnetCodec({ terminalType: this.session.terminal.terminalType, cols: this.cols, rows: this.rows });

  connect(): void {
    const { host, port } = this.session;
    this.connecting(`Connecting to ${host}:${port}...`);
    const socket = connect({ host, port });
    this.socket = socket;
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
      if (!this.opened) socket.destroy(new Error('Connection timed out.'));
    });
    socket.on('connect', () => {
      socket.setTimeout(0);
      socket.setKeepAlive(this.session.keepAliveSeconds > 0, this.session.keepAliveSeconds * 1000);
      this.codec = new TelnetCodec({ terminalType: this.session.terminal.terminalType, cols: this.cols, rows: this.rows });
      this.codec.start();
      this.flush();
      this.connected(`Connected to ${host} (Telnet)`);
    });
    socket.on('data', (chunk: Buffer) => {
      this.data(this.codec.receive(chunk));
      this.flush();
    });
    socket.on('error', (err) => this.finish(err.message));
    socket.on('close', () => this.finish());
  }

  write(data: string): void {
    this.socket?.write(this.codec.encode(Buffer.from(data, 'utf8')));
  }

  resize(cols: number, rows: number): void {
    super.resize(cols, rows);
    this.codec.resize(cols, rows);
    this.flush();
  }

  close(): void {
    this.closedByUser = true;
    this.socket?.end();
    setTimeout(() => this.socket?.destroy(), 2000).unref();
  }

  private flush(): void {
    const out = this.codec.takeOutgoing();
    if (out.length && this.socket && !this.socket.destroyed) this.socket.write(out);
  }
}

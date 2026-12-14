// Local, remote and dynamic (SOCKS5) port forwarding over an established ssh2 Client.
import { connect, createServer, type Server, type Socket } from 'node:net';
import type { Client, ClientChannel } from 'ssh2';
import { describeForward, parseSocksGreeting, parseSocksRequest, socksReply, validateForward } from '../shared/forwarding';
import type { PortForward } from '../shared/types';

export interface ForwardStatus {
  rule: PortForward;
  ok: boolean;
  message: string;
  /** Actual listening port (differs from bindPort when bindPort was 0 for a remote forward). */
  port?: number;
}

export class PortForwarder {
  private servers: Server[] = [];
  private remote: PortForward[] = [];
  private sockets = new Set<Socket>();

  constructor(private readonly client: Client) {
    client.on('tcp connection', (info, accept, reject) => {
      const rule = this.remote.find((r) => r.bindPort === info.destPort);
      if (!rule) return reject();
      const channel = accept();
      const sock = this.track(connect({ host: rule.destHost, port: rule.destPort }));
      sock.on('connect', () => pipe(sock, channel));
      sock.on('error', () => channel.close());
    });
  }

  async start(rules: PortForward[]): Promise<ForwardStatus[]> {
    const results: ForwardStatus[] = [];
    for (const rule of rules.filter((r) => r.enabled)) {
      const invalid = validateForward(rule);
      if (invalid) { results.push({ rule, ok: false, message: `${describeForward(rule)}: ${invalid}` }); continue; }
      try {
        const port = rule.type === 'remote' ? await this.startRemote(rule) : await this.startLocal(rule);
        results.push({ rule, ok: true, port, message: describeForward({ ...rule, bindPort: port }) });
      } catch (err) {
        results.push({ rule, ok: false, message: `${describeForward(rule)}: ${(err as Error).message}` });
      }
    }
    return results;
  }

  stop(): void {
    for (const s of this.servers) s.close();
    for (const s of this.sockets) s.destroy();
    this.servers = [];
    this.sockets.clear();
  }

  private track(sock: Socket): Socket {
    this.sockets.add(sock);
    sock.on('close', () => this.sockets.delete(sock));
    return sock;
  }

  private startLocal(rule: PortForward): Promise<number> {
    const server = createServer((sock) => {
      this.track(sock);
      sock.on('error', () => {});
      if (rule.type === 'dynamic') this.handleSocks(sock);
      else this.forwardOut(sock, rule.destHost, rule.destPort);
    });
    this.servers.push(server);
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(rule.bindPort, rule.bindHost || '127.0.0.1', () => {
        server.off('error', reject);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : rule.bindPort);
      });
    });
  }

  private startRemote(rule: PortForward): Promise<number> {
    return new Promise((resolve, reject) => {
      this.client.forwardIn(rule.bindHost || '127.0.0.1', rule.bindPort, (err, port) => {
        if (err) return reject(err);
        const actual = port || rule.bindPort;
        this.remote.push({ ...rule, bindPort: actual });
        resolve(actual);
      });
    });
  }

  private forwardOut(sock: Socket, host: string, port: number, onReady?: (ok: boolean) => void): void {
    sock.pause();
    this.client.forwardOut(sock.remoteAddress ?? '127.0.0.1', sock.remotePort ?? 0, host, port, (err, channel) => {
      onReady?.(!err);
      if (err) return sock.destroy();
      pipe(sock, channel);
      sock.resume();
    });
  }

  private handleSocks(sock: Socket): void {
    let buf: Uint8Array = new Uint8Array(0);
    let stage: 'greeting' | 'request' = 'greeting';
    const onData = (chunk: Buffer) => {
      buf = concat(buf, chunk);
      const parsed = stage === 'greeting' ? parseSocksGreeting(buf) : parseSocksRequest(buf);
      if (parsed.kind === 'need-more') return;
      if (parsed.kind === 'error') {
        if (parsed.reply) sock.write(parsed.reply);
        sock.end();
        return;
      }
      buf = buf.subarray(parsed.consumed);
      if (parsed.kind === 'greeting') {
        sock.write(parsed.reply);
        stage = 'request';
        if (buf.length) onData(Buffer.alloc(0));
        return;
      }
      if (parsed.kind === 'connect') {
        sock.off('data', onData);
        const rest = buf;
        this.forwardOut(sock, parsed.host, parsed.port, (ok) => {
          sock.write(socksReply(ok ? 0 : 5));
          if (ok && rest.length) sock.unshift(Buffer.from(rest));
        });
      }
    };
    sock.on('data', onData);
  }
}

function pipe(sock: Socket, channel: ClientChannel): void {
  sock.pipe(channel).pipe(sock);
  channel.on('close', () => sock.destroy());
  sock.on('close', () => channel.close());
  channel.on('error', () => sock.destroy());
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

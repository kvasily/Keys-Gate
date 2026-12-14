// Opens the byte stream a network session runs over: a direct TCP connection, a proxy tunnel
// (SOCKS4, SOCKS5, HTTP CONNECT), a local proxy command, or an SSH jump host (which can itself
// go through another jump host). Electron-free.
import { spawn } from 'node:child_process';
import { connect as tcpConnect, type Socket } from 'node:net';
import { Duplex } from 'node:stream';
import type { ProxyConfig, SessionConfig } from '../shared/types';
import { PROXY_DEFAULT_PORTS } from '../shared/types';
import type { ConnectionHost } from './connection';
import { expandProxyCommand, httpConnect, socks4Connect, socks5Connect } from './proxyClient';

export const CONNECT_TIMEOUT_MS = 30000;
const MAX_JUMP_DEPTH = 5;

export interface Transport {
  sock: Duplex;
  /** Closes the stream and anything opened to carry it (jump connections, proxy processes). */
  close(): void;
}

export interface TransportOptions {
  /** Writes a progress line into the terminal of the session being opened. */
  progress(message: string): void;
  /** Jump hosts already in the chain, to catch loops. */
  chain?: string[];
  /** Overrides the target (used for port forwarding through the same route). */
  target?: { host: string; port: number };
}

/** Opens a plain TCP connection and resolves once it is established. */
export function directConnect(host: string, port: number, localPort?: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = tcpConnect(localPort ? { host, port, localPort } : { host, port });
    const fail = (err: Error) => { sock.destroy(); reject(err); };
    sock.setTimeout(CONNECT_TIMEOUT_MS, () => fail(new Error('Connection timed out.')));
    sock.once('error', fail);
    sock.once('connect', () => {
      sock.setTimeout(0);
      sock.off('error', fail);
      resolve(sock);
    });
  });
}

export function usesProxy(session: SessionConfig): boolean {
  return !!session.proxy && session.proxy.type !== 'none';
}

export function describeRoute(p: ProxyConfig | undefined, jumpName?: string): string {
  switch (p?.type) {
    case 'jump': return `through ${jumpName ?? 'a jump host'}`;
    case 'socks4': case 'socks5': case 'http': return `through ${p.type.toUpperCase()} proxy ${p.host}:${p.port ?? PROXY_DEFAULT_PORTS[p.type]}`;
    case 'command': return 'through a proxy command';
    default: return '';
  }
}

export async function openTransport(session: SessionConfig, host: ConnectionHost, opts: TransportOptions): Promise<Transport> {
  const target = opts.target ?? { host: session.host, port: session.port };
  const p = session.proxy;
  if (!p || p.type === 'none') {
    const sock = await directConnect(target.host, target.port);
    return { sock, close: () => sock.destroy() };
  }
  switch (p.type) {
    case 'socks4':
    case 'socks5':
    case 'http': {
      if (!p.host) throw new Error('No proxy server is set for this session.');
      const proxyPort = p.port || PROXY_DEFAULT_PORTS[p.type]!;
      opts.progress(`Connecting to ${p.type.toUpperCase()} proxy ${p.host}:${proxyPort}...`);
      const open = async () => {
        const s = await directConnect(p.host!, proxyPort);
        s.setTimeout(CONNECT_TIMEOUT_MS, () => s.destroy(new Error('The proxy did not answer in time.')));
        return s;
      };
      let sock = await open();
      const password = p.encryptedPassword ? host.decryptPassword(p.encryptedPassword) ?? undefined : undefined;
      const t = { ...target, username: p.username || undefined, password };
      try {
        if (p.type === 'socks5') await socks5Connect(sock, t);
        else if (p.type === 'socks4') await socks4Connect(sock, t);
        else sock = (await httpConnect(sock, t, open)) as typeof sock;
        sock.setTimeout(0);
      } catch (err) {
        sock.destroy();
        throw err;
      }
      const final = sock;
      return { sock: final, close: () => final.destroy() };
    }
    case 'command':
      return commandTransport(expandProxyCommand(p.command ?? '', target.host, target.port, session.username), opts);
    case 'jump':
      return jumpTransport(session, p, target, host, opts);
  }
}

function commandTransport(command: string, opts: TransportOptions): Promise<Transport> {
  if (!command.trim()) return Promise.reject(new Error('No proxy command is set for this session.'));
  opts.progress(`Running proxy command: ${command}`);
  const child = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const sock = Duplex.from({ readable: child.stdout, writable: child.stdin } as unknown as Parameters<typeof Duplex.from>[0]) as Duplex;
  child.stderr.on('data', (d: Buffer) => opts.progress(d.toString('utf8').trimEnd()));
  child.on('exit', () => sock.destroy());
  return new Promise((resolve, reject) => {
    child.once('error', (err) => reject(new Error(`Could not run the proxy command: ${err.message}`)));
    child.once('spawn', () => resolve({ sock, close: () => { sock.destroy(); child.kill(); } }));
  });
}

async function jumpTransport(
  session: SessionConfig,
  p: ProxyConfig,
  target: { host: string; port: number },
  host: ConnectionHost,
  opts: TransportOptions,
): Promise<Transport> {
  const chain = opts.chain ?? [session.id];
  const jump = p.jumpSessionId ? host.resolveSession?.(p.jumpSessionId) : undefined;
  if (!jump) throw new Error('The jump host session no longer exists. Pick another one in the session properties.');
  if (jump.protocol !== 'ssh2') throw new Error(`The jump host "${jump.name}" must be an SSH2 session.`);
  if (chain.includes(jump.id)) throw new Error('The jump host settings form a loop.');
  if (chain.length > MAX_JUMP_DEPTH) throw new Error('Too many jump hosts in a row.');

  // Lazy import: sshConnection imports this module.
  const { SshConnection } = await import('./sshConnection');
  opts.progress(`Connecting to jump host ${jump.name} (${jump.host})...`);
  const hop = new SshConnection(`${chain.join('>')}>${jump.id}`, { ...jump, forwards: undefined, logonScript: undefined }, jumpHost(host, opts), undefined, 'tunnel', [...chain, jump.id]);
  await hop.connectTunnel();
  try {
    const sock = await hop.forwardOut(target.host, target.port);
    opts.progress(`Jump host ${jump.name} connected; opening ${target.host}:${target.port}...`);
    sock.on('close', () => hop.close());
    return { sock, close: () => { sock.destroy(); hop.close(); } };
  } catch (err) {
    hop.close();
    throw new Error(`The jump host could not reach ${target.host}:${target.port}: ${(err as Error).message}`);
  }
}

/** Host callbacks for a jump connection: prompts go to the user as usual, output becomes progress lines. */
function jumpHost(host: ConnectionHost, opts: TransportOptions): ConnectionHost {
  return {
    ...host,
    onData: (_id, data) => opts.progress(Buffer.from(data).toString('utf8').trimEnd()),
    onStatus: () => { /* reported through connectTunnel() */ },
  };
}

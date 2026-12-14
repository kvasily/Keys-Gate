// Types shared between the main process, preload bridge and renderer.

export type Protocol = 'ssh2' | 'telnet' | 'rlogin' | 'serial';

export const PROTOCOL_LABELS: Record<Protocol, string> = {
  ssh2: 'SSH2',
  telnet: 'Telnet',
  rlogin: 'RLogin',
  serial: 'Serial',
};

export const DEFAULT_PORTS: Record<Protocol, number> = { ssh2: 22, telnet: 23, rlogin: 513, serial: 0 };

export interface SerialOptions {
  path: string; // COM3, /dev/ttyUSB0
  baudRate: number;
  dataBits: 5 | 6 | 7 | 8;
  parity: 'none' | 'even' | 'odd' | 'mark' | 'space';
  stopBits: 1 | 1.5 | 2;
  flowControl: 'none' | 'rtscts' | 'xonxoff';
}

export const DEFAULT_SERIAL: SerialOptions = {
  path: '',
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  flowControl: 'none',
};
export type AuthMethod = 'password' | 'publickey' | 'keyboard-interactive' | 'agent';

export interface TerminalOptions {
  terminalType: string; // value sent as TERM, e.g. xterm-256color
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  cols: number;
  rows: number;
  /** Color scheme id; unset means the app default. */
  scheme?: string;
}

export type ForwardType = 'local' | 'remote' | 'dynamic';

/**
 * local:   listen on this computer at bindHost:bindPort, connect to destHost:destPort from the server.
 * remote:  the server listens at bindHost:bindPort, connections come back to destHost:destPort from here.
 * dynamic: SOCKS5 proxy on this computer at bindHost:bindPort; destinations are reached from the server.
 */
export interface PortForward {
  id: string;
  type: ForwardType;
  enabled: boolean;
  bindHost: string;
  bindPort: number;
  destHost: string;
  destPort: number;
  description?: string;
}

export interface SessionConfig {
  id: string;
  name: string;
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  authMethods: AuthMethod[];
  privateKeyPath?: string;
  /** Password encrypted with the OS keychain (Electron safeStorage), base64. Never plain text. */
  encryptedPassword?: string;
  keepAliveSeconds: number;
  terminal: TerminalOptions;
  serial?: SerialOptions;
  agentForwarding?: boolean;
  /** JavaScript file to run after connecting. */
  logonScript?: string;
  logging?: import('./productivity').LogOptions;
  forwards?: PortForward[];
  description?: string;
}

export interface FolderNode {
  type: 'folder';
  id: string;
  name: string;
  children: TreeNode[];
}

export interface SessionNode {
  type: 'session';
  id: string;
  session: SessionConfig;
}

export type TreeNode = FolderNode | SessionNode;

export interface SessionTree {
  version: 1;
  root: FolderNode;
}

export type HostKeyDecision = 'accept-save' | 'accept-once' | 'reject';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface HostKeyPrompt {
  requestId: string;
  host: string;
  port: number;
  keyType: string;
  fingerprint: string; // SHA256:base64
  /** set when a different key was stored before: possible man-in-the-middle */
  previousFingerprint?: string;
}

export interface CredentialPrompt {
  requestId: string;
  connectionId: string;
  title: string;
  instructions: string;
  prompts: { prompt: string; echo: boolean }[];
}

export const DEFAULT_TERMINAL: TerminalOptions = {
  terminalType: 'xterm-256color',
  fontFamily: 'Consolas, "DejaVu Sans Mono", Menlo, monospace',
  fontSize: 14,
  scrollback: 10000,
  cols: 80,
  rows: 24,
};

export function newSession(partial: Partial<SessionConfig> & { id: string }): SessionConfig {
  return {
    name: partial.host ?? 'New session',
    protocol: 'ssh2',
    host: '',
    port: 22,
    username: '',
    authMethods: ['publickey', 'keyboard-interactive', 'password'],
    keepAliveSeconds: 30,
    ...partial,
    terminal: { ...DEFAULT_TERMINAL, ...(partial.terminal ?? {}) },
    ...(partial.protocol === 'serial' ? { serial: { ...DEFAULT_SERIAL, ...(partial.serial ?? {}) } } : {}),
  };
}

/** Short "where" text for a session, used in tooltips and the tree. */
export function sessionTarget(s: SessionConfig): string {
  if (s.protocol === 'serial') return `${s.serial?.path ?? '?'} ${s.serial?.baudRate ?? ''}`.trim();
  const port = s.port !== DEFAULT_PORTS[s.protocol] ? `:${s.port}` : '';
  return `${s.username ? s.username + '@' : ''}${s.host}${port}`;
}

export type KeyAlgorithm = 'ed25519' | 'rsa' | 'ecdsa';

export interface KeyInfo {
  path: string; // private key path
  publicKey?: string; // OpenSSH one-line public key, when known
  type: string; // ssh-ed25519, ssh-rsa, ecdsa-sha2-nistp256, ...
  comment: string;
  fingerprint?: string; // SHA256:...
  encrypted: boolean;
}

export interface GenerateKeyRequest {
  algorithm: KeyAlgorithm;
  bits?: number; // rsa: 2048/3072/4096, ecdsa: 256/384/521
  comment: string;
  passphrase?: string;
  path: string; // where to write the private key; public key goes to path + '.pub'
}

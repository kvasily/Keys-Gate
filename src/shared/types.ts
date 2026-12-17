// Types shared between the main process, preload bridge and renderer.

export type Protocol = 'ssh2' | 'telnet' | 'rlogin' | 'raw' | 'serial' | 'local' | 'rdp' | 'tn3270' | 'ftp' | 'packettracer';

export const PROTOCOL_LABELS: Record<Protocol, string> = {
  ssh2: 'SSH2',
  telnet: 'Telnet',
  rlogin: 'RLogin',
  raw: 'Raw TCP',
  serial: 'Serial',
  local: 'Local shell',
  rdp: 'Remote Desktop',
  tn3270: 'TN3270',
  ftp: 'FTP / FTPS',
  packettracer: 'Packet Tracer',
};

export const DEFAULT_PORTS: Record<Protocol, number> = { ssh2: 22, telnet: 23, rlogin: 513, raw: 23, serial: 0, local: 0, rdp: 3389, tn3270: 23, ftp: 21, packettracer: 39000 };

/** Protocols with a host and port to fill in (the network ones, and the remote desktop launcher). */
export function hasHostPort(p: Protocol): boolean {
  return isNetworkProtocol(p) || p === 'rdp' || p === 'packettracer';
}

/** Protocols that open a TCP connection to host:port, and so can go through a proxy or jump host. */
export function isNetworkProtocol(p: Protocol): boolean {
  return p === 'ssh2' || p === 'telnet' || p === 'rlogin' || p === 'raw' || p === 'tn3270' || p === 'ftp';
}

export interface LocalShellOptions {
  /** Program to run, e.g. powershell.exe, /bin/zsh, wsl.exe */
  shell: string;
  args: string[];
  /** Starting folder; empty means the home folder. */
  cwd?: string;
  /** Extra environment variables for the shell (some shells, such as MSYS2, choose their flavor by one). */
  env?: Record<string, string>;
}

export interface ShellInfo {
  name: string;
  shell: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * How a network session reaches its host.
 * jump:    open an SSH connection to another saved session and tunnel through it (can chain).
 * socks4 / socks5 / http: connect through a proxy server (http uses CONNECT).
 * command: run a local program and talk to the host over its stdin/stdout (%h host, %p port, %r user).
 */
export type ProxyType = 'none' | 'jump' | 'socks4' | 'socks5' | 'http' | 'command';

export interface ProxyConfig {
  type: ProxyType;
  /** jump: id of the saved SSH2 session to go through */
  jumpSessionId?: string;
  host?: string;
  port?: number;
  username?: string;
  /** Proxy password, encrypted with the OS keychain, base64. */
  encryptedPassword?: string;
  command?: string;
}

export const PROXY_DEFAULT_PORTS: Partial<Record<ProxyType, number>> = { socks4: 1080, socks5: 1080, http: 8080 };

export interface ReconnectOptions {
  enabled: boolean;
  /** Give up after this many attempts in a row. */
  maxAttempts: number;
}

export const DEFAULT_RECONNECT: ReconnectOptions = { enabled: false, maxAttempts: 10 };

/** Seconds to wait before reconnect attempt n (1-based): 2, 4, 8, 16, then 30. */
export function reconnectDelay(attempt: number): number {
  return Math.min(30, 2 ** Math.max(1, attempt));
}

export interface SerialOptions {
  path: string; // COM3, /dev/ttyUSB0
  baudRate: number;
  dataBits: 5 | 6 | 7 | 8;
  parity: 'none' | 'even' | 'odd' | 'mark' | 'space';
  stopBits: 1 | 1.5 | 2;
  flowControl: 'none' | 'rtscts' | 'xonxoff';
  /** What the Enter key sends. */
  newline?: 'cr' | 'lf' | 'crlf';
  /** Show typed characters locally, for devices that don't echo. */
  localEcho?: boolean;
  /** Dial out through a Hayes-compatible modem on this port before the session starts. */
  modem?: import('./modem').ModemOptions;
}

/** Translates the Enter key (CR) for a serial device. */
export function translateNewline(text: string, newline: SerialOptions['newline'] = 'cr'): string {
  if (newline === 'cr' || !text.includes('\r')) return text;
  return text.replace(/\r\n?/g, newline === 'lf' ? '\n' : '\r\n');
}

/** Baud rates offered in the serial session list; any other speed can still be typed in. */
export const COMMON_BAUD_RATES = [300, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600];

export const DEFAULT_SERIAL: SerialOptions = {
  path: '',
  baudRate: 9600,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
  flowControl: 'none',
  newline: 'cr',
  localEcho: false,
};
export type AuthMethod = 'password' | 'publickey' | 'keyboard-interactive' | 'agent' | 'smartcard' | 'kerberos';

export interface TerminalOptions {
  terminalType: string; // value sent as TERM, e.g. xterm-256color
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  cols: number;
  rows: number;
  /** Color scheme id; unset means the app default. */
  scheme?: string;
  /** Sent when the host asks who is there (ENQ, Ctrl+E). Escapes like \r work. Empty: no reply. */
  answerback?: string;
  /** Character encoding of the host's text, such as iso-8859-1 or shift_jis. Unset means UTF-8. */
  encoding?: string;
  /** Line height as a multiple of the font's (1 to 2). Unset means 1. */
  lineHeight?: number;
  /** Extra space between letters, in pixels (0 to 10). Unset means 0. */
  letterSpacing?: number;
  /** Ask for passwords, passphrases and one-time codes in the terminal instead of a dialog. */
  promptsInTerminal?: boolean;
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
  /** OpenSSH certificate for the key; when empty, <key>-cert.pub next to the key is used if present. */
  certificatePath?: string;
  /** SSH2: algorithm order and compression; missing means the defaults. */
  sshAlgorithms?: import('./sshAlgorithms').SshAlgorithmPrefs;
  /** Smart card login: the PKCS#11 library (empty: look for OpenSC) and, optionally, which token. */
  pkcs11?: { library?: string; token?: string };
  /** Kerberos login: who to be (empty: the ticket cache's user, or username@default realm) and the server's principal (empty: host/<host>). */
  kerberos?: { principal?: string; servicePrincipal?: string };
  /** Password encrypted with the OS keychain (Electron safeStorage), base64. Never plain text. */
  encryptedPassword?: string;
  /** Saved login to take the username, password and key from (see shared/logins.ts). */
  loginId?: string;
  /** Password vault entry to take the username and password from, when the vault is unlocked. */
  vaultEntryId?: string;
  /** That entry's title when it was picked, to show while the vault is locked. */
  vaultEntryTitle?: string;
  keepAliveSeconds: number;
  terminal: TerminalOptions;
  serial?: SerialOptions;
  agentForwarding?: boolean;
  /** JavaScript file to run after connecting. */
  logonScript?: string;
  /** Arguments for the logon script, split like a command line. */
  logonScriptArgs?: string;
  /** Wait-for-text / send steps run after connecting (no scripting needed). */
  logonActions?: import('./sessionTools').LogonAction[];
  logging?: import('./productivity').LogOptions;
  forwards?: PortForward[];
  local?: LocalShellOptions;
  proxy?: ProxyConfig;
  reconnect?: ReconnectOptions;
  /** SSH2: forward X11 programs to a local X server. display empty means $DISPLAY. */
  x11?: { enabled: boolean; display?: string };
  /** Telnet and Raw TCP: wrap the connection in TLS (e.g. telnets on port 992). */
  tls?: TlsOptions;
  description?: string;
  /** Remote Desktop: start full screen, or use another client (%h host, %p port, %u username). */
  rdp?: { fullScreen?: boolean; command?: string };
  /** TN3270: the 3278 model (2: 24x80, 3: 32x80, 4: 43x80, 5: 27x132). */
  tn3270?: {
    model: 2 | 3 | 4 | 5;
    /** A printer session (IBM 3287 over TN3270E) instead of a display. */
    printer?: TnPrinterOptions;
  };
  /** FTP: with TLS on, implicit FTPS (TLS from the start, usually port 990) instead of AUTH TLS. */
  ftp?: { implicit?: boolean };
  /** A device in the network open in Cisco Packet Tracer (protocol 'packettracer'), by its name there. */
  packetTracer?: { device: string; /** Packet Tracer's own id for the device, when known: follows renames. */ id?: string };
  /** Print a trace of the connection (SSH handshake, algorithms, authentication, Telnet options) in the terminal. */
  trace?: boolean;
}

export interface TnPrinterOptions {
  /** Printer LU to connect to; empty lets the host assign one. */
  lu?: string;
  /** Print each job on the default printer, or save it as a text file. */
  output: 'printer' | 'file';
  /** Folder for saved jobs; empty means the download folder. */
  folder?: string;
  /** End a job after this many seconds without data, for hosts that don't mark the end. */
  idleSeconds?: number;
}

export interface TlsOptions {
  enabled: boolean;
  /** Server name to send and check; empty means the host name. */
  serverName?: string;
  /** When the certificate isn't signed by a trusted authority, ask and remember it like an SSH host key. Off means refuse. */
  allowUntrusted?: boolean;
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
  /** Set for a TLS server certificate that no trusted authority vouches for. */
  certificate?: { subject: string; reason: string };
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
  if (s.protocol === 'local') return s.local?.shell ? s.local.shell.split(/[\\/]/).pop()! : '';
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
  /** An OpenSSH certificate found next to the key (<key>-cert.pub). */
  certificate?: { keyId: string; principals: string[]; validUntil: string; problem?: string };
}

export interface GenerateKeyRequest {
  algorithm: KeyAlgorithm;
  bits?: number; // rsa: 2048/3072/4096, ecdsa: 256/384/521
  comment: string;
  passphrase?: string;
  path: string; // where to write the private key; public key goes to path + '.pub'
}

/** A key held by the app's own SSH agent. */
export interface AgentKey {
  id: string;
  type: string;
  comment: string;
  /** SHA256:... of the public key. */
  fingerprint: string;
  /** Where the key came from, such as its file path. */
  source: string;
  addedAt: number;
  /** Removed automatically after this time (ms since epoch); 0 keeps it until removed or the app closes. */
  expiresAt: number;
  /** Ask before each use. */
  confirm: boolean;
}

export type PgpAlgorithm = 'curve25519' | 'rsa4096' | 'rsa3072';

export interface PgpGenerateRequest {
  name: string;
  email: string;
  comment?: string;
  algorithm: PgpAlgorithm;
  passphrase?: string;
  /** 0 or unset: never expires. */
  expiresDays?: number;
}

export interface PgpKeyInfo {
  fingerprint: string;
  keyId: string;
  userIds: string[];
  primaryUserId: string;
  algorithm: string;
  created: string;
  expires: string | null;
  expired: boolean;
  revoked: boolean;
  canEncrypt: boolean;
  hasPrivate: boolean;
  /** The private key has its own passphrase. */
  passphrase: boolean;
}

export interface PgpSignatureInfo {
  keyId: string;
  fingerprint?: string;
  signer?: string;
  valid: boolean;
  problem?: string;
}

export interface PgpRunRequest {
  op: 'encrypt' | 'decrypt' | 'sign' | 'verify';
  /** Text input; ignored when fileToken is given. */
  text?: string;
  /** A file picked with pickPgpFile. */
  fileToken?: string;
  /** Detached signature for verify: a picked file or pasted text. */
  signatureToken?: string;
  signatureText?: string;
  recipients?: string[];
  signer?: string;
  /** Passphrase of the signer's key. */
  passphrase?: string;
  /** Passphrases by fingerprint, for decrypting. */
  passphrases?: Record<string, string>;
  mode?: 'cleartext' | 'detached' | 'inline';
  /** For files: ASCII-armored output instead of binary. Text output is always armored. */
  armor?: boolean;
}

export interface PgpRunResult {
  text?: string;
  savedPath?: string;
  cancelled?: boolean;
  signatures?: PgpSignatureInfo[];
  error?: string;
  needPassphrase?: { fingerprint: string; userId: string; wrong: boolean };
}

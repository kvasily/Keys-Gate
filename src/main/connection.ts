// The common shape of every connection type, and the host callbacks they report through.
// Electron-free so connections can be tested in plain Node.
import type { ConnectionInfo } from '../shared/api';
import type { KnownHosts } from '../shared/knownHosts';
import { textEncoder } from './encoding';
import type { ConnectionStatus, CredentialPrompt, HostKeyDecision, HostKeyPrompt, SessionConfig } from '../shared/types';

export interface ConnectionHost {
  knownHosts(): KnownHosts;
  trustHostKey(host: string, port: number, keyType: string, fingerprint: string, key?: Buffer): void;
  askHostKey(prompt: HostKeyPrompt): Promise<HostKeyDecision>;
  /** Resolves with one answer per prompt, or null if the user cancelled. */
  askCredentials(prompt: CredentialPrompt): Promise<string[] | null>;
  decryptPassword(encrypted: string): string | null;
  /** Passphrase cache for encrypted private keys (in memory only). */
  cachedPassphrase?(keyPath: string): string | undefined;
  rememberPassphrase?(keyPath: string, passphrase: string): void;
  /** Looks up a saved session by id (used for jump hosts). */
  resolveSession?(id: string): SessionConfig | undefined;
  onData(connectionId: string, data: Uint8Array): void;
  onStatus(connectionId: string, status: ConnectionStatus, message?: string): void;
  /** The app's own SSH agent, when there is one (see builtinAgent.ts). */
  builtinAgent?(): import('./builtinAgent').BuiltinAgent | undefined;
  /** Which agent the "SSH agent" method and agent forwarding use. */
  agentMode?(): AgentMode;
  /** A private key was used to log in (for "add keys to the agent"). */
  keyUsed?(key: import('ssh2').ParsedKey, path: string): void;
  /** Details for the status bar, such as the negotiated cipher. */
  onInfo?(connectionId: string, info: ConnectionInfo): void;
  /** A finished print job from a printer session; resolves with where it went (a file path or "printer"). */
  onPrintJob?(connectionId: string, job: PrintJob): Promise<string>;
  /** The id and key Key’s Gate signs in to Packet Tracer with, once paired. */
  packetTracerCredentials?(): import('./ptmp').PtmpCredentials | null;
}

export interface PrintJob {
  title: string;
  pages: string[];
}

export type { ConnectionInfo } from '../shared/api';
/** auto: the built-in agent when it holds keys, otherwise the system agent. */
export type AgentMode = 'auto' | 'builtin' | 'system';

export interface Connection {
  readonly id: string;
  connect(): void;
  write(data: string): void;
  /** Raw bytes, used by file transfers. */
  writeBytes(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  close(): void;
  /** Sends a break signal. Returns an error message when the connection type can't. */
  sendBreak?(): string | null;
}

/** Shared status bookkeeping: exactly one final status (disconnected or error) is reported. */
export abstract class BaseConnection implements Connection {
  protected closedByUser = false;
  protected opened = false;
  private ended = false;
  protected cols: number;
  protected rows: number;

  constructor(
    readonly id: string,
    protected readonly session: SessionConfig,
    protected readonly host: ConnectionHost,
    size?: { cols: number; rows: number },
  ) {
    this.cols = size?.cols ?? session.terminal.cols;
    this.rows = size?.rows ?? session.terminal.rows;
  }

  private encoder?: (text: string) => Buffer;

  /** Text from the user in the session's character encoding (UTF-8 unless set). */
  protected encodeText(text: string): Buffer {
    this.encoder ??= textEncoder(this.session.terminal?.encoding);
    return this.encoder(text);
  }

  abstract connect(): void;
  abstract write(data: string): void;
  abstract writeBytes(data: Uint8Array): void;
  abstract close(): void;

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
  }

  protected connecting(message: string): void {
    this.host.onStatus(this.id, 'connecting', message);
  }

  protected connected(message: string): void {
    this.opened = true;
    this.host.onStatus(this.id, 'connected', message);
  }

  /** A trace line (session option "Trace connection"), shown dimmed in the terminal. */
  protected trace(line: string): void {
    this.host.onData(this.id, Buffer.from(`\x1b[2m[trace] ${line.replace(/\r?\n/g, ' ')}\x1b[0m\r\n`));
  }

  /** A grey progress line in the terminal, e.g. while going through a proxy. */
  protected progress(message: string): void {
    if (message) this.host.onData(this.id, Buffer.from(`\x1b[90m${message.replace(/\r?\n/g, '\r\n')}\x1b[0m\r\n`));
  }

  protected data(bytes: Uint8Array): void {
    if (bytes.length) this.host.onData(this.id, bytes);
  }

  /** Reports the final status once. An error after a user-initiated close counts as a disconnect. */
  protected finish(error?: string, closedMessage?: string): void {
    if (this.ended) return;
    this.ended = true;
    if (error && !this.closedByUser) this.host.onStatus(this.id, 'error', error);
    else this.host.onStatus(this.id, 'disconnected', closedMessage ?? (this.opened ? 'Connection closed.' : 'Disconnected.'));
  }
}

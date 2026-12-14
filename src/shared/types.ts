// Types shared between the main process, preload bridge and renderer.

export type Protocol = 'ssh2';
export type AuthMethod = 'password' | 'publickey' | 'keyboard-interactive' | 'agent';

export interface TerminalOptions {
  terminalType: string; // value sent as TERM, e.g. xterm-256color
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  cols: number;
  rows: number;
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
  };
}

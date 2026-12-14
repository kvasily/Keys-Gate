// The API the preload script exposes to the renderer as window.skrt.
import type { GenerateKeyRequest, KeyInfo } from './types';
import type { ConnectionStatus, CredentialPrompt, HostKeyDecision, HostKeyPrompt, SessionConfig, SessionTree } from './types';

export type MenuAction =
  | 'quick-connect' | 'toggle-session-manager' | 'new-session' | 'connect-selected'
  | 'close-tab' | 'next-tab' | 'prev-tab' | 'reconnect' | 'duplicate-tab'
  | 'copy' | 'paste' | 'select-all' | 'clear-scrollback' | 'find'
  | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'about'
  | 'key-manager'
  | 'layout-tabs' | 'layout-tile-v' | 'layout-tile-h' | 'layout-grid' | 'layout-cycle';

export interface SkrtApi {
  loadSessions(): Promise<SessionTree>;
  saveSessions(tree: SessionTree): Promise<void>;
  encryptSecret(plain: string): Promise<string | null>;
  chooseKeyFile(): Promise<string | null>;
  listSerialPorts(): Promise<{ path: string; description: string }[]>;
  listKeys(): Promise<{ dirs: string[]; defaultDir: string; keys: KeyInfo[] }>;
  generateKey(req: GenerateKeyRequest): Promise<{ key?: KeyInfo; error?: string }>;
  importKey(): Promise<{ key?: KeyInfo; error?: string } | null>;
  revealFile(path: string): void;
  appInfo(): Promise<{ name: string; version: string; platform: string }>;

  open(session: SessionConfig, cols: number, rows: number): Promise<string>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): void;

  answerHostKey(requestId: string, decision: HostKeyDecision): void;
  answerCredentials(requestId: string, answers: string[] | null): void;

  onData(cb: (id: string, data: Uint8Array) => void): void;
  onStatus(cb: (id: string, status: ConnectionStatus, message?: string) => void): void;
  onHostKeyPrompt(cb: (p: HostKeyPrompt) => void): void;
  onCredentialPrompt(cb: (p: CredentialPrompt) => void): void;
  onMenu(cb: (action: MenuAction) => void): void;
}

declare global {
  interface Window {
    skrt: SkrtApi;
  }
}

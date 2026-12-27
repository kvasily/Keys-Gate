// The API the preload script exposes to the renderer as window.kg.
import type { GenerateKeyRequest, KeyInfo } from './types';

export type PgpImportResult = { added?: string[]; updated?: string[]; error?: string };
import type { Listing, TransferProgress, TransferRequest } from './sftp';
import type { AppSettings } from './productivity';
import type { IndFileOptions } from './indFile';
import type { LaunchParse } from './launchArgs';
import type { PasswordVaultStatus, VaultEntryInput, VaultEntryPatch, VaultSnapshot } from './passwordVault';

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
import type { ConnectionStatus, CredentialPrompt, HostKeyDecision, HostKeyPrompt, SessionConfig, SessionTree } from './types';

export type MenuAction =
  | 'quick-connect' | 'toggle-session-manager' | 'new-session' | 'connect-selected' | 'new-local-shell'
  | 'saved-logins' | 'forget-passphrases'
  | 'open-workspace' | 'save-workspace' | 'terminal-options' | 'key-mapping' | 'rename-tab'
  | 'close-tab' | 'next-tab' | 'prev-tab' | 'reconnect' | 'duplicate-tab'
  | 'copy' | 'paste' | 'paste-slowly' | 'select-all' | 'clear-scrollback' | 'find'
  | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'about'
  | 'key-manager' | 'open-sftp' | 'tftp-server' | 'pt-devices' | 'pt-pair' | 'print-screen' | 'print-selection' | 'toggle-screen-reader' | 'smart-card-keys' | 'toggle-132-columns' | 'search-web' | 'ssh-agent' | 'host-keys' | 'customize'
  | 'toggle-logging' | 'open-log-folder' | 'toggle-button-bar' | 'toggle-command-window' | 'keywords' | 'add-button'
  | 'appearance' | 'export-settings' | 'import-settings' | 'import-ssh-config' | 'run-script' | 'stop-script'
  | 'layout-tabs' | 'layout-tile-v' | 'layout-tile-h' | 'layout-grid' | 'layout-cycle'
  | TransferAction | 'ind-file' | 'cancel-transfer' | 'send-break' | 'transfer-options' | 'toggle-hex-view'
  | 'default-session' | 'bulk-edit' | 'command-manager' | 'command-picker' | 'active-sessions' | 'focus-connect-bar'
  | 'quick-highlight' | 'clear-highlights' | 'lock-tab' | 'lock-all' | 'lock-app' | 'app-lock' | 'master-password' | 'lock-vault' | 'password-vault' | 'pause-logging' | 'record-script' | 'register-links' | 'search-help' | 'larp-mode' | 'larp-speed-slow' | 'larp-speed-normal' | 'larp-speed-fast' | 'pgp-keys' | 'extensions' | 'welcome-tour' | 'toggle-notes' | 'copy-to-notes' | 'new-note' | 'notes-sharing' | 'import-notes';

export type TransferAction =
  | 'zmodem-send' | 'xmodem-send' | 'xmodem-1k-send' | 'ymodem-send'
  | 'xmodem-receive' | 'ymodem-receive' | 'kermit-send' | 'kermit-receive';

export interface ConnectionInfo {
  cipher?: string; mac?: string; kex?: string; hostKey?: string; compress?: string;
  /** Telnet or Raw TCP over TLS. */
  tls?: { protocol: string; subject: string; trusted: boolean };
}

export interface ScriptConnectRequest { requestId: string; target: string; timeoutMs: number }

export interface LaunchPayload extends LaunchParse {
  /** 'link': a clicked ssh:// or telnet:// link; ask before connecting. */
  source: 'command-line' | 'link';
}

export interface TftpLogEntry {
  time: number;
  peer: string;
  kind: 'read' | 'write' | 'error' | 'info';
  file?: string;
  message: string;
  bytes?: number;
}

export interface TftpConfig { root: string; port: number; host: string; allowWrite: boolean; overwrite: boolean }
export interface TftpStatus { running: boolean; port: number; config: TftpConfig; log: TftpLogEntry[] }

export interface VaultStatus { hasMaster: boolean; locked: boolean; keychain: boolean }

export interface TransferSummary { protocol: string; ok: boolean; files: string[]; error?: string }

export interface KgApi {
  loadSessions(): Promise<SessionTree>;
  saveSessions(tree: SessionTree): Promise<void>;
  encryptSecret(plain: string): Promise<string | null>;
  vaultStatus(): Promise<VaultStatus>;
  unlockVault(password: string): Promise<boolean>;
  lockVault(): Promise<void>;
  /** Sets, changes or (next = null) removes the master password. */
  setMasterPassword(current: string | null, next: string | null): Promise<Result<{ dropped: number }>>;
  chooseKeyFile(): Promise<string | null>;
  // Password vault (.kdbx)
  pwVaultStatus(): Promise<PasswordVaultStatus>;
  pwVaultSnapshot(): Promise<VaultSnapshot | null>;
  pwVaultChooseFile(mode: 'open' | 'create'): Promise<string | null>;
  /** 'create' makes a new random key file where the user says. */
  pwVaultChooseKeyFile(mode: 'open' | 'create'): Promise<Result<string | null>>;
  pwVaultCreate(path: string, password: string, keyFile: string | null): Promise<Result<VaultSnapshot>>;
  pwVaultOpen(path: string, password: string, keyFile: string | null): Promise<Result<VaultSnapshot>>;
  pwVaultLock(): Promise<void>;
  /** Locks and stops offering the last file. */
  pwVaultForget(): Promise<void>;
  pwVaultAddGroup(parentId: string, name: string): Promise<Result<VaultSnapshot>>;
  pwVaultRenameGroup(id: string, name: string): Promise<Result<VaultSnapshot>>;
  pwVaultDeleteGroup(id: string): Promise<Result<VaultSnapshot>>;
  pwVaultAddEntry(groupId: string, input: VaultEntryInput): Promise<Result<{ id: string; snapshot: VaultSnapshot }>>;
  pwVaultUpdateEntry(id: string, input: VaultEntryInput): Promise<Result<VaultSnapshot>>;
  /** Changes only the given fields of an entry (old values go to its history). */
  pwVaultPatchEntry(id: string, patch: VaultEntryPatch): Promise<Result<VaultSnapshot>>;
  pwVaultDeleteEntry(id: string): Promise<Result<VaultSnapshot>>;
  pwVaultMoveEntry(id: string, groupId: string): Promise<Result<VaultSnapshot>>;
  pwVaultEmptyBin(): Promise<Result<VaultSnapshot>>;
  pwVaultChangeKey(password: string, keyFile: string | null): Promise<Result<void>>;
  pwVaultReveal(id: string, field?: string): Promise<Result<string>>;
  /** Resolves to the seconds until the clipboard clears (0: it won't). */
  pwVaultCopy(id: string, field: string): Promise<Result<number>>;
  pwVaultCopyText(value: string): Promise<number>;
  pwVaultSaveSecret(input: VaultEntryInput, link?: string): Promise<Result<string>>;
  pwVaultLink(id: string, link: string): Promise<Result<void>>;
  pwVaultFindLinked(link: string): Promise<{ id: string; title: string; username: string; password: string } | null>;
  onPwVaultChanged(cb: (status: PasswordVaultStatus) => void): void;
  listSerialPorts(): Promise<{ path: string; description: string }[]>;
  /** Tries the common speeds on a serial port to find the one the device talks at. */
  /** Packet Tracer pairing state; installed is its version, or null when it isn't found. */
  ptStatus(): Promise<{ paired: boolean; ptaPath: string | null; installed: string | null }>;
  ptPair(): Promise<{ ok: true; ptaPath: string; version: string } | { ok: false; error: string }>;
  /** Lets the user pick where Packet Tracer is installed; remembered for pairing. */
  ptLocate(): Promise<{ ok: true; version: string } | { ok: false; error?: string; canceled?: boolean }>;
  ptShowPta(): Promise<void>;
  ptDevices(host?: string, port?: number): Promise<{ ok: true; devices: import('./packetTracer').PtDevice[] } | { ok: false; error: string; needsPairing?: boolean; notRunning?: boolean }>;
  /** Renames a device in Packet Tracer; ok gives the name it has afterwards. */
  ptRename(from: string, to: string): Promise<{ ok: true; name: string } | { ok: false; error: string }>;
  findBaudRate(path: string, settings: Partial<import('./types').SerialOptions>, onTry?: (baudRate: number, index: number, total: number) => void): Promise<import('./baudDetect').BaudSearch>;
  listShells(): Promise<import('./types').ShellInfo[]>;
  lockStatus(): Promise<{ hasPassword: boolean; usesMaster: boolean }>;
  setLockPassword(password: string): Promise<Result<void>>;
  /** Changes the lock password, or removes it when `next` is null. `current` is needed when one is set. */
  changeLockPassword(current: string | null, next: string | null): Promise<Result<void>>;
  /** waitMs: too many wrong tries; wait before the next one. */
  verifyLock(password: string): Promise<{ ok: boolean; waitMs?: number }>;
  /** The Notes panel's notes; folders with a password that aren't unlocked come back sealed and empty. */
  notesLoad(): Promise<import('./notes').NotesTree>;
  notesSave(tree: import('./notes').NotesTree): Promise<Result<import('./notes').NotesTree>>;
  /** Gives a folder a password (it stays unlocked until locked). */
  notesProtect(tree: import('./notes').NotesTree, folderId: string, password: string): Promise<Result<import('./notes').NotesTree>>;
  notesUnlock(tree: import('./notes').NotesTree, folderId: string, password: string): Promise<{ ok: true; tree: import('./notes').NotesTree } | { ok: false; error: string; waitMs?: number }>;
  /** Takes a folder's password off; needs the password. */
  notesUnprotect(tree: import('./notes').NotesTree, folderId: string, password: string): Promise<{ ok: true; tree: import('./notes').NotesTree } | { ok: false; error: string; waitMs?: number }>;
  /** Locks one folder, or all of them when no id is given. Saves `tree` first when given. */
  notesLock(tree: import('./notes').NotesTree | null, folderId?: string): Promise<Result<import('./notes').NotesTree>>;
  /**
   * Saves notes and folders as a zip the user picks a place for (null when they cancel). `folderId`
   * is the folder whose password was wrong. `name` suggests a file name; without it, a neutral one.
   */
  notesExport(tree: import('./notes').NotesTree, ids: string[], choices: import('./notes').ExportChoices, name: string | null): Promise<{ ok: true; path: string | null } | { ok: false; error: string; waitMs?: number; folderId?: string }>;
  /** Asks for an exported file to import (null when cancelled). `locked` are the folders in it that have a password. */
  notesImportOpen(): Promise<Result<{ file: string; locked: { name: string; id?: string }[]; skipped: number } | null>>;
  /** Adds the file opened last to a folder. `passwords` go with `locked`; a folder without one is left out. */
  notesImport(tree: import('./notes').NotesTree, folderId: string, passwords: (string | null)[]): Promise<{ ok: true; tree: import('./notes').NotesTree; folders: (string | null)[] } | { ok: false; error: string; index?: number }>;
  /** Shows the notes window (opened with window.open and kept out of screen captures); says how well that works here. */
  notesWindowShow(opts: { focus: boolean; pinned: boolean }): Promise<import('./notesPrivacy').CaptureHiding>;
  notesWindowPin(on: boolean): Promise<void>;
  notesWindowClose(): Promise<void>;
  /** The user closed the notes window: hide the notes. */
  onNotesWindowClose(cb: () => void): void;
  checkUpdates(quiet: boolean): Promise<void>;
  /** Prints plain text pages through the system print dialog. False if cancelled or it failed. */
  printText(title: string, pages: string[]): Promise<Result<boolean>>;
  /** Public keys on a smart card, for authorized_keys. */
  smartCardKeys(library: string, token: string): Promise<Result<{ library: string; tokenLabel: string; keys: { label: string; type: string; openssh: string }[] }>>;
  tftpStatus(): Promise<TftpStatus>;
  tftpStart(config: TftpConfig): Promise<Result<number>>;
  tftpStop(): Promise<void>;
  tftpChooseFolder(current: string): Promise<string | null>;
  onTftpLog(cb: (entry: TftpLogEntry, running: boolean) => void): void;
  dataDir(): Promise<{ dir: string; reason: 'default' | 'command-line' | 'environment' | 'portable'; logs: string }>;
  sshAlgorithms(): Promise<import('./sshAlgorithms').AlgorithmCatalog>;
  listKeys(): Promise<{ dirs: string[]; defaultDir: string; keys: KeyInfo[] }>;
  pgpList(): Promise<{ keys: import('./types').PgpKeyInfo[]; locked: boolean }>;
  pgpGenerate(req: import('./types').PgpGenerateRequest): Promise<{ key?: import('./types').PgpKeyInfo; error?: string }>;
  pgpImportText(text: string): Promise<PgpImportResult>;
  /** null: the user cancelled the file picker. */
  pgpImportFile(): Promise<PgpImportResult | null>;
  /** toFile: asks where to save it (null if cancelled); otherwise returns the armored text. */
  pgpExport(fingerprint: string, which: 'public' | 'private', toFile: boolean): Promise<{ text?: string; savedPath?: string; error?: string } | null>;
  pgpDelete(fingerprint: string, privateOnly: boolean): Promise<{ error?: string }>;
  pgpChangePassphrase(fingerprint: string, current: string, next: string): Promise<{ error?: string; needPassphrase?: { wrong: boolean } }>;
  pickPgpFile(title: string): Promise<{ token: string; name: string } | null>;
  pgpRun(req: import('./types').PgpRunRequest): Promise<import('./types').PgpRunResult | null>;
  generateKey(req: GenerateKeyRequest): Promise<{ key?: KeyInfo; error?: string }>;
  /** ppk: a passphrase-protected PuTTY key was picked; finish with importPpk. */
  /** ppk.kind 'p12': a password-protected PKCS#12 (.pfx/.p12) file. */
  importKey(): Promise<{ key?: KeyInfo; error?: string; ppk?: { token: string; name: string; kind?: 'p12' } } | null>;
  agentList(): Promise<import('./types').AgentKey[]>;
  /** Adds a key file (as listed by listKeys) to the app's agent. needPassphrase: call again with one. */
  agentAdd(path: string, passphrase?: string): Promise<{ entry?: import('./types').AgentKey; error?: string; needPassphrase?: boolean }>;
  agentRemove(id: string): Promise<boolean>;
  agentClear(): Promise<number>;
  onAgentChanged(cb: () => void): void;
  hostKeysList(): Promise<import('./knownHosts').KnownHosts>;
  hostKeysRemove(ids: string[]): Promise<number>;
  /** Imports an OpenSSH known_hosts file. Null if cancelled. */
  hostKeysImport(replace: boolean): Promise<{ added?: number; replaced?: number; conflicts?: string[]; hashed?: number; skipped?: number; error?: string } | null>;
  hostKeysExport(): Promise<{ written?: number; missing?: number; path?: string; error?: string } | null>;
  importPpk(token: string, passphrase: string): Promise<{ key?: KeyInfo; error?: string; retry?: boolean }>;
  installKey(session: SessionConfig, publicKey: string): Promise<Result<{ added: boolean; path: string; note?: string }>>;
  forgetPassphrases(): Promise<number>;
  loadLogins(): Promise<import('./logins').SavedLogin[]>;
  loadWorkspaces(): Promise<import('./terminalPrefs').Workspace[]>;
  saveWorkspaces(list: import('./terminalPrefs').Workspace[]): Promise<void>;
  saveLogins(logins: import('./logins').SavedLogin[]): Promise<void>;
  revealFile(path: string): void;
  appInfo(): Promise<{ name: string; version: string; platform: string }>;
  /** Every menu command, for Help > Search Help. */
  helpCommands(): Promise<import('./helpSearch').HelpCommand[]>;
  /** Runs a menu command found by Help > Search Help. */
  runHelpCommand(id: string): Promise<void>;

  /** Installed extensions, and whether each was loaded this session. */
  listExtensions(): Promise<{ extensions: import('./extensions').InstalledExtension[]; blocked: boolean }>;
  /** Asks for .kgext files and reads them; nothing is installed yet. Empty if cancelled. */
  pickExtension(): Promise<import('./extensions').StagedExtension[]>;
  /** Checks an extension file dropped on the window. */
  stageExtension(file: string, text: string): Promise<import('./extensions').StagedExtension>;
  /** The optional extensions attached to the latest release, staged for install by token. */
  extensionCatalog(): Promise<{ ok: true; items: import('./extensions').StagedExtension[] } | { ok: false; error: string; detail?: string }>;
  /** Forgets a staged file that won't be installed. */
  discardExtension(token: string): Promise<void>;
  /** Installs a file read by pickExtension. `load` is true when the window can load it now. */
  installExtension(token: string): Promise<{ ok: true; manifest: import('./extensions').ExtensionManifest; load: boolean } | { ok: false; error: string }>;
  removeExtension(id: string): Promise<boolean>;
  /** An extension command picked from the menu or by its shortcut ("extension-id/command-id"). */
  onExtensionCommand(cb: (key: string) => void): void;
  /** Check for Updates found newer extensions; answer with the ids to update (none for No). */
  onExtensionUpdates(cb: (offer: import('./extensions').ExtensionUpdateOffer) => Promise<string[]>): void;
  /** A new version of the app was found; answer true to download and install it. */
  onUpdateOffer(cb: (offer: { current: string; next: string }) => Promise<boolean>): void;

  open(session: SessionConfig, cols: number, rows: number): Promise<string>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): void;

  openSftp(session: SessionConfig): Promise<string>;
  sftpList(id: string, path: string): Promise<Result<Listing>>;
  sftpMkdir(id: string, path: string): Promise<Result<void>>;
  sftpRename(id: string, from: string, to: string): Promise<Result<void>>;
  sftpRemove(id: string, path: string): Promise<Result<void>>;
  sftpTransfer(id: string, req: TransferRequest): Promise<Result<string>>;
  sftpCancel(id: string, transferId: string): void;
  onTransfer(cb: (p: TransferProgress) => void): void;

  localList(path: string): Promise<Result<Listing>>;
  localRoots(): Promise<string[]>;
  localMkdir(path: string): Promise<Result<void>>;
  localRename(from: string, to: string): Promise<Result<void>>;
  localRemove(path: string): Promise<Result<void>>;
  localJoin(dir: string, name: string): Promise<string>;
  localParent(path: string): Promise<string>;
  /** Real path of a file dropped from the operating system. */
  pathForFile(file: File): string;

  exportSettings(): Promise<Result<string | null>>;
  importSettings(): Promise<Result<{ sessions: number } | null>>;
  importSshConfig(): Promise<Result<{ sessions: number; path: string } | null>>;
  runScript(id: string): Promise<Result<string> | null>;
  /** Runs a known script file (from a button) in a tab. */
  runScriptFile(id: string, path: string, args?: string[]): Promise<Result<string>>;
  chooseScriptFile(): Promise<string | null>;
  /** Starts or stops recording what is typed in a tab as a script. Stopping asks where to save it. */
  startRecording(id: string): Promise<boolean>;
  stopRecording(id: string): Promise<Result<string | null>>;
  stopScript(id: string): void;
  onScriptLog(cb: (id: string, line: string) => void): void;
  /** A script asked to open a tab; answer with its connection id once connected, or an error. */
  onScriptConnect(cb: (req: ScriptConnectRequest) => void): void;
  answerScriptConnect(requestId: string, result: { id?: string; error?: string }): void;
  onScriptStatus(cb: (id: string, name: string, state: 'running' | 'done' | 'error', error?: string) => void): void;
  loadSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<void>;
  startLog(id: string): Promise<Result<string> | null>;
  stopLog(id: string): Promise<void>;
  /** Pauses or resumes writing an open log. false when the tab isn't logging. */
  pauseLog(id: string, paused: boolean): Promise<boolean>;
  onLogStatus(cb: (id: string, path: string | null, error?: string) => void): void;

  answerHostKey(requestId: string, decision: HostKeyDecision): void;
  answerCredentials(requestId: string, answers: string[] | null): void;

  /** Starts a file transfer in a terminal tab. false: the user cancelled the file dialog. */
  startTransfer(id: string, action: TransferAction): Promise<Result<boolean>>;
  cancelTransfer(id: string): Promise<boolean>;
  onTransferDone(cb: (id: string, summary: TransferSummary) => void): void;
  openDownloadFolder(): void;
  /** Sends a break. Returns an error message, or null when sent. */
  sendBreak(id: string): Promise<string | null>;
  /** Starts an IND$FILE transfer in a TN3270 tab (asks for the local file). False if cancelled. */
  indFileTransfer(id: string, options: IndFileOptions): Promise<Result<boolean>>;

  onData(cb: (id: string, data: Uint8Array) => void): void;
  onStatus(cb: (id: string, status: ConnectionStatus, message?: string) => void): void;
  onInfo(cb: (id: string, info: ConnectionInfo) => void): void;
  onHostKeyPrompt(cb: (p: HostKeyPrompt) => void): void;
  onCredentialPrompt(cb: (p: CredentialPrompt) => void): void;
  onMenu(cb: (action: MenuAction) => void): void;
  /** The computer's screen locked or it went to sleep, and the app should lock (if set up to). */
  onAutoLock(cb: () => void): void;
  /** A custom menu item that sends text or runs a script was chosen. */
  onCustomMenu(cb: (item: import('./customMenu').CustomMenuItem) => void): void;
  /** The admin policy in effect, where it came from, and whether kiosk mode is on. */
  policy(): Promise<{ policy: import('./policy').Policy; sources: string[]; kiosk: boolean }>;
  onLaunch(cb: (p: LaunchPayload) => void): void;
  /** Makes this app open ssh:// and telnet:// links. Returns the schemes registered. */
  registerLinkHandler(): Promise<Result<string[]>>;
}

declare global {
  interface Window {
    kg: KgApi;
  }
}

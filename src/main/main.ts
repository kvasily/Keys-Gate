import { app, autoUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, powerMonitor, protocol, safeStorage, shell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { statSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { MenuAction } from '../shared/api';
import type { GenerateKeyRequest, HostKeyDecision, SessionConfig, SessionTree } from '../shared/types';
import { newSession } from '../shared/types';
import { cleanDeviceName } from '../shared/packetTracer';
import { KnownHostsStore } from './knownHostsStore';
import { SessionStore } from './sessionStore';
import type { Connection, ConnectionHost } from './connection';
import { createConnection } from './connectionFactory';
import { updateTray } from './tray';
import { textDecoder } from './encoding';
import { findBaudRate, listSerialPorts } from './serialConnection';
import { listShells } from './localConnection';
import { generateKey, importKey, importPkcs12, isPkcs12File, listKeys } from './keyStore';
import { Pkcs12PasswordError } from './pkcs12';
import { BuiltinAgent } from './builtinAgent';
import { registerAgentIpc } from './agentIpc';
import { applyVaultEntry, disposePasswordVault, lockPasswordVault, readVaultRef, registerPasswordVaultIpc, vaultSecretForLink } from './passwordVaultIpc';
import { pgpKeyLink, sshKeyLink } from '../shared/passwordVault';
import { PgpKeyring } from './pgpKeyring';
import { registerPgpIpc } from './pgpIpc';
import { loadPolicy } from './policy';
import { applySessionPolicy, sessionBlocked, stripTreePasswords } from '../shared/policy';
import { KIOSK_ACTIONS, itemAllowed, type CustomMenuItem } from '../shared/customMenu';
import { parseCliArgs } from '../shared/cliArgs';
import { Cli } from './cli';
import { terminalIo } from './cliTerminal';
import { RemoteFs, TransferQueue, type FileBackend, listLocal, localMkdir, localRemove, localRename, localRoots } from './fileOps';
import { SshConnection } from './sshConnection';
import { Tn3270Connection } from './tn3270Connection';
import type { PrintJob } from './connection';
import { FtpConnection } from './ftpConnection';
import { addTranslations, resolveLanguage, translate, translateMenuLabel, type Language } from '../shared/i18n';
import { ExtensionStore } from './extensionStore';
import { EXTENSION_FILE_EXT, extensionCommandKey, parseExtension, type ExtensionMenu, type ExtensionPackage, type ExtensionUpdateOffer, type InstalledExtension, type StagedExtension } from '../shared/extensions';
import type { IndFileOptions } from '../shared/indFile';
import { isSafeName, type TransferRequest } from '../shared/sftp';
import type { LaunchPayload, Result, ScriptConnectRequest } from '../shared/api';
import { LAUNCH_HELP, parseLaunchArgs } from '../shared/launchArgs';
import { SessionLogger } from './sessionLogger';
import { ScriptRun } from './scriptRunner';
import { sshCatalog } from './sshCatalog';
import { LockPassword } from './lockPassword';
import { notesZip, safeFileName } from './notesExport';
import { readNotesFile, type ImportedNotes } from './notesImport';
import { NotesStore, lockedItems } from './notesStore';
import { MAX_UNPACKED } from './zipReader';
import { attachNotesWindow, focusedAppWindow, mainWindow, notesWindowFocused, notesWindowOptions, registerNotesWindowIpc, setQuitting } from './notesWindow';
import type { ExportChoices, NotesTree } from '../shared/notes';
import { checkForUpdates, installerUpdateChoice, type ExtensionStepResult, type UpdateOffer } from './updater';
import { findExtensionUpdates, releaseExtensionFiles } from './extensionUpdates';
import { chooseDataDir } from '../shared/portable';
import { cleanMenuLabel, type HelpCommand } from '../shared/helpSearch';
import { menuHelp } from '../shared/optionHelp';
import { LARP_SCHEME_ID } from '../shared/themes';
import { LARP_SPEEDS, larpSpeed } from '../shared/larp';
import { runSftpOp, type ScriptSftpOp } from './scriptSftp';
import { ScriptRecorder } from '../shared/scriptRecorder';
import { LoginStore, SettingsStore, WorkspaceStore } from './settingsStore';
import { stripSecrets, type Workspace } from '../shared/terminalPrefs';
import { PassphraseCache } from './keyAgent';
import { installPublicKey } from './keyInstall';
import { PassphraseError, isPpk, publicLine, readPpk, writeOpenSshKey } from './ppk';
import { applyLogin, type SavedLogin } from '../shared/logins';
import { DEFAULT_LOG, expandLogPath, splitArgs, type AppSettings } from '../shared/productivity';
import { buildExport, mergeLogins, mergeSchemes, mergeSettings, parseExport, parseSshConfig, reidentify, remapSchemes } from '../shared/importExport';
import { addFolder, listSessions } from '../shared/tree';
import { TransferController, type TransferAction } from './transfers';
import { TftpServer, type TftpLogEntry } from './tftpServer';
import { CardSession, findLibrary } from './pkcs11';
import type { TftpConfig } from '../shared/api';
import { LogonRunner } from '../shared/sessionTools';
import { SecretVault, mapSecrets, type VaultFile } from './vault';
import { PT_APP_ID, PairingStore, findPacketTracer, installAt, makePta, manifestXml, newKey } from './packetTracerPairing';
import { packetTracerDevices, packetTracerRename } from './packetTracerConnection';
import type { PtmpCredentials } from './ptmp';

const APP_NAME = 'Key’s Gate';
app.setName(APP_NAME);
// The settings folder keeps a plain name rather than the display name.
app.setPath('userData', join(app.getPath('appData'), 'KeysGate'));

/** Headless command line: `keysgate --cli <command>`. No window opens. */
const cliIndex = process.argv.indexOf('--cli');
const cliMode = cliIndex >= 0;
/** Machine-wide admin policy, read once at startup. */
const loadedPolicy = loadPolicy();
const policy = loadedPolicy.policy;
for (const p of loadedPolicy.problems) console.error(`Policy file not used: ${p}`);
/** Kiosk mode: from the policy, the --kiosk switch, or the user's own setting (--no-kiosk skips that). */
function kioskMode(): boolean {
  if (policy.kiosk || process.argv.includes('--kiosk')) return true;
  return !process.argv.includes('--no-kiosk') && !!settings?.load().custom.kiosk;
}

let sessions: SessionStore;
let knownHosts: KnownHostsStore;
let settings: SettingsStore;
let logins: LoginStore;
let workspaces: WorkspaceStore;
const passphrases = new PassphraseCache();
/** The app's own SSH agent; keys live in memory only. */
const agent = new BuiltinAgent();
/** PuTTY key files picked in the import dialog, waiting for their passphrase. */
const pendingPpk = new Map<string, string>();
const loggers = new Map<string, SessionLogger>();
const scripts = new Map<string, ScriptRun>();
const recorders = new Map<string, ScriptRecorder>();
/** The window each running script belongs to; it sees output from every tab there. */
const scriptOwners = new WeakMap<ScriptRun, WebContents>();
const connections = new Map<string, { conn: Connection; owner: WebContents; session: SessionConfig }>();
const pending = new Map<string, (answer: unknown) => void>();
const sftpState = new Map<string, { fs: FileBackend; queue: TransferQueue }>();
/** ZMODEM / XMODEM / YMODEM state for each terminal connection. */
const transfers = new Map<string, TransferController>();
/** Logon actions still waiting for their prompts. */
const logons = new Map<string, LogonRunner>();

function downloadDir(): string {
  return settings.load().transfer.downloadDir || app.getPath('downloads');
}

function transferFor(id: string, conn: Connection, owner: WebContents, deliver: (id: string, data: Uint8Array) => void): TransferController {
  return new TransferController({ toTerminal: (b) => deliver(id, b), write: (b) => conn.writeBytes(b) }, {
    downloadDir,
    zmodemAuto: () => settings.load().transfer.zmodemAuto,
    pickUploads: async () => {
      const win = BrowserWindow.fromWebContents(owner);
      if (!win) return null;
      const r = await dialog.showOpenDialog(win, { title: 'Choose files to upload with ZMODEM', properties: ['openFile', 'multiSelections'] });
      return r.canceled ? null : r.filePaths;
    },
    finished: (s) => { if (!owner.isDestroyed()) owner.send('transfer:done', id, s); },
  });
}

async function wrap<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function sftpFor(id: string): { fs: FileBackend; queue: TransferQueue } {
  const cached = sftpState.get(id);
  if (cached) return cached;
  const entry = connections.get(id);
  const sftp = entry?.conn instanceof SshConnection ? entry.conn.sftp : null;
  const fs: FileBackend | null = sftp ? new RemoteFs(sftp) : entry?.conn instanceof FtpConnection ? entry.conn.fs : null;
  if (!entry || !fs) throw new Error('The file session is not connected.');
  const owner = entry.owner;
  const queue = new TransferQueue(id, fs, (p) => { if (!owner.isDestroyed()) owner.send('sftp:progress', p); });
  const state = { fs, queue };
  sftpState.set(id, state);
  return state;
}

function ask<T, P extends { requestId: string } = { requestId: string }>(owner: WebContents, channel: string, payload: P): Promise<T> {
  return new Promise((resolve) => {
    pending.set(payload.requestId, resolve as (a: unknown) => void);
    owner.send(channel, payload);
  });
}

// ---------- Packet Tracer pairing ----------

let ptPairing: PairingStore;

/** Where the user showed us Packet Tracer, when it isn't where we look by ourselves. */
const ptLocationFile = () => join(app.getPath('userData'), 'packet-tracer-location.json');
function ptRemembered(): string | null {
  try { return (JSON.parse(readFileSync(ptLocationFile(), 'utf8')) as { path?: string }).path ?? null; } catch { return null; }
}
const ptInstall = () => findPacketTracer(process.env, process.platform, existsSync, (d) => readdirSync(d), ptRemembered())[0];

function packetTracerCredentials(): PtmpCredentials | null {
  const r = ptPairing?.load();
  const key = r ? vault.decrypt(r.encryptedKey) : null;
  return r && key ? { appId: r.appId, key, ptVersion: r.ptVersion } : null;
}

/** Makes (or remakes) the registration file for Packet Tracer and shows it in its folder. */
async function pairPacketTracer(): Promise<{ ok: true; ptaPath: string; version: string } | { ok: false; error: string }> {
  const install = ptInstall();
  if (!install) return { ok: false, error: 'Packet Tracer was not found on this computer. If it is installed, click Locate Packet Tracer and pick it.' };
  const old = ptPairing.load();
  const key = (old && vault.decrypt(old.encryptedKey)) || newKey();
  const encryptedKey = vault.encrypt(key);
  if (!encryptedKey) return { ok: false, error: vault.locked ? 'Unlock your saved passwords first (Tools > Master Password).' : 'This system has no keychain available, so the pairing key cannot be saved securely.' };
  const dir = join(app.getPath('userData'), 'packet-tracer');
  mkdirSync(dir, { recursive: true });
  const ptaPath = join(dir, 'KeysGate.pta');
  try {
    await makePta(install.meta, manifestXml({ appId: PT_APP_ID, key, ptVersion: install.version, appVersion: app.getVersion(), executable: process.execPath }), ptaPath);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  ptPairing.save({ appId: PT_APP_ID, encryptedKey, ptaPath, ptVersion: install.version, pairedAt: new Date().toISOString() });
  return { ok: true, ptaPath, version: install.version };
}

function decryptSecret(enc: string): string | null {
  const fromPasswordVault = readVaultRef(enc);
  if (fromPasswordVault !== undefined) return fromPasswordVault; // null: the password vault is locked
  return vault.decrypt(enc); // null: locked, saved on another computer, or damaged
}

// ---------- master password ----------

let vault: SecretVault;
let lockPassword: LockPassword;
let notes: NotesStore;
let vaultPath: string;
let pgpKeyring: PgpKeyring;

function loadVault(): SecretVault {
  let file: VaultFile | null = null;
  try {
    if (existsSync(vaultPath)) file = JSON.parse(readFileSync(vaultPath, 'utf8')) as VaultFile;
  } catch { /* unreadable: treat as none */ }
  return new SecretVault({
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (s) => safeStorage.encryptString(s),
    decrypt: (b) => safeStorage.decryptString(b),
  }, file);
}

/** Sets, changes or removes the master password and re-encrypts every saved secret. */
function setMasterPassword(current: string | null, next: string | null): { dropped: number } {
  if (vault.locked && !(current !== null && vault.unlock(current))) throw new Error('The current master password is wrong.');
  const tree = sessions.load();
  const loginList = logins.load();
  const appSettings = settings.load();
  let newTree = tree, newLogins = loginList, newSettings = appSettings;
  const r = vault.setMaster(next, (convert) => {
    newTree = mapSecrets(tree, convert);
    newLogins = mapSecrets(loginList, convert);
    newSettings = mapSecrets(appSettings, convert);
    pgpKeyring.reencrypt(convert);
  });
  sessions.save(newTree);
  logins.save(newLogins);
  settings.save(newSettings);
  if (r.file) writeFileSync(vaultPath, JSON.stringify(r.file, null, 2), { mode: 0o600 });
  else if (existsSync(vaultPath)) unlinkSync(vaultPath);
  return { dropped: r.dropped };
}

/** Sessions using a character encoding other than UTF-8. */
const transcoders = new Map<string, (data: Uint8Array) => Uint8Array>();
const hostDelivery = new WeakMap<WebContents, (id: string, data: Uint8Array) => void>();

function hostFor(owner: WebContents): ConnectionHost {
  const send = (channel: string, ...args: unknown[]) => {
    if (!owner.isDestroyed()) owner.send(channel, ...args);
  };
  const deliver = (id: string, raw: Uint8Array) => {
    const data = transcoders.get(id)?.(raw) ?? raw;
    send('conn:data', id, data);
    loggers.get(id)?.write(data);
    for (const run of scripts.values()) if (scriptOwners.get(run) === owner) run.feed(data, id);
    logons.get(id)?.feed(data);
    recorders.get(id)?.onOutput(data);
  };
  hostDelivery.set(owner, deliver);
  return {
    knownHosts: () => knownHosts.all(),
    trustHostKey: (h, p, t, f, k) => knownHosts.trust(h, p, t, f, k),
    askHostKey: async (prompt) => {
      const changed = !!prompt.previousFingerprint;
      if (policy.strictHostKeys || (changed && policy.blockChangedHostKeys)) {
        const where = prompt.port === 22 ? prompt.host : `${prompt.host}:${prompt.port}`;
        const why = changed ? `The host key for ${where} has changed, and your administrator does not allow accepting changed keys.` : `The host key for ${where} is not trusted, and your administrator only allows trusted keys.`;
        for (const [id, c] of connections) if (c.owner === owner && c.session.host === prompt.host) deliver(id, Buffer.from(`\x1b[31m${why}\x1b[0m\r\n`));
        return 'reject';
      }
      return ask<HostKeyDecision>(owner, 'prompt:host-key', prompt);
    },
    askCredentials: (prompt) => ask<string[] | null>(owner, 'prompt:credentials', prompt),
    decryptPassword: (enc) => decryptSecret(enc),
    resolveSession: (id) => {
      const s = listSessions(sessions.load().root).find((x) => x.id === id);
      return s && withLogin(s);
    },
    builtinAgent: () => agent,
    agentMode: () => settings.load().agent.mode,
    keyUsed: (key, path) => {
      const a = settings.load().agent;
      if (!a.addOnLogin || agent.has(key.getPublicSSH())) return;
      try { agent.add(key, { source: path, lifetimeMinutes: a.lifetimeMinutes, confirm: a.confirm }); } catch { /* key type the agent can't hold */ }
    },
    cachedPassphrase: (path) => passphrases.get(path) ?? vaultSecretForLink(sshKeyLink(path)),
    rememberPassphrase: (path, pass) => passphrases.set(path, pass),
    onPrintJob: (id, job) => printJob(owner, connections.get(id)?.session, job),
    packetTracerCredentials: () => packetTracerCredentials(),
    onData: (id, data) => {
      const t = transfers.get(id);
      if (t) t.incoming(data);
      else deliver(id, data);
    },
    onInfo: (id, info) => send('conn:info', id, info),
    onStatus: (id, status, message) => {
      send('conn:status', id, status, message);
      const session = connections.get(id)?.session;
      if (status === 'connected' && session?.logging?.auto && !(connections.get(id)?.conn instanceof SshConnection && (connections.get(id)!.conn as SshConnection).sftp)) {
        const r = startLogger(id, session, (now) => defaultLogPath(session, now));
        send('log:status', id, r.ok ? r.value : null, r.ok ? undefined : r.error);
      }
      if (status === 'connected' && session?.logonActions?.length && !(connections.get(id)?.conn as SshConnection | undefined)?.sftp) {
        logons.get(id)?.stop();
        const runner = new LogonRunner(session.logonActions, {
          send: (text) => connections.get(id)?.conn.write(text),
          decrypt: (enc) => decryptSecret(enc),
          done: (error) => {
            if (logons.get(id) === runner) logons.delete(id);
            if (error) deliver(id, Buffer.from(`\r\n\x1b[33m${error}\x1b[0m\r\n`));
          },
        });
        logons.set(id, runner);
        runner.start();
      }
      if (status === 'connected' && session?.logonScript && !(connections.get(id)?.conn as SshConnection | undefined)?.sftp) {
        const r = startScript(id, session.logonScript, splitArgs(session.logonScriptArgs));
        if (!r.ok) send('script:status', id, basename(session.logonScript), 'error', r.error);
      }
      if (status === 'disconnected' || status === 'error') {
        scripts.get(id)?.stop('The session disconnected.');
        for (const run of scripts.values()) run.connectionClosed(id);
        if (loggers.has(id)) { stopLogger(id); send('log:status', id, null); }
        connections.delete(id);
        transcoders.delete(id);
        logons.get(id)?.stop();
        logons.delete(id); // a recording stays until saved, so typing `exit` doesn't lose it
        transfers.get(id)?.dispose();
        transfers.delete(id);
        sftpState.get(id)?.queue.cancelAll();
        sftpState.delete(id);
      }
    },
  };
}

/** Fills in username, password and key from the session's saved login and password vault entry, if any. */
function withLogin(session: SessionConfig): SessionConfig {
  return applyVaultEntry(applyLogin(session, logins.load()));
}

/** Picks a file name in dir that is not taken yet: name, name-2, name-3... */
function freeName(dir: string, name: string): string {
  let candidate = join(dir, name);
  for (let i = 2; existsSync(candidate) || existsSync(`${candidate}.pub`); i++) candidate = join(dir, `${name}-${i}`);
  return candidate;
}

/** Converts a PuTTY key to an OpenSSH key in the app's key folder, keeping the same passphrase. */
async function importPpk(text: string, srcName: string, destDir: string, passphrase = ''): Promise<import('../shared/types').KeyInfo> {
  const key = await readPpk(text, passphrase);
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const dest = freeName(destDir, srcName.replace(/\.ppk$/i, '') || 'putty-key');
  writeFileSync(dest, writeOpenSshKey(key, passphrase), { mode: 0o600, flag: 'wx' });
  writeFileSync(`${dest}.pub`, publicLine(key) + '\n', { mode: 0o644, flag: 'wx' });
  const info = listKeys([destDir]).find((k) => k.path === dest);
  if (!info) throw new Error('The converted key could not be read back.');
  return info;
}

function newId(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

function logDir(): string {
  // A portable copy keeps its logs with its settings.
  if (isPortable) return join(app.getPath('userData'), 'Logs');
  return join(app.getPath('documents'), 'KeysGate Logs');
}

function defaultLogPath(session: SessionConfig, now = new Date()): string {
  const template = session.logging?.pathTemplate || DEFAULT_LOG.pathTemplate;
  const expanded = expandLogPath(template, session.name, session.host || session.serial?.path || '', now);
  return isAbsolute(expanded) ? expanded : join(logDir(), expanded);
}

function startLogger(id: string, session: SessionConfig, path: string | ((now: Date) => string)): Result<string> {
  try {
    stopLogger(id);
    const opts = { ...DEFAULT_LOG, ...session.logging };
    // A file picked in the dialog stays fixed; the session's file name pattern can move on at midnight.
    const logger = new SessionLogger(path, { ...opts, sessionName: session.name, host: session.host || session.serial?.path || '' });
    loggers.set(id, logger);
    return { ok: true, value: logger.path };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function startScript(id: string, path: string, args: string[] = []): Result<string> {
  const entry = connections.get(id);
  if (!entry) return { ok: false, error: 'Not connected.' };
  if (scripts.has(id)) return { ok: false, error: 'A script is already running in this session.' };
  if (policy.disableScripts) return { ok: false, error: 'Scripts are turned off by your administrator.' };
  let code: string;
  try {
    code = readFileSync(path, 'utf8');
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const name = basename(path);
  const owner = entry.owner;
  const send = (channel: string, ...args: unknown[]) => { if (!owner.isDestroyed()) owner.send(channel, ...args); };
  const s = entry.session;
  const inWindow = (cid: string) => { const c = connections.get(cid); return c && c.owner === owner && !(c.conn instanceof SshConnection && c.conn.sftp) ? c : undefined; };
  const run = new ScriptRun(name, code, { name: s.name, host: s.host, protocol: s.protocol, username: s.username }, {
    send: (text, cid = id) => { const c = inWindow(cid); if (!c) return false; c.conn.write(text); return true; },
    tabs: () => [...connections.entries()].filter(([cid]) => inWindow(cid)).map(([cid, c]) => ({ id: cid, name: c.session.name, host: c.session.host, protocol: c.session.protocol, connected: true })),
    connect: async (target, timeoutMs) => {
      const r = await ask<{ id?: string; error?: string }, ScriptConnectRequest>(owner, 'script:connect', { requestId: randomUUID(), target, timeoutMs });
      if (!r.id) throw new Error(r.error || `Could not connect to ${target}.`);
      return r.id;
    },
    disconnect: (cid) => inWindow(cid)?.conn.close(),
    sftp: async (op, args, cid = id) => {
      const c = inWindow(cid);
      if (!c) throw new Error('That tab is not connected.');
      if (!(c.conn instanceof SshConnection)) throw new Error('SFTP needs an SSH2 session.');
      return runSftpOp(await c.conn.sftpChannel(), op as ScriptSftpOp, args);
    },
    clipboardRead: () => clipboard.readText(),
    clipboardWrite: (text) => clipboard.writeText(text),
    prompt: async (message, secret) => {
      const answers = await hostFor(owner).askCredentials({ requestId: randomUUID(), connectionId: id, title: `Script: ${name}`, instructions: message, prompts: [{ prompt: 'Answer', echo: !secret }] });
      return answers ? answers[0] : null;
    },
    messageBox: async (message, title) => {
      const win = BrowserWindow.fromWebContents(owner);
      const opts = { type: 'info' as const, title, message: title, detail: message, buttons: ['OK'] };
      await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
    },
    confirm: async (message, title) => {
      const win = BrowserWindow.fromWebContents(owner);
      const opts = { type: 'question' as const, title, message: title, detail: message, buttons: ['Yes', 'No'], defaultId: 0, cancelId: 1 };
      const r = await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
      return r.response === 0;
    },
    chooseFile: async (o) => {
      const win = BrowserWindow.fromWebContents(owner);
      const filters = o.extensions?.length ? [{ name: o.extensions.join(', '), extensions: o.extensions }, { name: 'All files', extensions: ['*'] }] : undefined;
      if (o.save) {
        const opts = { title: o.title || `Script: ${name}`, defaultPath: o.defaultPath, filters };
        const r = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts));
        return r.canceled || !r.filePath ? null : r.filePath;
      }
      const opts = { title: o.title || `Script: ${name}`, defaultPath: o.defaultPath, filters, properties: [o.folder ? 'openDirectory' as const : 'openFile' as const] };
      const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
    log: (line) => send('script:log', id, line),
    done: (error) => {
      scripts.delete(id);
      send('script:status', id, name, error ? 'error' : 'done', error);
    },
  }, id, path, args);
  scriptOwners.set(run, owner);
  scripts.set(id, run);
  send('script:status', id, name, 'running');
  return { ok: true, value: name };
}

function stopLogger(id: string): void {
  const l = loggers.get(id);
  loggers.delete(id);
  void l?.close();
}

function registerIpc(): void {
  ipcMain.handle('settings:export', async (e) => wrap(async () => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showSaveDialog(win, {
      title: 'Export sessions and settings',
      defaultPath: join(app.getPath('documents'), `keysgate-export-${new Date().toISOString().slice(0, 10)}.json`),
      filters: [{ name: 'Key’s Gate export', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(r.filePath, JSON.stringify(buildExport(sessions.load(), settings.load(), new Date(), logins.load()), null, 2), { mode: 0o600 });
    return r.filePath;
  }));
  ipcMain.handle('settings:import', async (e) => wrap(async () => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Import sessions and settings', filters: [{ name: 'Key’s Gate export', extensions: ['json'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    const file = parseExport(JSON.parse(readFileSync(r.filePaths[0], 'utf8')));
    const tree = sessions.load();
    const folder = addFolder(tree, tree.root.id, newId('f'), `Imported ${new Date().toISOString().slice(0, 10)}`);
    folder.children = reidentify(file.sessions.root, newId);
    const current = settings.load();
    remapSchemes(folder.children, mergeSchemes(current, file.settings).ids);
    logins.save(mergeLogins(logins.load(), file.logins ?? [], folder.children, newId));
    sessions.save(tree);
    settings.save(mergeSettings(current, file.settings));
    return { sessions: listSessions(folder).length };
  }));
  ipcMain.handle('ssh-config:import', async (e) => wrap(async () => {
    let path = join(app.getPath('home'), '.ssh', 'config');
    if (!existsSync(path)) {
      const win = BrowserWindow.fromWebContents(e.sender)!;
      const r = await dialog.showOpenDialog(win, { title: 'Choose an OpenSSH config file', defaultPath: join(app.getPath('home'), '.ssh'), properties: ['openFile', 'showHiddenFiles'] });
      if (r.canceled) return null;
      path = r.filePaths[0];
    }
    const home = app.getPath('home');
    const found = parseSshConfig(readFileSync(path, 'utf8'), newId, sshCatalog()).map((sess) => ({
      ...sess,
      privateKeyPath: sess.privateKeyPath?.replace(/^~(?=$|[\/])/, home),
    }));
    if (!found.length) return { sessions: 0, path };
    const tree = sessions.load();
    const folder = addFolder(tree, tree.root.id, newId('f'), 'OpenSSH config');
    folder.children = found.map((sess) => ({ type: 'session' as const, id: sess.id, session: sess }));
    sessions.save(tree);
    return { sessions: found.length, path };
  }));
  ipcMain.handle('settings:load', () => (policy.disableUpdateCheck ? { ...settings.load(), checkUpdates: false } : settings.load()));
  ipcMain.handle('settings:save', (_e, value: AppSettings) => {
    // The Default Session can hold a password too.
    const noPasswords = policy.disableSavedPasswords && value.defaultSession;
    // The window's copy may be older than the password vault's own record of the file last opened.
    const { lastFile, lastKeyFile } = settings.load().passwordVault;
    value = { ...value, passwordVault: { ...value.passwordVault, lastFile, lastKeyFile } };
    settings.save(noPasswords ? { ...value, defaultSession: stripSecrets(value.defaultSession!) } : value);
    refreshTray();
    passphrases.setLifetime(settings.load().passphraseCacheMinutes);
    buildMenu(); // Alt-as-Meta or the custom menu may have changed
  });
  ipcMain.handle('workspaces:load', () => workspaces.load());
  ipcMain.handle('workspaces:save', (_e, list: Workspace[]) => workspaces.save(list.map((w) => ({
    ...w, tabs: w.tabs.map((t) => (t.session ? { ...t, session: stripSecrets(t.session) } : t)),
  }))));
  ipcMain.handle('logins:load', () => logins.load());
  ipcMain.handle('logins:save', (_e, value: SavedLogin[]) => logins.save(policy.disableSavedPasswords ? value.map((l) => ({ ...l, encryptedPassword: undefined })) : value));
  ipcMain.handle('keys:forget-passphrases', () => { const n = passphrases.size; passphrases.clear(); return n; });
  ipcMain.handle('keys:install', async (e, session: SessionConfig, publicKey: string) => {
    if (session.protocol !== 'ssh2') return { ok: false, error: 'Keys can only be installed over SSH2.' };
    const id = randomUUID();
    const base = hostFor(e.sender);
    return new Promise((resolve) => {
      let conn: SshConnection;
      const host: ConnectionHost = {
        ...base,
        onData: () => {},
        onStatus: (_id, status, message) => {
          if (status === 'connected' && conn.sftp) {
            installPublicKey(conn.sftp, publicKey).then(
              (r) => resolve({ ok: true, value: r }),
              (err: Error) => resolve({ ok: false, error: err.message }),
            ).finally(() => conn.close());
          } else if (status === 'error') resolve({ ok: false, error: message ?? 'Could not connect.' });
          else if (status === 'disconnected') resolve({ ok: false, error: 'The connection was closed.' });
        },
      };
      conn = new SshConnection(id, { ...withLogin(session), forwards: undefined }, host, undefined, 'sftp');
      conn.connect();
    });
  });
  ipcMain.handle('log:start', async (e, id: string) => {
    const entry = connections.get(id);
    if (!entry) return { ok: false, error: 'Not connected.' };
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showSaveDialog(win, {
      title: 'Log session to file',
      defaultPath: defaultLogPath(entry.session),
      filters: [{ name: 'Log files', extensions: ['log', 'txt'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePath) return null;
    return startLogger(id, entry.session, r.filePath);
  });
  ipcMain.handle('script:run', async (e, id: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Run script', filters: [{ name: 'Scripts', extensions: ['js', 'mjs', 'py'] }, { name: 'JavaScript', extensions: ['js', 'mjs'] }, { name: 'Python', extensions: ['py'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    return startScript(id, r.filePaths[0]);
  });
  ipcMain.on('script:stop', (_e, id: string) => scripts.get(id)?.stop());
  ipcMain.handle('script:run-file', (_e, id: string, path: string, args?: unknown) => startScript(id, path, Array.isArray(args) ? args.map(String) : []));
  ipcMain.handle('dialog:script-file', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Choose a script', filters: [{ name: 'Scripts', extensions: ['js', 'mjs', 'py'] }, { name: 'JavaScript', extensions: ['js', 'mjs'] }, { name: 'Python', extensions: ['py'] }, { name: 'All files', extensions: ['*'] }], properties: ['openFile'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('record:start', (_e, id: string) => {
    const entry = connections.get(id);
    if (!entry) return false;
    recorders.set(id, new ScriptRecorder(entry.session.name || entry.session.host));
    return true;
  });
  ipcMain.handle('record:stop', (e, id: string) => wrap(async () => {
    const rec = recorders.get(id);
    recorders.delete(id);
    if (!rec) return null;
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const safe = rec.sessionName.replace(/[^\w.-]+/g, '_') || 'session';
    const r = await dialog.showSaveDialog(win, { title: 'Save recorded script', defaultPath: join(app.getPath('documents'), `${safe}-recorded.js`), filters: [{ name: 'JavaScript', extensions: ['js'] }] });
    if (r.canceled || !r.filePath) return null;
    writeFileSync(r.filePath, rec.toScript());
    return r.filePath;
  }));
  ipcMain.handle('log:stop', (_e, id: string) => stopLogger(id));
  ipcMain.handle('log:pause', (_e, id: string, paused: boolean) => {
    const l = loggers.get(id);
    if (!l) return false;
    l.paused = paused;
    return true;
  });

  ipcMain.handle('sessions:load', () => sessions.load());
  ipcMain.handle('sessions:save', (_e, tree: SessionTree) => { sessions.save(policy.disableSavedPasswords ? stripTreePasswords(tree) : tree); refreshTray(); });
  ipcMain.handle('policy:get', () => ({ policy, sources: loadedPolicy.sources, kiosk: kioskMode() }));
  ipcMain.handle('secret:encrypt', (_e, plain: string) => vault.encrypt(plain));
  ipcMain.handle('links:register', () => registerLinkHandler());
  ipcMain.handle('lock:status', () => ({ hasPassword: vault.hasMaster || lockPassword.isSet, usesMaster: vault.hasMaster }));
  ipcMain.handle('lock:set', (_e, password: string) => wrap(() => {
    if (vault.hasMaster) throw new Error('Key’s Gate unlocks with your master password.');
    if (lockPassword.isSet) throw new Error('A lock password is already set.');
    lockPassword.set(password);
  }));
  ipcMain.handle('lock:change', (_e, current: string | null, next: string | null) => wrap(() => {
    if (vault.hasMaster) throw new Error('Key’s Gate unlocks with your master password.');
    lockPassword.change(current, next);
  }));
  ipcMain.handle('notes:load', () => notes.view());
  ipcMain.handle('notes:save', (_e, tree: NotesTree) => wrap(() => notes.save(tree)));
  ipcMain.handle('notes:protect', (_e, tree: NotesTree, folderId: string, password: string) => wrap(() => notes.protect(tree, folderId, password)));
  ipcMain.handle('notes:unlock', (_e, tree: NotesTree, folderId: string, password: string) => notes.unlock(tree, folderId, password));
  ipcMain.handle('notes:unprotect', (_e, tree: NotesTree, folderId: string, password: string) => notes.unprotect(tree, folderId, password));
  ipcMain.handle('notes:lock', (_e, tree: NotesTree | null, folderId?: string) => wrap(() => notes.lock(tree, folderId)));
  ipcMain.handle('notes:export', async (_e, tree: NotesTree, ids: string[], choices: ExportChoices, name: string | null) => {
    try {
      const lang = uiLanguage();
      const r = notes.collect(tree, ids, choices);
      if (!r.ok) return r;
      if (!r.items.length) throw new Error('There is nothing to export.');
      const zip = notesZip(r.items, (s) => translate(lang, s), lang);
      const d = new Date();
      const day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
      const opts = {
        title: translate(lang, 'Export Notes'),
        defaultPath: join(downloadDir(), `${name ? safeFileName(name) : `${translate(lang, 'Notes')} ${day}`}.zip`),
        filters: [{ name: 'Zip', extensions: ['zip'] }],
      };
      const win = focusedAppWindow();
      const pick = await (win ? dialog.showSaveDialog(win, opts) : dialog.showSaveDialog(opts));
      if (pick.canceled || !pick.filePath) return { ok: true, path: null };
      writeFileSync(pick.filePath, zip);
      return { ok: true, path: pick.filePath };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  let importing: ImportedNotes | null = null;
  ipcMain.handle('notes:import-open', () => wrap(async () => {
    importing = null;
    const lang = uiLanguage();
    const opts = {
      title: translate(lang, 'Import Notes'), defaultPath: downloadDir(), properties: ['openFile'] as 'openFile'[],
      filters: [{ name: translate(lang, 'Exported notes'), extensions: ['zip', 'html'] }, { name: translate(lang, 'All files'), extensions: ['*'] }],
    };
    const win = focusedAppWindow();
    const path = (await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))).filePaths[0];
    if (!path) return null;
    if (statSync(path).size > MAX_UNPACKED) throw new Error('That file is too large to import.');
    importing = readNotesFile(basename(path), readFileSync(path));
    return { file: basename(path), locked: lockedItems(importing.items).map(({ name, id }) => ({ name, id })), skipped: importing.skipped };
  }));
  ipcMain.handle('notes:import', (_e, tree: NotesTree, folderId: string, passwords: (string | null)[]) => {
    try {
      if (!importing) throw new Error('Choose the file again.');
      const r = notes.importItems(tree, folderId, importing.items, passwords, translate(uiLanguage(), '(imported)'));
      if (r.ok) importing = null;
      return r;
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  ipcMain.handle('lock:verify', (_e, password: string) => lockPassword.verify(password, vault.hasMaster ? (p) => vault.verify(p) : undefined));
  ipcMain.handle('print:text', (e, title: string, pages: string[]) => wrap(() => printText(BrowserWindow.fromWebContents(e.sender), title, pages)));
  ipcMain.handle('pkcs11:list', (_e, library: string, token: string) => wrap(() => {
    const lib = findLibrary(library);
    if (!lib) throw new Error('No PKCS#11 library was found. Install OpenSC or your card vendor\'s middleware, or enter the library path.');
    const card = CardSession.open(lib, token || undefined);
    try {
      return { library: lib, tokenLabel: card.tokenLabel, keys: card.publicKeys().map(({ label, type, openssh }) => ({ label, type, openssh })) };
    } finally {
      card.close();
    }
  }));
  ipcMain.handle('tftp:status', () => ({ running: !!tftp?.running, port: tftp?.boundPort ?? 0, config: tftpConfig(), log: tftpLog }));
  ipcMain.handle('tftp:start', (_e, config: TftpConfig) => wrap(async () => {
    tftp?.stop();
    tftp = null;
    writeFileSync(tftpConfigPath(), JSON.stringify(config, null, 2));
    const server = new TftpServer({ ...config, root: config.root || downloadDir() }, (entry) => {
      tftpLog.push(entry);
      if (tftpLog.length > 300) tftpLog.splice(0, tftpLog.length - 300);
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('tftp:log', entry, !!tftp?.running);
    });
    const port = await server.start();
    tftp = server;
    return port;
  }));
  ipcMain.handle('tftp:stop', () => { tftp?.stop(); tftp = null; });
  ipcMain.handle('tftp:choose-folder', async (e, current: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts = { title: 'Folder to serve over TFTP', defaultPath: current || downloadDir(), properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : r.filePaths[0] ?? null;
  });
  ipcMain.handle('updates:check', (e, quiet: boolean) => policy.disableUpdateCheck ? undefined : checkForUpdates(BrowserWindow.fromWebContents(e.sender), { quiet, portable: isPortable, extensions: (appOffered, q) => offerExtensionUpdates(BrowserWindow.fromWebContents(e.sender), appOffered, q), offer: windowUpdateOffer(BrowserWindow.fromWebContents(e.sender)) }));
  ipcMain.handle('updates:offer-reply', (_e, id: string, yes: unknown) => {
    const done = updateOffers.get(String(id));
    updateOffers.delete(String(id));
    done?.(yes === true);
  });
  ipcMain.handle('app:data-dir', () => ({ dir: app.getPath('userData'), reason: dataDirChoice?.reason ?? 'default', logs: logDir() }));
  ipcMain.handle('vault:status', () => ({ hasMaster: vault.hasMaster, locked: vault.locked, keychain: safeStorage.isEncryptionAvailable() }));
  ipcMain.handle('vault:unlock', (_e, password: string) => vault.unlock(password));
  ipcMain.handle('vault:lock', () => { vault.lock(); });
  ipcMain.handle('vault:set', (_e, current: string | null, next: string | null) => wrap(() => setMasterPassword(current, next)));
  ipcMain.handle('dialog:key-file', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, {
      title: 'Choose private key',
      defaultPath: join(app.getPath('home'), '.ssh'),
      properties: ['openFile', 'showHiddenFiles'],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  const sshDir = () => join(app.getPath('home'), '.ssh');
  const keyDirs = () => [sshDir(), join(app.getPath('userData'), 'keys')];
  const knownKeyPaths = new Set<string>();
  const remember = <T extends { path: string }>(k: T) => (knownKeyPaths.add(k.path), k);
  ipcMain.handle('keys:list', () => ({ dirs: keyDirs(), defaultDir: sshDir(), keys: listKeys(keyDirs()).map(remember) }));
  ipcMain.handle('keys:generate', (_e, req: GenerateKeyRequest) => {
    try {
      // Only plain file names or absolute paths; names land in ~/.ssh.
      const name = basename(req.path);
      if (!name || name.startsWith('.')) throw new Error('Choose a file name for the key.');
      const path = isAbsolute(req.path) ? req.path : join(sshDir(), name);
      return { key: remember(generateKey({ ...req, path })) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle('keys:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Import private key', defaultPath: sshDir(), properties: ['openFile', 'showHiddenFiles'], filters: [{ name: 'All files', extensions: ['*'] }, { name: 'PuTTY keys', extensions: ['ppk'] }, { name: 'PKCS#12', extensions: ['p12', 'pfx'] }] });
    if (r.canceled) return null;
    const src = r.filePaths[0];
    try {
      if (isPkcs12File(src)) {
        try {
          return { key: remember(importPkcs12(src, '', keyDirs()[1])) };
        } catch (err) {
          if (!(err instanceof Pkcs12PasswordError)) throw err;
        }
        const token = randomUUID();
        pendingPpk.set(token, src);
        return { ppk: { token, name: basename(src), kind: 'p12' } };
      }
      const head = readFileSync(src, 'utf8').slice(0, 64 * 1024);
      if (isPpk(head)) {
        if (/^Encryption: none/m.test(head)) return { key: remember(await importPpk(head, basename(src), keyDirs()[1])) };
        const token = randomUUID();
        pendingPpk.set(token, src);
        return { ppk: { token, name: basename(src) } };
      }
      return { key: remember(importKey(src, keyDirs()[1])) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle('keys:import-ppk', async (_e, token: string, passphrase: string) => {
    const src = pendingPpk.get(token);
    if (!src) return { error: 'Pick the file again.' };
    try {
      if (isPkcs12File(src)) {
        const key = remember(importPkcs12(src, passphrase, keyDirs()[1]));
        pendingPpk.delete(token);
        return { key };
      }
      const key = remember(await importPpk(readFileSync(src, 'utf8'), basename(src), keyDirs()[1], passphrase));
      pendingPpk.delete(token);
      return { key };
    } catch (err) {
      return { error: (err as Error).message, retry: err instanceof PassphraseError || err instanceof Pkcs12PasswordError };
    }
  });
  registerPasswordVaultIpc({
    settings: () => settings.load().passwordVault,
    saveSettings: (next) => settings.save({ ...settings.load(), passwordVault: next }),
    documentsDir: () => app.getPath('documents'),
  });
  // Lock the whole app when the computer's screen locks or it goes to sleep, if the user chose that.
  const lockAppOnSleep = () => {
    if (!settings.load().appLockOnSleep) return;
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('app:auto-lock');
  };
  powerMonitor.on('lock-screen', lockAppOnSleep);
  powerMonitor.on('suspend', lockAppOnSleep);
  registerPgpIpc(() => pgpKeyring, () => vault.locked, (fp) => vaultSecretForLink(pgpKeyLink(fp)));
  registerAgentIpc(agent, {
    agentSettings: () => settings.load().agent,
    isKnownKey: (path) => knownKeyPaths.has(path),
    cachedPassphrase: (path) => passphrases.get(path) ?? vaultSecretForLink(sshKeyLink(path)),
    rememberPassphrase: (path, pass) => passphrases.set(path, pass),
    knownHosts: () => knownHosts,
  });
  ipcMain.on('file:reveal', (_e, path: string) => {
    if (knownKeyPaths.has(path)) shell.showItemInFolder(path);
  });
  ipcMain.handle('serial:list', () => listSerialPorts().catch(() => []));
  ipcMain.handle('pt:status', () => {
    const r = ptPairing.load();
    const install = ptInstall();
    return { paired: !!r, ptaPath: r?.ptaPath ?? null, installed: install ? install.version || 'found' : null };
  });
  ipcMain.handle('pt:pair', () => pairPacketTracer());
  // Packet Tracer in a place we don't look: the user picks it, and it is remembered.
  ipcMain.handle('pt:locate', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const mac = process.platform === 'darwin';
    const opts: Electron.OpenDialogOptions = {
      title: 'Locate Packet Tracer',
      defaultPath: mac ? '/Applications' : process.env.ProgramFiles,
      properties: mac ? ['openFile', 'openDirectory'] : ['openDirectory'],
      ...(mac ? { filters: [{ name: 'Applications', extensions: ['app'] }] } : {}),
    };
    const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const install = installAt(r.filePaths[0]);
    if (!install) return { ok: false, error: 'Packet Tracer’s pairing tool (meta) was not found there. Pick the Packet Tracer app or the folder it is installed in.' };
    writeFileSync(ptLocationFile(), JSON.stringify({ path: r.filePaths[0] }));
    return { ok: true, version: install.version || 'found' };
  });
  ipcMain.handle('pt:show-pta', () => { const r = ptPairing.load(); if (r && existsSync(r.ptaPath)) shell.showItemInFolder(r.ptaPath); });
  ipcMain.handle('pt:devices', async (e, host?: string, port?: number) => {
    const cred = packetTracerCredentials();
    if (!cred) return { ok: false, error: ptPairing.load() ? 'Unlock your saved passwords first (Tools > Master Password).' : 'Pair Key’s Gate with Packet Tracer first.', needsPairing: !ptPairing.load() };
    try {
      const session = newSession({ id: 'pt-list', protocol: 'packettracer', host: host || '127.0.0.1', port: port || 39000 });
      return { ok: true, devices: await packetTracerDevices(session, hostFor(e.sender), cred) };
    } catch (err) {
      const m = (err as Error).message;
      return { ok: false, error: /ECONNREFUSED/.test(m) ? 'Packet Tracer is not answering. Start it and open your network, then try again.' : m, notRunning: /ECONNREFUSED/.test(m) };
    }
  });
  ipcMain.handle('pt:rename', async (e, from: string, to: string) => {
    const cred = packetTracerCredentials();
    if (!cred) return { ok: false, error: ptPairing.load() ? 'Unlock your saved passwords first (Tools > Master Password).' : 'Pair Key’s Gate with Packet Tracer first.' };
    const name = cleanDeviceName(String(to ?? ''));
    if (!name) return { ok: false, error: 'Enter a device name (up to 64 characters).' };
    try {
      const session = newSession({ id: 'pt-rename', protocol: 'packettracer', host: '127.0.0.1', port: 39000 });
      return { ok: true, name: await packetTracerRename(session, hostFor(e.sender), cred, String(from), name) };
    } catch (err) {
      const m = (err as Error).message;
      return { ok: false, error: /ECONNREFUSED/.test(m) ? 'Packet Tracer is not answering. Start it and open your network, then try again.' : m };
    }
  });
  ipcMain.handle('serial:find-baud', (e, path: string, settings: Partial<import('../shared/types').SerialOptions>) =>
    findBaudRate(String(path ?? ''), settings && typeof settings === 'object' ? settings : {}, {
      onTry: (baud, i, n) => { if (!e.sender.isDestroyed()) e.sender.send('serial:find-baud-try', baud, i, n); },
    }).catch((err: Error) => ({ baudRate: null, tries: [], error: err.message })));
  ipcMain.handle('ssh:algorithms', () => sshCatalog());
  ipcMain.handle('shell:list', () => { try { return listShells(); } catch { return []; } });
  registerExtensionIpc();
  ipcMain.handle('help:commands', () => helpCommands.map((c) => c.command));
  ipcMain.handle('help:run', (_e, id: string) => { helpCommands.find((c) => c.command.id === id)?.run(); });
  ipcMain.handle('app:info', () => ({ name: APP_NAME, version: app.getVersion(), platform: process.platform }));

  ipcMain.handle('conn:open', (e, session: SessionConfig, cols: number, rows: number) => {
    const id = randomUUID();
    const host = hostFor(e.sender);
    const blocked = sessionBlocked(session, policy);
    if (blocked) {
      setImmediate(() => host.onStatus(id, 'error', blocked));
      return id;
    }
    session = applySessionPolicy(session, policy);
    const conn = createConnection(id, withLogin(session), host, { cols, rows });
    const decode = textDecoder(session.terminal.encoding);
    if (decode) transcoders.set(id, decode);
    connections.set(id, { conn, owner: e.sender, session });
    transfers.set(id, transferFor(id, conn, e.sender, hostDelivery.get(e.sender)!));
    // Start after the id has reached the renderer, so it can match the first status events.
    setImmediate(() => conn.connect());
    return id;
  });
  ipcMain.handle('sftp:open', (e, session: SessionConfig) => {
    const id = randomUUID();
    const conn = session.protocol === 'ftp'
      ? new FtpConnection(id, withLogin(session), hostFor(e.sender))
      : new SshConnection(id, { ...withLogin(session), forwards: undefined }, hostFor(e.sender), undefined, 'sftp');
    connections.set(id, { conn, owner: e.sender, session });
    conn.connect();
    return id;
  });
  ipcMain.handle('sftp:list', (_e, id: string, path: string) => wrap(() => sftpFor(id).fs.list(path)));
  ipcMain.handle('sftp:mkdir', (_e, id: string, path: string) => wrap(() => sftpFor(id).fs.mkdir(path)));
  ipcMain.handle('sftp:rename', (_e, id: string, from: string, to: string) => wrap(() => sftpFor(id).fs.rename(from, to)));
  ipcMain.handle('sftp:remove', (_e, id: string, path: string) => wrap(() => sftpFor(id).fs.remove(path)));
  ipcMain.handle('sftp:transfer', (_e, id: string, req: TransferRequest) => wrap(() => sftpFor(id).queue.enqueue(req)));
  ipcMain.on('sftp:cancel', (_e, id: string, transferId: string) => sftpState.get(id)?.queue.cancel(transferId));

  ipcMain.handle('local:list', (_e, path: string) => wrap(() => listLocal(path)));
  ipcMain.handle('local:roots', () => localRoots());
  ipcMain.handle('local:mkdir', (_e, path: string) => wrap(() => localMkdir(path)));
  ipcMain.handle('local:rename', (_e, from: string, to: string) => wrap(() => localRename(from, to)));
  ipcMain.handle('local:remove', (_e, path: string) => wrap(() => localRemove(path)));
  ipcMain.handle('local:join', (_e, dir: string, name: string) => {
    if (!isSafeName(name)) throw new Error('Bad file name');
    return join(dir, name);
  });
  ipcMain.handle('local:parent', (_e, path: string) => dirname(path));

  ipcMain.on('conn:write', (_e, id: string, data: string) => {
    if (transfers.get(id)?.userInput(data)) return;
    recorders.get(id)?.onInput(data);
    connections.get(id)?.conn.write(data);
  });
  ipcMain.handle('conn:break', (_e, id: string) => {
    const conn = connections.get(id)?.conn;
    if (!conn) return 'Not connected.';
    return conn.sendBreak ? conn.sendBreak() : 'This connection type has no break signal.';
  });
  ipcMain.handle('transfer:start', (e, id: string, action: TransferAction) => wrap(() => startTransfer(e.sender, id, action)));
  ipcMain.handle('transfer:cancel', (_e, id: string) => {
    const c = connections.get(id)?.conn;
    if (c instanceof Tn3270Connection && c.cancelIndFile()) return true;
    return transfers.get(id)?.cancel() ?? false;
  });
  ipcMain.handle('tn3270:transfer', (e, id: string, o: IndFileOptions) => wrap(() => startIndFile(e.sender, id, o)));
  ipcMain.on('transfer:open-folder', () => { const d = downloadDir(); mkdirSync(d, { recursive: true }); void shell.openPath(d); });
  ipcMain.on('conn:resize', (_e, id: string, cols: number, rows: number) => connections.get(id)?.conn.resize(cols, rows));
  ipcMain.on('conn:close', (_e, id: string) => connections.get(id)?.conn.close());

  const answer = (_e: unknown, requestId: string, value: unknown) => {
    pending.get(requestId)?.(value);
    pending.delete(requestId);
  };
  ipcMain.on('prompt:host-key-answer', answer);
  ipcMain.on('prompt:credentials-answer', answer);
  ipcMain.on('script:connect-answer', answer);
}

/** Prints text pages from a hidden window, through the system print dialog. */
/** A job from a TN3270 printer session: printed on the default printer, or saved as text. */
async function printJob(owner: WebContents, session: SessionConfig | undefined, job: PrintJob): Promise<string> {
  const opts = session?.tn3270?.printer;
  if (opts?.output === 'file') {
    const dir = opts.folder?.trim() || downloadDir();
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const base = (session?.name || 'print').replace(/[^\w.-]+/g, '_').slice(0, 40);
    const file = join(dir, `${base}-${stamp}-${Math.random().toString(36).slice(2, 6)}.txt`);
    writeFileSync(file, job.pages.join('\n\f\n') + '\n');
    return file;
  }
  await printText(BrowserWindow.fromWebContents(owner), job.title, job.pages, true);
  return 'printer';
}

async function printText(parent: BrowserWindow | null, title: string, pages: string[], silent = false): Promise<boolean> {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0}pre{font:10pt/1.25 Consolas,'DejaVu Sans Mono',Menlo,monospace;white-space:pre-wrap;margin:0}
pre+pre{break-before:page}</style></head><body>${pages.map((p) => `<pre>${esc(p)}</pre>`).join('')}</body></html>`;
  const win = new BrowserWindow({ show: false, parent: parent ?? undefined, webPreferences: { javascript: false, sandbox: true } });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await new Promise<boolean>((resolve, reject) => {
      win.webContents.print({ silent, printBackground: false }, (ok, reason) => {
        if (ok || reason === 'cancelled' || reason === 'Print job canceled') resolve(ok);
        else reject(new Error(reason || 'The print job failed.'));
      });
    });
  } finally {
    win.destroy();
  }
}

let tftp: TftpServer | null = null;
const tftpLog: TftpLogEntry[] = [];
const tftpConfigPath = () => join(app.getPath('userData'), 'tftp.json');

/** The last TFTP server settings (not secret, so plain JSON). */
function tftpConfig(): TftpConfig {
  const fallback: TftpConfig = { root: '', port: 69, host: '', allowWrite: false, overwrite: false };
  try {
    return { ...fallback, ...JSON.parse(readFileSync(tftpConfigPath(), 'utf8')) };
  } catch {
    return fallback;
  }
}

/** Asks for the files involved, then starts the transfer. Returns false if the user cancelled. */
/** IND$FILE in a TN3270 tab: asks for the local file, then types the host command. */
async function startIndFile(owner: WebContents, id: string, o: IndFileOptions): Promise<boolean> {
  const conn = connections.get(id)?.conn;
  if (!(conn instanceof Tn3270Connection)) throw new Error('IND$FILE works in TN3270 tabs only.');
  const win = BrowserWindow.fromWebContents(owner);
  if (!win) return false;
  let path: string | undefined;
  if (o.direction === 'get') {
    const base = o.hostFile.trim().replace(/^'|'$/g, '').split(/[\s/]+/).filter(Boolean).slice(0, 2).join('.').toLowerCase() || 'host-file';
    const r = await dialog.showSaveDialog(win, { title: 'Save the host file as', defaultPath: join(downloadDir(), o.ascii ? `${base}.txt` : base) });
    path = r.canceled ? undefined : r.filePath;
  } else {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the file to send to the host', properties: ['openFile'] });
    path = r.canceled ? undefined : r.filePaths[0];
  }
  if (!path) return false;
  const file = path;
  conn.startIndFile(o, file, (r) => {
    if (!owner.isDestroyed()) owner.send('transfer:done', id, { protocol: 'IND$FILE', ok: r.ok, files: [file], error: r.message });
  });
  return true;
}

async function startTransfer(owner: WebContents, id: string, action: TransferAction): Promise<boolean> {
  const t = transfers.get(id);
  if (!t) throw new Error('This tab is not connected.');
  if (t.busy) throw new Error('A transfer is already running in this tab.');
  const win = BrowserWindow.fromWebContents(owner);
  if (!win) return false;
  if (action === 'xmodem-receive') {
    const r = await dialog.showSaveDialog(win, { title: 'Save the XMODEM file as', defaultPath: join(downloadDir(), 'received.bin') });
    if (r.canceled || !r.filePath) return false;
    t.startXmodem(action, [r.filePath]);
    return true;
  }
  if (action === 'ymodem-receive') {
    t.startXmodem(action, []);
    return true;
  }
  if (action === 'kermit-receive') {
    t.startKermit([]);
    return true;
  }
  if (action === 'kermit-send') {
    const r = await dialog.showOpenDialog(win, { title: 'Choose files to send with Kermit', properties: ['openFile', 'multiSelections'] });
    if (r.canceled || !r.filePaths.length) return false;
    t.startKermit(r.filePaths);
    return true;
  }
  const multi = action === 'zmodem-send' || action === 'ymodem-send';
  const label = action === 'zmodem-send' ? 'ZMODEM' : action === 'ymodem-send' ? 'YMODEM' : 'XMODEM';
  const r = await dialog.showOpenDialog(win, { title: `Choose ${multi ? 'files' : 'a file'} to send with ${label}`, properties: multi ? ['openFile', 'multiSelections'] : ['openFile'] });
  if (r.canceled || !r.filePaths.length) return false;
  if (action === 'zmodem-send') t.zmodemUpload(r.filePaths);
  else t.startXmodem(action, r.filePaths);
  return true;
}

/** Menu commands that act on the notes window while it has the focus. */
const NOTES_WINDOW_ACTIONS = new Set<MenuAction>(['toggle-notes', 'new-note', 'notes-sharing', 'import-notes', 'copy', 'paste', 'select-all', 'find', 'close-tab', 'lock-app']);

function buildMenu(): void {
  const actions = new WeakMap<object, MenuAction>();
  const act = (action: MenuAction) => {
    const fn = () => {
      // Commands that aren't about notes happen in the main window, so go there from the notes window.
      if (notesWindowFocused() && !NOTES_WINDOW_ACTIONS.has(action)) mainWindow()?.focus();
      focusedAppWindow()?.webContents.send('menu', action);
    };
    actions.set(fn, action);
    return fn;
  };
  const kiosk = kioskMode();
  const custom = settings.load().custom;
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'Quick Connect...', accelerator: 'Alt+Q', click: act('quick-connect') },
        { label: 'Session Manager', accelerator: 'Alt+M', click: act('toggle-session-manager') },
        { label: 'Notes', accelerator: 'Alt+N', click: act('toggle-notes') },
        { label: 'New Note', click: act('new-note') },
        { label: 'Import Notes...', click: act('import-notes') },
        { label: 'Show or Hide Notes in Screen Sharing', click: act('notes-sharing') },
        { label: 'New Session...', click: act('new-session') },
        { label: 'New Local Shell', accelerator: 'CmdOrCtrl+Shift+L', click: act('new-local-shell') },
        { type: 'separator' },
        { label: 'Open Workspace...', click: act('open-workspace') },
        { label: 'Save Workspace...', click: act('save-workspace') },
        { type: 'separator' },
        { label: 'Import Hosts from OpenSSH Config...', click: act('import-ssh-config') },
        { label: 'Import Sessions and Settings...', click: act('import-settings') },
        { label: 'Export Sessions and Settings...', click: act('export-settings') },
        { type: 'separator' },
        { label: 'Lock Key’s Gate', accelerator: 'CmdOrCtrl+Alt+Shift+L', click: act('lock-app') },
        { label: 'Lock Tab', click: act('lock-tab') },
        { label: 'Lock All Tabs', accelerator: 'CmdOrCtrl+Alt+L', click: act('lock-all') },
        { type: 'separator' },
        { label: 'Reconnect', accelerator: 'Alt+R', click: act('reconnect') },
        { label: 'Clone Session', accelerator: 'CmdOrCtrl+Shift+T', click: act('duplicate-tab') },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+Shift+W', click: act('close-tab') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'E&xit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { label: 'Copy', accelerator: 'CmdOrCtrl+Shift+C', click: act('copy') },
        { label: 'Paste', accelerator: 'CmdOrCtrl+Shift+V', click: act('paste') },
        { label: 'Paste Slowly...', click: act('paste-slowly') },
        { label: 'Select All', accelerator: 'CmdOrCtrl+Shift+A', click: act('select-all') },
        { label: 'Find...', accelerator: 'CmdOrCtrl+Shift+F', click: act('find') },
        { label: 'Highlight a Word...', accelerator: 'CmdOrCtrl+Shift+K', click: act('quick-highlight') },
        { label: 'Clear Quick Highlights', click: act('clear-highlights') },
        { label: 'Search the Web for Selection', accelerator: 'CmdOrCtrl+Shift+G', click: act('search-web') },
        { label: 'Copy to Notes', click: act('copy-to-notes') },
        { type: 'separator' },
        { label: 'Clear Scrollback', click: act('clear-scrollback') },
      ],
    },
    {
      label: '&View',
      submenu: [
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: act('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: act('zoom-out') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: act('zoom-reset') },
        { label: 'Screen Reader Mode', accelerator: 'CmdOrCtrl+Alt+R', click: act('toggle-screen-reader') },
        { label: '132 Columns', click: act('toggle-132-columns') },
        { type: 'separator' },
        { label: 'Button Bar', accelerator: 'Alt+B', click: act('toggle-button-bar') },
        { label: 'Command Window', accelerator: 'Alt+C', click: act('toggle-command-window') },
        { label: 'Hex View', accelerator: 'CmdOrCtrl+Shift+H', click: act('toggle-hex-view') },
        { type: 'separator' },
        { label: 'Tabbed', accelerator: 'Alt+1', click: act('layout-tabs') },
        { label: 'Tile Side by Side', accelerator: 'Alt+2', click: act('layout-tile-v') },
        { label: 'Tile Stacked', accelerator: 'Alt+3', click: act('layout-tile-h') },
        { label: 'Tile Grid', accelerator: 'Alt+4', click: act('layout-grid') },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: '&Tools',
      submenu: [
        { label: 'Key Manager...', accelerator: 'Alt+K', click: act('key-manager') },
        { label: 'PGP Keys...', click: act('pgp-keys') },
        { label: 'SSH Agent...', click: act('ssh-agent') },
        { label: 'Trusted Host Keys...', click: act('host-keys') },
        { label: 'Smart Card Keys...', click: act('smart-card-keys') },
        { label: 'Password Vault...', click: act('password-vault') },
        { label: 'Lock Password Vault', click: () => lockPasswordVault() },
        { label: 'Saved Logins...', click: act('saved-logins') },
        { label: 'Default Session...', click: act('default-session') },
        { label: 'Edit Several Sessions...', click: act('bulk-edit') },
        { label: 'Forget Cached Key Passphrases', click: act('forget-passphrases') },
        { label: 'App Lock...', click: act('app-lock') },
        { label: 'Master Password...', click: act('master-password') },
        { label: 'Lock Saved Passwords', click: act('lock-vault') },
        { label: 'Open SFTP Tab', accelerator: 'Alt+P', click: act('open-sftp') },
        { label: 'TFTP Server...', click: act('tftp-server') },
        { label: 'Packet Tracer', submenu: [
          { label: 'Packet Tracer Devices', click: act('pt-devices') },
          { label: 'Pair with Packet Tracer...', click: act('pt-pair') },
        ] },
        { type: 'separator' },
        { label: 'Start or Stop Logging...', accelerator: 'Alt+L', click: act('toggle-logging') },
        { label: 'Pause or Resume Logging', click: act('pause-logging') },
        { label: 'Open Log Folder', click: () => { mkdirSync(logDir(), { recursive: true }); void shell.openPath(logDir()); } },
        { type: 'separator' },
        { label: 'Command Manager...', click: act('command-manager') },
        { label: 'Send Saved Command...', accelerator: 'CmdOrCtrl+Shift+Space', click: act('command-picker') },
        { type: 'separator' },
        { label: 'Run Script...', accelerator: 'Alt+S', click: act('run-script') },
        { label: 'Stop Script', click: act('stop-script') },
        { label: 'Start or Stop Recording Script', click: act('record-script') },
        { type: 'separator' },
        { label: 'Terminal Options...', click: act('terminal-options') },
        { label: 'Key Mapping...', click: act('key-mapping') },
        { label: 'Keyword Highlighting...', click: act('keywords') },
        { label: 'Appearance...', click: act('appearance') },
        { label: 'Customize Menus and Toolbar...', click: act('customize') },
        { label: 'Extensions...', click: act('extensions') },
        { label: 'Add Button to Button Bar...', click: act('add-button') },
        { type: 'separator' },
        { label: 'Open ssh:// and telnet:// Links with This App...', click: act('register-links') },
        { type: 'separator' },
        { label: 'Print Screen...', accelerator: 'CmdOrCtrl+Shift+P', click: act('print-screen') },
        { label: 'Print Selection...', click: act('print-selection') },
      ],
    },
    {
      label: 'T&ransfer',
      submenu: [
        { label: 'Upload with ZMODEM...', accelerator: 'Alt+Z', click: act('zmodem-send') },
        { label: 'Send XMODEM...', click: act('xmodem-send') },
        { label: 'Send XMODEM-1K...', click: act('xmodem-1k-send') },
        { label: 'Receive XMODEM...', click: act('xmodem-receive') },
        { label: 'Send YMODEM...', click: act('ymodem-send') },
        { label: 'Receive YMODEM', click: act('ymodem-receive') },
        { label: 'Send Kermit...', click: act('kermit-send') },
        { label: 'Receive Kermit', click: act('kermit-receive') },
        { type: 'separator' },
        { label: 'Mainframe File Transfer (IND$FILE)...', click: act('ind-file') },
        { label: 'Cancel Transfer', click: act('cancel-transfer') },
        { type: 'separator' },
        { label: 'Send Break', accelerator: 'CmdOrCtrl+Shift+B', click: act('send-break') },
        { type: 'separator' },
        { label: 'Open Download Folder', click: () => { const d = downloadDir(); mkdirSync(d, { recursive: true }); void shell.openPath(d); } },
        { label: 'Transfer Options...', click: act('transfer-options') },
      ],
    },
    {
      label: '&Window',
      submenu: [
        { label: 'Active Sessions...', accelerator: 'CmdOrCtrl+Shift+S', click: act('active-sessions') },
        { label: 'Go to Connect Bar', accelerator: 'CmdOrCtrl+Shift+O', click: act('focus-connect-bar') },
        { type: 'separator' },
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: act('next-tab') },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: act('prev-tab') },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Search Help...', accelerator: 'CmdOrCtrl+Shift+/', click: act('search-help') },
        { label: 'Welcome Tour', click: act('welcome-tour') },
        { type: 'separator' },
        { label: 'Project Website', click: () => shell.openExternal('https://github.com/kvasily/Keys-Gate') },
        ...(policy.disableUpdateCheck ? [] : [{ label: 'Check for Updates...', click: () => { const w = focusedAppWindow(); void checkForUpdates(w, { quiet: false, portable: isPortable, extensions: (appOffered, q) => offerExtensionUpdates(w, appOffered, q), offer: windowUpdateOffer(w) }); } }]),
        { label: 'Open Settings Folder', click: () => void shell.openPath(app.getPath('userData')) },
        { label: `About ${APP_NAME}`, click: act('about') },
      ],
    },
    // Shown only while the LARP color scheme is the app's terminal scheme.
    ...(!kiosk && settings.load().terminalScheme === LARP_SCHEME_ID ? [{
      label: 'LARP Mode',
      submenu: [
        { label: 'Start LARP Mode', click: act('larp-mode') },
        { type: 'separator' as const },
        { label: 'Speed', submenu: LARP_SPEEDS.map((sp) => ({
          label: sp === 'slow' ? 'Slow' : sp === 'fast' ? 'Fast' : 'Normal',
          type: 'radio' as const,
          checked: larpSpeed(settings.load().larpSpeed) === sp,
          click: act(`larp-speed-${sp}` as MenuAction),
        })) },
      ],
    }] : []),
  ];
  addExtensionMenus(template);
  const customItems = custom.items.filter((i) => itemAllowed(i, kiosk, !!policy.disableScripts));
  if (customItems.some((i) => i.kind !== 'separator')) {
    const item = (i: CustomMenuItem): MenuItemConstructorOptions => (i.kind === 'separator' ? { type: 'separator' } : {
      label: i.label,
      accelerator: i.accelerator,
      click: i.kind === 'action' ? act(i.value as MenuAction) : () => focusedAppWindow()?.webContents.send('custom-menu', i),
    });
    template.splice(template.length - 2, 0, { label: custom.menuTitle, submenu: customItems.map(item) });
  }
  if (kiosk) {
    // Only the actions on the kiosk list, the custom menu, and quitting.
    const customMenu = template.find((m) => m.label === custom.menuTitle && customItems.length);
    const keep = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => {
      const out: MenuItemConstructorOptions[] = [];
      for (const i of items) {
        if (i.type === 'separator') { if (out.length && out[out.length - 1].type !== 'separator') out.push(i); continue; }
        if (Array.isArray(i.submenu)) {
          const sub = keep(i.submenu as MenuItemConstructorOptions[]);
          if (sub.some((x) => x.type !== 'separator')) out.push({ ...i, submenu: sub });
          continue;
        }
        const a = i.click ? actions.get(i.click) : undefined;
        if ((a && KIOSK_ACTIONS.has(a)) || i.role === 'quit' || i.role === 'close' || i.role === 'appMenu' || (i.role && ['copy', 'paste', 'selectAll'].includes(i.role))) out.push(i);
      }
      while (out.length && out[out.length - 1].type === 'separator') out.pop();
      return out;
    };
    const kept = template.map((m) => (m === customMenu || m.role === 'appMenu' ? m : { ...m, submenu: keep((m.submenu ?? []) as MenuItemConstructorOptions[]) }))
      .filter((m) => m === customMenu || m.role === 'appMenu' || (m.submenu as MenuItemConstructorOptions[]).length);
    template.splice(0, template.length, ...kept);
  }
  // With "Alt sends Meta" on, Alt+key goes to the terminal instead of the menu.
  if (settings.load().behavior.altSendsMeta) {
    const strip = (items: MenuItemConstructorOptions[]) => items.forEach((i) => {
      if (typeof i.accelerator === 'string' && /^Alt\+/.test(i.accelerator)) i.accelerator = undefined;
      if (Array.isArray(i.submenu)) strip(i.submenu as MenuItemConstructorOptions[]);
    });
    strip(template);
  }
  addMenuHelp(template, uiLanguage());
  localizeMenu(template, uiLanguage());
  collectHelpCommands(template);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** The interface language from settings ("auto" follows the system). */
function uiLanguage(): Language {
  return resolveLanguage(settings.load().language, app.getLocale());
}

const ROLE_LABELS: Record<string, string> = {
  undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All', togglefullscreen: 'Toggle Full Screen',
  toggleDevTools: 'Toggle Developer Tools', minimize: 'Minimize', close: 'Close', reload: 'Reload', quit: 'Exit',
};

/**
 * Gives menu commands their description: a hover tooltip where the system shows one (macOS),
 * and the text under each command in Help > Search Help. Runs before the labels are translated.
 */
function addMenuHelp(items: MenuItemConstructorOptions[], lang: Language): void {
  for (const i of items) {
    if (Array.isArray(i.submenu)) addMenuHelp(i.submenu as MenuItemConstructorOptions[], lang);
    else if (i.label && !i.toolTip) {
      const help = menuHelp(i.label);
      if (help) i.toolTip = translate(lang, help);
    }
  }
}

/** Translates menu labels in place (roles without labels get one, so they translate too). */
// ---------- extensions ----------

// Extension scripts and styles are served from kgext://<id>/main.js and kgext://<id>/style.css.
protocol.registerSchemesAsPrivileged([{ scheme: 'kgext', privileges: { standard: true, secure: true } }]);

let extensionStore: ExtensionStore;
/** Extensions loaded this session, by id. Only these are served to the window. */
const loadedExtensions = new Map<string, ExtensionPackage>();
/** Extensions removed this session: their menus are gone, their script stays until restart. */
const removedExtensions = new Set<string>();
/** Files read by "Install from File" and waiting for the user's yes. */
const pendingExtensions = new Map<string, ExtensionPackage>();

function loadExtensions(): void {
  ptPairing = new PairingStore(join(app.getPath('userData'), 'packet-tracer.json'));
  extensionStore = new ExtensionStore(join(app.getPath('userData'), 'extensions'));
  if (policy.disableExtensions) return;
  for (const pkg of extensionStore.list()) {
    loadedExtensions.set(pkg.manifest.id, pkg);
    for (const [lang, cat] of Object.entries(pkg.locales ?? {})) addTranslations(lang, cat);
  }
  protocol.handle('kgext', (req) => {
    const u = new URL(req.url);
    const pkg = loadedExtensions.get(u.hostname);
    const type = u.pathname === '/main.js' ? 'text/javascript' : u.pathname === '/style.css' ? 'text/css' : '';
    const body = !pkg || !type ? undefined : type === 'text/css' ? pkg.style : pkg.script;
    if (body === undefined) return new Response('Not found', { status: 404 });
    return new Response(body, { headers: { 'content-type': `${type}; charset=utf-8` } });
  });
}

function installedExtensions(): InstalledExtension[] {
  return extensionStore.list().map((pkg) => {
    const loaded = loadedExtensions.get(pkg.manifest.id);
    return {
      manifest: pkg.manifest,
      // Loaded, and the same version that is installed (an update waits for a restart).
      enabled: !!loaded && loaded.manifest.version === pkg.manifest.version && !removedExtensions.has(pkg.manifest.id),
      locales: pkg.locales ?? {},
      hasStyle: !!pkg.style,
    };
  });
}

/** Puts the commands of loaded extensions in their menus. Shortcuts the app already uses are dropped. */
function addExtensionMenus(template: MenuItemConstructorOptions[]): void {
  const used = new Set<string>();
  const collect = (items: MenuItemConstructorOptions[]) => items.forEach((i) => {
    if (typeof i.accelerator === 'string') used.add(i.accelerator.toLowerCase());
    if (Array.isArray(i.submenu)) collect(i.submenu as MenuItemConstructorOptions[]);
  });
  collect(template);
  const lang = uiLanguage();
  const menuOf = (label: string) => template.find((m) => m.label === label)?.submenu as MenuItemConstructorOptions[] | undefined;
  const targets: Record<Exclude<ExtensionMenu, 'own'>, MenuItemConstructorOptions[] | undefined> = { edit: menuOf('&Edit'), tools: menuOf('&Tools'), help: menuOf('&Help') };
  const added = new Set<MenuItemConstructorOptions[]>();
  for (const [id, pkg] of loadedExtensions) {
    if (removedExtensions.has(id)) continue;
    const own: MenuItemConstructorOptions[] = [];
    for (const c of pkg.manifest.commands) {
      const accel = c.accelerator && !used.has(c.accelerator.toLowerCase()) ? c.accelerator : undefined;
      if (accel) used.add(accel.toLowerCase());
      const key = extensionCommandKey(id, c.id);
      const item: MenuItemConstructorOptions = {
        label: c.label, accelerator: accel,
        toolTip: c.description ? translate(lang, c.description) : undefined,
        click: () => focusedAppWindow()?.webContents.send('ext-command', key),
      };
      const target = c.menu && c.menu !== 'own' ? targets[c.menu] : undefined;
      if (target) {
        if (!added.has(target)) { target.push({ type: 'separator' }); added.add(target); }
        target.push(item);
      } else own.push(item);
    }
    if (own.length) {
      const helpAt = template.findIndex((m) => m.label === '&Help');
      template.splice(helpAt < 0 ? template.length : helpAt, 0, { label: pkg.manifest.menuLabel ?? pkg.manifest.name, submenu: own });
    }
  }
}

// ---------- the new-version question, asked in the window ----------

/** Update questions waiting for the window's Yes or No. */
const updateOffers = new Map<string, (yes: boolean) => void>();

/** Asks in the window (No bottom left, Yes bottom right); undefined without a window, so a plain dialog asks instead. */
function windowUpdateOffer(win: BrowserWindow | null): UpdateOffer | undefined {
  if (!win || win.isDestroyed()) return undefined;
  return (current, next) => new Promise<boolean>((resolve) => {
    const id = randomUUID();
    const closed = () => { updateOffers.delete(id); resolve(false); };
    win.once('closed', closed);
    updateOffers.set(id, (yes) => { win.removeListener('closed', closed); resolve(yes); });
    win.webContents.send('updates:offer', id, { current, next });
  });
}

/** The first start after the Windows installer: take its "check for updates" choice. */
function applyInstallerUpdateChoice(): void {
  const s = settings.load();
  if (s.checkUpdates !== undefined) return;
  const choice = installerUpdateChoice();
  if (choice !== undefined) settings.save({ ...s, checkUpdates: choice });
}

// ---------- extension updates (offered by Check for Updates) ----------

/** Questions waiting for the window's answer: which extensions to update. */
const extensionOffers = new Map<string, (ids: string[]) => void>();

async function fetchText(url: string, accept?: string): Promise<string> {
  const r = await net.fetch(url, { headers: accept ? { accept } : {} });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

/**
 * Looks for newer versions of installed extensions in the latest release; if there are any, the
 * window asks which to update. Installs those (they load after a restart). automatic: the check
 * at start-up, which the user can turn off in Terminal Options or from the question itself.
 */
async function offerExtensionUpdates(win: BrowserWindow | null, appOffered: boolean, automatic: boolean): Promise<ExtensionStepResult> {
  const none = { offered: false, installed: 0 };
  if (policy.disableExtensions || !win || win.isDestroyed()) return none;
  // The user can turn off the offer at start-up; Check for Updates still lists them.
  if (automatic && settings.load().offerExtensionUpdates === false) return none;
  const check = await findExtensionUpdates(extensionStore.list(), fetchText, { owner: 'kvasily', repo: 'Keys-Gate' });
  if (!check.updates.length) return none;
  const id = randomUUID();
  const chosen = await new Promise<string[]>((resolve) => {
    const closed = () => { extensionOffers.delete(id); resolve([]); };
    win.once('closed', closed);
    extensionOffers.set(id, (ids) => { win.removeListener('closed', closed); resolve(ids); });
    const offer: ExtensionUpdateOffer = {
      appOffered,
      automatic,
      updates: check.updates.map(({ id: extId, name, installed, available }) => ({ id: extId, name, installed, available })),
      needApp: check.needApp,
    };
    win.webContents.send('ext:offer-updates', id, offer);
  });
  let installed = 0;
  for (const u of check.updates) {
    if (!chosen.includes(u.id)) continue;
    try { extensionStore.install(u.pkg); installed++; } catch { /* the others still install */ }
  }
  if (installed) buildMenu();
  return { offered: true, installed };
}

function registerExtensionIpc(): void {
  ipcMain.handle('ext:offer-reply', (_e, id: string, ids: unknown) => {
    const done = extensionOffers.get(String(id));
    extensionOffers.delete(String(id));
    done?.(Array.isArray(ids) ? ids.map(String) : []);
  });
  ipcMain.handle('ext:list', () => ({ extensions: installedExtensions(), blocked: !!policy.disableExtensions }));
  // Files are read and checked in main; the window gets a token per file and installs by token.
  const stage = (file: string, text: string): StagedExtension => {
    const parsed = parseExtension(text);
    if (!parsed.ok) return { file, error: parsed.error };
    const token = randomUUID();
    // Keep only the latest few: a token is dropped once installed or discarded.
    if (pendingExtensions.size >= 64) pendingExtensions.delete(pendingExtensions.keys().next().value as string);
    pendingExtensions.set(token, parsed.pkg);
    return { file, token, manifest: parsed.pkg.manifest, installed: extensionStore.get(parsed.pkg.manifest.id)?.manifest.version };
  };
  ipcMain.handle('ext:pick', async (e) => {
    if (policy.disableExtensions) return [{ file: '', error: 'Extensions are turned off by your administrator.' }];
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const opts = { title: 'Install extension', filters: [{ name: 'Key’s Gate extension', extensions: [EXTENSION_FILE_EXT] }], properties: ['openFile' as const, 'multiSelections' as const] };
    const r = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts));
    if (r.canceled || !r.filePaths.length) return [];
    return r.filePaths.map((f): StagedExtension => {
      try { return stage(basename(f), readFileSync(f, 'utf8')); } catch (err) { return { file: basename(f), error: (err as Error).message }; }
    });
  });
  ipcMain.handle('ext:stage', (_e, file: string, text: string): StagedExtension => {
    if (policy.disableExtensions) return { file, error: 'Extensions are turned off by your administrator.' };
    if (typeof text !== 'string' || text.length > 32 * 1024 * 1024) return { file, error: 'This is not an extension file.' };
    return stage(String(file), text);
  });
  ipcMain.handle('ext:discard', (_e, token: string) => { pendingExtensions.delete(token); });
  // The project's optional extensions from the latest release, staged so the window can offer them.
  ipcMain.handle('ext:catalog', async () => {
    if (policy.disableExtensions) return { ok: false, error: 'Extensions are turned off by your administrator.' };
    try {
      const files = await releaseExtensionFiles(fetchText, { owner: 'kvasily', repo: 'Keys-Gate' });
      return { ok: true, items: files.map((f) => stage(f.file, f.text)).filter((s) => s.token) };
    } catch (err) {
      return { ok: false, error: 'Could not reach the download site.', detail: (err as Error).message };
    }
  });
  ipcMain.handle('ext:install', (_e, token: string) => {
    if (policy.disableExtensions) return { ok: false, error: 'Extensions are turned off by your administrator.' };
    const pkg = pendingExtensions.get(token);
    pendingExtensions.delete(token);
    if (!pkg) return { ok: false, error: 'Choose the file again.' };
    try { extensionStore.install(pkg); } catch (err) { return { ok: false, error: (err as Error).message }; }
    const id = pkg.manifest.id;
    // A script already running in the window can't be swapped out: a new version waits for a restart.
    const load = !loadedExtensions.has(id);
    if (load) {
      loadedExtensions.set(id, pkg);
      for (const [lang, cat] of Object.entries(pkg.locales ?? {})) addTranslations(lang, cat);
    }
    removedExtensions.delete(id);
    buildMenu();
    return { ok: true, manifest: pkg.manifest, load };
  });
  ipcMain.handle('ext:remove', (_e, id: string) => {
    const ok = extensionStore.remove(id);
    if (ok && loadedExtensions.has(id)) removedExtensions.add(id);
    buildMenu();
    return ok;
  });
}

// ---------- help search ----------

/** Menu commands offered by Help > Search Help, rebuilt with the menu. */
let helpCommands: { command: HelpCommand; run: () => void }[] = [];

function collectHelpCommands(items: MenuItemConstructorOptions[], path: string[] = []): void {
  if (!path.length) helpCommands = [];
  for (const i of items) {
    if (!i.label || i.visible === false) continue;
    const label = cleanMenuLabel(i.label);
    if (Array.isArray(i.submenu)) collectHelpCommands(i.submenu as MenuItemConstructorOptions[], [...path, label]);
    else if (i.click && i.enabled !== false) {
      const click = i.click;
      const accelerator = typeof i.accelerator === 'string' ? i.accelerator : undefined;
      helpCommands.push({
        command: { id: String(helpCommands.length), label, path, accelerator, description: i.toolTip },
        run: () => (click as (...a: unknown[]) => void)(undefined, focusedAppWindow() ?? undefined, {}),
      });
    }
  }
}

function localizeMenu(items: MenuItemConstructorOptions[], lang: Language): void {
  if (lang === 'en') return;
  for (const i of items) {
    if (!i.label && i.role && ROLE_LABELS[i.role]) i.label = ROLE_LABELS[i.role];
    if (i.label) {
      const about = /^About (.+)$/.exec(i.label);
      i.label = about ? `${about[1]} ${translate(lang, 'About')}` : translateMenuLabel(lang, i.label);
    }
    if (Array.isArray(i.submenu)) localizeMenu(i.submenu as MenuItemConstructorOptions[], lang);
  }
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 640,
    minHeight: 400,
    title: APP_NAME,
    backgroundColor: '#1b1f24',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const wc = win.webContents;
  attachNotesWindow(win);
  wc.setWindowOpenHandler(({ url, frameName }) => {
    const notesOptions = notesWindowOptions(frameName, url, APP_NAME);
    if (notesOptions) return { action: 'allow', overrideBrowserWindowOptions: notesOptions };
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('destroyed', () => {
    for (const [, c] of connections) if (c.owner === wc) c.conn.close();
  });
  void win.loadFile(join(__dirname, '../renderer/index.html'));
  wc.on('did-finish-load', () => {
    const p = pendingLaunch;
    pendingLaunch = null;
    // Give the renderer a moment to load sessions before opening tabs by name.
    if (p) setTimeout(() => deliverLaunch(p), 300);
  });
}

// ---------- settings folder (portable mode) ----------

const dataDirChoice = chooseDataDir({
  argv: process.argv,
  env: process.env,
  exeDir: process.env.PORTABLE_EXECUTABLE_DIR || (process.env.APPIMAGE ? dirname(process.env.APPIMAGE) : dirname(process.execPath)),
  exists: existsSync,
  join,
  resolve,
});
if (dataDirChoice) {
  mkdirSync(dataDirChoice.dir, { recursive: true });
  app.setPath('userData', dataDirChoice.dir);
}
const isPortable = dataDirChoice?.reason === 'portable';

// ---------- tray ----------

function showWindow(): BrowserWindow {
  if (!mainWindow()) createWindow();
  const win = mainWindow()!;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function refreshTray(): void {
  try {
    updateTray(!!settings.load().trayIcon, {
      sessions: () => sessions.load().root,
      openSession: (id) => { showWindow(); deliverLaunch({ requests: [{ kind: 'session-id', id }], errors: [], source: 'command-line' }); },
      menuAction: (action) => {
        const win = showWindow();
        const go = () => win.webContents.send('menu', action);
        if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else go();
      },
      show: () => void showWindow(),
      quit: () => app.quit(),
    });
  } catch (err) {
    console.error('Tray icon:', (err as Error).message); // some Linux desktops have no tray
  }
}

// ---------- command line and links ----------

/** Launch requests waiting for the window to load, or to pass on from another launch. */
let pendingLaunch: LaunchPayload | null = null;

function launchArgv(argv: string[]): string[] {
  // Drop the executable. In development the app folder follows; parseLaunchArgs skips paths.
  // Chromium may reorder or add switches in a second instance's argv, so don't count positions.
  return argv.slice(1);
}

function deliverLaunch(payload: LaunchPayload): void {
  if (!payload.requests.length && !payload.errors.length) return;
  const win = mainWindow();
  if (!win || win.webContents.isLoading()) { pendingLaunch = payload; return; }
  if (win.isMinimized()) win.restore();
  win.focus();
  win.webContents.send('launch', payload);
}

function launchFromArgv(argv: string[], source: LaunchPayload['source']): void {
  const args = launchArgv(argv);
  if (args.some((a) => a === '--help' || a === '-h')) {
    process.stdout.write(LAUNCH_HELP + '\n');
  }
  // A link arrives as one argument; treat it as a link so the user confirms before connecting.
  const isLink = (a: string) => /^(ssh|telnet|rlogin):\/\//i.test(a);
  const words = args.filter((a) => !a.startsWith('-') && (isLink(a) || !(a === '.' || /[\\/]/.test(a))));
  const fromLink = words.length > 0 && words.every(isLink);
  deliverLaunch({ ...parseLaunchArgs(args), source: fromLink ? 'link' : source });
}

const LINK_SCHEMES = ['ssh', 'telnet'];

function registerLinkHandler(): Result<string[]> {
  const extra = app.isPackaged ? [] : [resolve(process.argv[1] ?? '.')];
  const done = LINK_SCHEMES.filter((scheme) => app.setAsDefaultProtocolClient(scheme, process.execPath, extra));
  return done.length ? { ok: true, value: done } : { ok: false, error: 'The system did not accept the change.' };
}

const primaryInstance = !cliMode && app.requestSingleInstanceLock();
if (cliMode) {
  app.dock?.hide();
} else if (!primaryInstance) {
  app.quit(); // the running instance gets our arguments through 'second-instance'
} else {
  app.on('second-instance', (_e, argv) => launchFromArgv(argv, 'command-line'));
}
// macOS delivers clicked links here instead of on the command line.
app.on('open-url', (e, url) => {
  e.preventDefault();
  deliverLaunch({ ...parseLaunchArgs([url]), source: 'link' });
});

function openStores(): void {
  const data = app.getPath('userData');
  sessions = new SessionStore(join(data, 'sessions.json'));
  knownHosts = new KnownHostsStore(join(data, 'known_hosts.json'));
  settings = new SettingsStore(join(data, 'settings.json'));
  logins = new LoginStore(join(data, 'logins.json'));
  workspaces = new WorkspaceStore(join(data, 'workspaces.json'));
  vaultPath = join(data, 'vault.json');
  vault = loadVault();
  pgpKeyring = new PgpKeyring(join(data, 'pgp-keyring.json'), vault);
  lockPassword = new LockPassword(join(data, 'lock.json'));
  notes = new NotesStore(join(data, 'notes.json'));
  passphrases.setLifetime(settings.load().passphraseCacheMinutes);
}

async function runCommandLine(): Promise<number> {
  openStores();
  const parsed = parseCliArgs(process.argv.slice(cliIndex + 1));
  const io = terminalIo();
  if (!parsed.ok) { io.err(`keysgate: ${parsed.error}\n`); return 2; }
  const cli = new Cli({
    sessions: () => sessions.load(),
    logins: () => logins.load(),
    defaultSession: () => settings.load().defaultSession,
    decrypt: (enc) => decryptSecret(enc),
    knownHosts: () => knownHosts.all(),
    trustHostKey: (h, p, t, f, k) => knownHosts.trust(h, p, t, f, k),
    policy,
    cwd: process.cwd(),
    builtinAgent: () => agent,
    agentMode: () => settings.load().agent.mode,
    cachedPassphrase: (path) => passphrases.get(path),
    rememberPassphrase: (path, pass) => passphrases.set(path, pass),
  }, io);
  const code = await cli.run(parsed.command, parsed.options);
  io.close();
  return code;
}

app.whenReady().then(() => {
  if (cliMode) {
    runCommandLine().then((code) => app.exit(code), (err) => { process.stderr.write(`keysgate: ${(err as Error).message}\n`); app.exit(1); });
    return;
  }
  if (!primaryInstance) return;
  openStores();
  try { applyInstallerUpdateChoice(); } catch { /* asked in the window instead */ }
  loadExtensions();
  registerIpc();
  registerNotesWindowIpc();
  buildMenu();
  createWindow();
  refreshTray();
  launchFromArgv(process.argv, 'command-line');
  app.on('activate', () => { if (!mainWindow()) createWindow(); });
});

app.on('before-quit', setQuitting);
autoUpdater.on('before-quit-for-update', setQuitting); // macOS closes the windows first when it installs an update
app.on('will-quit', () => disposePasswordVault());

app.on('window-all-closed', () => {
  if (cliMode) return;
  // With the tray icon on, the app stays there until Quit is chosen from its menu.
  if (process.platform !== 'darwin' && !settings?.load().trayIcon) app.quit();
});

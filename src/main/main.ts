import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { MenuAction } from '../shared/api';
import type { GenerateKeyRequest, HostKeyDecision, SessionConfig, SessionTree } from '../shared/types';
import { KnownHostsStore } from './knownHostsStore';
import { SessionStore } from './sessionStore';
import type { Connection, ConnectionHost } from './connection';
import { createConnection } from './connectionFactory';
import { listSerialPorts } from './serialConnection';
import { generateKey, importKey, listKeys } from './keyStore';
import { RemoteFs, TransferQueue, listLocal, localMkdir, localRemove, localRename, localRoots } from './fileOps';
import { SshConnection } from './sshConnection';
import { isSafeName, type TransferRequest } from '../shared/sftp';
import type { Result } from '../shared/api';
import { SessionLogger } from './sessionLogger';
import { SettingsStore } from './settingsStore';
import { DEFAULT_LOG, expandLogPath, type AppSettings } from '../shared/productivity';

const APP_NAME = 'SecureKeyRT';
app.setName(APP_NAME);

let sessions: SessionStore;
let knownHosts: KnownHostsStore;
let settings: SettingsStore;
const loggers = new Map<string, SessionLogger>();
const connections = new Map<string, { conn: Connection; owner: WebContents; session: SessionConfig }>();
const pending = new Map<string, (answer: unknown) => void>();
const sftpState = new Map<string, { fs: RemoteFs; queue: TransferQueue }>();

async function wrap<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function sftpFor(id: string): { fs: RemoteFs; queue: TransferQueue } {
  const cached = sftpState.get(id);
  if (cached) return cached;
  const entry = connections.get(id);
  const sftp = entry?.conn instanceof SshConnection ? entry.conn.sftp : null;
  if (!entry || !sftp) throw new Error('The SFTP session is not connected.');
  const fs = new RemoteFs(sftp);
  const owner = entry.owner;
  const queue = new TransferQueue(id, fs, sftp, (p) => { if (!owner.isDestroyed()) owner.send('sftp:progress', p); });
  const state = { fs, queue };
  sftpState.set(id, state);
  return state;
}

function ask<T>(owner: WebContents, channel: string, payload: { requestId: string }): Promise<T> {
  return new Promise((resolve) => {
    pending.set(payload.requestId, resolve as (a: unknown) => void);
    owner.send(channel, payload);
  });
}

function hostFor(owner: WebContents): ConnectionHost {
  const send = (channel: string, ...args: unknown[]) => {
    if (!owner.isDestroyed()) owner.send(channel, ...args);
  };
  return {
    knownHosts: () => knownHosts.all(),
    trustHostKey: (h, p, t, f) => knownHosts.trust(h, p, t, f),
    askHostKey: (prompt) => ask<HostKeyDecision>(owner, 'prompt:host-key', prompt),
    askCredentials: (prompt) => ask<string[] | null>(owner, 'prompt:credentials', prompt),
    decryptPassword: (enc) => {
      try {
        return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(enc, 'base64')) : null;
      } catch {
        return null; // saved on another machine or user account: ask instead
      }
    },
    onData: (id, data) => {
      send('conn:data', id, data);
      loggers.get(id)?.write(data);
    },
    onStatus: (id, status, message) => {
      send('conn:status', id, status, message);
      const session = connections.get(id)?.session;
      if (status === 'connected' && session?.logging?.auto && !(connections.get(id)?.conn instanceof SshConnection && (connections.get(id)!.conn as SshConnection).sftp)) {
        const path = defaultLogPath(session);
        const r = startLogger(id, session, path);
        send('log:status', id, r.ok ? path : null, r.ok ? undefined : r.error);
      }
      if (status === 'disconnected' || status === 'error') {
        if (loggers.has(id)) { stopLogger(id); send('log:status', id, null); }
        connections.delete(id);
        sftpState.get(id)?.queue.cancelAll();
        sftpState.delete(id);
      }
    },
  };
}

function logDir(): string {
  return join(app.getPath('documents'), 'SecureKeyRT Logs');
}

function defaultLogPath(session: SessionConfig): string {
  const template = session.logging?.pathTemplate || DEFAULT_LOG.pathTemplate;
  const expanded = expandLogPath(template, session.name, session.host || session.serial?.path || '');
  return isAbsolute(expanded) ? expanded : join(logDir(), expanded);
}

function startLogger(id: string, session: SessionConfig, path: string): Result<string> {
  try {
    stopLogger(id);
    const opts = { ...DEFAULT_LOG, ...session.logging };
    const header = opts.mode === 'plain' ? `\n===== ${session.name} (${session.host || session.serial?.path || ''}) log started ${new Date().toString()} =====\n` : undefined;
    loggers.set(id, new SessionLogger(path, opts, header));
    return { ok: true, value: path };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function stopLogger(id: string): void {
  const l = loggers.get(id);
  loggers.delete(id);
  void l?.close();
}

function registerIpc(): void {
  ipcMain.handle('settings:load', () => settings.load());
  ipcMain.handle('settings:save', (_e, value: AppSettings) => settings.save(value));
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
  ipcMain.handle('log:stop', (_e, id: string) => stopLogger(id));

  ipcMain.handle('sessions:load', () => sessions.load());
  ipcMain.handle('sessions:save', (_e, tree: SessionTree) => sessions.save(tree));
  ipcMain.handle('secret:encrypt', (_e, plain: string) =>
    safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(plain).toString('base64') : null,
  );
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
    const r = await dialog.showOpenDialog(win, { title: 'Import private key', defaultPath: sshDir(), properties: ['openFile', 'showHiddenFiles'] });
    if (r.canceled) return null;
    try {
      return { key: remember(importKey(r.filePaths[0], keyDirs()[1])) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipcMain.on('file:reveal', (_e, path: string) => {
    if (knownKeyPaths.has(path)) shell.showItemInFolder(path);
  });
  ipcMain.handle('serial:list', () => listSerialPorts().catch(() => []));
  ipcMain.handle('app:info', () => ({ name: APP_NAME, version: app.getVersion(), platform: process.platform }));

  ipcMain.handle('conn:open', (e, session: SessionConfig, cols: number, rows: number) => {
    const id = randomUUID();
    const conn = createConnection(id, session, hostFor(e.sender), { cols, rows });
    connections.set(id, { conn, owner: e.sender, session });
    conn.connect();
    return id;
  });
  ipcMain.handle('sftp:open', (e, session: SessionConfig) => {
    const id = randomUUID();
    const conn = new SshConnection(id, { ...session, forwards: undefined }, hostFor(e.sender), undefined, 'sftp');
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

  ipcMain.on('conn:write', (_e, id: string, data: string) => connections.get(id)?.conn.write(data));
  ipcMain.on('conn:resize', (_e, id: string, cols: number, rows: number) => connections.get(id)?.conn.resize(cols, rows));
  ipcMain.on('conn:close', (_e, id: string) => connections.get(id)?.conn.close());

  const answer = (_e: unknown, requestId: string, value: unknown) => {
    pending.get(requestId)?.(value);
    pending.delete(requestId);
  };
  ipcMain.on('prompt:host-key-answer', answer);
  ipcMain.on('prompt:credentials-answer', answer);
}

function buildMenu(): void {
  const act = (action: MenuAction) => () => BrowserWindow.getFocusedWindow()?.webContents.send('menu', action);
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'Quick Connect...', accelerator: 'Alt+Q', click: act('quick-connect') },
        { label: 'Session Manager', accelerator: 'Alt+M', click: act('toggle-session-manager') },
        { label: 'New Session...', click: act('new-session') },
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
        { label: 'Select All', accelerator: 'CmdOrCtrl+Shift+A', click: act('select-all') },
        { label: 'Find...', accelerator: 'CmdOrCtrl+Shift+F', click: act('find') },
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
        { type: 'separator' },
        { label: 'Button Bar', accelerator: 'Alt+B', click: act('toggle-button-bar') },
        { label: 'Command Window', accelerator: 'Alt+C', click: act('toggle-command-window') },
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
        { label: 'Open SFTP Tab', accelerator: 'Alt+P', click: act('open-sftp') },
        { type: 'separator' },
        { label: 'Start or Stop Logging...', accelerator: 'Alt+L', click: act('toggle-logging') },
        { label: 'Open Log Folder', click: () => { mkdirSync(logDir(), { recursive: true }); void shell.openPath(logDir()); } },
        { type: 'separator' },
        { label: 'Keyword Highlighting...', click: act('keywords') },
        { label: 'Add Button to Button Bar...', click: act('add-button') },
      ],
    },
    {
      label: '&Window',
      submenu: [
        { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: act('next-tab') },
        { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: act('prev-tab') },
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Project Website', click: () => shell.openExternal('https://github.com/kvasily/SecureKeyRT') },
        { label: `About ${APP_NAME}`, click: act('about') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('destroyed', () => {
    for (const [, c] of connections) if (c.owner === wc) c.conn.close();
  });
  void win.loadFile(join(__dirname, '../renderer/index.html'));
}

app.whenReady().then(() => {
  const data = app.getPath('userData');
  sessions = new SessionStore(join(data, 'sessions.json'));
  knownHosts = new KnownHostsStore(join(data, 'known_hosts.json'));
  settings = new SettingsStore(join(data, 'settings.json'));
  registerIpc();
  buildMenu();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

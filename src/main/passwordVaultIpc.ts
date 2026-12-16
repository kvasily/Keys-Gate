// IPC for the password vault (Tools > Password Vault): opening and locking the .kdbx file,
// editing it, copying with a clipboard that clears itself, locking when the computer is idle,
// and handing entry logins to sessions.
import { BrowserWindow, clipboard, dialog, ipcMain, powerMonitor } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KdbxVault, vaultErrorMessage } from './kdbxVault';
import type { Result } from '../shared/api';
import type { PasswordVaultSettings, PasswordVaultStatus, VaultEntryInput, VaultEntryPatch, VaultSnapshot } from '../shared/passwordVault';
import type { SessionConfig } from '../shared/types';

export interface PasswordVaultDeps {
  settings(): PasswordVaultSettings;
  saveSettings(next: PasswordVaultSettings): void;
  documentsDir(): string;
}

/** Marks a session password that lives in the vault; resolved only when a connection asks for it. */
const REF = 'pwvault:';

let vault: KdbxVault | null = null;
/** The file last opened, kept after locking so unlocking can offer it. */
let lastPath: string | null = null;
let lastKeyFile: string | null = null;
/** Files the user picked in a file dialog (or opened before); the window can't name others. */
const allowed = new Set<string>();
let clipTimer: NodeJS.Timeout | null = null;
let clipValue: string | null = null;

function broadcast(): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('pwvault:changed', status());
}

function status(): PasswordVaultStatus {
  return { open: !!vault, path: vault?.path ?? lastPath, keyFile: lastKeyFile };
}

function needVault(): KdbxVault {
  if (!vault) throw new Error('The password vault is locked.');
  return vault;
}

async function wrap<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    return { ok: false, error: vaultErrorMessage(err) };
  }
}

function checkPath(path: string): void {
  if (!allowed.has(path)) throw new Error('Choose the file again.');
}

function readKeyFile(path: string | null): Uint8Array | null {
  if (!path) return null;
  checkPath(path);
  return readFileSync(path);
}

/** Clears what we copied, unless the user has copied something else since. */
async function clearClipboard(): Promise<void> {
  if (clipTimer) clearTimeout(clipTimer);
  clipTimer = null;
  const ours = clipValue;
  clipValue = null;
  if (ours !== null && (await clipboard.readText().catch(() => null)) === ours) clipboard.clear();
}

async function copySecret(value: string, seconds: number): Promise<void> {
  await clearClipboard();
  await clipboard.writeText(value);
  if (seconds > 0) {
    clipValue = value;
    clipTimer = setTimeout(() => void clearClipboard(), seconds * 1000);
  }
}

export function lockPasswordVault(): void {
  if (!vault) return;
  vault = null;
  void clearClipboard();
  broadcast();
}

/**
 * Fills a session's username, and a reference to its password, from the vault entry it uses.
 * When the vault is locked or the entry is gone, the session is unchanged and asks as usual.
 */
export function applyVaultEntry(session: SessionConfig): SessionConfig {
  if (!session.vaultEntryId || !vault) return session;
  const s = vault.secret(session.vaultEntryId);
  if (!s) return session;
  return {
    ...session,
    username: session.username || s.username, // the session's own username wins, so fixing it there takes effect
    encryptedPassword: s.password ? REF + session.vaultEntryId : session.encryptedPassword,
  };
}

/** The password of the newest vault entry linked to `link`, when the vault is unlocked. */
export function vaultSecretForLink(link: string): string | undefined {
  if (!vault) return undefined;
  const id = vault.findLinked(link);
  const pw = id ? vault.secret(id)?.password : undefined;
  return pw || undefined;
}

/** Links an entry to a key after the key was made with the entry's password. Best effort. */
export async function linkVaultEntry(entryId: string | undefined, link: string): Promise<void> {
  if (!entryId || !vault?.hasEntry(entryId)) return;
  await vault.addLink(entryId, link).catch(() => undefined);
}

/** Group that secrets saved from other dialogs go into. */
const APP_GROUP = 'Key\u2019s Gate';

/** Resolves a reference made by applyVaultEntry; undefined when the value is not one. */
export function readVaultRef(value: string): string | null | undefined {
  if (!value.startsWith(REF)) return undefined;
  return vault?.secret(value.slice(REF.length))?.password ?? null;
}

export function registerPasswordVaultIpc(deps: PasswordVaultDeps): void {
  const initial = deps.settings();
  lastPath = initial.lastFile && existsSync(initial.lastFile) ? initial.lastFile : null;
  lastKeyFile = initial.lastKeyFile ?? null;
  if (lastPath) allowed.add(lastPath);
  if (lastKeyFile) allowed.add(lastKeyFile);

  const remember = (path: string, keyFile: string | null) => {
    lastPath = path;
    lastKeyFile = keyFile;
    deps.saveSettings({ ...deps.settings(), lastFile: path, lastKeyFile: keyFile ?? undefined });
  };
  const winOf = (e: Electron.IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)!;
  const changed = async (fn: (v: KdbxVault) => Promise<unknown>): Promise<Result<VaultSnapshot>> =>
    wrap(async () => { const v = needVault(); await fn(v); return v.snapshot(); });

  ipcMain.handle('pwvault:status', () => status());
  ipcMain.handle('pwvault:snapshot', () => vault?.snapshot() ?? null);

  ipcMain.handle('pwvault:choose-file', async (e, mode: 'open' | 'create') => {
    const filters = [{ name: 'Password database', extensions: ['kdbx'] }, { name: 'All files', extensions: ['*'] }];
    const base = lastPath ? dirname(lastPath) : deps.documentsDir();
    const path = mode === 'create'
      ? (await dialog.showSaveDialog(winOf(e), { title: 'New Password Vault', defaultPath: join(base, 'Passwords.kdbx'), filters })).filePath
      : (await dialog.showOpenDialog(winOf(e), { title: 'Open Password Vault', defaultPath: base, filters, properties: ['openFile'] })).filePaths[0];
    if (!path) return null;
    const final = mode === 'create' && !/\.kdbx$/i.test(path) ? `${path}.kdbx` : path;
    allowed.add(final);
    return final;
  });

  /** Picks a key file, or with 'create' makes a new random one and saves it where the user says. */
  ipcMain.handle('pwvault:choose-key-file', (e, mode: 'open' | 'create') => wrap(async () => {
    const base = lastPath ? dirname(lastPath) : deps.documentsDir();
    if (mode === 'create') {
      const r = await dialog.showSaveDialog(winOf(e), { title: 'Save New Key File', defaultPath: join(base, 'Passwords.keyx'), filters: [{ name: 'Key file', extensions: ['keyx', 'key'] }] });
      if (!r.filePath) return null;
      await writeFile(r.filePath, await KdbxVault.newKeyFile(), { mode: 0o600, flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
        throw err.code === 'EEXIST' ? new Error('A file with that name already exists; pick another name so it is not overwritten.') : err;
      });
      allowed.add(r.filePath);
      return r.filePath;
    }
    const r = await dialog.showOpenDialog(winOf(e), { title: 'Choose Key File', defaultPath: base, properties: ['openFile'] });
    const path = r.filePaths[0];
    if (!path) return null;
    allowed.add(path);
    return path;
  }));

  ipcMain.handle('pwvault:create', (_e, path: string, password: string, keyFile: string | null) => wrap(async () => {
    checkPath(path);
    const v = await KdbxVault.create(path, password, readKeyFile(keyFile));
    vault = v;
    remember(path, keyFile);
    broadcast();
    return v.snapshot();
  }));

  ipcMain.handle('pwvault:open', (_e, path: string, password: string, keyFile: string | null) => wrap(async () => {
    checkPath(path);
    const v = await KdbxVault.open(path, password, readKeyFile(keyFile));
    vault = v;
    remember(path, keyFile);
    broadcast();
    return v.snapshot();
  }));

  ipcMain.handle('pwvault:lock', () => lockPasswordVault());
  ipcMain.handle('pwvault:forget', () => {
    lockPasswordVault();
    lastPath = null;
    lastKeyFile = null;
    deps.saveSettings({ ...deps.settings(), lastFile: undefined, lastKeyFile: undefined });
    broadcast();
  });

  ipcMain.handle('pwvault:add-group', (_e, parentId: string, name: string) => changed((v) => v.addGroup(parentId, name)));
  ipcMain.handle('pwvault:rename-group', (_e, id: string, name: string) => changed((v) => v.renameGroup(id, name)));
  ipcMain.handle('pwvault:delete-group', (_e, id: string) => changed((v) => v.deleteGroup(id)));
  ipcMain.handle('pwvault:add-entry', (_e, groupId: string, input: VaultEntryInput) => wrap(async () => {
    const v = needVault();
    const id = await v.addEntry(groupId, input);
    return { id, snapshot: v.snapshot() };
  }));
  ipcMain.handle('pwvault:patch-entry', (_e, id: string, patch: VaultEntryPatch) => changed((v) => v.patchEntry(id, patch)));
  ipcMain.handle('pwvault:update-entry', (_e, id: string, input: VaultEntryInput) => changed((v) => v.updateEntry(id, input)));
  ipcMain.handle('pwvault:delete-entry', (_e, id: string) => changed((v) => v.deleteEntry(id)));
  ipcMain.handle('pwvault:move-entry', (_e, id: string, groupId: string) => changed((v) => v.moveEntry(id, groupId)));
  ipcMain.handle('pwvault:empty-bin', () => changed((v) => v.emptyRecycleBin()));
  ipcMain.handle('pwvault:change-key', (_e, password: string, keyFile: string | null) => wrap(async () => {
    const v = needVault();
    await v.changeKey(password, readKeyFile(keyFile));
    remember(v.path, keyFile);
  }));

  /** The password (or a protected extra field) of an entry, to show it or fill the edit form. */
  ipcMain.handle('pwvault:reveal', (_e, id: string, field?: string) => wrap(() => {
    const v = needVault();
    const value = field ? v.field(id, field) : v.secret(id)?.password;
    if (value == null) throw new Error('That entry is no longer in the vault.');
    return value;
  }));

  /** Copies a field. Passwords and protected fields clear from the clipboard after the set time. */
  ipcMain.handle('pwvault:copy', (_e, id: string, field: 'username' | 'password' | 'url' | string) => wrap(async () => {
    const v = needVault();
    const s = v.secret(id);
    if (!s) throw new Error('That entry is no longer in the vault.');
    const snap = v.snapshot().entries.find((x) => x.id === id)!;
    if (field === 'username') { await clipboard.writeText(s.username); return 0; }
    if (field === 'url') { await clipboard.writeText(snap.url); return 0; }
    const secs = deps.settings().clipboardSeconds;
    if (field === 'password') { await copySecret(s.password, secs); return secs; }
    const extra = snap.custom.find((c) => c.name === field);
    if (!extra) throw new Error('That field is no longer in the entry.');
    if (!extra.protected) { await clipboard.writeText(extra.value ?? ''); return 0; }
    await copySecret(v.field(id, field) ?? '', secs);
    return secs;
  }));

  /** Copies a freshly generated password (not yet saved anywhere) with the same auto-clear. */
  ipcMain.handle('pwvault:copy-text', async (_e, value: string) => { await copySecret(String(value), deps.settings().clipboardSeconds); return deps.settings().clipboardSeconds; });

  /** Saves a secret from another dialog (a passphrase being set, a login) as a new entry. */
  ipcMain.handle('pwvault:save-secret', (_e, input: VaultEntryInput, link?: string) => wrap(() => needVault().saveSecret(APP_GROUP, input, link || undefined)));
  ipcMain.handle('pwvault:link', (_e, id: string, link: string) => wrap(() => needVault().addLink(id, link)));
  /** The entry linked to a key or account, with its password, to fill an unlock prompt. */
  ipcMain.handle('pwvault:find-linked', (_e, link: string) => {
    if (!vault) return null;
    const id = vault.findLinked(link);
    const s = id ? vault.secret(id) : null;
    return id && s ? { id, title: s.title, username: s.username, password: s.password } : null;
  });

  // Lock after the computer has been idle for the set time, and when it locks or sleeps.
  setInterval(() => {
    const mins = deps.settings().autoLockMinutes;
    if (vault && mins > 0 && powerMonitor.getSystemIdleTime() >= mins * 60) lockPasswordVault();
  }, 15_000).unref();
  const onSleep = () => { if (deps.settings().lockOnSleep) lockPasswordVault(); };
  powerMonitor.on('lock-screen', onSleep);
  powerMonitor.on('suspend', onSleep);
}

/** On quit: don't leave a copied password behind. */
export function disposePasswordVault(): void {
  // No time to compare on the way out: if a copied password is still waiting to be cleared, clear now.
  if (clipValue !== null) clipboard.clear();
  if (clipTimer) clearTimeout(clipTimer);
  clipValue = null;
  vault = null;
}

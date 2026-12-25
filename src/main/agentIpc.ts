// IPC for the app's own SSH agent (Tools > SSH Agent) and the trusted host key manager
// (Tools > Trusted Host Keys).
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { utils, type ParsedKey } from 'ssh2';
import { focusedAppWindow, mainWindow } from './notesWindow';
import { BuiltinAgent, type AgentKeyEntry } from './builtinAgent';
import type { KnownHostsStore } from './knownHostsStore';
import { formatOpenSshKnownHosts, parseOpenSshKnownHosts } from '../shared/knownHosts';
import type { AgentSettings } from '../shared/productivity';
import { isPpk } from './ppk';

export interface AgentDeps {
  agentSettings(): AgentSettings;
  /** True for key files the key manager listed, so the renderer can't make us read any file. */
  isKnownKey(path: string): boolean;
  cachedPassphrase(path: string): string | undefined;
  rememberPassphrase(path: string, pass: string): void;
  knownHosts(): KnownHostsStore;
}

export type AgentAddResult = { entry?: AgentKeyEntry; error?: string; needPassphrase?: boolean };

/** Parses a private key file, returning null when it needs a (different) passphrase. */
export function openKeyFile(text: Buffer, passphrase?: string): ParsedKey | null {
  const parsed = utils.parseKey(text, passphrase);
  if (parsed instanceof Error) {
    if (/passphrase|encrypted|decrypt|bad decrypt/i.test(parsed.message)) return null;
    throw parsed;
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!key.isPrivateKey()) throw new Error('That file holds a public key, not a private key.');
  return key;
}

export function registerAgentIpc(agent: BuiltinAgent, deps: AgentDeps): void {
  agent.confirmUse = async (entry, purpose) => {
    const win = focusedAppWindow() ?? mainWindow();
    const message = purpose === 'forwarded'
      ? 'A server is asking to use one of your keys through agent forwarding.'
      : 'A login is asking to use one of your keys.';
    const opts = {
      type: 'question' as const,
      buttons: ['Allow', 'Deny'],
      defaultId: 1,
      cancelId: 1,
      title: 'SSH Agent',
      message,
      detail: `${entry.comment || '(no comment)'}\n${entry.type} ${entry.fingerprint}`,
    };
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  };
  const broadcast = () => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('agent:changed');
  };
  agent.onChange = broadcast;

  ipcMain.handle('agent:list', () => agent.list());
  ipcMain.handle('agent:add', (_e, path: string, passphrase?: string): AgentAddResult => {
    if (!deps.isKnownKey(path)) return { error: 'Pick the key in the key manager first.' };
    try {
      const text = readFileSync(path);
      if (isPpk(text.toString('utf8', 0, 64))) return { error: 'Import PuTTY keys in the key manager first, then add the converted key.' };
      const pass = passphrase ?? deps.cachedPassphrase(path);
      const key = openKeyFile(text, pass) ?? (pass !== undefined && passphrase === undefined ? openKeyFile(text) : null);
      if (!key) return { needPassphrase: true, error: passphrase !== undefined ? 'Wrong passphrase.' : undefined };
      if (passphrase) deps.rememberPassphrase(path, passphrase);
      const s = deps.agentSettings();
      return { entry: agent.add(key, { source: path, lifetimeMinutes: s.lifetimeMinutes, confirm: s.confirm }) };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle('agent:remove', (_e, id: string) => agent.remove(id));
  ipcMain.handle('agent:clear', () => agent.clear());

  ipcMain.handle('hostkeys:list', () => deps.knownHosts().all());
  ipcMain.handle('hostkeys:remove', (_e, ids: string[]) => deps.knownHosts().remove(ids));
  ipcMain.handle('hostkeys:import', async (e, replace: boolean) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const r = await dialog.showOpenDialog(win, { title: 'Import known_hosts', defaultPath: join(homedir(), '.ssh', 'known_hosts'), properties: ['openFile', 'showHiddenFiles'] });
    if (r.canceled) return null;
    try {
      const parsed = parseOpenSshKnownHosts(readFileSync(r.filePaths[0], 'utf8'));
      const result = deps.knownHosts().import(parsed.entries, replace);
      return { ...result, hashed: parsed.hashed, skipped: parsed.skipped };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle('hostkeys:export', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)!;
    const known = deps.knownHosts().all();
    const text = formatOpenSshKnownHosts(known);
    const r = await dialog.showSaveDialog(win, { title: 'Export known_hosts', defaultPath: 'known_hosts', properties: ['showHiddenFiles'] });
    if (r.canceled || !r.filePath) return null;
    try {
      writeFileSync(r.filePath, text, { mode: 0o644 });
      const lines = text.split('\n').filter(Boolean).length;
      return { written: lines, missing: Object.keys(known).length - lines, path: r.filePath };
    } catch (err) {
      return { error: (err as Error).message };
    }
  });
}

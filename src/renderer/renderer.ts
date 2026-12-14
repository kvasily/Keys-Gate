// Renderer entry: wires the toolbar, session manager, tabs, status bar and prompts together.
import type { MenuAction } from '../shared/api';
import { PROTOCOL_LABELS, newSession, type KeyInfo, type SessionConfig } from '../shared/types';
import { alertDialog, chooseDialog, confirmDialog, credentialDialog, hostKeyDialog, sessionDialog, type SessionDialogDeps } from './dialogs';
import { savedLoginsDialog } from './loginsUi';
import { h, icon, uid } from './dom';
import { keyManagerDialog } from './keyManager';
import { SessionManager } from './sessionManager';
import { ProductivityUi } from './productivityUi';
import { SftpTab } from './sftpTab';
import { TerminalTab } from './terminalTab';

type Tab = TerminalTab | SftpTab;

const api = window.skrt;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const tabs: Tab[] = [];

type Layout = 'tabs' | 'tile-v' | 'tile-h' | 'grid';
const LAYOUT_LABELS: Record<Layout, string> = { tabs: 'Tabbed', 'tile-v': 'Side by side', 'tile-h': 'Stacked', grid: 'Grid' };
let layout: Layout = (localStorage.getItem('layout') as Layout) || 'tabs';
const byConnection = new Map<string, Tab>();
let active: Tab | null = null;
/** The active tab if it is a terminal. */
const termTab = (): TerminalTab | null => (active instanceof TerminalTab ? active : null);
let currentKeywords: { re: RegExp; color: string }[] = [];

const productivity = new ProductivityUi(
  {
    send(text, toAll) {
      if (!toAll) return termTab()?.send(text) ? 1 : 0;
      let n = 0;
      for (const t of tabs) if (t instanceof TerminalTab && t.send(text)) n++;
      return n;
    },
  },
  (compiled) => {
    currentKeywords = compiled;
    for (const t of tabs) if (t instanceof TerminalTab) t.keywords.setRules(compiled);
  },
  () => requestAnimationFrame(() => tabs.forEach((t) => t.refit())),
  (scheme, ui) => applyAppearance(scheme, ui),
);

let defaultScheme = 'slate';
let uiTheme: 'dark' | 'light' | 'system' = 'dark';
const systemLight = window.matchMedia('(prefers-color-scheme: light)');
function applyAppearance(scheme: string, ui: typeof uiTheme): void {
  defaultScheme = scheme;
  uiTheme = ui;
  document.body.classList.toggle('light', ui === 'light' || (ui === 'system' && systemLight.matches));
  for (const t of tabs) if (t instanceof TerminalTab) t.applyScheme(scheme);
}
systemLight.addEventListener('change', () => applyAppearance(defaultScheme, uiTheme));

const tabEvents = {
  onActivate: (t: Tab) => activate(t),
  onClose: (t: Tab) => closeTab(t),
  onChange: (t: Tab) => {
    if (t.connectionId) byConnection.set(t.connectionId, t);
    if (t === active) updateStatusBar();
    updateToolbar();
  },
};

// ---------- tabs ----------

function openSftpTab(session: SessionConfig): void {
  if (session.protocol !== 'ssh2') {
    void alertDialog('SFTP', 'SFTP needs an SSH2 session.');
    return;
  }
  openTab(session, 'sftp');
}

function openTab(session: SessionConfig, kind: 'terminal' | 'sftp' = 'terminal'): Tab {
  const tab: Tab = kind === 'sftp' ? new SftpTab(structuredClone(session), tabEvents) : new TerminalTab(structuredClone(session), tabEvents);
  tabs.push(tab);
  $('tabbar').append(tab.tabEl);
  tab.mount($('terminals'));
  wireTabDrag(tab);
  if (tab instanceof TerminalTab) { tab.keywords.setRules(currentKeywords); tab.applyScheme(defaultScheme); }
  activate(tab);
  applyLayout();
  $('workspace').classList.add('has-tabs');
  // Wait one frame so the terminal is sized before the server learns its dimensions.
  requestAnimationFrame(() => { tab.refit(); void tab.connect(); });
  return tab;
}

function applyLayout(next: Layout = layout): void {
  layout = next;
  localStorage.setItem('layout', layout);
  const el = $('terminals');
  const tiled = layout !== 'tabs' && tabs.length > 1;
  el.className = tiled ? `tiled ${layout === 'grid' ? 'tile-grid' : layout}` : '';
  el.style.gridTemplateColumns = tiled && layout === 'grid' ? `repeat(${Math.ceil(Math.sqrt(tabs.length))}, minmax(0, 1fr))` : '';
  // In tiled mode pane order follows tab order.
  for (const t of tabs) el.append(t.host);
  requestAnimationFrame(() => tabs.forEach((t) => t.refit()));
  updateStatusBar();
}

function activate(tab: Tab | null): void {
  active = tab;
  for (const t of tabs) t.setActive(t === tab);
  updateStatusBar();
  updateToolbar();
}

function closeTab(tab: Tab): void {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (tab.connectionId) byConnection.delete(tab.connectionId);
  tab.dispose();
  if (active === tab) activate(tabs[Math.min(i, tabs.length - 1)] ?? null);
  if (!tabs.length) $('workspace').classList.remove('has-tabs');
  applyLayout();
}

function cycle(delta: number): void {
  if (!tabs.length) return;
  const i = active ? tabs.indexOf(active) : 0;
  activate(tabs[(i + delta + tabs.length) % tabs.length]);
}

let dragged: Tab | null = null;
function wireTabDrag(tab: Tab): void {
  const el = tab.tabEl;
  el.addEventListener('dragstart', () => { dragged = tab; el.classList.add('dragging'); });
  el.addEventListener('dragend', () => { dragged = null; el.classList.remove('dragging'); });
  el.addEventListener('dragover', (e) => {
    if (!dragged || dragged === tab) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    el.parentElement!.insertBefore(dragged.tabEl, after ? el.nextSibling : el);
    tabs.splice(tabs.indexOf(dragged), 1);
    tabs.splice(tabs.indexOf(tab) + (after ? 1 : 0), 0, dragged);
  });
  el.addEventListener('drop', () => applyLayout());
}

// ---------- connection events ----------

api.onData((id, data) => byConnection.get(id)?.handleData(data));
api.onStatus((id, status, message) => byConnection.get(id)?.setStatus(status, message));
api.onLogStatus((id, path, error) => {
  const t = byConnection.get(id);
  if (t instanceof TerminalTab) t.setLogPath(path);
  if (error) void alertDialog('Logging', `Could not start the session log: ${error}`);
});
// ---------- scripts ----------
let scriptConnection: string | null = null;
api.onScriptLog((id, line) => {
  if (id !== scriptConnection) return;
  const log = $('sp-log');
  log.textContent = (log.textContent + line + '\n').slice(-20000);
  log.scrollTop = log.scrollHeight;
});
api.onScriptStatus((id, name, state, error) => {
  if (state === 'running') { scriptConnection = id; $('sp-log').textContent = ''; }
  if (id !== scriptConnection) return;
  $('script-panel').hidden = false;
  $('sp-name').textContent = name;
  const st = $('sp-state');
  st.className = state;
  st.textContent = state === 'running' ? 'Running' : state === 'done' ? 'Finished' : `Failed: ${error ?? ''}`;
  ($('sp-stop') as HTMLButtonElement).hidden = state !== 'running';
  productivityLayout();
});
$('sp-stop').onclick = () => { if (scriptConnection) api.stopScript(scriptConnection); };
$('sp-close').onclick = () => { $('script-panel').hidden = true; productivityLayout(); };
function productivityLayout(): void {
  requestAnimationFrame(() => tabs.forEach((t) => t.refit()));
}

api.onTransfer((p) => { const t = byConnection.get(p.connectionId); if (t instanceof SftpTab) t.onProgress(p); });
api.onHostKeyPrompt(async (p) => api.answerHostKey(p.requestId, await hostKeyDialog(p)));
api.onCredentialPrompt(async (p) => api.answerCredentials(p.requestId, await credentialDialog(p)));

// ---------- session dialogs ----------

const sessions = new SessionManager({
  connect: (s) => openTab(s),
  sftp: (s) => openSftpTab(s),
  edit: (s) => void editSession(s),
  create: (folderId) => void createSession(folderId),
});

async function dialogDeps(): Promise<SessionDialogDeps> {
  return { encrypt: api.encryptSecret, chooseKey: api.chooseKeyFile, listSerial: api.listSerialPorts, listShells: api.listShells, savedSessions: sessions.allSessions(), savedLogins: await api.loadLogins() };
}

/** Puts a public key on the server of a saved SSH2 session, then offers to use the key there. */
async function installKeyFlow(key: KeyInfo): Promise<void> {
  const candidates = sessions.allSessions().filter((s) => s.protocol === 'ssh2');
  if (!candidates.length) { await alertDialog('Install Public Key', 'Save an SSH2 session for the server first, then try again.'); return; }
  const picked = await chooseDialog('Install Public Key', `Add ${key.comment || key.type} to authorized_keys on:`, candidates.map((s) => ({ value: s.id, label: `${s.name} (${s.username ? s.username + '@' : ''}${s.host})` })), 'Install');
  const session = candidates.find((s) => s.id === picked);
  if (!session) return;
  setStatusText(`Installing key on ${session.host}...`);
  const r = await api.installKey(session, key.publicKey!);
  setStatusText('');
  if (!r.ok) { await alertDialog('Install Public Key', `The key was not installed: ${r.error}`); return; }
  const what = r.value.added ? `The key was added to ${r.value.path}.` : `The key was already in ${r.value.path}.`;
  const usesIt = session.privateKeyPath === key.path && session.authMethods[0] === 'publickey';
  if (usesIt) { await alertDialog('Install Public Key', [what, r.value.note].filter(Boolean).join(' ')); return; }
  const use = await confirmDialog('Install Public Key', `${what} ${r.value.note ?? ''} Use this key for "${session.name}" from now on?`, 'Use Key');
  if (use) await sessions.saveSession({ ...session, privateKeyPath: key.path, authMethods: ['publickey', ...session.authMethods.filter((m) => m !== 'publickey')] });
}

function openLocalShell(): void {
  openTab(newSession({ id: uid('s'), name: 'Local shell', protocol: 'local', port: 0, authMethods: [] }));
}

async function quickConnect(): Promise<void> {
  const r = await sessionDialog(newSession({ id: uid('s'), name: '' }), 'quick', await dialogDeps());
  if (!r) return;
  if (r.save) await sessions.saveSession(r.session);
  openTab(r.session);
}

async function createSession(folderId: string): Promise<void> {
  const r = await sessionDialog(newSession({ id: uid('s'), name: '' }), 'new', await dialogDeps());
  if (!r) return;
  await sessions.saveSession(r.session, folderId);
  if (r.connect) openTab(r.session);
}

async function editSession(s: SessionConfig): Promise<void> {
  const r = await sessionDialog(s, 'edit', await dialogDeps());
  if (r) await sessions.saveSession(r.session);
}

// ---------- toolbar / status bar ----------

const toolbarButtons: Record<string, HTMLButtonElement> = {};
function buildToolbar(): void {
  const tb = $('toolbar');
  const btn = (key: string, ico: string, label: string, title: string, fn: () => void) => {
    const b = h('button', { class: 'tb-btn', title, onclick: fn }, icon(ico), label);
    toolbarButtons[key] = b;
    tb.append(b);
  };
  const sep = () => tb.append(h('span', { class: 'tb-sep' }));
  btn('sessions', 'sidebar', '', 'Show or hide the session manager (Alt+M)', () => run('toggle-session-manager'));
  btn('quick', 'quick', 'Quick Connect', 'Connect to a host without saving it (Alt+Q)', () => run('quick-connect'));
  btn('connect', 'connect', 'Connect', 'Connect the selected session', () => run('connect-selected'));
  btn('local', 'shell', 'Local', 'Open a local shell tab (Ctrl+Shift+L)', () => run('new-local-shell'));
  sep();
  btn('reconnect', 'reconnect', 'Reconnect', 'Reconnect the current tab (Alt+R)', () => run('reconnect'));
  btn('disconnect', 'disconnect', 'Disconnect', 'Disconnect the current tab', () => active?.disconnect());
  btn('clone', 'clone', 'Clone', 'Open another tab for the same session (Ctrl+Shift+T)', () => run('duplicate-tab'));
  btn('sftp', 'folder', 'SFTP', 'Open an SFTP file browser for this session (Alt+P)', () => run('open-sftp'));
  btn('log', 'log', 'Log', 'Start or stop logging this session to a file (Alt+L)', () => run('toggle-logging'));
  btn('keys', 'key', 'Keys', 'Key Manager (Alt+K)', () => run('key-manager'));
  btn('layout', 'tile', 'Layout', 'Switch between tabbed and tiled layouts (Alt+1 to Alt+4)', () => run('layout-cycle'));
  sep();
  btn('copy', 'copy', '', 'Copy (Ctrl+Shift+C)', () => run('copy'));
  btn('paste', 'paste', '', 'Paste (Ctrl+Shift+V)', () => run('paste'));
  btn('find', 'find', '', 'Find (Ctrl+Shift+F)', () => run('find'));
  updateToolbar();
}

function updateToolbar(): void {
  const connected = active?.status === 'connected' || active?.status === 'connecting';
  toolbarButtons.reconnect && (toolbarButtons.reconnect.disabled = !active || connected);
  toolbarButtons.disconnect && (toolbarButtons.disconnect.disabled = !connected);
  for (const k of ['copy', 'paste', 'find', 'log']) toolbarButtons[k] && (toolbarButtons[k].disabled = !termTab());
  for (const k of ['clone']) toolbarButtons[k] && (toolbarButtons[k].disabled = !active);
}

/** A short note in the status bar; cleared with '' (the active tab's status shows again). */
function setStatusText(text: string): void {
  if (text) $('st-message').textContent = text;
  else updateStatusBar();
}

function updateStatusBar(): void {
  const t = active;
  $('st-message').textContent = t ? t.statusMessage || t.status : 'Ready';
  $('st-protocol').textContent = t ? (t instanceof SftpTab ? 'SFTP' : PROTOCOL_LABELS[t.session.protocol]) : '';
  $('st-layout').textContent = tabs.length > 1 && layout !== 'tabs' ? LAYOUT_LABELS[layout] : '';
  $('st-term').textContent = t instanceof TerminalTab ? t.session.terminal.terminalType : '';
  $('st-log').textContent = t instanceof TerminalTab && t.logPath ? 'Logging' : '';
  $('st-log').title = t instanceof TerminalTab && t.logPath ? t.logPath : '';
  $('st-size').textContent = t instanceof TerminalTab ? `${t.term.cols} × ${t.term.rows}` : '';
}

// ---------- find bar ----------

const findBar = $('find-bar');
const findInput = $<HTMLInputElement>('find-input');
function openFind(): void {
  if (!termTab()) return;
  findBar.hidden = false;
  findInput.select();
  findInput.focus();
}
function closeFind(): void {
  findBar.hidden = true;
  termTab()?.search.clearDecorations();
  termTab()?.term.focus();
}
const findOpts = { decorations: { matchOverviewRuler: '#e3b341', activeMatchColorOverviewRuler: '#2bb3a3', matchBackground: '#e3b34155', activeMatchBackground: '#2bb3a399' } };
$('find-next').onclick = () => termTab()?.search.findNext(findInput.value, findOpts);
$('find-prev').onclick = () => termTab()?.search.findPrevious(findInput.value, findOpts);
$('find-close').onclick = closeFind;
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') (e.shiftKey ? termTab()?.search.findPrevious(findInput.value, findOpts) : termTab()?.search.findNext(findInput.value, findOpts));
  if (e.key === 'Escape') closeFind();
});

// ---------- splitter ----------

function wireSplitter(): void {
  const splitter = $('splitter');
  const pane = $('session-manager');
  const saved = Number(localStorage.getItem('sm-width'));
  if (saved) pane.style.width = `${saved}px`;
  if (localStorage.getItem('sm-hidden') === '1') pane.classList.add('hidden');
  splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    splitter.classList.add('dragging');
    const move = (ev: MouseEvent) => (pane.style.width = `${Math.max(160, Math.min(600, ev.clientX))}px`);
    const up = () => {
      splitter.classList.remove('dragging');
      localStorage.setItem('sm-width', String(pane.offsetWidth));
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

// ---------- actions ----------

async function run(action: MenuAction): Promise<void> {
  switch (action) {
    case 'quick-connect': return quickConnect();
    case 'new-session': return createSession(sessions.targetFolderId());
    case 'new-local-shell': return openLocalShell();
    case 'toggle-session-manager': {
      const hidden = $('session-manager').classList.toggle('hidden');
      localStorage.setItem('sm-hidden', hidden ? '1' : '0');
      active?.refit();
      if (!hidden) $('sm-tree').focus();
      return;
    }
    case 'connect-selected': {
      const s = sessions.selectedSession();
      if (s) openTab(s);
      else await alertDialog('Connect', 'Select a session in the session manager first.');
      return;
    }
    case 'reconnect': if (active && (active.status === 'disconnected' || active.status === 'error')) await active.connect(); return;
    case 'duplicate-tab': if (active) openTab(active.session, active instanceof SftpTab ? 'sftp' : 'terminal'); return;
    case 'close-tab': if (active) closeTab(active); return;
    case 'next-tab': return cycle(1);
    case 'prev-tab': return cycle(-1);
    case 'copy': return termTab()?.copy();
    case 'paste': return termTab()?.paste();
    case 'select-all': return termTab()?.term.selectAll();
    case 'clear-scrollback': return termTab()?.term.clear();
    case 'find': return openFind();
    case 'zoom-in': return termTab()?.setZoom(1);
    case 'zoom-out': return termTab()?.setZoom(-1);
    case 'zoom-reset': return termTab()?.setZoom('reset');
    case 'key-manager': await keyManagerDialog({ onInstall: (k) => void installKeyFlow(k) }); return;
    case 'saved-logins': await savedLoginsDialog(sessions.allSessions()); return;
    case 'forget-passphrases': {
      const n = await api.forgetPassphrases();
      setStatusText(n ? `Forgot ${n} cached key passphrase${n === 1 ? '' : 's'}.` : 'No key passphrases were cached.');
      return;
    }
    case 'toggle-logging': {
      const t = termTab();
      if (!t || !t.connectionId || t.status !== 'connected') return alertDialog('Logging', 'Connect a terminal session first.');
      if (t.logPath) { await api.stopLog(t.connectionId); t.setLogPath(null); return; }
      const r = await api.startLog(t.connectionId);
      if (r?.ok) t.setLogPath(r.value);
      else if (r) await alertDialog('Logging', `Could not start the log: ${r.error}`);
      return;
    }
    case 'toggle-button-bar': return productivity.toggleButtonBar();
    case 'toggle-command-window': return productivity.toggleCommandWindow();
    case 'keywords': return productivity.editKeywords();
    case 'add-button': return productivity.editButton();
    case 'appearance': return productivity.editAppearance();
    case 'run-script': {
      const t = termTab();
      if (!t || !t.connectionId || t.status !== 'connected') return alertDialog('Run Script', 'Connect a terminal session first. The script runs in the active session.');
      const r = await api.runScript(t.connectionId);
      if (r && !r.ok) await alertDialog('Run Script', r.error);
      return;
    }
    case 'stop-script': if (scriptConnection) api.stopScript(scriptConnection); return;
    case 'export-settings': {
      const r = await api.exportSettings();
      if (!r.ok) return alertDialog('Export', `Export failed: ${r.error}`);
      if (r.value) return alertDialog('Export', `Saved to ${r.value}. Saved passwords are not included.`);
      return;
    }
    case 'import-settings': {
      const r = await api.importSettings();
      if (!r.ok) return alertDialog('Import', `Import failed: ${r.error}`);
      if (!r.value) return;
      await sessions.load();
      await productivity.load();
      return alertDialog('Import', `Imported ${r.value.sessions} session${r.value.sessions === 1 ? '' : 's'} into a new folder. Buttons and keywords were merged.`);
    }
    case 'import-ssh-config': {
      const r = await api.importSshConfig();
      if (!r.ok) return alertDialog('Import', `Import failed: ${r.error}`);
      if (!r.value) return;
      await sessions.load();
      return alertDialog('Import', r.value.sessions
        ? `Imported ${r.value.sessions} host${r.value.sessions === 1 ? '' : 's'} from ${r.value.path} into the "OpenSSH config" folder.`
        : `No hosts found in ${r.value.path}.`);
    }
    case 'open-sftp': {
      const s = active?.session.protocol === 'ssh2' ? active.session : sessions.selectedSession();
      if (s?.protocol === 'ssh2') openSftpTab(s);
      else await alertDialog('SFTP', 'Open an SSH2 tab, or select an SSH2 session in the session manager, first.');
      return;
    }
    case 'layout-tabs': return applyLayout('tabs');
    case 'layout-tile-v': return applyLayout('tile-v');
    case 'layout-tile-h': return applyLayout('tile-h');
    case 'layout-grid': return applyLayout('grid');
    case 'layout-cycle': {
      const order: Layout[] = ['tabs', 'tile-v', 'tile-h', 'grid'];
      return applyLayout(order[(order.indexOf(layout) + 1) % order.length]);
    }
    case 'about': {
      const info = await api.appInfo();
      return alertDialog(`About ${info.name}`, `${info.name} ${info.version}. A free, open-source SSH and terminal client. Released under the MIT license.`);
    }
  }
}

api.onMenu((a) => void run(a));
document.querySelectorAll<HTMLElement>('[data-action]').forEach((el) =>
  el.addEventListener('click', (e) => { e.preventDefault(); void run(el.dataset.action as MenuAction); }));

window.addEventListener('beforeunload', () => tabs.forEach((t) => t.disconnect()));

buildToolbar();
wireSplitter();
void sessions.load();
void productivity.load();

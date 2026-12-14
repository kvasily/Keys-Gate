// Renderer entry: wires the toolbar, session manager, tabs, status bar and prompts together.
import type { MenuAction } from '../shared/api';
import { PROTOCOL_LABELS, newSession, type SessionConfig } from '../shared/types';
import { alertDialog, credentialDialog, hostKeyDialog, sessionDialog } from './dialogs';
import { h, icon, uid } from './dom';
import { keyManagerDialog } from './keyManager';
import { SessionManager } from './sessionManager';
import { TerminalTab } from './terminalTab';

const api = window.skrt;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const tabs: TerminalTab[] = [];

type Layout = 'tabs' | 'tile-v' | 'tile-h' | 'grid';
const LAYOUT_LABELS: Record<Layout, string> = { tabs: 'Tabbed', 'tile-v': 'Side by side', 'tile-h': 'Stacked', grid: 'Grid' };
let layout: Layout = (localStorage.getItem('layout') as Layout) || 'tabs';
const byConnection = new Map<string, TerminalTab>();
let active: TerminalTab | null = null;

const tabEvents = {
  onActivate: (t: TerminalTab) => activate(t),
  onClose: (t: TerminalTab) => closeTab(t),
  onChange: (t: TerminalTab) => {
    if (t.connectionId) byConnection.set(t.connectionId, t);
    if (t === active) updateStatusBar();
    updateToolbar();
  },
};

// ---------- tabs ----------

function openTab(session: SessionConfig): TerminalTab {
  const tab = new TerminalTab(structuredClone(session), tabEvents);
  tabs.push(tab);
  $('tabbar').append(tab.tabEl);
  tab.mount($('terminals'));
  wireTabDrag(tab);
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

function activate(tab: TerminalTab | null): void {
  active = tab;
  for (const t of tabs) t.setActive(t === tab);
  updateStatusBar();
  updateToolbar();
}

function closeTab(tab: TerminalTab): void {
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

let dragged: TerminalTab | null = null;
function wireTabDrag(tab: TerminalTab): void {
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
api.onHostKeyPrompt(async (p) => api.answerHostKey(p.requestId, await hostKeyDialog(p)));
api.onCredentialPrompt(async (p) => api.answerCredentials(p.requestId, await credentialDialog(p)));

// ---------- session dialogs ----------

const sessions = new SessionManager({
  connect: (s) => openTab(s),
  edit: (s) => void editSession(s),
  create: (folderId) => void createSession(folderId),
});

async function quickConnect(): Promise<void> {
  const r = await sessionDialog(newSession({ id: uid('s'), name: '' }), 'quick', api.encryptSecret, api.chooseKeyFile, api.listSerialPorts);
  if (!r) return;
  if (r.save) await sessions.saveSession(r.session);
  openTab(r.session);
}

async function createSession(folderId: string): Promise<void> {
  const r = await sessionDialog(newSession({ id: uid('s'), name: '' }), 'new', api.encryptSecret, api.chooseKeyFile, api.listSerialPorts);
  if (!r) return;
  await sessions.saveSession(r.session, folderId);
  if (r.connect) openTab(r.session);
}

async function editSession(s: SessionConfig): Promise<void> {
  const r = await sessionDialog(s, 'edit', api.encryptSecret, api.chooseKeyFile, api.listSerialPorts);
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
  sep();
  btn('reconnect', 'reconnect', 'Reconnect', 'Reconnect the current tab (Alt+R)', () => run('reconnect'));
  btn('disconnect', 'disconnect', 'Disconnect', 'Disconnect the current tab', () => active?.disconnect());
  btn('clone', 'clone', 'Clone', 'Open another tab for the same session (Ctrl+Shift+T)', () => run('duplicate-tab'));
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
  for (const k of ['copy', 'paste', 'find', 'clone']) toolbarButtons[k] && (toolbarButtons[k].disabled = !active);
}

function updateStatusBar(): void {
  const t = active;
  $('st-message').textContent = t ? t.statusMessage || t.status : 'Ready';
  $('st-protocol').textContent = t ? PROTOCOL_LABELS[t.session.protocol] : '';
  $('st-layout').textContent = tabs.length > 1 && layout !== 'tabs' ? LAYOUT_LABELS[layout] : '';
  $('st-term').textContent = t ? t.session.terminal.terminalType : '';
  $('st-size').textContent = t ? `${t.term.cols} × ${t.term.rows}` : '';
}

// ---------- find bar ----------

const findBar = $('find-bar');
const findInput = $<HTMLInputElement>('find-input');
function openFind(): void {
  if (!active) return;
  findBar.hidden = false;
  findInput.select();
  findInput.focus();
}
function closeFind(): void {
  findBar.hidden = true;
  active?.search.clearDecorations();
  active?.term.focus();
}
const findOpts = { decorations: { matchOverviewRuler: '#e3b341', activeMatchColorOverviewRuler: '#2bb3a3', matchBackground: '#e3b34155', activeMatchBackground: '#2bb3a399' } };
$('find-next').onclick = () => active?.search.findNext(findInput.value, findOpts);
$('find-prev').onclick = () => active?.search.findPrevious(findInput.value, findOpts);
$('find-close').onclick = closeFind;
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') (e.shiftKey ? active?.search.findPrevious(findInput.value, findOpts) : active?.search.findNext(findInput.value, findOpts));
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
    case 'duplicate-tab': if (active) openTab(active.session); return;
    case 'close-tab': if (active) closeTab(active); return;
    case 'next-tab': return cycle(1);
    case 'prev-tab': return cycle(-1);
    case 'copy': return active?.copy();
    case 'paste': return active?.paste();
    case 'select-all': return active?.term.selectAll();
    case 'clear-scrollback': return active?.term.clear();
    case 'find': return openFind();
    case 'zoom-in': return active?.setZoom(1);
    case 'zoom-out': return active?.setZoom(-1);
    case 'zoom-reset': return active?.setZoom('reset');
    case 'key-manager': await keyManagerDialog(); return;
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

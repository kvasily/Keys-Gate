// Renderer entry: wires the toolbar, session manager, tabs, status bar and prompts together.
import type { MenuAction } from '../shared/api';
import { DEFAULT_PORTS, PROTOCOL_LABELS, newSession, type KeyInfo, type SessionConfig, type ShellInfo } from '../shared/types';
import { alertDialog, chooseDialog, dialogOpen, openDialog, confirmDialog, credentialDialog, hostKeyDialog, indFileDialog, sessionDialog, textDialog, type SessionDialogDeps, type CredentialContext } from './dialogs';
import { savedLoginsDialog } from './loginsUi';
import { passwordVaultDialog } from './passwordVaultUi';
import { h, icon, uid } from './dom';
import { keyManagerDialog } from './keyManager';
import { SessionManager } from './sessionManager';
import { ProductivityUi } from './productivityUi';
import { SftpTab } from './sftpTab';
import { TerminalTab } from './terminalTab';
import { startLocalizing, tr } from './localize';
import { showKeysAmpersand } from './ampersand';
import { packetTracerDialog } from './packetTracerUi';
import { PacketTracerPanel } from './packetTracerPanel';
import type { PtDevice, PtRename } from '../shared/packetTracer';
import { startOptionHelp } from './optionHelp';
import { resolveLanguage } from '../shared/i18n';
import { SplitView, dropSide, type Layout, type Side } from '../shared/splitView';
import { groupColor, resolveTargets, stripSecrets, workspaceSession, type TerminalBehavior, type WorkspaceTab } from '../shared/terminalPrefs';
import { workspaceDialog } from './workspaceUi';
import { activeSessionsDialog, bulkEditDialog, commandManagerDialog, commandPicker, formatDuration, type ActiveSessionAction, type ActiveSessionRow } from './sessionToolsUi';
import { setTftpIndicator, tftpDialog } from './tftpUi';
import { smartCardDialog } from './smartCardUi';
import { hostKeysDialog, sshAgentDialog } from './agentUi';
import { customizeDialog } from './customizeUi';
import { helpSearchDialog } from './helpSearchUi';
import { ExtensionManager } from './extensionHost';
import { SideDock } from './sideDock';
import { extensionUpdatesDialog, extensionsDialog } from './extensionsUi';
import { setLarpSpeed, startLarpMode } from './larpUi';
import { pgpKeyManagerDialog } from './pgpManager';
import type { LarpSpeed } from '../shared/larp';
import { KIOSK_ACTIONS, itemAllowed, toolbarVisible, type CustomMenuItem, type Customization } from '../shared/customMenu';
import { POLICY_KEYS, type Policy } from '../shared/policy';
import { parseConnectTarget, searchSessions, sessionFromTemplate } from '../shared/sessionTools';
import type { InstalledExtension } from '../shared/extensions';
import { unescapeSendText, type Appearance } from '../shared/productivity';
import { brightnessFilter, GUIDE_SCHEME_ID } from '../shared/themes';
import { renderColorKey } from './colorKey';
import { chooseLookDialog, shouldAskLook, linuxLookDialog, shouldOfferLinuxLook } from './lookChoice';
import { QuickHighlight } from './quickHighlight';
import { isFirstRun, shouldOfferTour, startWelcomeTour } from './welcomeTour';
import { firstRunExtensionsDialog, shouldOfferExtensions } from './firstRunExtensions';
import { firstRunUpdatesDialog, updateOfferDialog } from './updateOffer';
import { TabLocker, explainNoTabs } from './tabLock';
import { NotesPanel } from './notesPanel';
import { NoteTab, isFindKey } from './noteTab';
import { appLockDialog, onAppLock, coverEarly, firstRunAppLockDialog, isAppLocked, lockApp, whenUnlocked, lockAtStart, shouldOfferAppLock, watchIdleApp } from './appLock';
import { lockVault, masterPasswordDialog, resetUnlockSkip, unlockPrompt } from './vaultUi';

type Tab = TerminalTab | SftpTab | NoteTab;
/** Tabs that hold a session (not a note). */
type SessionTab = TerminalTab | SftpTab;
const sessionTabs = (): SessionTab[] => tabs.filter((t): t is SessionTab => !(t instanceof NoteTab));

const api = window.kg;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const tabs: Tab[] = [];

const LAYOUT_LABELS: Record<Layout, string> = { tabs: 'Tabbed', 'tile-v': 'Side by side', 'tile-h': 'Stacked', grid: 'Grid' };
/** The tabs shown together. New tabs open on their own, never in the split. */
const split = new SplitView<Tab>();
const byConnection = new Map<string, SessionTab>();
let active: Tab | null = null;
/** The active tab if it is a terminal. */
const termTab = (): TerminalTab | null => (active instanceof TerminalTab ? active : null);
const dock = new SideDock();
// Set once the panel is made below; tab changes before that have nothing to update.
let ptPanel: PacketTracerPanel | undefined;
// Sessions are made further down; the extensions only ask for them later.
/** The terminal last in front: a note's buttons send to it while the note's tab is in front. */
let lastTerminal: TerminalTab | null = null;
const noteTarget = (): TerminalTab | null => termTab() ?? (active instanceof NoteTab && lastTerminal && tabs.includes(lastTerminal) ? lastTerminal : null);
const extensions = new ExtensionManager(noteTarget, dock, () => sessions.allSessions());
let currentKeywords: { re: RegExp; color: string }[] = [];
let savedKeywords: { re: RegExp; color: string }[] = [];
let quickKeywords: { re: RegExp; color: string }[] = [];
/** Quick highlights win over saved keywords where they overlap. */
function applyKeywords(): void {
  currentKeywords = [...quickKeywords, ...savedKeywords];
  for (const t of tabs) if (t instanceof TerminalTab) t.keywords.setRules(currentKeywords);
}

const productivity = new ProductivityUi(
  {
    send(text, target) {
      const tiled = split.shown(active);
      const terms = tabs.filter((t): t is TerminalTab => t instanceof TerminalTab);
      const ids = resolveTargets(terms.map((t, i) => ({
        id: String(i), connected: t.status === 'connected', active: t === active, visible: tiled ? split.visible(t) : t === active, group: t.group ?? undefined,
      })), target);
      let n = 0;
      for (const id of ids) if (terms[Number(id)].send(text)) n++;
      return n;
    },
    groups: () => knownGroups(),
    runScript: (path, args) => void (async () => {
      const t = termTab();
      if (!t || !t.connectionId || t.status !== 'connected') return alertDialog('Run Script', 'Connect a terminal session first. The script runs in the active session.');
      const r = await api.runScriptFile(t.connectionId, path, args);
      if (!r.ok) await alertDialog('Run Script', r.error);
    })(),
  },
  (compiled) => {
    savedKeywords = compiled;
    applyKeywords();
  },
  () => requestAnimationFrame(() => tabs.forEach((t) => t.refit())),
  (a) => applyAppearance(a),
);

let defaultScheme = 'slate';
let look: Appearance = { scheme: 'slate', ui: 'dark', appBrightness: 100, terminalBrightness: 100, colorKey: true, keysAmpersand: false };
const systemLight = window.matchMedia('(prefers-color-scheme: light)');
function applyAppearance(a: Appearance): void {
  look = a;
  defaultScheme = a.scheme;
  document.body.classList.toggle('light', a.ui === 'light' || (a.ui === 'system' && systemLight.matches));
  // Brightness is a filter on the window's parts (see styles.css), the terminal's set apart from the rest.
  document.documentElement.style.setProperty('--app-filter', brightnessFilter(a.appBrightness));
  document.documentElement.style.setProperty('--term-filter', brightnessFilter(a.terminalBrightness));
  showKeysAmpersand(a.keysAmpersand);
  for (const t of tabs) if (t instanceof TerminalTab) t.applyScheme(a.scheme);
  updateColorKey();
}
systemLight.addEventListener('change', () => applyAppearance(look));

/** Set when the Linux extension was just installed; the look is offered once its dialog closes. */
let linuxJustInstalled = false;
function onExtensionInstalled(x: InstalledExtension): void {
  extensions.load(x);
  if (x.manifest.id === 'linux') linuxJustInstalled = true;
}
async function offerLinuxLook(): Promise<void> {
  if (!linuxJustInstalled) return;
  linuxJustInstalled = false;
  if (kiosk || !shouldOfferLinuxLook(look.scheme)) return;
  if (await linuxLookDialog(document.body.classList.contains('light'))) {
    await productivity.setAppearance({ scheme: GUIDE_SCHEME_ID, colorKey: true });
  }
}

/** Shows the color key for the active terminal's scheme, if it has one. */
function updateColorKey(): void {
  const t = termTab();
  renderColorKey($('color-key'), t ? t.schemeFor(defaultScheme) : null, look.colorKey,
    () => void productivity.setAppearance({ colorKey: false }));
}

// ---------- tab groups ----------

/** Group names in the order they were first used, so each keeps its color. */
let groupOrder: string[] = JSON.parse(localStorage.getItem('tab-groups') ?? '[]');
function rememberGroup(name: string): void {
  if (!groupOrder.includes(name)) { groupOrder.push(name); localStorage.setItem('tab-groups', JSON.stringify(groupOrder)); }
}
/** Groups that have at least one open tab. */
function knownGroups(): string[] {
  const used = new Set(tabs.map((t) => (t instanceof TerminalTab ? t.group : null)).filter((g): g is string => !!g));
  return groupOrder.filter((g) => used.has(g));
}
function setTabGroup(t: TerminalTab, group: string | null): void {
  if (group) rememberGroup(group);
  t.setGroup(group, group ? groupColor(group, groupOrder) : undefined);
  productivity.refreshTargets();
}

/** A small floating menu at the pointer. Entries with `sub` open a nested list in place. */
type MenuEntry = { label: string; run?: () => void; danger?: boolean; disabled?: boolean; checked?: boolean } | 'sep';
function popupMenu(e: MouseEvent, entries: MenuEntry[]): void {
  const menu = $('context-menu');
  menu.replaceChildren(...entries.map((x) => x === 'sep' ? h('hr') : h('button', {
    class: `${x.danger ? 'danger' : ''}${x.checked ? ' checked' : ''}`, disabled: !!x.disabled,
    onclick: () => { menu.hidden = true; x.run?.(); },
  }, x.label)));
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(e.clientY, innerHeight - r.height - 4)}px`;
}

function tabMenu(t: TerminalTab, e: MouseEvent): void {
  const groups = groupOrder.slice();
  const down = t.status === 'disconnected' || t.status === 'error';
  popupMenu(e, [
    { label: 'Rename Tab...', run: () => void renameTab(t) },
    { label: 'Group...', run: () => groupMenu(t, e, groups) },
    'sep',
    { label: down ? 'Reconnect' : 'Disconnect', run: () => (down ? void t.connect() : t.disconnect()) },
    { label: 'Clone Session', run: () => cloneTab(t) },
    'sep',
    split.has(t)
      ? { label: 'Move to Its Own Tab', run: () => moveToOwnTab(t) }
      : { label: 'Show Below the Current Tab', disabled: !active || active === t, run: () => { if (active) dropIntoSplit([t], active, split.shown(active) && split.layout !== 'tile-h' ? 'right' : 'bottom'); } },
    { label: 'Close Other Tabs', disabled: tabs.length < 2, run: () => tabs.filter((x) => x !== t).forEach(closeTab) },
    { label: 'Close Tab', danger: true, run: () => closeTab(t) },
  ]);
}

function groupMenu(t: TerminalTab, e: MouseEvent, groups: string[]): void {
  popupMenu(e, [
    ...groups.map((g): MenuEntry => ({ label: g, checked: t.group === g, run: () => setTabGroup(t, g) })),
    groups.length ? 'sep' : null,
    { label: 'New Group...', run: async () => { const g = await textDialog('New Tab Group', 'Group name', ''); if (g?.trim()) setTabGroup(t, g.trim()); } },
    { label: 'No Group', disabled: !t.group, run: () => setTabGroup(t, null) },
  ].filter((x): x is MenuEntry => x !== null));
}

function terminalMenu(t: TerminalTab, e: MouseEvent): void {
  popupMenu(e, ([
    { label: 'Copy', disabled: !t.term.hasSelection(), run: () => void t.copy() },
    { label: 'Paste', run: () => void t.paste() },
    t.sendingSlowly
      ? { label: 'Stop Sending', run: () => t.stopSlowSend() }
      : { label: 'Paste Slowly...', disabled: t.status !== 'connected', run: () => void t.paste(true) },
    { label: 'Select All', run: () => t.term.selectAll() },
    'sep',
    { label: 'Search the Web', disabled: !t.term.hasSelection(), run: () => void t.searchWeb() },
    kiosk ? null : { label: 'Copy to Notes', disabled: !t.term.hasSelection(), run: () => copyToNotes(t) },
    ...extensions.terminalMenuEntries(),
    { label: 'Find...', run: () => void run('find') },
    { label: 'Clear Scrollback', run: () => t.term.clear() },
  ] as (MenuEntry | null)[]).filter((x): x is MenuEntry => x !== null));
}

async function renameTab(t: TerminalTab): Promise<void> {
  // A Packet Tracer tab is named after its device: renaming it renames the device there too.
  if (t.session.protocol === 'packettracer' && t.session.packetTracer?.device) { await renamePtDevice(t.session.packetTracer.device); return; }
  const name = await textDialog('Rename Tab', 'Tab name (empty uses the session name)', t.customTitle ?? '');
  if (name !== null) t.setTitle(name);
}

function cloneTab(t: Tab): void {
  if (t instanceof NoteTab) return;
  const copy = openTab(t.session, t instanceof SftpTab ? 'sftp' : 'terminal');
  if (copy instanceof TerminalTab && t instanceof TerminalTab && t.group) setTabGroup(copy, t.group);
}

const tabEvents = {
  onTabMenu: (t: TerminalTab, e: MouseEvent) => tabMenu(t, e),
  onTerminalMenu: (t: TerminalTab, e: MouseEvent) => terminalMenu(t, e),
  onAction: (a: MenuAction) => void run(a),
  onActivate: (t: Tab) => activate(t),
  onClose: (t: Tab) => closeTab(t),
  onScreen: (t: TerminalTab) => { if (t === active) extensions.terminalChanged(t); },
  onBehaviorPatch: (patch: Partial<TerminalBehavior>) => void productivity.patchBehavior(patch),
  onChange: (t: SessionTab) => {
    if (t.connectionId) byConnection.set(t.connectionId, t);
    if (t === active) updateStatusBar();
    updateToolbar();
    updatePaneButton(t);
    ptPanel?.syncTabs();
  },
};

// ---------- tabs ----------

function openSftpTab(session: SessionConfig): void {
  if (session.protocol !== 'ssh2' && session.protocol !== 'ftp') {
    void alertDialog('SFTP', 'The file browser needs an SSH2 or FTP session.');
    return;
  }
  openTab(session, 'sftp');
}

function openTab(session: SessionConfig, kind: 'terminal' | 'sftp' = 'terminal'): Tab {
  if (session.protocol === 'ftp') kind = 'sftp'; // FTP sessions are file browsers
  const tab: Tab = kind === 'sftp' ? new SftpTab(structuredClone(session), tabEvents) : new TerminalTab(structuredClone(session), tabEvents);
  tabs.push(tab);
  $('tabbar').append(tab.tabEl);
  tab.mount($('terminals'));
  wireTabDrag(tab);
  wirePane(tab);
  if (tab instanceof TerminalTab) {
    tab.keywords.setRules(currentKeywords);
    tab.applyScheme(defaultScheme);
    tab.applyBehavior(productivity.behavior, productivity.effectiveKeymap);
  }
  activate(tab);
  $('workspace').classList.add('has-tabs');
  // Wait one frame so the terminal is sized before the server learns its dimensions.
  requestAnimationFrame(() => { tab.refit(); void tab.connect(); });
  return tab;
}

/** Opens a note in a tab beside the terminals (or brings its tab to the front). */
function openNoteTab(noteId: string, title: string): NoteTab {
  const open = tabs.find((t): t is NoteTab => t instanceof NoteTab && t.noteId === noteId);
  if (open) { activate(open); return open; }
  const tab = new NoteTab(noteId, title, { onActivate: (t) => activate(t), onClose: (t) => closeTab(t), onTitle: (t) => updatePaneButton(t) });
  tabs.push(tab);
  $('tabbar').append(tab.tabEl);
  tab.mount($('terminals'));
  wireTabDrag(tab);
  wirePane(tab);
  activate(tab);
  $('workspace').classList.add('has-tabs');
  return tab;
}

/** The open tabs of a tab's pane in the split, in the order of the tab bar; only itself outside the split. */
function paneTabs(tab: Tab): Tab[] {
  return split.has(tab) ? tabs.filter((t) => split.together(t, tab)) : [tab];
}

/** Shows all open tabs together in this layout, or one at a time ('tabs'). Tabs that share a pane stay together. */
function applyLayout(next: Layout): void {
  const fronts = tabs.filter((t) => split.visible(t));
  split.set(next, tabs.filter((t) => paneTabs(t)[0] === t).map(paneTabs));
  fronts.forEach((t) => split.show(t));
  renderSplit();
  if (next !== 'tabs' && split.layout === 'tabs') setStatusText('Open another tab first: a split screen needs two.');
}

/** Puts the split (or only the active tab) on screen. Panes are placed with CSS order, so focus and scrolling stay as they are. */
function renderSplit(): void {
  const el = $('terminals');
  const tiled = split.shown(active);
  el.className = tiled ? `tiled ${split.layout === 'grid' ? 'tile-grid' : split.layout}` : '';
  el.style.gridTemplateColumns = tiled && split.layout === 'grid' ? `repeat(${Math.ceil(Math.sqrt(split.size))}, minmax(0, 1fr))` : '';
  tabs.forEach((t) => {
    const pane = paneTabs(t);
    t.host.style.order = String(tabs.indexOf(pane[0])); // panes follow the order of the tabs
    t.host.classList.toggle('in-split', split.visible(t));
    t.tabEl.classList.toggle('in-split', split.has(t));
    if (split.visible(t)) renderPaneTabs(t, pane);
  });
  requestAnimationFrame(() => tabs.forEach((t) => t.refit()));
  updateStatusBar();
}

const tabTitle = (t: Tab): string => t.tabEl.querySelector('.title')?.textContent ?? '';

/** Each tab's button in the title bar of a pane it shares. It moves to the bar of whichever tab the pane shows. */
const paneButtons = new WeakMap<Tab, HTMLButtonElement>();
function paneButton(tab: Tab): HTMLButtonElement {
  const made = paneButtons.get(tab);
  if (made) return made;
  const b = h('button', { class: 'pane-tab', type: 'button', role: 'tab', draggable: 'true', onclick: () => activate(tab) },
    tab instanceof NoteTab ? icon('note', 'tab-note-ico') : h('span', { class: 'dot' }), h('span', { class: 'name' }));
  b.addEventListener('dragstart', (e) => { e.stopPropagation(); startPaneDrag(tab, [tab]); });
  b.addEventListener('dragend', endDrag);
  b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); if (tab instanceof TerminalTab) tabMenu(tab, e); });
  paneButtons.set(tab, b);
  updatePaneButton(tab);
  return b;
}
function updatePaneButton(tab: Tab): void {
  const b = paneButtons.get(tab);
  if (!b) return;
  b.title = b.querySelector('.name')!.textContent = tabTitle(tab);
  const dot = b.querySelector('.dot');
  if (dot) dot.className = `dot ${tab.status}`;
}

/** The title bar of the tab a pane shows: a tab for each when the pane holds several, else only its own title. */
function renderPaneTabs(shown: Tab, pane: Tab[]): void {
  const strip = shown.host.querySelector<HTMLElement>('.pane-tabs')!;
  const buttons = pane.length > 1 ? pane.map(paneButton) : [];
  strip.parentElement!.classList.toggle('multi', buttons.length > 0);
  buttons.forEach((b, i) => b.setAttribute('aria-selected', String(pane[i] === shown)));
  // Left alone when nothing changed, so a click or a drag under way keeps its button.
  if (buttons.length !== strip.children.length || buttons.some((b, i) => strip.children[i] !== b)) strip.replaceChildren(...buttons);
}

/** The tab that takes over from this one in the split: in its own pane if that has others, else in the nearest pane. */
function splitNeighbor(tab: Tab): Tab | null {
  const i = tabs.indexOf(tab);
  const others = tabs.filter((t) => t !== tab && split.has(t)).sort((a, b) => Math.abs(tabs.indexOf(a) - i) - Math.abs(tabs.indexOf(b) - i));
  const mates = others.filter((t) => split.together(t, tab));
  return mates.find((t) => split.visible(t)) ?? mates[0] ?? others.find((t) => split.visible(t)) ?? null;
}

/** Takes a tab out of the split. Its session keeps running in a tab of its own, behind the split. */
function moveToOwnTab(tab: Tab): void {
  if (!split.has(tab)) return;
  const next = splitNeighbor(tab);
  split.remove(tab);
  if (next) split.show(next);
  if (active === tab) activate(next);
  renderSplit();
  const note = tr('{name} is still open in its own tab.').replace('{name}', () => tabTitle(tab));
  setTimeout(() => setStatusText(note), 100); // the terminals left are resized first, which redraws the status bar
}

/** Moves tabs, in the order given, to just before or after another one in the tab bar. */
function moveTabs(moving: Tab[], anchor: Tab, after: boolean): void {
  for (const t of moving) tabs.splice(tabs.indexOf(t), 1);
  tabs.splice(tabs.indexOf(anchor) + (after ? 1 : 0), 0, ...moving);
  const before = after ? anchor.tabEl.nextSibling : anchor.tabEl;
  const spot = document.createComment('');
  anchor.tabEl.parentElement!.insertBefore(spot, before);
  spot.replaceWith(...moving.map((t) => t.tabEl));
}

/** Shows tabs in a pane beside another tab: joins the split that is on screen, or starts one. */
function dropIntoSplit(moving: Tab[], target: Tab, side: Side): void {
  if (moving.includes(target)) return;
  const front = moving.find((t) => split.visible(t)) ?? moving[0];
  if (split.has(target)) split.addPane(moving);
  else split.set(side === 'left' || side === 'right' ? 'tile-v' : 'tile-h', [[target], moving]);
  const after = side === 'right' || side === 'bottom';
  const [first, ...rest] = paneTabs(target);
  moveTabs(rest, first, true); // side by side in the tab bar, so the new pane can go before or after them all
  moveTabs(moving, after ? rest[rest.length - 1] ?? first : first, after);
  activate(front);
}

/** Puts tabs in the same pane as target, before one of its tabs or after the last. */
function dropIntoPane(moving: Tab[], target: Tab, before: Tab | null): void {
  const front = moving.find((t) => split.visible(t)) ?? moving[0];
  const staying = paneTabs(target).filter((t) => !moving.includes(t));
  if (!staying.length) return;
  split.join(moving, staying[0]);
  moveTabs(moving, before ?? staying[staying.length - 1], !before);
  activate(front);
}

function activate(tab: Tab | null): void {
  const changed = active !== tab;
  if (changed && !findBar.hidden && !(tab instanceof TerminalTab)) closeFind(); // it searches terminals only
  active = tab;
  if (tab) split.show(tab);
  for (const t of tabs) t.setActive(t === tab);
  renderSplit();
  updateToolbar();
  updateColorKey();
  if (changed) extensions.terminalChanged(termTab());
  if (tab instanceof TerminalTab) lastTerminal = tab;
  if (changed && tab instanceof NoteTab) notes.noteTabActivated(tab.noteId);
  ptPanel?.syncTabs();
}

function closeTab(tab: Tab): void {
  if (tab.locked) { void locker.unlock().then((ok) => ok && closeTab(tab)); return; }
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  // Closing a tab of the split leaves the rest of the split in front.
  const neighbor = split.has(tab) ? splitNeighbor(tab) : null;
  split.remove(tab);
  if (neighbor) split.show(neighbor);
  tabs.splice(i, 1);
  if (tab.connectionId) byConnection.delete(tab.connectionId);
  tab.dispose();
  if (tab instanceof NoteTab) notes.tabClosed(tab.noteId);
  if (active === tab) activate(neighbor ?? tabs[Math.min(i, tabs.length - 1)] ?? null);
  if (!tabs.length) $('workspace').classList.remove('has-tabs');
  renderSplit();
  ptPanel?.syncTabs();
}

function cycle(delta: number): void {
  if (!tabs.length) return;
  const i = active ? tabs.indexOf(active) : 0;
  activate(tabs[(i + delta + tabs.length) % tabs.length]);
}

let dragged: Tab | null = null;
/** The tabs a drag from a title bar in the split moves; empty when it started on the tab bar. */
let draggedFromPane: Tab[] = [];
/** The note being dragged out of the notes list. It gets its tab when it is dropped. */
let draggedNote: string | null = null;
function endDrag(): void {
  draggedNote = null;
  $('drop-hint').hidden = true;
  if (!dragged) return; // a drop ended it already
  dragged.tabEl.classList.remove('dragging');
  dragged.host.classList.remove('dragging');
  dragged = null;
  draggedFromPane = [];
  $('tabbar').classList.remove('drop-target');
  renderSplit();
}

function startPaneDrag(tab: Tab, moving: Tab[]): void {
  dragged = tab;
  draggedFromPane = moving;
  if (split.visible(tab)) tab.host.classList.add('dragging');
  $('tabbar').classList.add('drop-target');
}

/** The title bar over a pane of the split: drag it to the tabs to hide the pane, or onto another pane to move it. */
function wirePane(tab: Tab): void {
  const bar = tab.host.querySelector<HTMLElement>('.pane-title')!;
  const label = tr('Close this window and keep the session in its own tab');
  bar.prepend(h('div', { class: 'pane-tabs', role: 'tablist' }));
  bar.append(h('button', { class: 'pane-close', title: label, 'aria-label': label, onclick: (e: Event) => { e.stopPropagation(); moveToOwnTab(tab); } }, '×'));
  bar.draggable = true;
  bar.title = tr('Drag to the tabs to hide this window, onto another window to move it, or onto another window’s title to share that window as tabs');
  bar.addEventListener('dragstart', () => startPaneDrag(tab, paneTabs(tab)));
  bar.addEventListener('dragend', endDrag);
}

/** Where a drop lands: beside a tab's pane, or (no side) among the tabs in its title bar. */
type DropPlace = { target: Tab; box: DOMRect } & ({ side: Side } | { side: null; before: Tab | null });

function wireSplitDrops(): void {
  const bar = $('tabbar');
  bar.addEventListener('dragover', (e) => { if (dragged) e.preventDefault(); });
  bar.addEventListener('drop', (e) => {
    if (!dragged) return;
    e.preventDefault();
    const moving = draggedFromPane;
    endDrag();
    moving.forEach(moveToOwnTab);
  });

  const area = $('terminals');
  const hint = $('drop-hint');
  const movingTabs = (): Tab[] => {
    if (dragged) return draggedFromPane.length ? draggedFromPane : [dragged];
    const open = tabs.find((t) => t instanceof NoteTab && t.noteId === draggedNote);
    return open ? [open] : [];
  };
  const place = (e: DragEvent): DropPlace | null => {
    const tiled = split.shown(active);
    const over = tiled ? tabs.find((t) => split.visible(t) && t.host.contains(e.target as Node)) : active;
    if (!over) return null;
    const moving = movingTabs();
    const pane = paneTabs(over);
    const target = pane.find((t) => !moving.includes(t));
    if (!target) return null; // nothing would be left to drop it on
    // By position, as a locked tab is covered by its lock.
    const title = over.host.querySelector('.pane-title')!.getBoundingClientRect();
    if (tiled && e.clientY < title.bottom) {
      const before = pane.length < 2 ? null : pane.find((t) => {
        const r = paneButton(t).getBoundingClientRect();
        return !moving.includes(t) && e.clientX < r.left + r.width / 2;
      }) ?? null;
      return { target, box: title, side: null, before };
    }
    const box = over.host.getBoundingClientRect();
    return { target, box, side: dropSide(box, e.clientX, e.clientY, tiled ? split.layout : 'tabs') };
  };
  // Captured, so that a terminal, a file list or a note under the pointer doesn't take the drag as its own.
  area.addEventListener('dragover', (e) => {
    if (!dragged && !draggedNote) return;
    e.stopPropagation();
    const at = place(e);
    hint.hidden = !at;
    if (!at) return;
    e.preventDefault();
    const outer = area.getBoundingClientRect();
    const { box: r, side } = at;
    const wide = side === 'top' || side === 'bottom';
    hint.style.left = `${r.left - outer.left + (side === 'right' ? r.width / 2 : 0)}px`;
    hint.style.top = `${r.top - outer.top + (side === 'bottom' ? r.height / 2 : 0)}px`;
    hint.style.width = `${side === 'left' || side === 'right' ? r.width / 2 : r.width}px`;
    hint.style.height = `${wide ? r.height / 2 : r.height}px`;
  }, true);
  area.addEventListener('dragleave', (e) => { if (!area.contains(e.relatedTarget as Node | null)) hint.hidden = true; });
  area.addEventListener('drop', (e) => {
    if (!dragged && !draggedNote) return;
    e.preventDefault();
    e.stopPropagation();
    const at = place(e);
    let moving = movingTabs();
    const note = draggedNote;
    endDrag();
    if (!at) return;
    if (note && !moving.length) {
      notes.open(note);
      moving = tabs.filter((t) => t instanceof NoteTab && t.noteId === note);
      if (!moving.length) return;
    }
    if (at.side) dropIntoSplit(moving, at.target, at.side);
    else dropIntoPane(moving, at.target, at.before);
  }, true);
}
wireSplitDrops();

function wireTabDrag(tab: Tab): void {
  const el = tab.tabEl;
  el.addEventListener('dragstart', () => { dragged = tab; el.classList.add('dragging'); });
  el.addEventListener('dragend', endDrag);
  el.addEventListener('dragover', (e) => {
    if (!dragged || dragged === tab) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    const after = e.clientX > r.left + r.width / 2;
    el.parentElement!.insertBefore(dragged.tabEl, after ? el.nextSibling : el);
    tabs.splice(tabs.indexOf(dragged), 1);
    tabs.splice(tabs.indexOf(tab) + (after ? 1 : 0), 0, dragged);
  });
}

// ---------- connection events ----------

api.onData((id, data) => byConnection.get(id)?.handleData(data));
api.onStatus((id, status, message) => byConnection.get(id)?.setStatus(status, message));
api.onInfo((id, info) => {
  const t = byConnection.get(id);
  if (t instanceof TerminalTab) { t.info = info; if (t === active) updateStatusBar(); }
});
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
api.onCredentialPrompt(async (p) => {
  const t = byConnection.get(p.connectionId);
  const inline = t instanceof TerminalTab && t.session.terminal.promptsInTerminal && p.prompts.length > 0;
  if (inline) activate(t);
  const sess = (t as { session?: SessionConfig } | undefined)?.session;
  const ctx: CredentialContext | undefined = sess?.host ? { protocol: sess.protocol, host: sess.host, port: sess.port, username: sess.username || undefined, sessionName: sess.name || undefined } : undefined;
  // A session that signs in with a vault entry: let the prompt fix that entry when the saved password is wrong.
  if (ctx && sess?.vaultEntryId) {
    const entry = (await api.pwVaultSnapshot())?.entries.find((e) => e.id === sess.vaultEntryId && !e.inRecycleBin);
    if (entry) {
      ctx.vaultEntry = {
        id: entry.id, title: entry.title, username: entry.username,
        patch: async (patch) => { const r = await api.pwVaultPatchEntry(entry.id, patch); return r.ok ? null : r.error; },
      };
    }
  }
  api.answerCredentials(p.requestId, inline ? await t.readPrompts(p) : await credentialDialog(p, ctx));
});

// ---------- session dialogs ----------

const sessions = new SessionManager({
  connect: (s) => openTab(s),
  connectAll: async (list) => {
    if (list.length > 8 && !(await confirmDialog('Connect All', `Open ${list.length} sessions at once?`, 'Connect'))) return;
    list.forEach((s) => openTab(s));
  },
  sftp: (s) => openSftpTab(s),
  edit: (s) => void editSession(s),
  create: (folderId) => void createSession(folderId),
  bulkEdit: (list) => void bulkEdit(list),
  // A Packet Tracer session named after its device renames the device there too.
  renaming: async (s, name) => (isPt(s) && s.name === s.packetTracer!.device ? renamePtDevice(s.packetTracer!.device, name) : true),
});

async function bulkEdit(list: SessionConfig[]): Promise<void> {
  if (!list.length) { await alertDialog('Edit Sessions', 'There are no saved sessions yet.'); return; }
  const logins = (await api.loadLogins()).map((l) => ({ id: l.id, name: l.name }));
  const jumpHosts = sessions.allSessions().filter((s) => s.protocol === 'ssh2');
  const changed = await bulkEditDialog(list, { logins, jumpHosts });
  if (!changed) return;
  await sessions.saveSessions(changed);
  setStatusText(`Updated ${changed.length} session${changed.length === 1 ? '' : 's'}.`);
}

/** A new session that starts from the default session. */
function fromDefaults(partial: Partial<SessionConfig> = {}): SessionConfig {
  return sessionFromTemplate(productivity.defaultSession, { id: uid('s'), name: '', ...partial });
}

async function editDefaultSession(): Promise<void> {
  const current = productivity.defaultSession ?? newSession({ id: 'default', name: 'Default session' });
  const r = await sessionDialog({ ...current, id: 'default', name: 'Default session', host: '' }, 'default', await dialogDeps());
  if (r) await productivity.setDefaultSession({ ...r.session, id: 'default', name: 'Default session', host: '' });
}

/** A tab on a device in Packet Tracer, by its name there. */
function packetTracerSession(device: string, model = '', id = ''): SessionConfig {
  return fromDefaults({ protocol: 'packettracer', host: '127.0.0.1', port: 39000, username: '', name: device, description: model ? `${model} in Packet Tracer` : undefined, packetTracer: { device, id: id || undefined } });
}

const isPt = (s: SessionConfig) => s.protocol === 'packettracer' && !!s.packetTracer;
const ptMatches = (s: SessionConfig, name: string, id: string) =>
  isPt(s) && (id && s.packetTracer!.id ? s.packetTracer!.id === id : s.packetTracer!.device.toLowerCase() === name.toLowerCase());

/** Switches to the device's tab, or opens one (from its saved session when there is one). */
function openPtDevice(d: PtDevice): void {
  const open = tabs.find((t) => t instanceof TerminalTab && ptMatches(t.session, d.name, d.id));
  if (open) { activate(open); return; }
  const saved = sessions.allSessions().find((s) => ptMatches(s, d.name, d.id));
  openTab(saved ? { ...saved, packetTracer: { device: d.name, id: d.id || saved.packetTracer?.id } } : packetTracerSession(d.name, d.model, d.id));
}

/**
 * Applies device renames to open tabs and saved sessions. Saved sessions follow a rename seen in
 * Packet Tracer only when the device has an id (a name alone could be a different network).
 */
async function applyPtRenames(renames: PtRename[], madeHere = false): Promise<void> {
  const changedSaved: SessionConfig[] = [];
  for (const r of renames) {
    const follow = (s: SessionConfig, tab: boolean) => {
      if (!isPt(s)) return false;
      const pt = s.packetTracer!;
      const hit = r.id && pt.id ? pt.id === r.id : pt.device === r.from && (tab || madeHere || !!r.id);
      if (!hit) return false;
      if (s.name === pt.device) s.name = r.to;
      pt.device = r.to;
      if (r.id) pt.id = r.id;
      return true;
    };
    for (const t of tabs) if (t instanceof TerminalTab && follow(t.session, true)) t.setTitle(t.customTitle);
    for (const s of sessions.allSessions()) {
      const copy = structuredClone(s);
      if (follow(copy, false)) changedSaved.push(copy);
    }
    if (!madeHere) setStatusText(tr('{from} was renamed to {to} in Packet Tracer.').replace('{from}', r.from).replace('{to}', r.to));
  }
  if (changedSaved.length) await sessions.saveSessions(changedSaved);
}

/** Renames a device in Packet Tracer, then its tabs and saved sessions here. */
async function renamePtDevice(from: string, to?: string): Promise<boolean> {
  const name = to ?? (await textDialog('Rename Device', 'New name for the device (in Packet Tracer and here)', from));
  if (name === null || name.trim() === from) return name !== null;
  const r = await api.ptRename(from, name);
  if (!r.ok) { await alertDialog('Rename Device', r.error); return false; }
  ptPanel?.renamedHere(from, r.name);
  await applyPtRenames([{ from, to: r.name, id: '' }], true);
  return true;
}

ptPanel = new PacketTracerPanel(dock, {
  tabs: () => tabs.filter((t): t is TerminalTab => t instanceof TerminalTab && isPt(t.session))
    .map((t) => ({ device: t.session.packetTracer!.device, connected: t.status === 'connected', active: t === active })),
  open: (d) => openPtDevice(d),
  pair: () => openPacketTracer('pair'),
  rename: async (d) => { await renamePtDevice(d.name); },
  renamed: (r) => void applyPtRenames(r),
  listed: (devices) => void sessions.syncPacketTracer(devices, (d) => packetTracerSession(d.name, d.model, d.id)),
});

async function openPacketTracer(start: 'devices' | 'pair'): Promise<void> {
  const pick = await packetTracerDialog(start);
  if (!pick) return;
  const s = packetTracerSession(pick.device, pick.model);
  if (pick.save) await sessions.saveSession(s);
  openTab(s);
}

/** A saved session by name, or a new one from user@host, ssh://, telnet://, pt:R1... A string is an error message. */
function sessionForTarget(text: string): SessionConfig | string {
  const all = sessions.allSessions();
  const saved = all.find((s) => s.name === text) ?? all.find((s) => s.name.toLowerCase() === text.toLowerCase());
  if (saved) return saved;
  const pt = /^pt:\s*(.+)$/i.exec(text.trim());
  if (pt) return packetTracerSession(pt[1].trim());
  const target = parseConnectTarget(text);
  if (!target) {
    const matches = searchSessions(all, text);
    return matches.length ? `No session named "${text}". Did you mean ${matches[0].name}?` : `"${text}" is not a host or a saved session name.`;
  }
  const username = target.username || productivity.defaultSession?.username || '';
  return fromDefaults({ ...target, username, name: target.protocol === 'telnet' || target.protocol === 'raw' || !username ? target.host : `${username}@${target.host}` });
}

// A script asked for a new tab: open it and answer once it is connected.
api.onScriptConnect(async ({ requestId, target, timeoutMs }) => {
  const r = sessionForTarget(target);
  if (typeof r === 'string') return api.answerScriptConnect(requestId, { error: r });
  const tab = openTab(r);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (tab.status === 'connected' && tab.connectionId) return api.answerScriptConnect(requestId, { id: tab.connectionId });
    if (tab.status === 'error' || (tab.status === 'disconnected' && tab.connectionId)) return api.answerScriptConnect(requestId, { error: `${target}: ${tab.statusMessage || 'could not connect.'}` });
    await new Promise((res) => setTimeout(res, 150));
  }
  api.answerScriptConnect(requestId, { error: `Timed out after ${timeoutMs} ms connecting to ${target}.` });
});

// ---------- command line and links ----------

let sessionsReady: Promise<unknown> = Promise.resolve();

api.onLaunch(async (p) => {
  await sessionsReady; // includes the unlock at start-up
  await whenUnlocked();
  const problems = [...p.errors];
  for (const r of p.requests) {
    if (r.kind === 'local') { openLocalShell(); continue; }
    if (r.kind === 'session-id') {
      const s = sessions.allSessions().find((x) => x.id === r.id);
      if (s) openTab(s); else problems.push('That saved session no longer exists.');
      continue;
    }
    if (r.kind === 'session') {
      const s = sessionForTarget(r.name);
      if (typeof s === 'string' || !sessions.allSessions().some((x) => x.id === s.id)) { problems.push(`No saved session named "${r.name}".`); continue; }
      openTab(s);
      continue;
    }
    const t = r.target;
    const label = `${t.username ? t.username + '@' : ''}${t.host}${t.port && t.port !== DEFAULT_PORTS[t.protocol] ? ':' + t.port : ''}`;
    // A link can come from any web page: ask before connecting anywhere.
    if (p.source === 'link' && !(await confirmDialog('Open Link', `A link asks to connect to ${label} with ${PROTOCOL_LABELS[t.protocol]}. Connect?`, 'Connect'))) continue;
    const username = t.username || productivity.defaultSession?.username || '';
    openTab(fromDefaults({ ...t, username, name: t.protocol === 'telnet' || !username ? t.host : `${username}@${t.host}` }));
  }
  if (problems.length) await alertDialog('Open', problems.join('\n'));
});

// ---------- active sessions ----------

function activeRows(): ActiveSessionRow[] {
  return tabs.flatMap((t, i): ActiveSessionRow[] => (t instanceof NoteTab ? [] : [{
    id: i, title: t instanceof TerminalTab ? t.displayTitle : `${t.session.name} (SFTP)`, kind: t instanceof SftpTab ? 'sftp' : 'terminal',
    session: t.session, status: t.status, connectedAt: t.connectedAt, active: t === active,
  }]));
}

function actOnTabs(action: ActiveSessionAction, ids: number[]): void {
  const picked = ids.map((i) => tabs[i]).filter((t): t is Tab => !!t);
  for (const t of picked) {
    if (action === 'activate') { activate(t); break; }
    if (action === 'reconnect' && (t.status === 'disconnected' || t.status === 'error')) void t.connect();
    if (action === 'disconnect') t.disconnect();
    if (action === 'close') closeTab(t);
  }
}

// ---------- connect bar ----------

function buildConnectBar(): HTMLInputElement {
  const list = h('datalist', { id: 'connect-bar-list' });
  const input = h('input', {
    id: 'connect-bar', type: 'text', list: 'connect-bar-list', spellcheck: 'false', autocomplete: 'off',
    placeholder: 'user@host or session name', title: 'Type user@host[:port], telnet://host, or a saved session name, then press Enter (Ctrl+Shift+O)',
  });
  input.addEventListener('input', () => {
    list.replaceChildren(...searchSessions(sessions.allSessions(), input.value).map((s) => h('option', { value: s.name }, `${PROTOCOL_LABELS[s.protocol]} ${s.username ? s.username + '@' : ''}${s.host}`)));
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { input.value = ''; termTab()?.term.focus(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const r = sessionForTarget(text);
    if (typeof r === 'string') { setStatusText(r); return; }
    openTab(r);
    input.value = '';
  });
  return h('div', { class: 'connect-bar' }, input, list) as unknown as HTMLInputElement;
}

let sshCatalogCache: import('../shared/sshAlgorithms').AlgorithmCatalog | undefined;

async function dialogDeps(): Promise<SessionDialogDeps> {
  sshCatalogCache ??= await api.sshAlgorithms();
  return { encrypt: api.encryptSecret, chooseKey: api.chooseKeyFile, listSerial: api.listSerialPorts, findBaud: api.findBaudRate, listShells: api.listShells, listPtDevices: api.ptDevices, savedSessions: sessions.allSessions(), savedLogins: await api.loadLogins(), vaultEntries: (await api.pwVaultSnapshot())?.entries.filter((e) => !e.inRecycleBin) ?? null, patchVaultEntry: async (id, patch) => { const r = await api.pwVaultPatchEntry(id, patch); return r.ok ? null : r.error; }, sshCatalog: sshCatalogCache };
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

/** Opens a local shell tab: the one given, else the one chosen for the Local button, else the system default. */
function openLocalShell(shell: ShellInfo | undefined = productivity.localShell): void {
  const local = shell ? { shell: shell.shell, args: shell.args, ...(shell.env ? { env: shell.env } : {}) } : undefined;
  openTab(newSession({ id: uid('s'), name: shell?.name ?? 'Local shell', protocol: 'local', port: 0, authMethods: [], local }));
}

let shellCache: Promise<ShellInfo[]> | null = null;
const sameShell = (a: ShellInfo | undefined, b: ShellInfo) => !!a && a.shell === b.shell && a.args.join(' ') === b.args.join(' ') && JSON.stringify(a.env ?? {}) === JSON.stringify(b.env ?? {});

/** The menu under the arrow next to Local: every shell found on this computer. */
async function localShellMenu(anchor: HTMLElement): Promise<void> {
  shellCache ??= api.listShells();
  const shells = await shellCache;
  const def = productivity.localShell;
  const r = anchor.getBoundingClientRect();
  popupMenu({ clientX: r.left, clientY: r.bottom + 2 } as MouseEvent, [
    ...shells.map((x): MenuEntry => ({ label: x.name, checked: sameShell(def, x) || (!def && x === shells[0]), run: () => openLocalShell(x) })),
    ...(shells.length ? ['sep' as const] : []),
    { label: 'Local Button Opens...', run: () => void chooseLocalDefault(shells) },
    { label: 'Refresh List', run: () => { shellCache = null; } },
  ]);
}

async function chooseLocalDefault(shells: ShellInfo[]): Promise<void> {
  const def = productivity.localShell;
  const options = [{ value: '', label: tr('System default') }, ...shells.map((x, i) => ({ value: String(i), label: x.name }))];
  const at = shells.findIndex((x) => sameShell(def, x));
  // Put the current choice first so the list opens on it.
  if (at >= 0) options.unshift(...options.splice(at + 1, 1));
  const picked = await chooseDialog('Local Shell', 'The Local button and Ctrl+Shift+L open:', options, 'Save');
  if (picked === null) return;
  await productivity.setLocalShell(picked === '' ? undefined : shells[Number(picked)]);
  updateLocalTitle();
}

function updateLocalTitle(): void {
  const b = toolbarButtons.local;
  if (b) b.title = `${tr('Open a local shell tab (Ctrl+Shift+L)')}: ${productivity.localShell?.name ?? tr('System default')}`;
}

async function quickConnect(): Promise<void> {
  const r = await sessionDialog(fromDefaults(), 'quick', await dialogDeps());
  if (!r) return;
  if (r.save) await sessions.saveSession(r.session);
  openTab(r.session);
}

async function createSession(folderId: string): Promise<void> {
  const r = await sessionDialog(fromDefaults(), 'new', await dialogDeps());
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
/** Kiosk mode and the admin policy, read once at start-up. */
let kiosk = false;
let policy: Policy = {};

/** Shows or hides toolbar buttons from the user's customization and kiosk mode. */
function applyToolbarVisibility(custom: Customization): void {
  for (const [id, el] of Object.entries(toolbarButtons)) el.hidden = !toolbarVisible(id === 'local-menu' ? 'local' : id, custom, kiosk);
  const bar = document.getElementById('connect-bar');
  if (bar) bar.hidden = !toolbarVisible('connect-bar', custom, kiosk);
  quickHighlight.el.hidden = !toolbarVisible('highlight', custom, kiosk);
  // Drop separators with nothing visible between them.
  const parts = [...$('toolbar').children] as HTMLElement[];
  let seen = false;
  for (const el of parts) {
    if (el.classList.contains('tb-sep')) { el.hidden = !seen; seen = false; } else if (!el.hidden && el.tagName !== 'DATALIST') seen = true;
  }
}

function runCustomItem(item: CustomMenuItem): void {
  if (!itemAllowed(item, kiosk, !!policy.disableScripts)) return setStatusText('That item is not available here.');
  if (item.kind === 'send') {
    const n = productivity.sendText(item.value, item.target ?? 'current');
    if (!n) setStatusText('No connected session to send to.');
  } else if (item.kind === 'script') {
    productivity.runScriptFile(item.value, item.args);
  } else if (item.kind === 'action') {
    void run(item.value as MenuAction);
  }
}
const locker = new TabLocker(() => tabs, () => updateStatusBar());
const notes = new NotesPanel({
  extensions,
  openTab: (id, title) => openNoteTab(id, title),
  targetTitle: () => noteTarget()?.displayTitle ?? null,
  closeTab: (id) => { const t = tabs.find((x) => x instanceof NoteTab && x.noteId === id); if (t) closeTab(t); },
  status: (text) => setStatusText(tr(text)),
  layoutChanged: () => requestAnimationFrame(() => tabs.forEach((t) => t.refit())),
  dragNote: (id) => { if (id) draggedNote = id; else endDrag(); },
});
onAppLock(() => notes.appLocked());
/** Copies the terminal's selection into the notes. */
function copyToNotes(t: TerminalTab | null = termTab()): void {
  if (!t || !t.term.hasSelection()) return setStatusText(tr('Select some text in a terminal first.'));
  void notes.copyToNotes(t.selectionText(), t.displayTitle);
}
watchIdleApp(() => productivity.autoLockMinutes, () => void lockApp(productivity, { auto: true }));
api.onAutoLock(() => void lockApp(productivity, { auto: true }));

const quickHighlight = new QuickHighlight(
  (compiled) => { quickKeywords = compiled; applyKeywords(); },
  (text, color) => void productivity.addKeyword(text, color),
);

function buildToolbar(): void {
  const tb = $('toolbar');
  const btn = (key: string, ico: string, label: string, title: string, fn: () => void) => {
    const b = h('button', { class: 'tb-btn', title, onclick: fn, 'data-tour': key }, icon(ico), label);
    toolbarButtons[key] = b;
    tb.append(b);
  };
  const sep = () => tb.append(h('span', { class: 'tb-sep' }));
  btn('sessions', 'sidebar', '', 'Show or hide the session manager (Alt+M)', () => run('toggle-session-manager'));
  btn('notes', 'note', '', 'Show or hide your notes (Alt+N)', () => run('toggle-notes'));
  btn('quick', 'quick', 'Quick Connect', 'Connect to a host without saving it (Alt+Q)', () => run('quick-connect'));
  btn('connect', 'connect', 'Connect', 'Connect the selected session', () => run('connect-selected'));
  btn('local', 'shell', 'Local', 'Open a local shell tab (Ctrl+Shift+L)', () => run('new-local-shell'));
  const more = h('button', { class: 'tb-btn tb-more', title: 'Choose a shell: Git Bash, WSL, PowerShell and others found on this computer', 'aria-label': 'Choose a local shell', onclick: (e: Event) => { e.stopPropagation(); void localShellMenu(more); } }, icon('chevron'));
  toolbarButtons['local-menu'] = more;
  tb.append(more);
  tb.append(buildConnectBar());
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
  tb.append(quickHighlight.el);
  updateToolbar();
}

function updateToolbar(): void {
  const connected = active?.status === 'connected' || active?.status === 'connecting';
  toolbarButtons.reconnect && (toolbarButtons.reconnect.disabled = !active || connected);
  toolbarButtons.disconnect && (toolbarButtons.disconnect.disabled = !connected);
  for (const k of ['copy', 'paste', 'log']) toolbarButtons[k] && (toolbarButtons[k].disabled = !termTab());
  toolbarButtons.find && (toolbarButtons.find.disabled = !termTab() && !(active instanceof NoteTab));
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
  $('st-protocol').textContent = t ? (t instanceof NoteTab ? '' : t instanceof SftpTab ? 'SFTP' : PROTOCOL_LABELS[t.session.protocol]) : '';
  $('st-layout').textContent = split.shown(active) ? LAYOUT_LABELS[split.layout] : '';
  $('st-term').textContent = t instanceof TerminalTab ? t.session.terminal.terminalType : '';
  $('st-log').textContent = t instanceof TerminalTab && t.logPath ? (t.logPaused ? 'Log paused' : 'Logging') : '';
  $('st-log').title = t instanceof TerminalTab && t.logPath ? t.logPath : '';
  $('st-size').textContent = t instanceof TerminalTab ? `${t.term.cols} × ${t.term.rows}` : '';
  const info = t instanceof TerminalTab && t.status === 'connected' ? t.info : null;
  const zipped = !!info?.compress && info.compress !== 'none';
  if (info?.tls) {
    $('st-cipher').textContent = `${info.tls.protocol} ${info.cipher ?? ''}`.trim();
    $('st-cipher').title = [`TLS: ${info.tls.protocol}`, `Cipher: ${info.cipher}`, `Certificate: ${info.tls.subject}${info.tls.trusted ? '' : ' (trusted by fingerprint)'}`].join('\n');
  } else {
    $('st-cipher').textContent = info?.cipher ? `${info.cipher}${zipped ? ' + zlib' : ''}` : '';
    $('st-cipher').title = info ? [`Cipher: ${info.cipher}`, info.mac ? `MAC: ${info.mac}` : '', `Key exchange: ${info.kex}`, `Host key: ${info.hostKey}`, zipped ? `Compression: ${info.compress}` : ''].filter(Boolean).join('\n') : '';
  }
  updateLiveStatus();
}

/** The parts of the status bar that change without an event: cursor position and time connected. */
function updateLiveStatus(): void {
  const t = active;
  const term = t instanceof TerminalTab ? t : null;
  const buf = term?.term.buffer.active;
  $('st-cursor').textContent = buf && term.status === 'connected' ? `Ln ${buf.cursorY + 1}, Col ${buf.cursorX + 1}` : '';
  $('st-time').textContent = t && t.status === 'connected' && t.connectedAt ? formatDuration(Date.now() - t.connectedAt) : '';
  $('st-time').title = t?.connectedAt && t.status === 'connected' ? `Connected since ${new Date(t.connectedAt).toLocaleTimeString()}` : '';
}
setInterval(updateLiveStatus, 1000);

// ---------- find bar ----------

const findBar = $('find-bar');
const findInput = $<HTMLInputElement>('find-input');
function openFind(): void {
  if (active instanceof NoteTab) return notes.find(active.noteId);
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

// In a terminal Ctrl+F belongs to the program running there.
document.addEventListener('keydown', (e) => {
  if (!isFindKey(e) || !(active instanceof NoteTab) || dialogOpen() || (e.target as Element).closest?.('.xterm')) return;
  e.preventDefault();
  openFind();
});

// ---------- splitter ----------

function wireSplitter(): void {
  const splitter = $('splitter');
  const pane = $('session-manager');
  const saved = Number(localStorage.getItem('sm-width'));
  if (saved) pane.style.width = `${saved}px`;
  if (localStorage.getItem('sm-hidden') === '1') pane.classList.add('sessions-off');
  notes.syncAside();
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

/** Menu commands that still work while a dialog is open; the clipboard ones act on the dialog's fields. */
const WITH_DIALOG_OPEN: Partial<Record<MenuAction, () => void>> = {
  'copy': () => document.execCommand('copy'),
  'paste': () => document.execCommand('paste'),
  'select-all': () => document.execCommand('selectAll'),
  'zoom-in': () => termTab()?.setZoom(1),
  'zoom-out': () => termTab()?.setZoom(-1),
  'zoom-reset': () => termTab()?.setZoom('reset'),
};

/** Dialogs show one at a time, so a command that opens another one would wait, unseen, until this one closes. */
function blockedByDialog(): boolean {
  if (!dialogOpen()) return false;
  setStatusText('Close the open window first.');
  // A short shake points at the window that is in the way.
  const d = openDialog();
  d?.classList.remove('dlg-nudge');
  void d?.offsetWidth;
  d?.classList.add('dlg-nudge');
  return true;
}

async function run(action: MenuAction): Promise<void> {
  if (isAppLocked()) return; // nothing works until the app is unlocked
  if (kiosk && !KIOSK_ACTIONS.has(action)) return setStatusText('That is not available in kiosk mode.');
  if (notes.windowAction(action)) return;
  if (dialogOpen()) {
    const f = WITH_DIALOG_OPEN[action];
    if (f) return void f();
    if (blockedByDialog()) return;
  }
  return runAction(action);
}

async function runAction(action: MenuAction): Promise<void> {
  switch (action) {
    case 'customize': {
      await customizeDialog(!!policy.kiosk);
      applyToolbarVisibility((await api.loadSettings()).custom);
      return;
    }
    case 'quick-connect': return quickConnect();
    case 'new-session': return createSession(sessions.targetFolderId());
    case 'new-local-shell': return openLocalShell();
    case 'toggle-session-manager': {
      const hidden = $('session-manager').classList.toggle('sessions-off');
      localStorage.setItem('sm-hidden', hidden ? '1' : '0');
      notes.syncAside();
      active?.refit();
      if (!hidden) $('sm-tree').focus();
      return;
    }
    case 'toggle-notes': return notes.toggle();
    case 'new-note': return void notes.newNote();
    case 'import-notes': return void notes.importNotes();
    case 'notes-sharing': return notes.toggleShared();
    case 'copy-to-notes': return copyToNotes();
    case 'connect-selected': {
      const s = sessions.selectedSession();
      if (s) openTab(s);
      else await alertDialog('Connect', 'Select a session in the session manager first.');
      return;
    }
    case 'reconnect': if (active && (active.status === 'disconnected' || active.status === 'error')) await active.connect(); return;
    case 'duplicate-tab': if (active) cloneTab(active); return;
    case 'rename-tab': { const t = termTab(); if (t) await renameTab(t); return; }
    case 'terminal-options': return productivity.editTerminalOptions();
    case 'key-mapping': return productivity.editKeymap();
    case 'save-workspace':
    case 'open-workspace': {
      const r = await workspaceDialog(action === 'save-workspace' ? 'save' : 'open', currentWorkspaceTabs(), split.layout);
      if (r) openWorkspaceTabs(r.tabs, r.layout as Layout, r.activeIndex);
      return;
    }
    case 'close-tab': if (active) closeTab(active); return;
    case 'next-tab': return cycle(1);
    case 'prev-tab': return cycle(-1);
    case 'copy': return termTab()?.copy();
    case 'paste': return termTab()?.paste();
    case 'paste-slowly': { const t = termTab(); return t?.sendingSlowly ? t.stopSlowSend() : t?.paste(true); }
    case 'select-all': return termTab()?.term.selectAll();
    case 'clear-scrollback': return termTab()?.term.clear();
    case 'find': return openFind();
    case 'zoom-in': return termTab()?.setZoom(1);
    case 'zoom-out': return termTab()?.setZoom(-1);
    case 'zoom-reset': return termTab()?.setZoom('reset');
    case 'tftp-server': return tftpDialog();
    case 'pt-devices': return ptPanel?.toggle();
    case 'pt-pair': return openPacketTracer('pair');
    case 'smart-card-keys': return smartCardDialog();
    case 'search-web': {
      const t = termTab();
      if (!t?.searchWeb()) setStatusText('Select some text in a terminal first.');
      return;
    }
    case 'toggle-132-columns': {
      const t = termTab();
      if (!t) return setStatusText('Open a terminal tab first.');
      t.setColumns(t.columns === 132 ? null : 132);
      return setStatusText(t.columns === 132 ? '132 columns.' : 'Columns follow the window size.');
    }
    case 'toggle-screen-reader': {
      const on = await productivity.toggleScreenReader();
      return setStatusText(on ? 'Screen reader mode on: terminal output is readable by screen readers.' : 'Screen reader mode off.');
    }
    case 'print-screen': case 'print-selection': {
      const t = termTab();
      if (!t) return setStatusText('Open a terminal tab first.');
      const text = action === 'print-screen' ? t.screenText() : t.selectionText();
      if (!text.trim()) return setStatusText(action === 'print-screen' ? 'The screen is empty.' : 'Select some text to print first.');
      const r = await api.printText(t.session.name, [text]);
      if (!r.ok) setStatusText(`Printing failed: ${r.error}`);
      else setStatusText(r.value ? 'Sent to the printer.' : 'Printing cancelled.');
      return;
    }
    case 'pgp-keys': return pgpKeyManagerDialog();
    case 'key-manager': await keyManagerDialog({ onInstall: (k) => void installKeyFlow(k) }); return;
    case 'ssh-agent': await sshAgentDialog(); return;
    case 'host-keys': await hostKeysDialog(); return;
    case 'saved-logins': await savedLoginsDialog(sessions.allSessions()); return;
    case 'password-vault': await passwordVaultDialog(); return;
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
    case 'pause-logging': {
      const t = termTab();
      if (!t?.connectionId || !t.logPath) return alertDialog('Logging', 'This tab is not logging. Start logging first (Alt+L).');
      const paused = !t.logPaused;
      if (await api.pauseLog(t.connectionId, paused)) t.setLogPaused(paused);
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
    case 'record-script': {
      const t = termTab();
      if (t?.recording) {
        const id = t.recording;
        t.setRecording(null);
        const r = await api.stopRecording(id);
        if (!r.ok) return alertDialog('Record Script', `Could not save the script: ${r.error}`);
        if (r.value) setStatusText(`Recorded script saved to ${r.value}`);
        return;
      }
      if (!t || !t.connectionId || t.status !== 'connected') return alertDialog('Record Script', 'Connect a terminal session first. What you type there is recorded.');
      if (await api.startRecording(t.connectionId)) {
        t.setRecording(t.connectionId);
        setStatusText('Recording a script. Type as usual; choose Start or Stop Recording Script again to save it.');
      }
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
      const cur = active instanceof NoteTab ? null : active;
      const s = cur?.session.protocol === 'ssh2' ? cur.session : sessions.selectedSession();
      if (s?.protocol === 'ssh2') openSftpTab(s);
      else await alertDialog('SFTP', 'Open an SSH2 tab, or select an SSH2 session in the session manager, first.');
      return;
    }
    case 'zmodem-send': case 'xmodem-send': case 'xmodem-1k-send': case 'xmodem-receive': case 'ymodem-send': case 'ymodem-receive': case 'kermit-send': case 'kermit-receive': {
      const t = termTab();
      if (!t?.connectionId || t.status !== 'connected') { await alertDialog('File transfer', 'Connect a terminal tab first.'); return; }
      const r = await api.startTransfer(t.connectionId, action);
      if (!r.ok) await alertDialog('File transfer', r.error);
      t.term.focus();
      return;
    }
    case 'ind-file': {
      const t = termTab();
      if (!t?.connectionId || t.status !== 'connected' || t.session.protocol !== 'tn3270') { await alertDialog('Mainframe File Transfer', 'Connect a TN3270 tab first.'); return; }
      const o = await indFileDialog();
      if (o) {
        const r = await api.indFileTransfer(t.connectionId, o);
        if (!r.ok) await alertDialog('Mainframe File Transfer', r.error);
        else if (r.value) setStatusText('IND$FILE transfer started. Progress shows on the 3270 status line.');
      }
      t.term.focus();
      return;
    }
    case 'cancel-transfer': {
      const t = termTab();
      if (t?.connectionId && !(await api.cancelTransfer(t.connectionId))) setStatusText('No transfer is running in this tab.');
      return;
    }
    case 'send-break': {
      const t = termTab();
      if (!t?.connectionId || t.status !== 'connected') return;
      const err = await api.sendBreak(t.connectionId);
      setStatusText(err ?? 'Break sent.');
      return;
    }
    case 'transfer-options': return productivity.editTransferOptions();
    case 'default-session': return editDefaultSession();
    case 'bulk-edit': return bulkEdit(sessions.allSessions());
    case 'command-manager': {
      const list = await commandManagerDialog(productivity.commands);
      if (list) await productivity.setCommands(list);
      return;
    }
    case 'command-picker': {
      const t = termTab();
      const c = await commandPicker(productivity.commands);
      if (!c) return;
      if (!t?.send(unescapeSendText(c.text))) setStatusText('Connect a terminal tab first.');
      t?.term.focus();
      return;
    }
    case 'active-sessions': return activeSessionsDialog(activeRows, actOnTabs);
    case 'focus-connect-bar': { const el = document.getElementById('connect-bar') as HTMLInputElement | null; el?.focus(); el?.select(); return; }
    case 'register-links': {
      if (!(await confirmDialog('Open Links', 'Make this app open ssh:// and telnet:// links, for example from a web page or an inventory tool? You will be asked before each connection.', 'Use This App'))) return;
      const r = await api.registerLinkHandler();
      return alertDialog('Open Links', r.ok ? `This app now opens ${r.value.map((x) => x + '://').join(' and ')} links.` : `Could not register: ${r.error}`);
    }
    case 'lock-app': return lockApp(productivity);
    case 'app-lock': return appLockDialog(productivity);
    case 'lock-tab': return active ? locker.lock([active]) : explainNoTabs();
    case 'lock-all': return tabs.length ? locker.lock() : explainNoTabs();
    case 'quick-highlight': return quickHighlight.focus();
    case 'clear-highlights': return quickHighlight.clear();
    case 'master-password': return masterPasswordDialog();
    case 'lock-vault': return lockVault();
    case 'toggle-hex-view': return termTab()?.toggleHex();
    case 'layout-tabs': return applyLayout('tabs');
    case 'layout-tile-v': return applyLayout('tile-v');
    case 'layout-tile-h': return applyLayout('tile-h');
    case 'layout-grid': return applyLayout('grid');
    case 'layout-cycle': {
      const order: Layout[] = ['tabs', 'tile-v', 'tile-h', 'grid'];
      return applyLayout(order[(order.indexOf(split.shown(active) ? split.layout : 'tabs') + 1) % order.length]);
    }
    case 'larp-mode': return startLarpMode(productivity.larpSpeed, (sp) => void productivity.setLarpSpeed(sp));
    case 'larp-speed-slow':
    case 'larp-speed-normal':
    case 'larp-speed-fast': {
      const speed = action.slice('larp-speed-'.length) as LarpSpeed;
      setLarpSpeed(speed); // takes effect at once if the screen is up
      return productivity.setLarpSpeed(speed);
    }
    case 'extensions': await extensionsDialog(onExtensionInstalled); return offerLinuxLook();
    case 'search-help': {
      const [commands, info] = await Promise.all([api.helpCommands(), api.appInfo()]);
      const pick = await helpSearchDialog(commands, info.platform, extensions.helpProviders());
      if (pick && 'action' in pick) return run(pick.action);
      if (pick && 'entry' in pick) return pick.entry.run();
      if (pick) return api.runHelpCommand(pick.commandId);
      return;
    }
    case 'welcome-tour': return startWelcomeTour();
    case 'about': {
      const info = await api.appInfo();
      const data = await api.dataDir();
      const where = data.reason === 'portable' ? ' (portable mode)' : data.reason === 'default' ? '' : ' (chosen at start-up)';
      const p = await api.policy();
      const rules = POLICY_KEYS.filter(({ key }) => p.policy[key]).map(({ key, label }) => key === 'allowedProtocols' ? `${label}: ${p.policy.allowedProtocols!.join(', ')}` : label);
      const managed = rules.length ? `\n\nSet by your administrator (${p.sources.join(', ')}):\n- ${rules.join('\n- ')}` : '';
      return alertDialog(`About ${info.name}`, `${info.name} ${info.version}. A free, source-available SSH and terminal client. Released under the MIT license with the Commons Clause: it may not be sold.\n\nSettings folder${where}: ${data.dir}${p.kiosk ? '\n\nKiosk mode is on.' : ''}${managed}`);
    }
  }
}

api.onMenu((a) => void run(a));
api.onCustomMenu((item) => { if (!blockedByDialog()) void runCustomItem(item); });
api.onExtensionCommand((key) => { if (!blockedByDialog()) extensions.run(key); });
api.onExtensionUpdates((offer) => extensionUpdatesDialog(offer, () => void productivity.setOfferExtensionUpdates(false)));
api.onUpdateOffer((offer) => updateOfferDialog(offer));
extensions.setErrorHandler((m) => setStatusText(m));
api.onTransferDone((_id, s) => {
  const where = s.files[0] && /[\\/]/.test(s.files[0]) ? ` Saved in ${s.files[0].replace(/[\\/][^\\/]*$/, '')}.` : '';
  setStatusText(s.ok ? `${s.protocol} transfer finished: ${s.files.length} file${s.files.length === 1 ? '' : 's'}.${where}` : `${s.protocol} transfer stopped. ${s.error ?? ''}`);
});
document.querySelectorAll<HTMLElement>('[data-action]').forEach((el) =>
  el.addEventListener('click', (e) => { e.preventDefault(); void run(el.dataset.action as MenuAction); }));

// ---------- workspaces ----------

function currentWorkspaceTabs(): WorkspaceTab[] {
  const saved = new Set(sessions.allSessions().map((s) => s.id));
  return sessionTabs().map((t) => ({
    kind: t instanceof SftpTab ? 'sftp' : 'terminal',
    ...(saved.has(t.session.id) ? { sessionId: t.session.id } : { session: stripSecrets(t.session) }),
    title: t instanceof TerminalTab ? t.customTitle ?? undefined : undefined,
    group: t instanceof TerminalTab ? t.group ?? undefined : undefined,
    tiled: split.layout === 'tabs' ? undefined : split.has(t),
    ...(split.has(t) ? { pane: tabs.indexOf(paneTabs(t)[0]), front: split.visible(t) } : {}),
  }));
}

function openWorkspaceTabs(list: WorkspaceTab[], nextLayout: Layout, activeIndex: number): number {
  const saved = sessions.allSessions();
  const opened: Tab[] = [];
  const panes = new Map<unknown, Tab[]>();
  const fronts: Tab[] = [];
  for (const w of list) {
    const s = workspaceSession(w, saved);
    if (!s) continue;
    const t = openTab(s, w.kind);
    if (t instanceof TerminalTab) {
      if (w.title) t.setTitle(w.title);
      if (w.group) setTabGroup(t, w.group);
    }
    opened.push(t);
    if (w.tiled === false) continue; // workspaces from before 1.0.39 tile every tab
    const key = w.pane ?? t; // and those from before 1.0.42 have one tab in each pane
    panes.set(key, [...(panes.get(key) ?? []), t]);
    if (w.front) fronts.push(t);
  }
  if (nextLayout !== 'tabs' && LAYOUT_LABELS[nextLayout]) split.set(nextLayout, panes.values());
  fronts.forEach((t) => split.show(t));
  const focus = opened[activeIndex] ?? opened[0];
  if (focus) activate(focus);
  renderSplit();
  return opened.length;
}

productivity.onBehaviorChange = () => {
  for (const t of tabs) if (t instanceof TerminalTab) t.applyBehavior(productivity.behavior, productivity.effectiveKeymap);
};

window.addEventListener('beforeunload', () => {
  localStorage.setItem('last-tabs', JSON.stringify({ layout: split.layout, activeIndex: active && !(active instanceof NoteTab) ? sessionTabs().indexOf(active) : 0, tabs: currentWorkspaceTabs() }));
  tabs.forEach((t) => t.disconnect());
});

coverEarly();
buildToolbar();
wireSplitter();
const policyReady = api.policy().then((p) => {
  policy = p.policy;
  kiosk = p.kiosk;
  sessions.readOnly = kiosk;
  notes.disabled = kiosk;
  if (kiosk) notes.hide();
  document.body.classList.toggle('kiosk', kiosk);
  if (kiosk) $('empty-state').querySelector('p')!.textContent = 'Double-click a saved session to connect.';
});
startOptionHelp();
void api.loadSettings().then(async (s) => {
  startLocalizing(resolveLanguage(s.language, navigator.language));
  // Extensions load after the language is known, so their text is translated too.
  const { extensions: installed } = await api.listExtensions();
  for (const x of installed) extensions.load(x);
});
void notes.load();
sessionsReady = Promise.all([sessions.load(), productivity.load().then(updateLocalTitle), policyReady]);
void sessionsReady.then(async () => {
  applyToolbarVisibility((await api.loadSettings()).custom);
  // The app lock comes first: nothing opens or connects until it is unlocked.
  await lockAtStart(productivity);
  // Ask for the master password once at start-up, before restored tabs need it.
  if (!(await unlockPrompt())) resetUnlockSkip(true);
  notes.start();
  // A brand-new user is offered the optional extensions (all off), then the welcome tour
  // (neither in kiosk mode, where most of it is hidden).
  // A brand-new user picks light or dark first.
  if (!kiosk && shouldAskLook(isFirstRun())) {
    const mode = await chooseLookDialog();
    await productivity.setAppearance({ ui: mode, scheme: mode === 'light' ? 'paper' : 'slate' });
  }
  if (!kiosk && shouldOfferAppLock(isFirstRun())) await firstRunAppLockDialog(productivity);
  // A new user who wasn't asked by an installer chooses here (on unless turned off). The check
  // runs in the background and stays silent offline or when there is nothing new.
  if (!kiosk && isFirstRun() && !productivity.checkUpdatesChosen) await productivity.setCheckUpdates(await firstRunUpdatesDialog());
  if (productivity.checkUpdates) void api.checkUpdates(true);
  if (!kiosk && !policy.disableExtensions && shouldOfferExtensions(isFirstRun())) {
    await firstRunExtensionsDialog(onExtensionInstalled);
    await offerLinuxLook();
  }
  if (!kiosk && shouldOfferTour()) startWelcomeTour();
  ptPanel?.start();
  if (!productivity.restoreTabs) return;
  try {
    const last = JSON.parse(localStorage.getItem('last-tabs') ?? 'null') as { layout: Layout; activeIndex: number; tabs: WorkspaceTab[] } | null;
    if (last?.tabs?.length) openWorkspaceTabs(last.tabs, last.layout, last.activeIndex);
  } catch { /* nothing to restore */ }
});

// A status bar note while the TFTP server runs, so it isn't left on by accident.
setTftpIndicator((running, port) => {
  const el = $('st-tftp');
  el.hidden = !running;
  el.textContent = running ? `TFTP :${port}` : '';
  el.title = running ? 'The TFTP server is running (Tools > TFTP Server)' : '';
});

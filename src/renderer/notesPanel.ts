// The Notes panel (File > Notes, Alt+N): it keeps text such as
// commands and configurations in folders. A folder can have its own password (kept in the
// password vault if the user likes): its notes are encrypted and hidden until it is unlocked, so
// several people sharing the app each keep their own folder. A note can be set to read-only (the
// pencil on its row and in the editor), and can be linked to a kind of note an extension offers;
// it then gets that extension's buttons, such as applying it to the device in front.
// When the user hides notes from screen sharing, the list and the open notes are in a window of their
// own that screen captures leave out (notesWindow.ts), and the main window shows nothing of them.
import type { NoteView } from '../shared/extensionApi';
import {
  NOTES_ROOT_ID, addNote, addNoteFolder, appendToNote, emptyNotes, exportLocks, filterNotes, findNote, moveNoteNode, nodeName, notePath,
  notesFolderLink, openProtectedFolders, removeNoteNode, renameNoteNode, setNoteContent, setNoteKind, setNoteReadOnly, setNoteText,
  splitNoteKind, topmostNotes, type ExportChoices, type ExportLock, type Note, type NoteFolder, type NoteNode, type NotesTree,
} from '../shared/notes';
import { whenUnlocked } from './appLock';
import { confirmDialog, modal, textDialog, withDialogsIn } from './dialogs';
import { h, icon, uid } from './dom';
import type { ExtensionManager } from './extensionHost';
import { tr } from './localize';
import { cleanLink } from '../shared/noteFormat';
import { RichNote } from './noteRich';
import { NoteSearch, PlainText } from './noteSearch';
import { NoteToolbar } from './noteToolbar';
import { NotesWindow } from './notesWindow';
import { vaultAssist } from './vaultAssist';

const api = window.kg;
const SHOWN_KEY = 'notes-shown';
const SPLIT_KEY = 'notes-split';
/** '0' when notes are hidden from screen sharing. Otherwise (the default) they are part of the main window. */
const SHARED_KEY = 'notes-in-screen-sharing';
/** '0' when the formatting buttons are put away. */
const TOOLBAR_KEY = 'notes-formatting';
const SAVE_DELAY = 500;
/** Longer notes (a whole show tech, a log) stay plain: the formatting editor would be slow with them. */
const MAX_RICH_TEXT = 300_000;
const MAX_RICH_LINES = 5000;

export interface NotesDeps {
  extensions: ExtensionManager;
  /** A short note in the status bar. */
  status(text: string): void;
  /** Called when the panel is shown or hidden, so terminals can refit. */
  layoutChanged(): void;
  /** Opens (or brings to the front) the tab for a note; the editor goes in its body. */
  openTab(noteId: string, title: string): NoteTabHandle;
  /** The terminal tab a note's buttons send to (the last one in front), if any. */
  targetTitle(): string | null;
  /** A note is being dragged out of the list (null when the drag ends), so it can be dropped into the split screen. */
  dragNote(noteId: string | null): void;
  /** Closes a note's tab, if open. */
  closeTab(noteId: string): void;
}

/** What the panel needs of a note's tab. */
export interface NoteTabHandle {
  readonly body: HTMLElement;
  setTitle(title: string): void;
}

export class NotesPanel {
  private tree: NotesTree = emptyNotes();
  private selectedId: string | null = null;
  /** Every selected row, `selectedId` among them: Ctrl or Shift and a click select several to export. */
  private selection = new Set<string>();
  /** Where a Shift range starts. */
  private anchorId: string | null = null;
  /** The note whose tab was in front last: Copy to Notes adds to it. */
  private openId: string | null = null;
  /** Notes open in tabs. */
  private readonly tabs = new Map<string, NoteTabHandle>();
  /** The search box of each open note. */
  private readonly searches = new Map<string, NoteSearch>();
  /** The editor of each open note that has formatting, or had some since it was opened. */
  private readonly rich = new Map<string, RichNote>();
  private readonly toolbars = new Map<string, NoteToolbar>();
  private readonly collapsed = new Set<string>();
  private filter = '';
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private readonly views = new Map<string, NoteView>();
  /** Kiosk mode: no notes at all. */
  disabled = false;
  private shared = localStorage.getItem(SHARED_KEY) !== '0';
  private readonly window = new NotesWindow({
    onTabActivated: (id) => this.noteTabActivated(id),
    onTabClosed: (id) => this.tabClosed(id),
    onShare: () => this.setShared(true),
    onFind: (id) => this.find(id),
  });
  /** Notes that were open when the notes window closed; they open again with it. */
  private parked: string[] = [];

  private readonly aside = document.getElementById('session-manager') as HTMLElement;
  private readonly mainMenu = document.getElementById('context-menu') as HTMLElement;
  private readonly pane: HTMLElement;
  private readonly splitter: HTMLElement;
  private readonly list: HTMLUListElement;
  private readonly lockAllBtn: HTMLButtonElement;
  private readonly shareBtn: HTMLButtonElement;

  constructor(private readonly deps: NotesDeps) {
    this.splitter = h('div', { id: 'notes-splitter', title: 'Drag to resize' });
    const filterInput = h('input', { id: 'notes-filter', type: 'search', placeholder: 'Filter notes', spellcheck: 'false' });
    filterInput.addEventListener('input', () => { this.filter = filterInput.value; this.render(); });
    this.lockAllBtn = h('button', { class: 'icon-btn', title: 'Lock every notes folder that has a password', hidden: true, onclick: () => void this.lockAll() }, icon('lock'));
    this.shareBtn = h('button', { class: 'icon-btn nt-share', title: 'Screen sharing can see your notes. Click to hide them from it.', onclick: () => this.setShared(false) }, icon('eye'));
    this.list = h('ul', { id: 'notes-tree', role: 'tree', 'aria-multiselectable': 'true', tabindex: 0, 'aria-label': 'Notes' });
    this.pane = h('section', { id: 'notes-pane', 'aria-label': 'Notes' },
      h('div', { class: 'pane-header' },
        h('span', {}, 'Notes'),
        h('div', { class: 'pane-actions' },
          h('button', { class: 'icon-btn', title: 'New note', onclick: () => void this.newNote() }, icon('plus')),
          h('button', { class: 'icon-btn', title: 'New folder', onclick: () => void this.newFolder(this.targetFolderId()) }, icon('folderPlus')),
          this.lockAllBtn, this.shareBtn,
          h('button', { class: 'icon-btn', title: 'Hide notes (Alt+N)', onclick: () => this.hide() }, icon('disconnect')))),
      filterInput, this.list);
    this.aside.append(this.splitter, this.pane);

    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('contextmenu', (e) => {
      if (e.target === this.list) { e.preventDefault(); this.select(null); this.showMenu(e, this.tree.root); }
    });
    this.list.addEventListener('dragover', (e) => { if (e.target === this.list) e.preventDefault(); });
    this.list.addEventListener('drop', (e) => {
      if (e.target !== this.list) return;
      e.preventDefault();
      const id = e.dataTransfer?.getData('application/x-kg-note');
      if (id) this.move(id, NOTES_ROOT_ID);
    });
    this.wireSplitter();
    // Typing saves half a second later: don't lose the last words when the window closes.
    window.addEventListener('beforeunload', () => void this.flush());
    deps.extensions.onNoteKindsChanged(() => this.renderEditors());
    window.kg.onNotesWindowClose(() => this.hide());
    if (this.shared && localStorage.getItem(SHOWN_KEY) === '1') this.setShown(true, false);
  }

  /** Once the app is unlocked at start: opens the notes window if it was open last time. */
  start(): void {
    if (!this.shared && localStorage.getItem(SHOWN_KEY) === '1') this.setShown(true, false);
  }

  async load(): Promise<void> {
    this.tree = await api.notesLoad();
    this.render();
  }

  get visible(): boolean {
    return this.shared ? this.aside.classList.contains('with-notes') : this.window.isOpen;
  }

  toggle(): void {
    this.setShown(!this.visible, true);
  }

  show(focus = true): void {
    this.setShown(true, focus);
  }

  hide(): void {
    this.setShown(false, false);
  }

  private setShown(on: boolean, focus: boolean): void {
    if (on && this.disabled) return;
    localStorage.setItem(SHOWN_KEY, on ? '1' : '0');
    if (!this.shared) {
      if (on) this.openWindow(focus);
      else this.closeWindow();
      return;
    }
    this.aside.classList.toggle('with-notes', on);
    this.syncAside();
    this.deps.layoutChanged();
    if (on && focus) this.list.focus();
  }

  /** The session list and the notes share the left pane: it shows when either is on. */
  syncAside(): void {
    const sessionsOff = this.aside.classList.contains('sessions-off');
    this.aside.classList.toggle('hidden', sessionsOff && !this.aside.classList.contains('with-notes'));
  }

  // ---------- screen sharing ----------

  /** Whether screen sharing may see the notes: moves them into the main window, or out of it. */
  setShared(on: boolean): void {
    if (on === this.shared || this.disabled) return;
    const wasVisible = this.visible;
    const front = this.openId;
    const open = this.shared ? [...this.tabs.keys()] : [];
    if (this.shared) {
      if (wasVisible) { this.aside.classList.remove('with-notes'); this.syncAside(); this.deps.layoutChanged(); }
      for (const id of open) this.deps.closeTab(id);
    } else {
      this.closeWindow();
      open.push(...this.parked);
      this.parked = [];
    }
    this.shared = on;
    localStorage.setItem(SHARED_KEY, on ? '1' : '0');
    if (!wasVisible && !open.length) { this.status(on ? 'Screen sharing can see your notes now.' : 'Notes are hidden from screen sharing now.'); return; }
    this.setShown(true, !on);
    this.reopen(open, front);
    if (on) setTimeout(() => this.status('Screen sharing can see your notes now.'), 100); // after the tabs have drawn their status
  }

  toggleShared(): void {
    this.setShared(!this.shared);
  }

  private reopen(ids: string[], front: string | null): void {
    for (const id of ids) if (id !== front) this.openNote(id, false);
    if (front && ids.includes(front)) this.openNote(front, false);
  }

  private openWindow(focus: boolean): void {
    if (this.window.isOpen) { this.window.open(this.pane, focus); return; }
    if (!this.window.open(this.pane, focus)) { this.deps.status('The notes window could not be opened.'); return; }
    const ids = this.parked;
    this.parked = [];
    this.reopen(ids, this.openId);
  }

  private closeWindow(): void {
    if (!this.window.isOpen) return;
    (this.window.document?.activeElement as HTMLElement | null)?.blur?.(); // a title being typed is taken on blur
    this.parked = [...this.tabs.keys()];
    for (const id of this.parked) this.dropEditor(id);
    this.tabs.clear();
    this.aside.append(this.pane); // not shown there without the with-notes class
    for (const el of this.pane.querySelectorAll('[data-tip]')) { el.setAttribute('title', el.getAttribute('data-tip')!); el.removeAttribute('data-tip'); }
    this.window.close();
  }

  /** The app locks: the notes window must not stay on screen beside the lock. */
  appLocked(): void {
    void this.lockAll();
    if (!this.window.isOpen) return;
    this.closeWindow();
    // The lock is put up right after this call; wait for it to come off again.
    setTimeout(() => void whenUnlocked().then(() => this.start()), 0);
  }

  /** Menu commands meant for the notes window while it has the focus. True when it took the command. */
  windowAction(action: string): boolean {
    const doc = this.window.document;
    if (!doc || !this.window.focused) return false;
    switch (action) {
      case 'copy': doc.execCommand('copy'); return true;
      case 'paste': doc.execCommand('paste'); return true;
      case 'select-all': doc.execCommand('selectAll'); return true;
      case 'find': if (!this.window.dialog.open) this.find(this.window.activeNoteId); return true;
      case 'close-tab': if (!this.window.dialog.open) this.window.closeActiveTab(); return true;
      default: return false;
    }
  }

  private status(text: string): void {
    if (this.window.isOpen) this.window.status(tr(text));
    else this.deps.status(text);
  }

  /** Runs `fn` with its dialogs in the notes window when the notes are there. */
  private asking<T>(fn: () => Promise<T>): Promise<T> {
    return this.window.isOpen ? withDialogsIn(this.window.dialog, fn) : fn();
  }

  private wireSplitter(): void {
    const saved = Number(localStorage.getItem(SPLIT_KEY));
    if (saved) this.aside.style.setProperty('--sm-tree-max', `${saved}px`);
    this.splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.splitter.classList.add('dragging');
      const tree = document.getElementById('sm-tree') as HTMLElement;
      const top = tree.getBoundingClientRect().top;
      const max = this.aside.getBoundingClientRect().bottom - top - 160;
      const move = (ev: MouseEvent) => this.aside.style.setProperty('--sm-tree-max', `${Math.max(40, Math.min(max, ev.clientY - top))}px`);
      const up = () => {
        this.splitter.classList.remove('dragging');
        localStorage.setItem(SPLIT_KEY, String(Math.round(tree.getBoundingClientRect().height)));
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  // ---------- saving ----------

  private changed(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), SAVE_DELAY);
  }

  /** Saves now if a save is waiting. */
  async flush(): Promise<void> {
    if (this.saveTimer === undefined) return this.saving;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const snapshot = structuredClone(this.tree);
    this.saving = this.saving.then(async () => {
      const r = await api.notesSave(snapshot);
      if (!r.ok) this.status(`${tr('Notes were not saved:')} ${r.error}`);
    });
    return this.saving;
  }

  /** Takes a new tree from main (after unlocking or locking), keeping what is open where it still exists. */
  private replaceTree(tree: NotesTree): void {
    this.tree = tree;
    if (this.selectedId && !findNote(tree.root, this.selectedId)) this.selectedId = [...this.selection].find((id) => findNote(tree.root, id)) ?? null;
    this.render();
    this.renderEditors(); // closes the tabs of notes that went away (their folder locked)
  }

  // ---------- tree ----------

  private targetFolderId(): string {
    const hit = this.selectedId ? findNote(this.tree.root, this.selectedId) : null;
    if (!hit) return NOTES_ROOT_ID;
    if (hit.node.type === 'folder') return hit.node.sealed ? (hit.parent?.id ?? NOTES_ROOT_ID) : hit.node.id;
    return hit.parent?.id ?? NOTES_ROOT_ID;
  }

  private select(id: string | null): void {
    this.selection = new Set(id ? [id] : []);
    this.anchorId = id;
    this.focusRow(id);
  }

  /** Ctrl+click: adds a row to the selection, or takes it out. */
  private toggleSelected(id: string): void {
    this.anchorId = id;
    if (!this.selection.delete(id)) { this.selection.add(id); this.focusRow(id); return; }
    this.focusRow([...this.selection].pop() ?? null);
  }

  /** Shift+click: selects the rows from the last one clicked to this one. */
  private selectRange(id: string): void {
    const ids = this.rowIds();
    const from = ids.indexOf(this.anchorId ?? '');
    if (from < 0) { this.select(id); return; }
    const to = ids.indexOf(id);
    this.selection = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
    this.focusRow(id);
  }

  private rowIds(): string[] {
    return [...this.list.querySelectorAll<HTMLElement>('.node-row')].map((r) => r.dataset.id!);
  }

  private focusRow(id: string | null): void {
    this.selectedId = id;
    for (const row of this.list.querySelectorAll<HTMLElement>('.node-row')) {
      const on = this.selection.has(row.dataset.id!);
      row.classList.toggle('selected', on);
      row.setAttribute('aria-selected', String(on));
    }
    const row = id ? this.list.querySelector<HTMLElement>(`.node-row[data-id="${CSS.escape(id)}"]`) : null;
    row?.scrollIntoView({ block: 'nearest' });
  }

  render(): void {
    this.lockAllBtn.hidden = !openProtectedFolders(this.tree.root).length;
    const root = filterNotes(this.tree.root, this.filter);
    this.list.replaceChildren();
    if (!root.children.length) {
      this.list.append(h('li', { class: 'empty-tree' }, this.filter ? 'No notes match.' : 'No notes yet. Use + to add one, or right-click selected terminal text and choose Copy to Notes.'));
      return;
    }
    for (const child of root.children) this.list.append(this.renderNode(child, 0));
    // Rows that went out of sight (deleted, filtered, folded away) must not be exported unnoticed.
    const shown = this.selection.size > 1 ? this.rowIds().filter((id) => this.selection.has(id)) : [];
    if (shown.length < 2) { this.select(shown[0] ?? this.selectedId); return; }
    this.selection = new Set(shown);
    this.focusRow(this.selection.has(this.selectedId ?? '') ? this.selectedId : shown[0]);
  }

  private renderNode(node: NoteNode, depth: number): HTMLLIElement {
    const isFolder = node.type === 'folder';
    const open = isFolder && !node.sealed && (!this.collapsed.has(node.id) || !!this.filter);
    const row = h('div', { class: 'node-row', 'data-id': node.id, draggable: 'true', style: `padding-left:${8 + depth * 14}px`, role: 'treeitem' },
      h('span', { class: 'twisty' }, isFolder ? (open ? '▾' : '▸') : ''),
      icon(isFolder ? 'folder' : 'note', isFolder ? 'ico-folder' : 'ico-session'),
      h('span', { class: 'label', 'data-no-i18n': true }, isFolder ? node.name : node.title));
    if (isFolder) {
      row.setAttribute('aria-expanded', String(open));
      if (node.protected) {
        row.append(h('button', {
          class: `icon-btn nt-lock${node.sealed ? ' sealed' : ''}`, type: 'button',
          title: node.sealed ? 'Locked. Click to unlock this folder.' : 'Unlocked. Click to lock this folder again.',
          onclick: (e: Event) => { e.stopPropagation(); void (node.sealed ? this.unlock(node.id) : this.lockFolder(node.id)); },
        }, icon(node.sealed ? 'lock' : 'unlock')));
      }
    } else {
      const kind = splitNoteKind(node.kind);
      if (kind) {
        const label = this.deps.extensions.noteKinds().find((k) => k.key === node.kind)?.kind.label;
        row.append(h('span', { class: 'sub', title: tr('Linked to the {name} extension').replace('{name}', this.deps.extensions.extensionName(kind.extension) ?? kind.extension) },
          label ? tr(label) : h('span', { 'data-no-i18n': true }, this.deps.extensions.extensionName(kind.extension) ?? kind.extension)));
      }
      row.append(this.readOnlyButton(node, 'nt-ro'));
    }

    row.addEventListener('click', (e) => {
      if (e.shiftKey) { this.selectRange(node.id); return; }
      if (e.ctrlKey || e.metaKey) { this.toggleSelected(node.id); return; }
      this.select(node.id);
      if (isFolder && node.sealed) void this.unlock(node.id);
      else if (isFolder && (e.target as HTMLElement).classList.contains('twisty')) this.toggleFolder(node.id);
      else if (!isFolder) this.openNote(node.id, false);
    });
    row.addEventListener('dblclick', (e) => (e.shiftKey || e.ctrlKey || e.metaKey ? undefined : isFolder ? (node.sealed ? undefined : this.toggleFolder(node.id)) : this.openNote(node.id, true)));
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) this.selectRange(node.id);
      else if (!this.selection.has(node.id)) this.select(node.id);
      this.showMenu(e, node);
    });
    row.addEventListener('dragstart', (e) => { this.select(node.id); e.dataTransfer!.setData('application/x-kg-note', node.id); e.dataTransfer!.effectAllowed = 'move'; if (!isFolder && this.shared) this.deps.dragNote(node.id); });
    row.addEventListener('dragend', () => this.deps.dragNote(null));
    if (isFolder && !node.sealed) {
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop-target'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        const id = e.dataTransfer?.getData('application/x-kg-note');
        if (id && id !== node.id) this.move(id, node.id);
      });
    }
    const li = h('li', {}, row);
    if (isFolder && open && node.children.length) li.append(h('ul', { role: 'group' }, ...node.children.map((c) => this.renderNode(c, depth + 1))));
    return li;
  }

  /** The pencil that switches a note between editable and read-only. */
  private readOnlyButton(note: Note, cls: string): HTMLButtonElement {
    return h('button', {
      class: `icon-btn ${cls}${note.readOnly ? ' on' : ''}`, type: 'button', 'aria-pressed': String(!!note.readOnly),
      title: note.readOnly ? 'Read-only: nothing can change this note. Click to allow editing.' : 'Click to make this note read-only, so nothing changes it by accident.',
      onclick: (e: Event) => { e.stopPropagation(); this.setReadOnly(note.id, !note.readOnly); },
    }, icon(note.readOnly ? 'noEdit' : 'edit'));
  }

  private toggleFolder(id: string): void {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.render();
  }

  private move(id: string, folderId: string): void {
    try {
      moveNoteNode(this.tree, id, folderId);
      this.collapsed.delete(folderId);
      this.render();
      this.changed();
    } catch (e) {
      this.status((e as Error).message);
    }
  }

  private onKey(e: KeyboardEvent): void {
    const rows = [...this.list.querySelectorAll<HTMLElement>('.node-row')];
    const idx = rows.findIndex((r) => r.dataset.id === this.selectedId);
    const hit = this.selectedId ? findNote(this.tree.root, this.selectedId) : null;
    if (this.selection.size > 1 && ['Enter', 'F2', 'Delete'].includes(e.key)) {
      this.status('Several notes are selected. Click one first.');
      e.preventDefault();
      return;
    }
    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
      this.selectRange(rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))].dataset.id!);
      e.preventDefault();
      return;
    }
    switch (e.key) {
      case 'ArrowDown': this.select(rows[Math.min(rows.length - 1, idx + 1)]?.dataset.id ?? null); break;
      case 'ArrowUp': this.select(rows[Math.max(0, idx - 1)]?.dataset.id ?? null); break;
      case 'ArrowRight': if (hit?.node.type === 'folder' && this.collapsed.has(hit.node.id)) this.toggleFolder(hit.node.id); break;
      case 'ArrowLeft': if (hit?.node.type === 'folder' && !this.collapsed.has(hit.node.id)) this.toggleFolder(hit.node.id); break;
      case 'Enter':
        if (hit?.node.type === 'note') this.openNote(hit.node.id, true);
        else if (hit?.node.type === 'folder') { if (hit.node.sealed) void this.unlock(hit.node.id); else this.toggleFolder(hit.node.id); }
        break;
      case 'F2': if (hit) void this.rename(hit.node.id); break;
      case 'Delete': if (hit) void this.remove(hit.node.id); break;
      default: return;
    }
    e.preventDefault();
  }

  private showMenu(e: MouseEvent, node: NoteNode): void {
    const menu = this.window.isOpen ? this.window.menu : this.mainMenu;
    const view = menu.ownerDocument.documentElement;
    const item = (label: string, fn: () => void, cls = '') => h('button', { class: cls, onclick: () => { menu.hidden = true; fn(); } }, label);
    const isRoot = node.id === NOTES_ROOT_ID;
    let items: (HTMLElement | null)[];
    const exportItem = () => item('Export as Zip...', () => void this.exportZip([node.id]));
    if (this.selection.size > 1 && this.selection.has(node.id)) {
      const ids = [...this.selection];
      items = [item(tr('Export {n} Selected Items as Zip...').replace('{n}', String(ids.length)), () => void this.exportZip(ids))];
    } else if (node.type === 'note') {
      const folderId = findNote(this.tree.root, node.id)?.parent?.id ?? NOTES_ROOT_ID;
      items = [
        item('Open', () => this.openNote(node.id, true)),
        item(node.readOnly ? 'Allow Editing' : 'Make Read-Only', () => this.setReadOnly(node.id, !node.readOnly)),
        item('Copy Text', () => void navigator.clipboard.writeText(node.text).then(() => this.status('Note copied.'))),
        h('hr'),
        item('Rename...', () => void this.rename(node.id)),
        item('Duplicate', () => this.duplicate(node)),
        exportItem(),
        item('Delete', () => void this.remove(node.id), 'danger'),
        h('hr'),
        item('New Note...', () => void this.newNote(folderId)),
      ];
    } else if (node.sealed) {
      items = [
        item('Unlock...', () => void this.unlock(node.id)),
        h('hr'),
        exportItem(),
        item('Rename...', () => void this.rename(node.id)),
        item('Delete', () => void this.remove(node.id), 'danger'),
      ];
    } else {
      items = [
        item('New Note...', () => void this.newNote(node.id)),
        item('New Folder...', () => void this.newFolder(node.id)),
        item('Import Notes...', () => void this.importNotes(node.id)),
        isRoot ? null : h('hr'),
        isRoot ? null : node.protected
          ? item('Lock Now', () => void this.lockFolder(node.id))
          : item('Lock with a Password...', () => void this.protect(node.id)),
        isRoot || !node.protected ? null : item('Remove Password...', () => void this.unprotect(node.id)),
        isRoot ? null : h('hr'),
        isRoot ? null : exportItem(),
        isRoot ? null : item('Rename...', () => void this.rename(node.id)),
        isRoot ? null : item('Delete', () => void this.remove(node.id), 'danger'),
      ];
    }
    menu.replaceChildren(...items.filter((x): x is HTMLElement => !!x));
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.min(e.clientX, view.clientWidth - r.width - 4)}px`;
    menu.style.top = `${Math.min(e.clientY, view.clientHeight - r.height - 4)}px`;
  }

  // ---------- notes and folders ----------

  /** Makes a note in `folderId` (the selected folder by default) and opens it. */
  async newNote(folderId = this.targetFolderId(), title?: string, text = ''): Promise<Note | null> {
    if (this.disabled) return null;
    if (title === undefined && !this.shared) this.show(); // its window is where the title is asked
    const name = title ?? (await this.asking(() => textDialog('New Note', 'Title', '')));
    if (name === null) return null;
    try {
      const note = addNote(this.tree, folderId, { id: uid('n'), title: name.trim() || tr('Untitled'), text });
      this.collapsed.delete(folderId);
      this.show(false);
      this.render();
      this.openNote(note.id, title === undefined);
      this.changed();
      return note;
    } catch (e) {
      this.status((e as Error).message);
      return null;
    }
  }

  private async newFolder(parentId: string): Promise<void> {
    const name = await this.asking(() => textDialog('New Folder', 'Name', ''));
    if (!name?.trim()) return;
    try {
      const f = addNoteFolder(this.tree, parentId, uid('nf'), name);
      this.collapsed.delete(parentId);
      this.render();
      this.select(f.id);
      this.changed();
    } catch (e) {
      this.status((e as Error).message);
    }
  }

  private duplicate(note: Note): void {
    const parent = findNote(this.tree.root, note.id)?.parent?.id ?? NOTES_ROOT_ID;
    const copy = addNote(this.tree, parent, { id: uid('n'), title: `${note.title} ${tr('(copy)')}`, text: note.text, ...(note.format && { format: structuredClone(note.format) }), kind: note.kind });
    this.render();
    this.select(copy.id);
    this.changed();
  }

  private async rename(id: string): Promise<void> {
    const hit = findNote(this.tree.root, id);
    if (!hit?.parent) return;
    const name = await this.asking(() => textDialog('Rename', 'Name', hit.node.type === 'folder' ? hit.node.name : hit.node.title));
    if (!name?.trim()) return;
    renameNoteNode(this.tree, id, name);
    this.render();
    this.renderEditors(id);
    this.changed();
  }

  private async remove(id: string): Promise<void> {
    const hit = findNote(this.tree.root, id);
    if (!hit?.parent) return;
    if (hit.node.type === 'note' && hit.node.readOnly) {
      this.status('That note is read-only. Allow editing first to delete it.');
      return;
    }
    const msg = hit.node.type === 'folder'
      ? (hit.node.sealed ? 'Delete this locked folder and every note in it, without opening it? This cannot be undone.' : 'Delete this folder and every note in it? This cannot be undone.')
      : 'Delete this note? This cannot be undone.';
    if (!(await this.asking(() => confirmDialog('Delete', msg, 'Delete', true)))) return;
    removeNoteNode(this.tree, id);
    if (this.selectedId === id) this.select(null);
    this.render();
    this.renderEditors();
    this.changed();
  }

  private setReadOnly(id: string, on: boolean): void {
    setNoteReadOnly(this.tree, id, on);
    this.render();
    this.renderEditors(id);
    this.changed();
  }

  /**
   * Adds text (usually the terminal selection) to the open note, or to a new note when none is
   * open or the open one is read-only.
   */
  async copyToNotes(text: string, from: string): Promise<void> {
    if (this.disabled) return;
    if (!text.trim()) { this.status('Select some text in a terminal first.'); return; }
    this.show(false);
    const open = this.openId ? findNote(this.tree.root, this.openId)?.node : null;
    if (open?.type === 'note' && !open.readOnly && appendToNote(this.tree, open.id, text)) {
      this.renderEditors(open.id);
      this.changed();
      this.status(tr('Added to the note.'));
      return;
    }
    const when = new Date().toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
    const note = await this.newNote(this.targetFolderId(), `${from} ${when}`, text.replace(/\r\n?/g, '\n'));
    if (note) this.status(open?.type === 'note' && open.readOnly ? 'The open note is read-only, so the text went into a new note.' : 'Copied into a new note.');
  }

  // ---------- passwords ----------

  /** Gives a folder a password. */
  private async protect(folderId: string): Promise<void> {
    const hit = findNote(this.tree.root, folderId);
    if (hit?.node.type !== 'folder') return;
    const folderName = hit.node.name;
    let error = '';
    for (;;) {
      const pw = await this.asking(() => modal<string | null>((done) => {
        const a = h('input', { type: 'password', autofocus: true, autocomplete: 'new-password' });
        const b = h('input', { type: 'password', autocomplete: 'new-password' });
        const va = vaultAssist(a, { kind: 'new', also: [b], title: () => `Key’s Gate notes folder ${folderName}`, link: () => notesFolderLink(folderId), source: () => `${tr('Notes folder')} “${folderName}”` });
        const ok = () => done(a.value === b.value ? a.value : '\u0000');
        return [
          h('div', { class: 'dlg-title' }, 'Lock Folder with a Password'),
          h('div', { class: 'dlg-body' },
            h('p', { class: 'muted small' }, h('span', {}, 'Folder:'), ' ', h('b', { 'data-no-i18n': true }, folderName)),
            h('p', {}, 'The notes in this folder are encrypted with this password, and stay hidden until someone types it. Other folders are not affected.'),
            h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
              h('label', {}, 'Password'), va.el, h('label', {}, 'Repeat'), b, h('button', { type: 'submit', hidden: true })),
            h('p', { class: 'muted small' }, 'The password cannot be recovered if you forget it. Save to Vault keeps it in the password vault.'),
            error ? h('div', { class: 'field-error' }, error) : null),
          h('div', { class: 'dlg-foot' },
            h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
            h('button', { class: 'btn primary', onclick: ok }, 'Lock Folder')),
        ];
      }, null));
      if (pw === null) return;
      if (pw === '\u0000') { error = tr('The two passwords are different.'); continue; }
      if (pw.length < 4) { error = tr('Use at least 4 characters.'); continue; }
      await this.flush();
      const r = await api.notesProtect(this.tree, folderId, pw);
      if (!r.ok) { error = r.error; continue; }
      this.replaceTree(r.value);
      this.status('The folder has a password now. It stays unlocked until you lock it or quit.');
      return;
    }
  }

  /** Asks for a folder's password. */
  private askPassword(folderId: string, title: string, button: string, error: string): Promise<string | null> {
    const hit = findNote(this.tree.root, folderId);
    const folderName = hit?.node.type === 'folder' ? hit.node.name : '';
    return this.asking(() => modal<string | null>((done) => {
      const input = h('input', { type: 'password', autofocus: true, autocomplete: 'off' });
      const va = vaultAssist(input, { kind: 'existing', title: () => `Key’s Gate notes folder ${folderName}`, link: () => notesFolderLink(folderId), source: () => `${tr('Notes folder')} “${folderName}”` });
      return [
        h('div', { class: 'dlg-title' }, title),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted small' }, h('span', {}, 'Folder:'), ' ', h('b', { 'data-no-i18n': true }, folderName)),
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); done(input.value); } },
            h('label', {}, 'Password'), va.el, h('button', { type: 'submit', hidden: true })),
          error ? h('div', { class: 'field-error' }, error) : null),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => done(input.value) }, button)),
      ];
    }, null));
  }

  async unlock(folderId: string): Promise<boolean> {
    let error = '';
    for (;;) {
      const pw = await this.askPassword(folderId, 'Unlock Folder', 'Unlock', error);
      if (pw === null) return false;
      await this.flush();
      const r = await api.notesUnlock(this.tree, folderId, pw);
      if (r.ok) {
        this.collapsed.delete(folderId);
        this.replaceTree(r.tree);
        return true;
      }
      error = r.waitMs ? tr('Too many wrong tries. Wait {n} seconds.').replace('{n}', String(Math.ceil(r.waitMs / 1000))) : tr(r.error);
    }
  }

  private async unprotect(folderId: string): Promise<void> {
    let error = '';
    for (;;) {
      const pw = await this.askPassword(folderId, 'Remove the Folder Password', 'Remove Password', error);
      if (pw === null) return;
      await this.flush();
      const r = await api.notesUnprotect(this.tree, folderId, pw);
      if (r.ok) { this.replaceTree(r.tree); this.status('The folder no longer has a password.'); return; }
      error = r.waitMs ? tr('Too many wrong tries. Wait {n} seconds.').replace('{n}', String(Math.ceil(r.waitMs / 1000))) : tr(r.error);
    }
  }

  private async lockFolder(folderId: string): Promise<void> {
    await this.flush();
    const r = await api.notesLock(this.tree, folderId);
    if (r.ok) this.replaceTree(r.value);
    else this.status(r.error);
  }

  /** Locks every folder with a password (also when the app locks). */
  async lockAll(): Promise<void> {
    if (!openProtectedFolders(this.tree.root).length) return;
    await this.flush();
    const r = await api.notesLock(this.tree);
    if (r.ok) this.replaceTree(r.value);
  }

  // ---------- export ----------

  /** Saves notes and folders as a zip. Asks first what to do with folders that have a password. */
  private async exportZip(ids: string[]): Promise<void> {
    const top = topmostNotes(this.tree.root, ids);
    // The system's save window shows in screen sharing, so hidden notes don't give it a title.
    const name = top.length === 1 && this.shared ? nodeName(findNote(this.tree.root, top[0])!.node) : null;
    const locks = exportLocks(this.tree.root, top);
    let choices: ExportChoices = {};
    let error: { text: string; folderId?: string } | null = null;
    for (;;) {
      if (locks.length) {
        const picked = await this.askExport(locks, choices, error);
        if (!picked) return;
        choices = picked;
      }
      await this.flush();
      const r = await api.notesExport(this.tree, top, choices, name);
      if (r.ok) {
        if (r.path) this.status(tr('Notes exported to {path}').replace('{path}', () => r.path!));
        return;
      }
      const text = r.waitMs ? tr('Too many wrong tries. Wait {n} seconds.').replace('{n}', String(Math.ceil(r.waitMs / 1000))) : tr(r.error);
      if (!r.folderId) { this.status(`${tr('Notes were not exported:')} ${text}`); return; }
      error = { text, folderId: r.folderId };
    }
  }

  /** For each folder with a password: keep it locked in the zip, or give the password to export it unlocked. */
  private askExport(locks: ExportLock[], before: ExportChoices, error: { text: string; folderId?: string } | null): Promise<ExportChoices | null> {
    return this.asking(() => modal<ExportChoices | null>((done) => {
      const errorEl = h('div', { class: 'field-error', role: 'alert' }, error?.text ?? '');
      const rows = locks.map(({ folder, inside }) => {
        const mode = h('select', { 'aria-label': tr('How to export {name}').replace('{name}', () => folder.name) },
          h('option', { value: 'locked' }, 'Keep it locked'), h('option', { value: 'open' }, 'Export unlocked'));
        mode.value = folder.id in before ? 'open' : 'locked';
        const input = h('input', { type: 'password', autocomplete: 'off', autofocus: error?.folderId === folder.id });
        input.value = before[folder.id] ?? '';
        const va = vaultAssist(input, { kind: 'existing', title: () => `Key’s Gate notes folder ${folder.name}`, link: () => notesFolderLink(folder.id), source: () => `${tr('Notes folder')} “${folder.name}”` });
        const passwordRow = h('div', { class: 'row' }, h('label', {}, 'Password'), va.el);
        const row = h('div', { class: 'row' }, h('label', { 'data-no-i18n': true }, folder.name), mode);
        return { id: folder.id, inside, mode, input, row, passwordRow };
      });
      const isOpen = (id: string): boolean => {
        const r = rows.find((x) => x.id === id)!;
        return r.mode.value === 'open' && (r.inside === null || isOpen(r.inside));
      };
      const sync = () => {
        for (const r of rows) {
          // A folder inside one that stays locked is locked in with it.
          const free = r.inside === null || isOpen(r.inside);
          r.mode.disabled = !free;
          r.passwordRow.hidden = !isOpen(r.id);
        }
      };
      for (const r of rows) r.mode.addEventListener('change', () => { sync(); if (isOpen(r.id)) r.input.focus(); });
      sync();
      const ok = () => {
        const open = rows.filter((r) => isOpen(r.id));
        const missing = open.find((r) => !r.input.value);
        if (missing) { errorEl.textContent = tr('Type the password of each folder you export unlocked.'); missing.input.focus(); return; }
        done(Object.fromEntries(open.map((r) => [r.id, r.input.value])));
      };
      return [
        h('div', { class: 'dlg-title' }, 'Export Notes'),
        h('div', { class: 'dlg-body' },
          h('p', {}, 'Some of these notes are protected by a folder password.'),
          h('p', { class: 'muted small' }, 'Keep it locked: the notes go into the zip as a web page that asks for the folder’s password. It opens in any current browser, without Key’s Gate or the internet.'),
          h('p', { class: 'muted small' }, 'Export unlocked: the notes go into the zip as text files and web pages that anyone with the file can read.'),
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            ...rows.flatMap((r) => [r.row, r.passwordRow]), h('button', { type: 'submit', hidden: true })),
          errorEl),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'Export...')),
      ];
    }, null));
  }

  // ---------- import ----------

  /** Reads exported notes (a zip, or the page of a locked folder) into a folder. */
  async importNotes(folderId = this.targetFolderId()): Promise<void> {
    if (this.disabled) return;
    this.show(false);
    const opened = await api.notesImportOpen();
    if (!opened.ok) { this.status(`${tr('Notes were not imported:')} ${tr(opened.error)}`); return; }
    if (!opened.value) return;
    const { file, locked, skipped } = opened.value;
    let passwords: { password: string; entryId?: string }[] = locked.map(() => ({ password: '' }));
    let error: { text: string; index?: number } | null = null;
    for (;;) {
      if (locked.length) {
        const typed = await this.askImport(file, locked, passwords, error);
        if (!typed) return;
        passwords = typed;
      }
      await this.flush();
      const r = await api.notesImport(this.tree, folderId, passwords.map((p) => p.password || null));
      if (!r.ok) {
        if (r.index === undefined) { this.status(`${tr('Notes were not imported:')} ${tr(r.error)}`); return; }
        error = { text: tr(r.error), index: r.index };
        continue;
      }
      // The vault entry a password came from opens the imported folder too.
      r.folders.forEach((id, i) => { const entry = passwords[i].entryId; if (id && entry) void api.pwVaultLink(entry, notesFolderLink(id)); });
      this.collapsed.delete(folderId);
      this.replaceTree(r.tree);
      const left = skipped + r.folders.filter((id) => !id).length;
      this.status(left ? tr('Notes imported. Left out: {n}').replace('{n}', String(left)) : 'Notes imported.');
      return;
    }
  }

  /** Asks for the password of each locked folder in a file being imported. */
  private askImport(file: string, locked: { name: string; id?: string }[], before: { password: string; entryId?: string }[], error: { text: string; index?: number } | null): Promise<{ password: string; entryId?: string }[] | null> {
    return this.asking(() => modal<{ password: string; entryId?: string }[] | null>((done) => {
      const errorEl = h('div', { class: 'field-error', role: 'alert' }, error?.text ?? '');
      const rows = locked.map(({ name, id }, i) => {
        const input = h('input', { type: 'password', autocomplete: 'off', autofocus: i === (error?.index ?? 0) });
        input.value = before[i].password;
        const va = vaultAssist(input, { kind: 'existing', title: () => `Key’s Gate notes folder ${name}`, link: () => (id ? notesFolderLink(id) : undefined), source: () => `${tr('Notes folder')} “${name}”` });
        return { input, el: h('div', { class: 'row' }, h('label', { 'data-no-i18n': true }, name), va.el), entryId: () => va.entryId() ?? (input.value === before[i].password ? before[i].entryId : undefined) };
      });
      const ok = () => {
        if (rows.every((r) => !r.input.value)) { errorEl.textContent = tr('Type the password.'); rows[0].input.focus(); return; }
        done(rows.map((r) => ({ password: r.input.value, entryId: r.entryId() })));
      };
      return [
        h('div', { class: 'dlg-title' }, 'Import Notes'),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted small' }, h('span', {}, 'File:'), ' ', h('b', { 'data-no-i18n': true }, file)),
          h('p', {}, 'These folders are locked. Type the password each one had when it was exported, or take it from your password vault. The folder keeps that password here.'),
          locked.length > 1 ? h('p', { class: 'muted small' }, 'A folder whose password you leave empty is not imported.') : null,
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            ...rows.map((r) => r.el), h('button', { type: 'submit', hidden: true })),
          errorEl),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'Import')),
      ];
    }, null));
  }

  // ---------- the editor ----------

  /** Opens a note, for one dropped onto the terminals. */
  open(id: string): void {
    this.openNote(id, false);
  }

  /** Opens a note in its own tab beside the terminals. */
  private openNote(id: string, focus: boolean): void {
    const hit = findNote(this.tree.root, id);
    if (hit?.node.type !== 'note') return;
    this.openId = id;
    this.select(id);
    const isNew = !this.tabs.has(id);
    if (!this.shared) this.window.open(this.pane, false);
    this.tabs.set(id, this.shared ? this.deps.openTab(id, hit.node.title) : this.window.openTab(id, hit.node.title));
    if (isNew) this.renderEditors(id);
    if (focus) this.nextFrame(() => { const rich = this.rich.get(id); if (rich) rich.focus(); else this.tabs.get(id)?.body.querySelector('textarea')?.focus(); });
  }

  /** Goes to the search box of an open note. */
  find(id: string | null): void {
    if (id) this.searches.get(id)?.open();
  }

  /** In the window the notes are in: a covered main window may not draw for a while. */
  private nextFrame(fn: () => void): void {
    (this.window.document?.defaultView ?? window).requestAnimationFrame(fn);
  }

  /** A note's tab came to the front. */
  noteTabActivated(id: string): void {
    this.openId = id;
    if (findNote(this.tree.root, id)) this.select(id);
  }

  /** A note's tab was closed. */
  tabClosed(id: string): void {
    this.tabs.delete(id);
    this.searches.delete(id);
    this.dropEditor(id);
    if (this.openId === id) this.openId = null;
  }

  private dropEditor(id: string): void {
    this.rich.get(id)?.destroy();
    this.rich.delete(id);
    this.toolbars.get(id)?.dispose();
    this.toolbars.delete(id);
  }

  /** The formatting editor of an open note. A plain note gets one, with the same place in the text. */
  private formatted(id: string): RichNote | null {
    const open = this.rich.get(id);
    if (open) return open;
    const note = findNote(this.tree.root, id)?.node;
    const plain = this.tabs.get(id)?.body.querySelector<HTMLTextAreaElement>('textarea.ne-text');
    if (note?.type !== 'note' || note.readOnly || !plain) return null;
    if (note.text.includes('\r')) setNoteText(this.tree, id, plain.value);
    if (note.text.length > MAX_RICH_TEXT || note.text.split('\n').length > MAX_RICH_LINES) { this.status('This note is too long for formatting. Split it into smaller notes first.'); return null; }
    this.rich.set(id, this.newRich(note));
    this.renderEditors(id);
    const rich = this.rich.get(id)!;
    rich.select(plain.selectionStart, plain.selectionEnd);
    return rich;
  }

  private newRich(note: Note, before?: RichNote): RichNote {
    return new RichNote({ text: note.text, format: note.format }, !!note.readOnly, {
      changed: ({ text, format }) => { if (setNoteContent(this.tree, note.id, text, format)) this.changed(); },
      moved: () => this.toolbars.get(note.id)?.show(this.rich.get(note.id) ?? null),
      askLink: () => void this.askLink(note.id),
    }, before);
  }

  /** Asks for the address of a link at the cursor or on the selected text. */
  private async askLink(id: string): Promise<void> {
    const at = this.formatted(id)?.linkAt();
    if (!at) return;
    const typed = await this.asking(() => textDialog('Link', 'Web address', at.url));
    const rich = this.rich.get(id);
    if (typed === null || !rich) { rich?.focus(); return; }
    const url = typed.trim() ? cleanLink(typed) : null;
    if (typed.trim() && !url) this.status('That is not a web address. Use one like https://example.com.');
    else if (url || at.url) rich.setLink(at.from, at.to, url);
    rich.focus();
  }

  /** What an extension sees of a note. */
  private viewOf(id: string): NoteView {
    let v = this.views.get(id);
    if (!v) {
      const note = () => { const n = findNote(this.tree.root, id)?.node; return n?.type === 'note' ? n : null; };
      v = {
        id,
        get title() { return note()?.title ?? ''; },
        get text() { return note()?.text ?? ''; },
        get readOnly() { return !!note()?.readOnly; },
        setText: (text: string) => {
          if (!setNoteText(this.tree, id, String(text))) return false;
          this.renderEditors(id);
          this.changed();
          return true;
        },
      };
      this.views.set(id, v);
    }
    return v;
  }

  /** Redraws the open note tabs (or one), and closes those whose note is gone. */
  private renderEditors(only?: string): void {
    for (const id of [...this.tabs.keys()]) {
      if (only && id !== only) continue;
      const hit = findNote(this.tree.root, id);
      if (hit?.node.type !== 'note') { if (this.shared) this.deps.closeTab(id); else this.window.closeTab(id); this.tabClosed(id); continue; }
      this.renderEditor(hit.node, this.tabs.get(id)!);
    }
  }

  private renderEditor(note: Note, tab: NoteTabHandle): void {
    tab.setTitle(note.title);

    const title = h('input', { type: 'text', class: 'ne-title', value: note.title, spellcheck: 'false', 'aria-label': 'Note title', 'data-no-i18n': true, readonly: !!note.readOnly });
    title.addEventListener('change', () => { if (title.value.trim()) { renameNoteNode(this.tree, note.id, title.value); tab.setTitle(note.title); this.render(); this.changed(); } });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') title.blur(); });

    const before = this.rich.get(note.id);
    const old = tab.body.querySelector<HTMLElement>('.ne-text, .ne-rich');
    const scrollTop = old?.scrollTop ?? 0;
    const rich = note.format || before ? this.newRich(note, before) : null;
    this.dropEditor(note.id);
    if (rich) this.rich.set(note.id, rich);
    const plain = rich ? null : this.plainEditor(note);
    const search = new NoteSearch(rich ?? plain!, this.searches.get(note.id));
    this.searches.set(note.id, search);

    const toolbar = note.readOnly ? null : new NoteToolbar((fn) => { const ed = this.formatted(note.id); if (ed) { fn(ed); ed.focus(); } }, () => void this.askLink(note.id));
    if (toolbar) { this.toolbars.set(note.id, toolbar); toolbar.el.hidden = localStorage.getItem(TOOLBAR_KEY) === '0'; }

    // The kind: plain, or one an extension offers.
    const offered = this.deps.extensions.noteKinds();
    const kindSel = h('select', { class: 'ne-kind', 'aria-label': 'Kind of note', title: 'Link this note to an extension to get its buttons, such as running it on the device in front', disabled: !!note.readOnly },
      h('option', { value: '' }, 'No extension'),
      ...offered.map((k) => h('option', { value: k.key }, `${tr(k.kind.label)} (${k.extensionName})`)));
    const kind = splitNoteKind(note.kind);
    const current = offered.find((k) => k.key === note.kind);
    if (note.kind && !current) kindSel.append(h('option', { value: note.kind }, tr('{name} (not installed)').replace('{name}', this.deps.extensions.extensionName(kind?.extension ?? '') ?? kind?.extension ?? note.kind)));
    kindSel.value = note.kind ?? '';
    kindSel.addEventListener('change', () => {
      setNoteKind(this.tree, note.id, kindSel.value || undefined);
      const k = offered.find((x) => x.key === kindSel.value);
      if (k?.kind.template && !note.text.trim()) setNoteText(this.tree, note.id, k.kind.template);
      this.render();
      this.renderEditors(note.id);
      this.changed();
    });

    const actions = h('div', { class: 'ne-actions' });
    // What the buttons do, folded like the other help (the buttons have tooltips too).
    const info = h('details', { class: 'ne-info muted small' });
    if (current) {
      for (const a of current.kind.actions) {
        const off = a.writesNote && note.readOnly;
        const b = h('button', { type: 'button', class: 'btn', title: off ? tr('The note is read-only.') : (a.description ?? ''), disabled: off }, a.label);
        b.addEventListener('click', () => void (async () => {
          b.disabled = true;
          try { await this.asking(async () => a.run(this.viewOf(note.id))); } catch (e) { this.deps.extensions.reportError(kind?.extension ?? '', e); } finally { b.disabled = !!(a.writesNote && this.viewOf(note.id).readOnly); }
        })());
        actions.append(b);
      }
      if (current.kind.description) info.append(h('summary', {}, 'What these buttons do'), h('div', {}, current.kind.description));
    } else if (note.kind) {
      info.open = true;
      info.append(h('summary', {}, 'Extension missing'), h('div', {}, 'This note is linked to an extension that is not installed or is turned off. Install it in Tools > Extensions to get its buttons.'));
    }

    // Keep the place in the text when the editor is redrawn (read-only switched, kind changed).
    if (plain && old instanceof HTMLTextAreaElement) { const { selectionStart, selectionEnd } = old; this.nextFrame(() => plain.el.setSelectionRange(selectionStart, selectionEnd)); }
    if (old) this.nextFrame(() => { (rich ?? plain!).el.scrollTop = scrollTop; });
    tab.body.replaceChildren(
      h('div', { class: 'ne-head' },
        title,
        this.readOnlyButton(note, 'ne-ro'),
        toolbar ? this.toolbarButton() : '',
        kindSel,
        search.bar),
      toolbar?.el ?? '',
      actions.children.length || info.childNodes.length ? h('div', { class: 'ne-tools' }, actions, current ? this.targetLine() : '', current && rich ? h('div', { class: 'muted small' }, 'Only the text of the note is sent: no formatting, list numbers or bullets.') : '', info.childNodes.length ? info : '') : '',
      note.readOnly ? h('div', { class: 'ne-ro-note small' }, icon('noEdit'), h('span', {}, 'Read-only. Click the pencil to edit.')) : '',
      rich?.el ?? plain!.view);
    rich?.start();
    toolbar?.show(rich);
  }

  /** The text box of a note without formatting. */
  private plainEditor(note: Note): PlainText {
    const text = h('textarea', { class: 'ne-text', spellcheck: 'false', wrap: 'off', 'aria-label': 'Note text', 'data-no-i18n': true, readonly: !!note.readOnly });
    text.value = note.text;
    text.addEventListener('input', () => { if (setNoteText(this.tree, note.id, text.value)) this.changed(); });
    text.addEventListener('keydown', (e) => {
      if (note.readOnly) return;
      // Tab types a tab (configs and playbooks are indented); Esc leaves the box.
      if (e.key === 'Tab' && !e.ctrlKey) { e.preventDefault(); text.setRangeText('  ', text.selectionStart, text.selectionEnd, 'end'); text.dispatchEvent(new Event('input')); }
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'k') { e.preventDefault(); void this.askLink(note.id); }
      if (key === 'b' || key === 'i' || key === 'u') { e.preventDefault(); const ed = this.formatted(note.id); ed?.toggle(key); ed?.focus(); }
    });
    return new PlainText(text);
  }

  /** Shows the formatting buttons or puts them away, in every open note. */
  private toolbarButton(): HTMLButtonElement {
    const shown = localStorage.getItem(TOOLBAR_KEY) !== '0';
    return h('button', {
      class: `icon-btn ne-format${shown ? ' on' : ''}`, type: 'button', 'aria-pressed': String(shown), title: 'Show or hide the formatting buttons',
      onclick: () => { localStorage.setItem(TOOLBAR_KEY, shown ? '0' : '1'); this.renderEditors(); },
    }, icon('format'));
  }

  /** Says which terminal the buttons send to; kept up to date as tabs change. */
  private targetLine(): HTMLElement {
    const el = h('div', { class: 'ne-target muted small' });
    const update = () => {
      const t = this.deps.targetTitle();
      el.replaceChildren(...(t ? [h('span', {}, 'Sends to the terminal tab:'), ' ', h('b', { 'data-no-i18n': true }, t)] : [h('span', {}, 'Open a terminal tab first: the buttons send to the last terminal tab you used.')]));
    };
    update();
    const timer = setInterval(() => { if (!el.isConnected) clearInterval(timer); else update(); }, 1000);
    return el;
  }

  /** Path of folders to a note, for tests and menus. */
  folderPath(id: string): string[] {
    return notePath(this.tree.root, id);
  }

  /** The tree as it is now (for the extension host and tests). */
  snapshot(): NoteFolder {
    return structuredClone(this.tree.root);
  }
}

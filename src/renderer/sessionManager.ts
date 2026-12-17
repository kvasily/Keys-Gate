// The session manager pane: a folder tree of saved sessions with filter, drag and drop,
// keyboard navigation and a context menu.
import { addFolder, filterTree, findNode, listSessions, moveNode, removeNode, renameNode, upsertSession } from '../shared/tree';
import { sessionTarget, type FolderNode, type SessionConfig, type SessionTree, type TreeNode } from '../shared/types';
import { confirmDialog, textDialog } from './dialogs';
import { h, icon, uid } from './dom';
import { PT_FOLDER_ID, syncPtFolder, type PtDevice } from '../shared/packetTracer';

export interface SessionManagerEvents {
  connect(session: SessionConfig): void;
  connectAll(sessions: SessionConfig[]): void;
  sftp(session: SessionConfig): void;
  edit(session: SessionConfig): void;
  create(folderId: string): void;
  /** Change settings on several sessions at once. */
  bulkEdit(sessions: SessionConfig[]): void;
  /** Before a session is renamed; false keeps the old name. */
  renaming?(session: SessionConfig, name: string): Promise<boolean>;
}

export class SessionManager {
  private tree!: SessionTree;
  private selectedId: string | null = null;
  private collapsed = new Set<string>();
  private filter = '';
  /** Kiosk mode: sessions can be connected but not added, changed, moved or deleted. */
  readOnly = false;
  private readonly list = document.getElementById('sm-tree') as HTMLUListElement;
  private readonly menu = document.getElementById('context-menu') as HTMLDivElement;

  constructor(private readonly events: SessionManagerEvents) {
    const filterInput = document.getElementById('sm-filter') as HTMLInputElement;
    filterInput.addEventListener('input', () => { this.filter = filterInput.value; this.render(); });
    const actions = document.getElementById('sm-actions')!;
    actions.append(
      h('button', { class: 'icon-btn', title: 'New session', onclick: () => this.events.create(this.targetFolderId()) }, icon('plus')),
      h('button', { class: 'icon-btn', title: 'New folder', onclick: () => void this.newFolder(this.targetFolderId()) }, icon('folderPlus')),
      h('button', { class: 'icon-btn', title: 'Properties', onclick: () => this.editSelected() }, icon('edit')),
      h('button', { class: 'icon-btn', title: 'Delete', onclick: () => this.selectedId && void this.remove(this.selectedId) }, icon('trash')),
    );
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('contextmenu', (e) => {
      if (e.target === this.list) { e.preventDefault(); this.select(null); this.showMenu(e, this.tree.root); }
    });
    this.list.addEventListener('dragover', (e) => { if (e.target === this.list) e.preventDefault(); });
    this.list.addEventListener('drop', (e) => {
      if (e.target !== this.list) return;
      e.preventDefault();
      const id = e.dataTransfer?.getData('application/x-kg-node');
      if (id) this.move(id, this.tree.root.id);
    });
    document.addEventListener('mousedown', (e) => { if (!this.menu.contains(e.target as Node)) this.hideMenu(); });
    window.addEventListener('blur', () => this.hideMenu());
  }

  async load(): Promise<void> {
    this.tree = await window.kg.loadSessions();
    this.render();
  }

  get root(): FolderNode {
    return this.tree.root;
  }

  allSessions(): SessionConfig[] {
    return this.tree ? listSessions(this.tree.root) : [];
  }

  selectedSession(): SessionConfig | null {
    const hit = this.selectedId ? findNode(this.tree.root, this.selectedId) : null;
    return hit?.node.type === 'session' ? hit.node.session : null;
  }

  /** Folder that new items go into: the selected folder, or the selected session's folder. */
  targetFolderId(): string {
    const hit = this.selectedId ? findNode(this.tree.root, this.selectedId) : null;
    if (!hit) return this.tree.root.id;
    if (hit.node.type === 'folder') return hit.node.id;
    return hit.parent?.id ?? this.tree.root.id;
  }

  async saveSession(session: SessionConfig, folderId = this.targetFolderId()): Promise<void> {
    upsertSession(this.tree, folderId, session);
    this.selectedId = session.id;
    await this.persist();
  }

  /** Keeps the Packet Tracer folder in step with the devices of the open network. */
  async syncPacketTracer(devices: PtDevice[], make: (d: PtDevice) => SessionConfig): Promise<void> {
    if (!this.tree || this.readOnly) return;
    const r = syncPtFolder(this.tree, devices, make);
    if (r.created) this.collapsed.delete(PT_FOLDER_ID); // starts open
    if (r.changed) await this.persist();
  }

  /** Saves changed copies of existing sessions in one write. */
  async saveSessions(list: SessionConfig[]): Promise<void> {
    for (const s of list) upsertSession(this.tree, this.tree.root.id, s);
    await this.persist();
  }

  private async persist(): Promise<void> {
    this.render();
    await window.kg.saveSessions(this.tree);
  }

  private select(id: string | null): void {
    this.selectedId = id;
    for (const row of this.list.querySelectorAll('.node-row')) row.classList.toggle('selected', (row as HTMLElement).dataset.id === id);
    const row = id ? this.list.querySelector<HTMLElement>(`.node-row[data-id="${CSS.escape(id)}"]`) : null;
    row?.scrollIntoView({ block: 'nearest' });
  }

  render(): void {
    const root = filterTree(this.tree.root, this.filter);
    this.list.replaceChildren();
    if (!root.children.length) {
      this.list.append(h('li', { class: 'empty-tree' }, this.filter ? 'No sessions match.' : 'No saved sessions yet. Use + to add one, or save one from Quick Connect.'));
      return;
    }
    for (const child of root.children) this.list.append(this.renderNode(child, 0));
    this.select(this.selectedId);
  }

  private renderNode(node: TreeNode, depth: number): HTMLLIElement {
    const isFolder = node.type === 'folder';
    const open = isFolder && (!this.collapsed.has(node.id) || !!this.filter);
    const label = isFolder ? node.name : node.session.name;
    const row = h('div', { class: 'node-row', 'data-id': node.id, draggable: 'true', style: `padding-left:${8 + depth * 14}px`, role: 'treeitem' },
      h('span', { class: 'twisty' }, isFolder ? (open ? '▾' : '▸') : ''),
      icon(isFolder ? 'folder' : 'session', isFolder ? 'ico-folder' : 'ico-session'),
      h('span', { class: 'label' }, label),
      !isFolder && sessionTarget(node.session) !== label ? h('span', { class: 'sub' }, sessionTarget(node.session)) : null);
    if (isFolder) row.setAttribute('aria-expanded', String(open));

    row.addEventListener('click', (e) => {
      this.select(node.id);
      if (isFolder && (e.target as HTMLElement).classList.contains('twisty')) this.toggle(node.id);
    });
    row.addEventListener('dblclick', () => (isFolder ? this.toggle(node.id) : this.events.connect(node.session)));
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this.select(node.id); this.showMenu(e, node); });
    row.addEventListener('dragstart', (e) => { e.dataTransfer!.setData('application/x-kg-node', node.id); e.dataTransfer!.effectAllowed = 'move'; });
    if (isFolder) {
      row.addEventListener('dragover', (e) => { e.preventDefault(); row.classList.add('drop-target'); });
      row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        row.classList.remove('drop-target');
        const id = e.dataTransfer?.getData('application/x-kg-node');
        if (id && id !== node.id) this.move(id, node.id);
      });
    }
    const li = h('li', {}, row);
    if (isFolder && open && node.children.length) {
      li.append(h('ul', { role: 'group' }, ...node.children.map((c) => this.renderNode(c, depth + 1))));
    }
    return li;
  }

  private toggle(id: string): void {
    if (this.collapsed.has(id)) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.render();
  }

  private move(id: string, folderId: string): void {
    if (this.readOnly) return;
    try {
      moveNode(this.tree, id, folderId);
      void this.persist();
    } catch { /* moving a folder into itself is ignored */ }
  }

  private editSelected(): void {
    const s = this.selectedSession();
    if (s) this.events.edit(s);
    else if (this.selectedId) void this.rename(this.selectedId);
  }

  private async newFolder(parentId: string): Promise<void> {
    const name = await textDialog('New Folder', 'Name', 'New folder');
    if (!name?.trim()) return;
    const folder = addFolder(this.tree, parentId, uid('f'), name);
    this.collapsed.delete(parentId);
    this.selectedId = folder.id;
    await this.persist();
  }

  private async rename(id: string): Promise<void> {
    const hit = findNode(this.tree.root, id);
    if (!hit || id === this.tree.root.id) return;
    const current = hit.node.type === 'folder' ? hit.node.name : hit.node.session.name;
    const name = await textDialog('Rename', 'Name', current);
    if (!name?.trim()) return;
    if (hit.node.type !== 'folder' && this.events.renaming && !(await this.events.renaming(hit.node.session, name.trim()))) return;
    renameNode(this.tree, id, name);
    await this.persist();
  }

  private async duplicate(session: SessionConfig): Promise<void> {
    const parent = findNode(this.tree.root, session.id)?.parent?.id ?? this.tree.root.id;
    await this.saveSession({ ...structuredClone(session), id: uid('s'), name: `${session.name} (copy)` }, parent);
  }

  private async remove(id: string): Promise<void> {
    const hit = findNode(this.tree.root, id);
    if (!hit || id === this.tree.root.id) return;
    const what = hit.node.type === 'folder'
      ? `the folder "${hit.node.name}" and everything in it`
      : `the session "${hit.node.session.name}"`;
    if (!(await confirmDialog('Delete', `Delete ${what}? This cannot be undone.`, 'Delete', true))) return;
    removeNode(this.tree, id);
    if (this.selectedId === id) this.selectedId = null;
    await this.persist();
  }

  private showMenu(e: MouseEvent, node: TreeNode): void {
    const item = (label: string, fn: () => void, cls = '') =>
      h('button', { class: cls, onclick: () => { this.hideMenu(); fn(); } }, label);
    const folderId = node.type === 'folder' ? node.id : (findNode(this.tree.root, node.id)?.parent?.id ?? this.tree.root.id);
    const items: (HTMLElement | null)[] = node.type === 'session'
      ? [
          item('Connect', () => this.events.connect(node.session)),
          node.session.protocol === 'ssh2' ? item('Open SFTP', () => this.events.sftp(node.session)) : null,
          h('hr'),
          item('Properties...', () => this.events.edit(node.session)),
          item('Rename...', () => void this.rename(node.id)),
          item('Duplicate', () => void this.duplicate(node.session)),
          item('Delete', () => void this.remove(node.id), 'danger'),
          h('hr'),
          item('New Session...', () => this.events.create(folderId)),
          item('New Folder...', () => void this.newFolder(folderId)),
        ]
      : [
          listSessions(node).length ? item(`Connect All (${listSessions(node).length})`, () => this.events.connectAll(listSessions(node))) : null,
          listSessions(node).length > 1 ? item(`Edit All Sessions (${listSessions(node).length})...`, () => this.events.bulkEdit(listSessions(node))) : null,
          listSessions(node).length ? h('hr') : null,
          item('New Session...', () => this.events.create(folderId)),
          item('New Folder...', () => void this.newFolder(folderId)),
          node.id !== this.tree.root.id ? h('hr') : null,
          node.id !== this.tree.root.id ? item('Rename...', () => void this.rename(node.id)) : null,
          node.id !== this.tree.root.id ? item('Delete', () => void this.remove(node.id), 'danger') : null,
        ];
    const shown = this.readOnly
      ? (node.type === 'session' ? [items[0]] : items.slice(0, 1))
      : items;
    if (!shown.some((x) => x)) return;
    this.menu.replaceChildren(...shown.filter((x): x is HTMLElement => !!x));
    this.menu.hidden = false;
    const { innerWidth, innerHeight } = window;
    const r = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 4)}px`;
    this.menu.style.top = `${Math.min(e.clientY, innerHeight - r.height - 4)}px`;
  }

  private hideMenu(): void {
    this.menu.hidden = true;
  }

  private onKey(e: KeyboardEvent): void {
    const rows = [...this.list.querySelectorAll<HTMLElement>('.node-row')];
    const idx = rows.findIndex((r) => r.dataset.id === this.selectedId);
    const id = this.selectedId;
    const hit = id ? findNode(this.tree.root, id) : null;
    switch (e.key) {
      case 'ArrowDown': this.select(rows[Math.min(rows.length - 1, idx + 1)]?.dataset.id ?? null); break;
      case 'ArrowUp': this.select(rows[Math.max(0, idx - 1)]?.dataset.id ?? null); break;
      case 'ArrowRight': if (hit?.node.type === 'folder' && this.collapsed.has(hit.node.id)) this.toggle(hit.node.id); break;
      case 'ArrowLeft': if (hit?.node.type === 'folder' && !this.collapsed.has(hit.node.id)) this.toggle(hit.node.id); break;
      case 'Enter':
        if (hit?.node.type === 'session') this.events.connect(hit.node.session);
        else if (hit) this.toggle(hit.node.id);
        break;
      case 'F2': if (id && !this.readOnly) void this.rename(id); break;
      case 'Delete': if (id && !this.readOnly) void this.remove(id); break;
      default: return;
    }
    e.preventDefault();
  }
}

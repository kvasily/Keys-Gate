// A file browser tab (SFTP, FTP or FTPS): local and remote file panes side by side, with a transfer list.
import { unlockForSession } from './vaultUi';
import type { Result } from '../shared/api';
import { formatMode, formatSize, isSafeName, joinRemote, parentRemote, type FileEntry, type Listing, type TransferProgress } from '../shared/sftp';
import { sessionTarget, type ConnectionStatus, type SessionConfig } from '../shared/types';
import { confirmDialog, textDialog } from './dialogs';
import { h } from './dom';

type Side = 'local' | 'remote';
const api = () => window.skrt;
const DRAG_TYPE = 'application/x-skrt-files';

interface TabEvents {
  onActivate(t: SftpTab): void;
  onClose(t: SftpTab): void;
  onChange(t: SftpTab): void;
}

class FilePane {
  readonly el: HTMLDivElement;
  path = '';
  entries: FileEntry[] = [];
  selected = new Set<string>();
  private anchor: string | null = null;
  private readonly pathInput: HTMLInputElement;
  private readonly list: HTMLDivElement;
  private readonly info: HTMLSpanElement;

  constructor(
    readonly side: Side,
    private readonly owner: SftpTab,
    extraButtons: HTMLElement[] = [],
  ) {
    this.pathInput = h('input', { type: 'text', class: 'fpath', spellcheck: 'false', title: 'Type a path and press Enter' });
    this.pathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void this.load(this.pathInput.value); });
    this.list = h('div', { class: 'flist', tabindex: '0', role: 'listbox', 'aria-multiselectable': 'true' });
    this.info = h('span', { class: 'finfo' });
    const tool = (label: string, title: string, fn: () => void) => h('button', { class: 'fbtn', title, onclick: fn }, label);
    this.el = h('div', { class: `fpane ${side}` },
      h('div', { class: 'fhead' },
        h('strong', {}, side === 'local' ? 'This computer' : 'Remote'),
        ...extraButtons,
        tool('↑', 'Up one folder (Backspace)', () => void this.up()),
        tool('↻', 'Refresh (F5)', () => void this.refresh()),
        tool('+', 'New folder', () => void this.newFolder())),
      this.pathInput,
      h('div', { class: 'fcols' }, h('span', {}, 'Name'), h('span', {}, 'Size'), h('span', {}, 'Modified'), h('span', {}, side === 'remote' ? 'Permissions' : '')),
      this.list,
      this.info);
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('contextmenu', (e) => { e.preventDefault(); this.owner.showMenu(e, this); });
    this.list.addEventListener('dragover', (e) => {
      const fromOs = e.dataTransfer?.types.includes('Files');
      const fromOther = e.dataTransfer?.types.includes(`${DRAG_TYPE}-${this.other()}`);
      if ((fromOs && this.side === 'remote') || fromOther) { e.preventDefault(); this.list.classList.add('drop'); }
    });
    this.list.addEventListener('dragleave', () => this.list.classList.remove('drop'));
    this.list.addEventListener('drop', (e) => {
      e.preventDefault();
      this.list.classList.remove('drop');
      const dt = e.dataTransfer!;
      if (this.side === 'remote' && dt.files.length) {
        const paths = [...dt.files].map((f) => api().pathForFile(f)).filter(Boolean);
        void this.owner.transfer('upload', paths, this.path);
        return;
      }
      const raw = dt.getData(`${DRAG_TYPE}-${this.other()}`);
      if (raw) void this.owner.transferFrom(this.other(), JSON.parse(raw) as string[]);
    });
  }

  other(): Side {
    return this.side === 'local' ? 'remote' : 'local';
  }

  async load(path: string): Promise<boolean> {
    const r: Result<Listing> = this.side === 'local' ? await api().localList(path) : await this.owner.remoteList(path);
    if (!r.ok) { this.owner.notify(`${path}: ${r.error}`, true); this.pathInput.value = this.path; return false; }
    this.path = r.value.path;
    this.entries = r.value.entries;
    this.selected.clear();
    this.render();
    return true;
  }

  refresh(): Promise<boolean> {
    return this.load(this.path);
  }

  async up(): Promise<void> {
    const parent = this.side === 'remote' ? parentRemote(this.path) : await api().localParent(this.path);
    if (parent !== this.path) await this.load(parent);
  }

  async childPath(name: string): Promise<string> {
    return this.side === 'remote' ? joinRemote(this.path, name) : api().localJoin(this.path, name);
  }

  selectedEntries(): FileEntry[] {
    return this.entries.filter((e) => this.selected.has(e.name));
  }

  async selectedPaths(): Promise<string[]> {
    return Promise.all(this.selectedEntries().map((e) => this.childPath(e.name)));
  }

  focus(): void {
    this.list.focus();
  }

  private render(): void {
    this.pathInput.value = this.path;
    const rows = this.entries.map((e) => {
      const row = h('div', { class: `frow ${e.kind}${this.selected.has(e.name) ? ' sel' : ''}`, draggable: 'true', role: 'option', 'data-name': e.name },
        h('span', { class: 'fname' }, h('span', { class: 'ficon' }, e.kind === 'dir' ? '■' : e.kind === 'link' ? '↪' : '□'), e.name),
        h('span', { class: 'fsize' }, e.kind === 'dir' ? '' : formatSize(e.size)),
        h('span', { class: 'fdate', title: new Date(e.mtime).toLocaleString() }, new Date(e.mtime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })),
        h('span', { class: 'fmode' }, this.side === 'remote' ? formatMode(e.mode, e.kind) : ''));
      row.addEventListener('mousedown', (ev) => this.onRowClick(ev, e.name));
      row.addEventListener('dblclick', () => void this.openEntry(e));
      row.addEventListener('dragstart', (ev) => {
        if (!this.selected.has(e.name)) { this.selected = new Set([e.name]); this.paintSelection(); }
        ev.dataTransfer!.setData(`${DRAG_TYPE}-${this.side}`, JSON.stringify(this.selectedEntries().map((x) => x.name)));
        ev.dataTransfer!.effectAllowed = 'copy';
      });
      return row;
    });
    this.list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'fempty' }, 'This folder is empty.')]));
    this.updateInfo();
  }

  private paintSelection(): void {
    for (const row of this.list.querySelectorAll<HTMLElement>('.frow')) row.classList.toggle('sel', this.selected.has(row.dataset.name!));
    this.updateInfo();
  }

  private updateInfo(): void {
    const sel = this.selectedEntries();
    const bytes = sel.filter((e) => e.kind !== 'dir').reduce((n, e) => n + e.size, 0);
    this.info.textContent = sel.length
      ? `${sel.length} selected${bytes ? `, ${formatSize(bytes)}` : ''}`
      : `${this.entries.length} item${this.entries.length === 1 ? '' : 's'}`;
  }

  private onRowClick(ev: MouseEvent, name: string): void {
    if (ev.button === 2 && this.selected.has(name)) return; // keep selection for the context menu
    const names = this.entries.map((e) => e.name);
    if (ev.shiftKey && this.anchor) {
      const [a, b] = [names.indexOf(this.anchor), names.indexOf(name)].sort((x, y) => x - y);
      this.selected = new Set(names.slice(a, b + 1));
    } else if (ev.ctrlKey || ev.metaKey) {
      if (this.selected.has(name)) this.selected.delete(name); else this.selected.add(name);
      this.anchor = name;
    } else {
      this.selected = new Set([name]);
      this.anchor = name;
    }
    this.paintSelection();
  }

  private async openEntry(e: FileEntry): Promise<void> {
    if (e.kind === 'dir') await this.load(await this.childPath(e.name));
    else await this.owner.transferFrom(this.side, [e.name]);
  }

  async newFolder(): Promise<void> {
    const name = await textDialog('New Folder', 'Name', 'New folder');
    if (!name) return;
    if (!isSafeName(name.trim())) return this.owner.notify('That folder name is not allowed.', true);
    const path = await this.childPath(name.trim());
    const r = this.side === 'local' ? await api().localMkdir(path) : await this.owner.remoteOp((id) => api().sftpMkdir(id, path));
    if (!r.ok) return this.owner.notify(r.error, true);
    await this.refresh();
  }

  async rename(): Promise<void> {
    const [e] = this.selectedEntries();
    if (!e) return;
    const name = await textDialog('Rename', 'New name', e.name);
    if (!name || name.trim() === e.name) return;
    if (!isSafeName(name.trim())) return this.owner.notify('That name is not allowed.', true);
    const [from, to] = [await this.childPath(e.name), await this.childPath(name.trim())];
    const r = this.side === 'local' ? await api().localRename(from, to) : await this.owner.remoteOp((id) => api().sftpRename(id, from, to));
    if (!r.ok) return this.owner.notify(r.error, true);
    await this.refresh();
  }

  async remove(): Promise<void> {
    const sel = this.selectedEntries();
    if (!sel.length) return;
    const where = this.side === 'local' ? 'from this computer' : 'from the server';
    const what = sel.length === 1 ? `"${sel[0].name}"${sel[0].kind === 'dir' ? ' and everything in it' : ''}` : `${sel.length} items`;
    if (!(await confirmDialog('Delete', `Permanently delete ${what} ${where}? This cannot be undone.`, 'Delete', true))) return;
    for (const p of await this.selectedPaths()) {
      const r = this.side === 'local' ? await api().localRemove(p) : await this.owner.remoteOp((id) => api().sftpRemove(id, p));
      if (!r.ok) { this.owner.notify(r.error, true); break; }
    }
    await this.refresh();
  }

  private onKey(e: KeyboardEvent): void {
    const names = this.entries.map((x) => x.name);
    const current = this.anchor ? names.indexOf(this.anchor) : -1;
    const move = (to: number) => {
      const n = names[Math.max(0, Math.min(names.length - 1, to))];
      if (!n) return;
      this.selected = new Set([n]);
      this.anchor = n;
      this.paintSelection();
      this.list.querySelector(`[data-name="${CSS.escape(n)}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    switch (e.key) {
      case 'ArrowDown': move(current + 1); break;
      case 'ArrowUp': move(current - 1); break;
      case 'Enter': { const [x] = this.selectedEntries(); if (x) void this.openEntry(x); break; }
      case 'Backspace': void this.up(); break;
      case 'Delete': void this.remove(); break;
      case 'F2': void this.rename(); break;
      case 'F5': void this.refresh(); break;
      case 'a': if (e.ctrlKey || e.metaKey) { this.selected = new Set(names); this.paintSelection(); break; } return;
      default: return;
    }
    e.preventDefault();
  }
}


function kindLabel(s: SessionConfig): string {
  return s.protocol === 'ftp' ? (s.tls?.enabled ? 'FTPS' : 'FTP') : 'SFTP';
}

export class SftpTab {
  readonly host: HTMLDivElement;
  readonly tabEl: HTMLDivElement;
  connectionId: string | null = null;
  status: ConnectionStatus = 'disconnected';
  statusMessage = '';
  /** When the current connection came up (ms since 1970), for the Active Sessions list. */
  connectedAt: number | null = null;
  readonly kind = 'sftp' as const;
  private readonly dot: HTMLSpanElement;
  private readonly paneDot: HTMLSpanElement;
  private readonly local: FilePane;
  private readonly remote: FilePane;
  private readonly transfersEl: HTMLDivElement;
  private readonly notice: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private transfers = new Map<string, { row: HTMLElement; bar: HTMLElement; text: HTMLElement; p: TransferProgress; targetDir: string }>();
  private readonly menu = document.getElementById('context-menu') as HTMLDivElement;

  constructor(readonly session: SessionConfig, private readonly events: TabEvents) {
    this.dot = h('span', { class: 'dot' });
    this.paneDot = h('span', { class: 'dot' });
    this.tabEl = h('div', { class: 'tab', role: 'tab', draggable: 'true', title: `${kindLabel(session)}: ${sessionTarget(session)}` },
      this.dot, h('span', { class: 'title' }, `${session.name} (${kindLabel(session)})`),
      h('button', { class: 'close', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); events.onClose(this); } }, '×'));
    this.tabEl.addEventListener('click', () => events.onActivate(this));
    this.tabEl.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); events.onClose(this); } });

    this.local = new FilePane('local', this);
    this.remote = new FilePane('remote', this);
    const arrow = (label: string, title: string, fn: () => void) => h('button', { class: 'btn', title, onclick: fn }, label);
    this.transfersEl = h('div', { class: 'transfers' });
    this.notice = h('div', { class: 'fnotice', hidden: true });
    this.overlay = h('div', { class: 'foverlay' }, 'Connecting...');
    this.host = h('div', { class: 'term-host sftp-host' },
      h('div', { class: 'pane-title' }, this.paneDot, h('span', {}, `${session.name} (${kindLabel(session)})`), h('span', { class: 'sub' }, sessionTarget(session))),
      h('div', { class: 'sftp-body' },
        this.local.el,
        h('div', { class: 'fmid' },
          arrow('Upload →', 'Upload the selected local items to the remote folder', () => void this.transferFrom('local')),
          arrow('← Download', 'Download the selected remote items to the local folder', () => void this.transferFrom('remote'))),
        this.remote.el,
        this.overlay),
      this.notice,
      this.transfersEl);
    this.host.addEventListener('mousedown', () => { if (!this.host.classList.contains('active')) events.onActivate(this); });
  }

  locked = false;

  mount(parent: HTMLElement): void {
    parent.append(this.host);
    void this.local.load('');
  }

  refit(): void {}
  handleData(): void {}

  async connect(): Promise<void> {
    this.setStatus('connecting', `Opening ${kindLabel(this.session)} to ${sessionTarget(this.session)}...`);
    this.overlay.textContent = 'Connecting...';
    this.overlay.hidden = false;
    await unlockForSession(this.session);
    this.connectionId = await api().openSftp(this.session);
    this.events.onChange(this);
  }

  disconnect(): void {
    if (this.connectionId && (this.status === 'connected' || this.status === 'connecting')) api().close(this.connectionId);
  }

  setStatus(status: ConnectionStatus, message = ''): void {
    if (status === 'connected' && this.status !== 'connected') this.connectedAt = Date.now();
    else if (status !== 'connected') this.connectedAt = null;
    this.status = status;
    this.statusMessage = message;
    this.dot.className = `dot ${status}`;
    this.paneDot.className = `dot ${status}`;
    if (status === 'connected') {
      this.overlay.hidden = true;
      void this.remote.load('.');
    } else if (status === 'disconnected' || status === 'error') {
      this.overlay.hidden = false;
      this.overlay.replaceChildren(h('div', {}, message || 'Disconnected.'), h('button', { class: 'btn primary', onclick: () => void this.connect() }, 'Reconnect'));
    }
    this.events.onChange(this);
  }

  setActive(active: boolean): void {
    this.host.classList.toggle('active', active);
    this.tabEl.classList.toggle('active', active);
    this.tabEl.setAttribute('aria-selected', String(active));
    if (active) requestAnimationFrame(() => this.remote.focus());
  }

  dispose(): void {
    for (const t of this.transfers.values()) if (t.p.state === 'queued' || t.p.state === 'running') this.cancel(t.p.id);
    this.disconnect();
    this.host.remove();
    this.tabEl.remove();
  }

  // ---------- used by the panes ----------

  remoteList(path: string): Promise<Result<Listing>> {
    return this.remoteOp((id) => api().sftpList(id, path));
  }

  async remoteOp<T>(fn: (id: string) => Promise<Result<T>>): Promise<Result<T>> {
    if (!this.connectionId || this.status !== 'connected') return { ok: false, error: 'Not connected.' };
    return fn(this.connectionId);
  }

  notify(message: string, error = false): void {
    this.notice.textContent = message;
    this.notice.classList.toggle('error', error);
    this.notice.hidden = false;
    clearTimeout((this.notice as unknown as { t?: number }).t);
    (this.notice as unknown as { t?: number }).t = window.setTimeout(() => (this.notice.hidden = true), 6000);
  }

  /** Transfers the named entries (or the selection) from one side to the other side's folder. */
  async transferFrom(side: Side, names?: string[]): Promise<void> {
    const src = side === 'local' ? this.local : this.remote;
    const dst = side === 'local' ? this.remote : this.local;
    const chosen = names ?? src.selectedEntries().map((e) => e.name);
    if (!chosen.length) return this.notify(`Select files on the ${side === 'local' ? 'local' : 'remote'} side first.`);
    const paths = await Promise.all(chosen.map((n) => src.childPath(n)));
    await this.transfer(side === 'local' ? 'upload' : 'download', paths, dst.path);
  }

  async transfer(direction: 'upload' | 'download', sources: string[], targetDir: string): Promise<void> {
    if (!this.connectionId || this.status !== 'connected') return this.notify('Not connected.', true);
    const dst = direction === 'upload' ? this.remote : this.local;
    const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop()!;
    const clashes = targetDir === dst.path ? sources.map(baseName).filter((n) => dst.entries.some((e) => e.name === n)) : [];
    if (clashes.length) {
      const list = clashes.length > 3 ? `${clashes.slice(0, 3).join(', ')} and ${clashes.length - 3} more` : clashes.join(', ');
      if (!(await confirmDialog('Replace files?', `${list} already exist${clashes.length === 1 ? 's' : ''} in the destination. Replace?`, 'Replace', true))) return;
    }
    for (const source of sources) {
      const r = await api().sftpTransfer(this.connectionId, { direction, source, targetDir });
      if (!r.ok) { this.notify(r.error, true); return; }
      this.addTransferRow(r.value, direction, baseName(source), targetDir);
    }
  }

  onProgress(p: TransferProgress): void {
    const t = this.transfers.get(p.id);
    if (!t) return;
    t.p = p;
    const pct = p.total ? Math.min(100, Math.round((p.transferred / p.total) * 100)) : p.state === 'done' ? 100 : 0;
    t.bar.style.width = `${pct}%`;
    t.row.className = `xfer ${p.state}`;
    const sizes = p.total ? `${formatSize(p.transferred)} of ${formatSize(p.total)}` : '';
    t.text.textContent = p.state === 'error' ? `Failed: ${p.error}` : p.state === 'running' ? `${pct}% ${sizes}` : p.state === 'done' ? `Done ${formatSize(p.total)}` : p.state;
    if (p.state === 'done') {
      const dst = p.direction === 'upload' ? this.remote : this.local;
      if (dst.path === t.targetDir) void dst.refresh();
    }
  }

  private addTransferRow(id: string, direction: 'upload' | 'download', name: string, targetDir: string): void {
    const bar = h('div', { class: 'xbar' });
    const text = h('span', { class: 'xtext' }, 'queued');
    const row = h('div', { class: 'xfer queued' },
      h('span', { class: 'xdir' }, direction === 'upload' ? '↑' : '↓'),
      h('span', { class: 'xname', title: name }, name),
      h('div', { class: 'xtrack' }, bar),
      text,
      h('button', { class: 'xcancel', title: 'Cancel', onclick: () => this.cancel(id) }, '×'));
    this.transfersEl.prepend(row);
    this.transfers.set(id, { row, bar, text, targetDir, p: { id, connectionId: this.connectionId!, direction, name, transferred: 0, total: 0, state: 'queued' } });
    // Keep the list short: drop finished rows beyond 50.
    const rows = [...this.transfersEl.children];
    for (const extra of rows.slice(50)) extra.remove();
  }

  private cancel(id: string): void {
    if (this.connectionId) api().sftpCancel(this.connectionId, id);
  }

  showMenu(e: MouseEvent, pane: FilePane): void {
    const has = pane.selected.size > 0;
    const item = (label: string, fn: () => void, enabled = true, cls = '') =>
      enabled ? h('button', { class: cls, onclick: () => { this.menu.hidden = true; fn(); } }, label) : null;
    const all: (HTMLElement | null)[] = [
      item(pane.side === 'local' ? 'Upload' : 'Download', () => void this.transferFrom(pane.side), has),
      has ? h('hr') : null,
      item('Rename...', () => void pane.rename(), pane.selected.size === 1),
      item('Delete...', () => void pane.remove(), has, 'danger'),
      has ? h('hr') : null,
      item('New Folder...', () => void pane.newFolder()),
      item('Refresh', () => void pane.refresh()),
    ];
    this.menu.replaceChildren(...all.filter((x): x is HTMLElement => !!x));
    this.menu.hidden = false;
    const r = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 4)}px`;
    this.menu.style.top = `${Math.min(e.clientY, innerHeight - r.height - 4)}px`;
  }
}

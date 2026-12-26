// A note open in a tab beside the terminals, like a session. The Notes panel fills `body` with the
// note's editor; this class is only the tab and its page.
import { h, icon } from './dom';

export interface NoteTabEvents {
  onActivate(t: NoteTab): void;
  onClose(t: NoteTab): void;
  onTitle?(t: NoteTab): void;
}

/** Ctrl+F (Cmd+F on a Mac), which searches in the open note. */
export function isFindKey(e: KeyboardEvent): boolean {
  return e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
}

export class NoteTab {
  readonly kind = 'note' as const;
  readonly host: HTMLDivElement;
  readonly tabEl: HTMLDivElement;
  /** The Notes panel draws the editor in here. */
  readonly body: HTMLDivElement;
  // A note has no connection; these keep it in step with the session tabs.
  readonly connectionId: string | null = null;
  readonly status = 'connected' as const;
  readonly connectedAt: number | null = null;
  statusMessage = 'Note';
  locked = false;
  private readonly titleEl: HTMLSpanElement;
  private readonly paneTitle: HTMLSpanElement;

  constructor(readonly noteId: string, title: string, private readonly events: NoteTabEvents) {
    this.titleEl = h('span', { class: 'title', 'data-no-i18n': true }, title);
    this.tabEl = h('div', { class: 'tab note-tab', role: 'tab', draggable: 'true' },
      icon('note', 'tab-note-ico'), this.titleEl,
      h('button', { class: 'close', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); events.onClose(this); } }, '×'));
    this.tabEl.addEventListener('click', () => events.onActivate(this));
    this.tabEl.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); events.onClose(this); } });
    this.paneTitle = h('span', { 'data-no-i18n': true }, title);
    this.body = h('div', { class: 'note-page' });
    this.host = h('div', { class: 'term-host note-host' },
      h('div', { class: 'pane-title' }, icon('note', 'tab-note-ico'), this.paneTitle),
      this.body);
    this.host.addEventListener('mousedown', () => { if (!this.host.classList.contains('active')) events.onActivate(this); });
    this.setTitle(title);
  }

  get displayTitle(): string {
    return this.titleEl.textContent ?? '';
  }

  setTitle(title: string): void {
    this.titleEl.textContent = title;
    this.paneTitle.textContent = title;
    this.tabEl.title = title;
    this.events.onTitle?.(this);
  }

  mount(parent: HTMLElement): void {
    parent.append(this.host);
  }

  refit(): void {}
  async connect(): Promise<void> {}
  disconnect(): void {}

  setActive(active: boolean): void {
    this.host.classList.toggle('active', active);
    this.tabEl.classList.toggle('active', active);
    this.tabEl.setAttribute('aria-selected', String(active));
  }

  dispose(): void {
    this.host.remove();
    this.tabEl.remove();
  }
}

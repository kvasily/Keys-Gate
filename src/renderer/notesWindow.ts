// The window notes are shown in while the user hides them from screen sharing. Main keeps it
// out of screen captures. It has no script of its own: the main window opens it and draws in it, so
// the notes code is the same in both places.
//
// Tooltips, drop-down lists and drag pictures are windows of their own to the system, which a screen
// capture does see. So here tooltips are drawn in the page, lists open in the page (styles.css) and
// drags have no picture.
import { NOTES_WINDOW, type CaptureHiding } from '../shared/notesPrivacy';
import { trackActivity } from './appLock';
import { h, icon } from './dom';
import { localizeRoot, tr } from './localize';
import { NoteTab, isFindKey } from './noteTab';

const api = window.kg;
const BOUNDS_KEY = 'notes-window';
const PIN_KEY = 'notes-window-pinned';
const TIP_DELAY = 500;

export interface NotesWindowEvents {
  onTabActivated(noteId: string): void;
  onTabClosed(noteId: string): void;
  /** The user asked for notes to be seen in screen sharing again. */
  onShare(): void;
  /** Ctrl+F: search in the note in front. */
  onFind(noteId: string | null): void;
}

const HIDING_TEXT: Record<CaptureHiding, string> = {
  hidden: 'Hidden from screen sharing. Others see only what is behind this window.',
  black: 'This version of Windows shows this window as a black box in screen sharing.',
  visible: 'This computer can’t reliably hide notes when you share your whole screen. Share only the main Key’s Gate window instead.',
};

export class NotesWindow {
  private win: Window | null = null;
  private tabs: NoteTab[] = [];
  private active: NoteTab | null = null;
  private cleanups: (() => void)[] = [];
  private tabbar!: HTMLElement;
  private pages!: HTMLElement;
  private empty!: HTMLElement;
  private message!: HTMLElement;
  private messageTimer: ReturnType<typeof setTimeout> | undefined;
  /** The window's own context menu and dialog. */
  menu!: HTMLElement;
  dialog!: HTMLDialogElement;

  constructor(private readonly events: NotesWindowEvents) {}

  get isOpen(): boolean {
    return !!this.win;
  }

  get focused(): boolean {
    return !!this.win?.document.hasFocus();
  }

  /** The note in front. */
  get activeNoteId(): string | null {
    return this.active?.noteId ?? null;
  }

  get document(): Document | null {
    return this.win?.document ?? null;
  }

  /** Opens the window with the notes list in it. False when the system refused it. */
  open(pane: HTMLElement, focus: boolean): boolean {
    if (this.win) {
      if (focus) void api.notesWindowShow({ focus, pinned: this.pinned });
      return true;
    }
    const w = window.open('about:blank', NOTES_WINDOW, this.features());
    if (!w) return false;
    this.win = w;
    const doc = w.document;
    doc.title = 'Key’s Gate'; // the window's name can be seen when switching windows: no note titles
    doc.documentElement.lang = document.documentElement.lang;

    const styles = this.copyStyles(doc);
    this.followLook(doc);

    const pin = h('button', { type: 'button', class: 'icon-btn nw-pin' }, icon('pin'));
    const showPin = () => {
      pin.classList.toggle('on', this.pinned);
      pin.setAttribute('aria-pressed', String(this.pinned));
      pin.title = this.pinned ? 'Stays above other windows. Click to let other windows cover it.' : 'Click to keep this window above other windows.';
    };
    pin.addEventListener('click', () => {
      localStorage.setItem(PIN_KEY, this.pinned ? '0' : '1');
      void api.notesWindowPin(this.pinned);
      showPin();
    });
    showPin();

    const hiding = h('span', { class: 'nw-hiding', role: 'status' });
    const hidingIcon = h('span', { class: 'nw-hiding-ico' }, icon('eyeOff'));
    const foot = h('footer', { class: 'nw-foot' }, hidingIcon, hiding,
      pin,
      h('button', { type: 'button', class: 'btn', title: 'Moves notes back into the main window, where screen sharing sees them', onclick: () => this.events.onShare() }, 'Show in Screen Sharing'));

    this.tabbar = h('div', { class: 'nw-tabs', role: 'tablist' });
    this.empty = h('div', { class: 'nw-empty muted' }, 'Click a note to open it here.');
    this.pages = h('div', { class: 'nw-pages' }, this.empty);
    this.message = h('div', { class: 'nw-message muted small', role: 'status', 'aria-live': 'polite', hidden: true });
    this.menu = h('div', { id: 'context-menu', class: 'context-menu', hidden: true });
    this.dialog = h('dialog', { id: 'dialog' });
    doc.body.className = `${document.body.classList.contains('light') ? 'light ' : ''}notes-window`;
    doc.body.append(
      h('div', { class: 'nw-root' },
        h('div', { class: 'nw-main' },
          h('div', { class: 'nw-side' }, pane),
          h('div', { class: 'nw-work' }, this.tabbar, this.pages, this.message)),
        foot),
      this.menu, this.dialog);

    this.cleanups.push(localizeRoot(doc.body));
    this.wire(w);
    trackActivity(w);

    void styles.then(async () => {
      if (this.win !== w) return;
      const level = await api.notesWindowShow({ focus, pinned: this.pinned });
      hiding.textContent = tr(HIDING_TEXT[level]);
      foot.classList.toggle('warn', level !== 'hidden');
      hidingIcon.replaceChildren(icon(level === 'hidden' ? 'eyeOff' : 'eye'));
    });
    return true;
  }

  /** Closes the window. The caller takes the notes list out of it first. */
  close(): void {
    const w = this.win;
    if (!w) return;
    // A dialog left open would keep every later dialog waiting.
    if (this.dialog.open) this.dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    this.dialog.remove(); // those still waiting for their turn see it is gone
    this.saveBounds(w);
    clearTimeout(this.messageTimer);
    for (const t of this.tabs) t.dispose();
    this.tabs = [];
    this.active = null;
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    this.win = null;
    void api.notesWindowClose();
  }

  /** A short message under the note. */
  status(text: string): void {
    this.message.textContent = text;
    this.message.hidden = !text;
    clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => { this.message.hidden = true; }, 6000);
  }

  // ---------- tabs ----------

  openTab(noteId: string, title: string): NoteTab {
    let tab = this.tabs.find((t) => t.noteId === noteId);
    if (!tab) {
      tab = new NoteTab(noteId, title, { onActivate: (t) => this.activate(t), onClose: (t) => this.closeTab(t.noteId) });
      this.tabs.push(tab);
      this.tabbar.append(tab.tabEl);
      tab.mount(this.pages);
    }
    this.activate(tab);
    return tab;
  }

  closeTab(noteId: string): void {
    const i = this.tabs.findIndex((t) => t.noteId === noteId);
    if (i < 0) return;
    const [tab] = this.tabs.splice(i, 1);
    tab.dispose();
    this.events.onTabClosed(noteId);
    if (this.active === tab) this.activate(this.tabs[Math.min(i, this.tabs.length - 1)] ?? null);
  }

  closeActiveTab(): void {
    if (this.active) this.closeTab(this.active.noteId);
  }

  private activate(tab: NoteTab | null): void {
    this.active = tab;
    for (const t of this.tabs) t.setActive(t === tab);
    this.empty.hidden = !!tab;
    if (tab) this.events.onTabActivated(tab.noteId);
  }

  // ---------- the window ----------

  private get pinned(): boolean {
    return localStorage.getItem(PIN_KEY) !== '0';
  }

  private features(): string {
    let b = { x: window.screenX + Math.max(40, window.outerWidth - 760), y: window.screenY + 90, width: 720, height: 480 };
    try { b = { ...b, ...(JSON.parse(localStorage.getItem(BOUNDS_KEY) ?? '{}') as Partial<typeof b>) }; } catch { /* the usual place */ }
    return `popup,left=${Math.round(b.x)},top=${Math.round(b.y)},width=${Math.round(b.width)},height=${Math.round(b.height)}`;
  }

  private saveBounds(w: Window): void {
    if (w.innerWidth > 0) localStorage.setItem(BOUNDS_KEY, JSON.stringify({ x: w.screenX, y: w.screenY, width: w.innerWidth, height: w.innerHeight }));
  }

  /** Copies the main window's style sheets, and those extensions add later. Resolves once they are read. */
  private copyStyles(doc: Document): Promise<unknown> {
    const copy = (l: HTMLLinkElement) => new Promise<void>((done) => {
      const c = h('link', { rel: 'stylesheet', href: l.href });
      c.addEventListener('load', () => done());
      c.addEventListener('error', () => done());
      doc.head.append(c);
    });
    const isSheet = (n: Node): n is HTMLLinkElement => n instanceof HTMLLinkElement && n.rel === 'stylesheet';
    const added = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (isSheet(n)) void copy(n);
    });
    added.observe(document.head, { childList: true });
    this.cleanups.push(() => added.disconnect());
    return Promise.race([
      Promise.all([...document.head.children].filter(isSheet).map(copy)),
      new Promise((r) => { setTimeout(r, 2000); }),
    ]);
  }

  /** Light or dark, the brightness and Key’s Ampersand, as in the main window. */
  private followLook(doc: Document): void {
    const sync = () => {
      doc.body.classList.toggle('light', document.body.classList.contains('light'));
      doc.documentElement.className = document.documentElement.className;
      doc.documentElement.style.cssText = document.documentElement.style.cssText;
    };
    sync();
    const o = new MutationObserver(sync);
    o.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    o.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    this.cleanups.push(() => o.disconnect());
  }

  private wire(w: Window): void {
    const doc = w.document;
    const hideMenu = () => { this.menu.hidden = true; };
    doc.addEventListener('mousedown', (e) => { if (!this.menu.contains(e.target as Node)) hideMenu(); });
    w.addEventListener('blur', hideMenu);
    w.addEventListener('resize', () => this.saveBounds(w));

    doc.addEventListener('keydown', (e) => {
      if (!isFindKey(e) || this.dialog.open) return;
      e.preventDefault();
      this.events.onFind(this.activeNoteId);
    });

    const noPicture = h('canvas', { width: 1, height: 1 });
    doc.addEventListener('dragstart', (e) => e.dataTransfer?.setDragImage(noPicture, 0, 0), true);

    this.wireTips(doc);
  }

  private wireTips(doc: Document): void {
    // The system draws `title` tooltips outside the window: keep the text elsewhere.
    const take = (el: Element) => {
      const t = el.getAttribute('title');
      if (t === null) return;
      el.removeAttribute('title');
      if (!t) { el.removeAttribute('data-tip'); return; }
      const text = el.closest('.tab') ? t : tr(t); // a tab's title is a note's own
      el.setAttribute('data-tip', text);
      if (!el.textContent?.trim() && !el.hasAttribute('aria-label')) el.setAttribute('aria-label', text);
    };
    const takeAll = (n: Node) => {
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      take(n as Element);
      (n as Element).querySelectorAll('[title]').forEach(take);
    };
    takeAll(doc.body);
    const o = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'attributes') take(r.target as Element);
        else r.addedNodes.forEach(takeAll);
      }
    });
    o.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

    // A popover, so it shows above an open dialog too.
    const tip = h('div', { class: 'nw-tip', popover: 'manual', role: 'tooltip', 'data-no-i18n': true });
    doc.body.append(tip);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over: Element | null = null;
    const hide = () => { clearTimeout(timer); if (tip.matches(':popover-open')) tip.hidePopover(); };
    doc.addEventListener('mouseover', (e) => {
      const el = (e.target as Element).closest?.('[data-tip]') ?? null;
      if (el === over) return;
      over = el;
      hide();
      if (!el) return;
      timer = setTimeout(() => {
        const text = el.getAttribute('data-tip');
        if (!text || !el.isConnected) return;
        tip.textContent = text;
        tip.showPopover();
        const r = el.getBoundingClientRect();
        const t = tip.getBoundingClientRect();
        const view = doc.documentElement;
        tip.style.left = `${Math.max(4, Math.min(r.left, view.clientWidth - t.width - 4))}px`;
        tip.style.top = `${r.bottom + 4 + t.height > view.clientHeight ? Math.max(4, r.top - t.height - 4) : r.bottom + 4}px`;
      }, TIP_DELAY);
    });
    for (const ev of ['mousedown', 'keydown', 'wheel', 'mouseleave']) doc.addEventListener(ev, () => { hide(); if (ev === 'mouseleave') over = null; }, true);
    this.cleanups.push(() => { o.disconnect(); clearTimeout(timer); });
  }
}

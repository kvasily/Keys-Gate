// The side dock: a resizable pane on the right of the terminals where extensions show panels,
// such as a live explanation of the terminal screen. One panel shows at a time; when several are
// open, tabs at the top switch between them. Width and the open panel are kept between runs.
import { h } from './dom';

interface DockPanel {
  key: string;
  title: string;
  tab: HTMLButtonElement;
  body: HTMLElement;
  open: boolean;
  listeners: ((visible: boolean) => void)[];
}

const $ = (id: string) => document.getElementById(id) as HTMLElement;

export class SideDock {
  private readonly panels = new Map<string, DockPanel>();
  private shown: DockPanel | null = null;
  private readonly dock = $('side-dock');
  private readonly splitter = $('dock-splitter');
  private readonly tabs = this.dock.querySelector('.dock-tabs') as HTMLElement;
  private readonly bodyHost = this.dock.querySelector('.dock-body') as HTMLElement;

  constructor() {
    const saved = Number(localStorage.getItem('dock-width'));
    if (saved) this.dock.style.width = `${saved}px`;
    $('dock-close').addEventListener('click', () => this.shown && this.close(this.shown.key));
    this.splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.splitter.classList.add('dragging');
      const right = this.dock.getBoundingClientRect().right;
      const move = (ev: MouseEvent) => (this.dock.style.width = `${Math.max(260, Math.min(window.innerWidth * 0.7, right - ev.clientX))}px`);
      const up = () => {
        this.splitter.classList.remove('dragging');
        localStorage.setItem('dock-width', String(this.dock.offsetWidth));
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  /** Adds a panel (hidden). Reopens it if it was the one showing when the app last closed. */
  add(key: string, title: string): { body: HTMLElement; panel: DockPanel } {
    const existing = this.panels.get(key);
    if (existing) return { body: existing.body, panel: existing };
    const tab = h('button', { type: 'button', class: 'dock-tab', role: 'tab' }, title);
    const body = h('div', { class: 'dock-panel', role: 'tabpanel', hidden: true });
    const panel: DockPanel = { key, title, tab, body, open: false, listeners: [] };
    tab.addEventListener('click', () => this.show(key));
    this.panels.set(key, panel);
    this.bodyHost.append(body);
    if (localStorage.getItem('dock-open') === key) queueMicrotask(() => this.show(key));
    return { body, panel };
  }

  setTitle(key: string, title: string): void {
    const p = this.panels.get(key);
    if (!p) return;
    p.title = title;
    p.tab.textContent = title;
  }

  isVisible(key: string): boolean {
    return this.shown?.key === key && !this.dock.hidden;
  }

  show(key: string): void {
    const p = this.panels.get(key);
    if (!p) return;
    const before = this.shown;
    p.open = true;
    this.shown = p;
    this.render();
    localStorage.setItem('dock-open', key);
    if (before && before !== p) this.emit(before, false);
    if (before !== p) this.emit(p, true);
  }

  /** Closes a panel; the dock shows another open one, or hides. */
  close(key: string): void {
    const p = this.panels.get(key);
    if (!p || !p.open) return;
    p.open = false;
    const wasShown = this.shown === p;
    if (wasShown) this.shown = [...this.panels.values()].find((x) => x.open) ?? null;
    this.render();
    if (this.shown) localStorage.setItem('dock-open', this.shown.key); else localStorage.removeItem('dock-open');
    if (wasShown) { this.emit(p, false); if (this.shown) this.emit(this.shown, true); }
  }

  toggle(key: string): void {
    if (this.isVisible(key)) this.close(key); else this.show(key);
  }

  onVisibility(key: string, fn: (visible: boolean) => void): void {
    this.panels.get(key)?.listeners.push(fn);
  }

  private emit(p: DockPanel, visible: boolean): void {
    for (const fn of p.listeners) { try { fn(visible); } catch { /* a panel's listener must not break the dock */ } }
  }

  private render(): void {
    const open = [...this.panels.values()].filter((p) => p.open);
    this.dock.hidden = this.splitter.hidden = !this.shown;
    this.tabs.replaceChildren(...open.map((p) => p.tab));
    for (const p of this.panels.values()) {
      p.body.hidden = p !== this.shown;
      p.tab.classList.toggle('active', p === this.shown);
      p.tab.setAttribute('aria-selected', String(p === this.shown));
    }
  }
}

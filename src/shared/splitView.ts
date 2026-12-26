// Which tabs share the window in a split screen. New tabs are never added by themselves: a tab is in
// the split only when a layout was chosen while it was open, or when it was dropped onto the split.
// Each pane of the split holds one tab or several, and shows one of them at a time.

export type Layout = 'tabs' | 'tile-v' | 'tile-h' | 'grid';

interface Pane<T> { tabs: Set<T>; front: T }

export class SplitView<T> {
  private kind: Layout = 'tabs';
  private panes: Pane<T>[] = [];

  /** The arrangement of the split, or 'tabs' when there is none. */
  get layout(): Layout {
    return this.kind;
  }

  /** How many panes the split has. */
  get size(): number {
    return this.panes.length;
  }

  has(t: T): boolean {
    return !!this.paneOf(t);
  }

  /** The tab is the one its pane shows. */
  visible(t: T): boolean {
    return this.paneOf(t)?.front === t;
  }

  /** Both tabs are in the same pane. */
  together(a: T, b: T): boolean {
    return !!this.paneOf(a)?.tabs.has(b);
  }

  /** The split is on screen while one of its tabs is in front; any other tab has the window to itself. */
  shown(active: T | null): boolean {
    return active !== null && this.has(active);
  }

  /** Makes these the panes of the split, in place of the ones there. Fewer than two leaves no split. */
  set(layout: Layout, panes: Iterable<T[]>): void {
    this.kind = layout;
    this.panes = [...panes].filter((p) => p.length).map((p) => ({ tabs: new Set(p), front: p[0] }));
    this.tidy();
  }

  /** Puts tabs in a new pane of their own, taking them out of the panes they were in. */
  addPane(tabs: T[]): void {
    if (this.kind === 'tabs' || !tabs.length) return;
    tabs.forEach((t) => this.detach(t));
    this.panes.push({ tabs: new Set(tabs), front: tabs[0] });
    this.tidy();
  }

  /** Puts tabs in the pane that target is in, behind the one it shows. */
  join(tabs: T[], target: T): void {
    const pane = this.paneOf(target);
    if (!pane) return;
    for (const t of tabs) {
      if (pane.tabs.has(t)) continue;
      this.detach(t);
      pane.tabs.add(t);
    }
    this.tidy();
  }

  /** Brings a tab to the front of its pane. */
  show(t: T): void {
    const pane = this.paneOf(t);
    if (pane) pane.front = t;
  }

  /** Takes a tab out; a split with one pane left ends. */
  remove(t: T): void {
    this.detach(t);
    this.tidy();
  }

  private paneOf(t: T): Pane<T> | undefined {
    return this.panes.find((p) => p.tabs.has(t));
  }

  private detach(t: T): void {
    const pane = this.paneOf(t);
    if (!pane) return;
    pane.tabs.delete(t);
    if (!pane.tabs.size) this.panes = this.panes.filter((p) => p !== pane);
    else if (pane.front === t) pane.front = [...pane.tabs][0];
  }

  private tidy(): void {
    if (this.kind !== 'tabs' && this.panes.length >= 2) return;
    this.kind = 'tabs';
    this.panes = [];
  }
}

export interface Box { left: number; top: number; width: number; height: number }
export type Side = 'left' | 'right' | 'top' | 'bottom';

/** The side of a pane that a drop at x, y goes to: along the split's direction, or the nearest edge when there is no split yet. */
export function dropSide(box: Box, x: number, y: number, layout: Layout): Side {
  const fx = (x - box.left) / box.width;
  const fy = (y - box.top) / box.height;
  if (layout === 'tile-h' || (layout === 'tabs' && Math.min(fy, 1 - fy) < Math.min(fx, 1 - fx))) return fy < 0.5 ? 'top' : 'bottom';
  return fx < 0.5 ? 'left' : 'right';
}

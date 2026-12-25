// Which tabs share the window in a split screen. New tabs are never added by themselves: a tab is in
// the split only when a layout was chosen while it was open, or when it was dropped onto the split.

export type Layout = 'tabs' | 'tile-v' | 'tile-h' | 'grid';

export class SplitView<T> {
  private kind: Layout = 'tabs';
  private members = new Set<T>();

  /** The arrangement of the split, or 'tabs' when there is none. */
  get layout(): Layout {
    return this.kind;
  }

  has(t: T): boolean {
    return this.members.has(t);
  }

  /** The split is on screen while one of its tabs is in front; any other tab has the window to itself. */
  shown(active: T | null): boolean {
    return active !== null && this.members.has(active);
  }

  /** Puts these tabs in the split, in place of the ones there. Fewer than two leaves no split. */
  set(layout: Layout, tabs: Iterable<T>): void {
    this.kind = layout;
    this.members = new Set(tabs);
    this.tidy();
  }

  add(t: T): void {
    if (this.kind !== 'tabs') this.members.add(t);
  }

  /** Takes a tab out; a split with one tab left ends. */
  remove(t: T): void {
    this.members.delete(t);
    this.tidy();
  }

  private tidy(): void {
    if (this.kind !== 'tabs' && this.members.size >= 2) return;
    this.kind = 'tabs';
    this.members.clear();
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

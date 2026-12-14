// Double-width and double-height lines (DECDWL, DECDHL, DECSWL: ESC # 6, ESC # 3 / 4, ESC # 5),
// used by VT menu systems and banners. xterm.js ignores them, so the line is remembered with a
// marker and its row is scaled on screen: twice as wide, or the top or bottom half of a line drawn
// twice as tall. Text is still stored at normal width, so only the first half of the columns show,
// as on a real terminal.
import type { IMarker, Terminal } from '@xterm/xterm';
import { lineSizeStyle, type LineSize } from '../shared/lineSize';

export class LineSizes {
  private lines = new Map<IMarker, LineSize>();

  constructor(private readonly term: Terminal, private readonly rowsEl: () => HTMLElement | null) {
    const p = term.parser;
    const set = (size: LineSize | null) => () => { this.setCursorLine(size); return true; };
    p.registerEscHandler({ intermediates: '#', final: '3' }, set('top'));
    p.registerEscHandler({ intermediates: '#', final: '4' }, set('bottom'));
    p.registerEscHandler({ intermediates: '#', final: '5' }, set(null));
    p.registerEscHandler({ intermediates: '#', final: '6' }, set('wide'));
    // Erasing whole lines turns them back to single size.
    p.registerCsiHandler({ final: 'J' }, (params) => { this.erased(Number(params[0]) || 0); return false; });
    p.registerCsiHandler({ final: 'K' }, (params) => { if (Number(params[0]) === 2) this.setCursorLine(null); return false; });
    p.registerEscHandler({ final: 'c' }, () => { this.clear(); return false; });
    term.onRender(() => this.paint());
  }

  get size(): number {
    return this.lines.size;
  }

  private cursorLine(): number {
    const b = this.term.buffer.active;
    return b.baseY + b.cursorY;
  }

  private setCursorLine(size: LineSize | null): void {
    const line = this.cursorLine();
    for (const [m, _s] of this.lines) if (m.line === line) { this.lines.delete(m); m.dispose(); }
    if (size) {
      const m = this.term.registerMarker(0);
      if (m) {
        this.lines.set(m, size);
        m.onDispose(() => this.lines.delete(m));
      }
    }
    this.paintSoon();
  }

  /** ED: 0 below the cursor (and the cursor line from its start), 1 above, 2 and 3 everything. */
  private erased(mode: number): void {
    const b = this.term.buffer.active;
    const line = this.cursorLine();
    const top = b.baseY;
    for (const [m] of this.lines) {
      const drop = mode >= 2 ? m.line >= top
        : mode === 0 ? m.line > line || (m.line === line && b.cursorX === 0)
          : m.line < line && m.line >= top;
      if (drop) { this.lines.delete(m); m.dispose(); }
    }
    this.paintSoon();
  }

  clear(): void {
    for (const m of this.lines.keys()) m.dispose();
    this.lines.clear();
    this.paintSoon();
  }

  /** The size of a buffer line, for tests and the screen text. */
  sizeOf(line: number): LineSize | null {
    for (const [m, s] of this.lines) if (m.line === line) return s;
    return null;
  }

  private pending = false;
  private paintSoon(): void {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.paint(); });
  }

  /** Styles each visible row for its line's size (rows are reused as the view scrolls). */
  private paint(): void {
    const rows = this.rowsEl();
    if (!rows) return;
    const top = this.term.buffer.active.viewportY;
    const byLine = new Map<number, LineSize>();
    for (const [m, s] of this.lines) if (m.line >= 0) byLine.set(m.line, s);
    const children = rows.children;
    for (let i = 0; i < children.length; i++) {
      const el = children[i] as HTMLElement;
      const style = lineSizeStyle(byLine.get(top + i) ?? null);
      if (el.style.transform !== style.transform) {
        el.style.transform = style.transform;
        el.style.transformOrigin = style.transformOrigin;
        el.style.clipPath = style.clipPath;
      }
    }
  }
}

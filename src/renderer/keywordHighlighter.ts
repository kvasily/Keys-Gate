// Colors keyword matches in a terminal using xterm decorations, rescanning only new output.
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';
import { findKeywordMatches } from '../shared/productivity';

type Compiled = { re: RegExp; color: string }[];
const MAX_LINES_PER_PASS = 400;

export class KeywordHighlighter {
  private compiled: Compiled = [];
  private entries: { marker: IMarker; decos: IDecoration[] }[] = [];
  private scanFrom = 0;
  private timer: number | null = null;

  constructor(private readonly term: Terminal) {}

  setRules(compiled: Compiled): void {
    this.compiled = compiled;
    this.clear();
    // Re-highlight what is on screen now.
    const b = this.term.buffer.active;
    this.scanFrom = Math.max(0, b.baseY);
    this.schedule();
  }

  /** Call after output has been written. */
  schedule(): void {
    if (this.timer !== null || !this.compiled.length) return;
    this.timer = window.setTimeout(() => {
      this.timer = null;
      this.scan();
    }, 30);
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.clear();
  }

  private clear(): void {
    for (const e of this.entries) e.marker.dispose();
    this.entries = [];
  }

  private scan(): void {
    const b = this.term.buffer.active;
    if (b.type === 'alternate') return; // full-screen apps draw their own colors
    const cursorLine = b.baseY + b.cursorY;
    const start = Math.max(Math.min(this.scanFrom, cursorLine), cursorLine - MAX_LINES_PER_PASS, 0);
    this.entries = this.entries.filter((e) => !e.marker.isDisposed);
    for (let y = start; y <= cursorLine; y++) {
      // Drop earlier decorations on this line; it may have changed.
      for (const e of this.entries) if (e.marker.line === y) e.marker.dispose();
      const text = b.getLine(y)?.translateToString(true) ?? '';
      if (!text) continue;
      const matches = findKeywordMatches(text, this.compiled);
      if (!matches.length) continue;
      const marker = this.term.registerMarker(y - cursorLine);
      if (!marker) continue;
      const decos: IDecoration[] = [];
      for (const m of matches) {
        const d = this.term.registerDecoration({ marker, x: m.start, width: m.end - m.start, foregroundColor: m.color, layer: 'top' });
        if (d) decos.push(d);
      }
      this.entries.push({ marker, decos });
    }
    this.entries = this.entries.filter((e) => !e.marker.isDisposed);
    // The cursor line can still change, so scan it again next time.
    this.scanFrom = cursorLine;
  }
}

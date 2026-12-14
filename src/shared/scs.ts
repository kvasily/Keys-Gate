// SNA Character String (SCS): the data stream mainframes send to LU1 printers, such as a
// 3287 on a TN3270E printer session. EBCDIC text with one-byte printer controls (new line,
// form feed, tab...) and a few multi-byte ones (set formats, presentation position,
// transparent data). This turns it into plain-text pages. Pure, so it can be tested.
import { ebcdicToChar } from './ebcdic';

const NL = 0x15, CR = 0x0d, LF = 0x25, FF = 0x0c, HT = 0x05, BS = 0x16, IRS = 0x1e, VT = 0x0b;
const PP = 0x34, TRN = 0x35, SCS_2B = 0x2b, BEL = 0x2f, NUL = 0x00, SUB = 0x3f;

export class ScsPrinter {
  private pages: string[][] = [];
  private lines: string[] = [];
  private line: string[] = [];
  private col = 0;
  /** Characters per line from Set Horizontal Format (0: no limit). */
  private maxCols = 0;
  /** Lines per page from Set Vertical Format (0: no limit). */
  private maxLines = 0;
  private pending: number[] = [];
  bell = false;

  /** True when anything is waiting to be printed. */
  get hasContent(): boolean {
    return this.pages.length > 0 || this.lines.length > 0 || this.line.some((c) => c !== ' ');
  }

  feed(data: Uint8Array): void {
    const b = this.pending.length ? Uint8Array.from([...this.pending, ...data]) : data;
    this.pending = [];
    let i = 0;
    while (i < b.length) {
      const c = b[i];
      // Multi-byte controls may be cut at a record boundary: keep the start for next time.
      const need = c === PP ? 3 : c === TRN ? 2 + (b[i + 1] ?? 0) : c === SCS_2B ? 3 + Math.max(0, (b[i + 2] ?? 1) - 1) : 1;
      if (i + need > b.length) { this.pending = Array.from(b.subarray(i)); return; }
      switch (c) {
        case NL: case IRS: this.newLine(); break;
        case CR: this.col = 0; break;
        case LF: case VT: { const keep = this.col; this.newLine(); this.col = keep; this.pad(); break; }
        case FF: this.formFeed(); break;
        case HT: this.col = (Math.floor(this.col / 8) + 1) * 8; this.pad(); break;
        case BS: if (this.col > 0) this.col--; break;
        case BEL: this.bell = true; break;
        case NUL: case SUB: break;
        case PP: this.position(b[i + 1], b[i + 2]); break;
        case TRN: for (let k = 0; k < b[i + 1]; k++) this.put(String.fromCharCode(b[i + 2 + k])); break;
        case SCS_2B: this.format(b[i + 1], b.subarray(i + 3, i + need)); break;
        default:
          if (c >= 0x40) this.put(ebcdicToChar(c));
      }
      i += need;
    }
  }

  /** Finishes the job: returns its pages (blank trailing lines removed) and starts a new job. */
  take(): string[] {
    if (this.line.length || this.col) this.newLine();
    if (this.lines.length) this.pages.push(this.lines);
    const pages = this.pages.map((p) => {
      const out = [...p];
      while (out.length && !out[out.length - 1].trim()) out.pop();
      return out.join('\n');
    }).filter((p, idx, all) => p.length > 0 || idx < all.length - 1);
    this.pages = [];
    this.lines = [];
    this.line = [];
    this.col = 0;
    return pages;
  }

  private put(ch: string): void {
    if (this.maxCols && this.col >= this.maxCols) this.newLine();
    this.pad();
    this.line[this.col++] = ch;
  }

  private pad(): void {
    while (this.line.length < this.col) this.line.push(' ');
  }

  private newLine(): void {
    this.lines.push(this.line.join('').replace(/\s+$/, ''));
    this.line = [];
    this.col = 0;
    if (this.maxLines && this.lines.length >= this.maxLines) this.formFeed();
  }

  private formFeed(): void {
    if (this.line.length) this.newLine();
    this.pages.push(this.lines);
    this.lines = [];
  }

  /** Presentation Position: absolute or relative, horizontal or vertical (1-based positions). */
  private position(kind: number, value: number): void {
    switch (kind) {
      case 0xc0: this.col = Math.max(0, value - 1); this.pad(); break; // absolute horizontal
      case 0xc8: this.col += value; this.pad(); break; // relative horizontal
      case 0x4c: { // absolute vertical
        const target = Math.max(0, value - 1);
        if (target < this.lines.length) this.formFeed();
        const keep = this.col;
        while (this.lines.length < target) this.newLine();
        this.col = keep;
        break;
      }
      case 0x4e: { const keep = this.col; for (let k = 0; k < value; k++) this.newLine(); this.col = keep; this.pad(); break; } // relative vertical
    }
  }

  /** 2B controls: Set Horizontal Format (C1) and Set Vertical Format (C2) give the page size; others are ignored. */
  private format(cls: number, params: Uint8Array): void {
    if (cls === 0xc1 && params.length >= 1) this.maxCols = params[0];
    else if (cls === 0xc2 && params.length >= 1) this.maxLines = params[0];
  }
}

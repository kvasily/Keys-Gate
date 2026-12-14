// The 3270 display: screen buffer with fields, the outbound data stream (Write, Erase/Write,
// orders, structured fields), the keyboard (fields, tabbing, AID keys) and the inbound replies
// (Read Modified, Read Buffer, query replies). Drawn as ANSI text so a normal terminal tab shows it.
// Pure, so testable; the telnet side is in src/main/tn3270Connection.ts.
import { charToEbcdic, ebcdicToChar } from './ebcdic';
import { DFT_BUFFER, SF_TRANSFER } from './indFile';

export interface Model3270 { model: 2 | 3 | 4 | 5; rows: number; cols: number }
export const MODELS: Model3270[] = [
  { model: 2, rows: 24, cols: 80 }, { model: 3, rows: 32, cols: 80 }, { model: 4, rows: 43, cols: 80 }, { model: 5, rows: 27, cols: 132 },
];
export function modelInfo(model: number | undefined): Model3270 {
  return MODELS.find((m) => m.model === model) ?? MODELS[0];
}
export function terminalTypeFor(model: number | undefined): string {
  return `IBM-3278-${modelInfo(model).model}`;
}

// Commands (both the CCW and the SNA codes are accepted).
const CMD = {
  W: [0xf1, 0x01], EW: [0xf5, 0x05], EWA: [0x7e, 0x0d], RB: [0xf2, 0x02], RM: [0xf6, 0x06], RMA: [0x6e, 0x0e], EAU: [0x6f, 0x0f], WSF: [0xf3, 0x11],
};
/** Write commands (W, EW, EWA), whose WCC can start a printer. */
export const CMD_WRITE_CODES: number[] = [...CMD.W, ...CMD.EW, ...CMD.EWA];
// Orders.
const SF = 0x1d, SFE = 0x29, SBA = 0x11, SA = 0x28, MF = 0x2c, IC = 0x13, PT = 0x05, RA = 0x3c, EUA = 0x12, GE = 0x08;
// Attention identifiers.
export const AID = {
  none: 0x60, enter: 0x7d, clear: 0x6d, pa1: 0x6c, pa2: 0x6e, pa3: 0x6b, sf: 0x88,
  pf: [0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0x7a, 0x7b, 0x7c, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0x4a, 0x4b, 0x4c],
};
/** The 6-bit graphic codes used for 12-bit addresses and attribute bytes. */
const CODES = [
  0x40, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f,
  0x50, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f,
  0x60, 0x61, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f,
  0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0x7a, 0x7b, 0x7c, 0x7d, 0x7e, 0x7f,
];

// Field attribute bits.
const FA_PROTECTED = 0x20, FA_NUMERIC = 0x10, FA_DISPLAY = 0x0c, FA_MDT = 0x01;

export function decodeAddress(b1: number, b2: number): number {
  return (b1 & 0xc0) === 0 ? ((b1 & 0x3f) << 8) | b2 : ((b1 & 0x3f) << 6) | (b2 & 0x3f);
}

export function encodeAddress(addr: number, size: number): [number, number] {
  if (size > 4096) return [(addr >> 8) & 0x3f, addr & 0xff];
  return [CODES[(addr >> 6) & 0x3f], CODES[addr & 0x3f]];
}

interface CellAttr { fg: number; hl: number }
const NO_ATTR: CellAttr = { fg: 0, hl: 0 };

export type KeyResult = { send?: Uint8Array; bell?: boolean };

export class Screen3270 {
  rows: number;
  cols: number;
  private chars: Uint8Array;
  /** Field attribute byte at a position, or -1 if the position holds a character. */
  private fa: Int16Array;
  /** Extended attributes: per field (at the attribute position) and per character (from SA). */
  private ext: CellAttr[];
  cursor = 0;
  locked = false;
  insert = false;
  /** Short note for the status line: X SYSTEM, X PROT, X NUM, X OVERFLOW. */
  message = '';
  private aid = AID.none;
  private sa: CellAttr = NO_ATTR;

  /** Handles file transfer structured fields (IND$FILE) while a transfer runs. */
  dft: ((sf: Uint8Array) => Uint8Array | null) | null = null;
  /** Extra text for the status line, such as file transfer progress. */
  note = '';

  constructor(readonly model: Model3270 = MODELS[0]) {
    this.rows = model.rows;
    this.cols = model.cols;
    this.chars = new Uint8Array(0);
    this.fa = new Int16Array(0);
    this.ext = [];
    this.resize(24, 80);
  }

  get size(): number {
    return this.rows * this.cols;
  }

  private resize(rows: number, cols: number): void {
    this.rows = rows;
    this.cols = cols;
    this.chars = new Uint8Array(rows * cols);
    this.fa = new Int16Array(rows * cols).fill(-1);
    this.ext = Array.from({ length: rows * cols }, () => NO_ATTR);
  }

  private clear(alternate: boolean): void {
    if (alternate) this.resize(this.model.rows, this.model.cols);
    else this.resize(24, 80);
    this.cursor = 0;
  }

  // ---------- fields ----------

  get formatted(): boolean {
    for (const a of this.fa) if (a >= 0) return true;
    return false;
  }

  /** The attribute position of the field holding pos, or -1 on an unformatted screen. */
  fieldStart(pos: number): number {
    for (let i = 0; i < this.size; i++) {
      const p = (pos - i + this.size) % this.size;
      if (this.fa[p] >= 0) return p;
    }
    return -1;
  }

  private isProtected(pos: number): boolean {
    if (this.fa[pos] >= 0) return true;
    const f = this.fieldStart(pos);
    return f >= 0 && (this.fa[f] & FA_PROTECTED) !== 0;
  }

  /** Positions of the data in the field after attribute position f, up to the next attribute. */
  private fieldCells(f: number): number[] {
    const out: number[] = [];
    for (let p = (f + 1) % this.size; this.fa[p] < 0 && p !== f; p = (p + 1) % this.size) out.push(p);
    return out;
  }

  private fields(): number[] {
    const out: number[] = [];
    for (let p = 0; p < this.size; p++) if (this.fa[p] >= 0) out.push(p);
    return out;
  }

  /** First data position of the next unprotected field after pos (wrapping), or null. */
  nextUnprotected(pos: number): number | null {
    for (let i = 1; i <= this.size; i++) {
      const p = (pos + i) % this.size;
      const n = (p + 1) % this.size;
      if (this.fa[p] >= 0 && !(this.fa[p] & FA_PROTECTED) && this.fa[n] < 0) return n;
    }
    return null;
  }

  private setMdt(pos: number): void {
    const f = this.fieldStart(pos);
    if (f >= 0) this.fa[f] |= FA_MDT;
  }

  // ---------- outbound data stream ----------

  /**
   * Processes one record from the host. Returns a reply record (for reads and queries), if any.
   */
  process(rec: Uint8Array): { reply?: Uint8Array; bell?: boolean } {
    if (!rec.length) return {};
    const cmd = rec[0];
    const is = (c: number[]) => c.includes(cmd);
    if (is(CMD.W) || is(CMD.EW) || is(CMD.EWA)) return this.write(rec, is(CMD.EW) ? 'ew' : is(CMD.EWA) ? 'ewa' : 'w');
    if (is(CMD.RB)) return { reply: this.readBuffer(this.aid) };
    if (is(CMD.RM) || is(CMD.RMA)) return { reply: this.readModified(this.aid, is(CMD.RMA)) };
    if (is(CMD.EAU)) { this.eraseUnprotected(); this.restore(); return {}; }
    if (is(CMD.WSF)) return this.structuredFields(rec.subarray(1));
    return {};
  }

  private write(rec: Uint8Array, kind: 'w' | 'ew' | 'ewa', start = 1): { bell?: boolean } {
    if (kind !== 'w') this.clear(kind === 'ewa');
    const wcc = rec[start] ?? 0;
    if (wcc & 0x01) for (const f of this.fields()) this.fa[f] &= ~FA_MDT;
    let ba = kind === 'w' ? this.cursor : 0;
    let cursorSet = false;
    this.sa = NO_ATTR;
    const size = this.size;
    const putChar = (c: number) => {
      this.chars[ba] = c;
      this.fa[ba] = -1;
      this.ext[ba] = this.sa;
      ba = (ba + 1) % size;
    };
    for (let i = start + 1; i < rec.length; i++) {
      const b = rec[i];
      switch (b) {
        case SF: {
          this.fa[ba] = rec[++i] & 0x3f;
          this.chars[ba] = 0;
          this.ext[ba] = NO_ATTR;
          ba = (ba + 1) % size;
          break;
        }
        case SFE: case MF: {
          const n = rec[++i] ?? 0;
          let attr = b === MF && this.fa[ba] >= 0 ? this.fa[ba] : 0;
          let ext = b === MF && this.fa[ba] >= 0 ? { ...this.ext[ba] } : { ...NO_ATTR };
          for (let k = 0; k < n; k++) {
            const type = rec[++i];
            const value = rec[++i];
            if (type === 0xc0) attr = value & 0x3f;
            else if (type === 0x41) ext = { ...ext, hl: value };
            else if (type === 0x42) ext = { ...ext, fg: value };
          }
          if (b === SFE || this.fa[ba] >= 0) {
            this.fa[ba] = attr;
            this.chars[ba] = 0;
            this.ext[ba] = ext;
          }
          ba = (ba + 1) % size;
          break;
        }
        case SBA: ba = decodeAddress(rec[i + 1], rec[i + 2]) % size; i += 2; break;
        case IC: this.cursor = ba; cursorSet = true; break;
        case PT: {
          const next = this.nextUnprotected(ba === 0 ? size - 1 : ba - 1);
          ba = next ?? 0;
          break;
        }
        case RA: {
          const to = decodeAddress(rec[i + 1], rec[i + 2]) % size;
          i += 2;
          let c = rec[++i];
          if (c === GE) c = rec[++i];
          do putChar(c); while (ba !== to);
          break;
        }
        case EUA: {
          const to = decodeAddress(rec[i + 1], rec[i + 2]) % size;
          i += 2;
          do {
            if (this.fa[ba] < 0 && !this.isProtected(ba)) this.chars[ba] = 0;
            ba = (ba + 1) % size;
          } while (ba !== to);
          break;
        }
        case SA: {
          const type = rec[++i];
          const value = rec[++i];
          if (type === 0x00) this.sa = NO_ATTR;
          else if (type === 0x41) this.sa = { ...this.sa, hl: value };
          else if (type === 0x42) this.sa = { ...this.sa, fg: value };
          break;
        }
        case GE: putChar(rec[++i]); break;
        default: putChar(b);
      }
    }
    if (kind !== 'w' && !cursorSet) this.cursor = 0;
    if (wcc & 0x02) this.restore();
    return { bell: (wcc & 0x04) !== 0 };
  }

  /** Keyboard restore: unlock and forget the last AID. */
  private restore(): void {
    this.locked = false;
    this.aid = AID.none;
    if (this.message === 'X SYSTEM') this.message = '';
  }

  private eraseUnprotected(): void {
    for (let p = 0; p < this.size; p++) if (this.fa[p] < 0 && !this.isProtected(p)) this.chars[p] = 0;
    for (const f of this.fields()) this.fa[f] &= ~FA_MDT;
    this.cursor = this.formatted ? this.nextUnprotected(this.size - 1) ?? 0 : 0;
  }

  private structuredFields(data: Uint8Array): { reply?: Uint8Array; bell?: boolean } {
    let reply: Uint8Array | undefined;
    let bell = false;
    for (let i = 0; i + 2 < data.length;) {
      let len = (data[i] << 8) | data[i + 1];
      if (len === 0) len = data.length - i;
      const sf = data.subarray(i + 2, i + len);
      i += Math.max(len, 3);
      const id = sf[0];
      if (id === 0x01 && sf[1] === 0xff && (sf[2] === 0x02 || sf[2] === 0x03)) reply = this.queryReply(); // Read Partition: Query / Query List
      else if (id === 0x01 && sf[1] === 0x00) {
        // Read Partition with a read command for partition 0.
        const c = sf[2];
        if (CMD.RB.includes(c)) reply = this.readBuffer(this.aid);
        else if (CMD.RM.includes(c) || CMD.RMA.includes(c)) reply = this.readModified(this.aid, CMD.RMA.includes(c));
      } else if (id === 0x03) this.clear((sf[1] & 0x80) !== 0); // Erase/Reset
      else if (id === SF_TRANSFER) { const r = this.dft?.(sf); if (r) reply = r; } // IND$FILE
      else if (id === 0x40) { // Outbound 3270DS: partition, command, then a normal write
        const c = sf[2];
        const kind = CMD.EW.includes(c) ? 'ew' : CMD.EWA.includes(c) ? 'ewa' : CMD.W.includes(c) ? 'w' : null;
        if (kind) bell = !!this.write(sf, kind, 3).bell || bell;
        else if (CMD.EAU.includes(c)) { this.eraseUnprotected(); this.restore(); }
      }
    }
    return { reply, bell };
  }

  /** Query replies: what this display supports (sizes, colors, highlighting). */
  queryReply(): Uint8Array {
    const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
    const qr = (code: number, body: number[]) => [...be16(body.length + 4), 0x81, code, ...body];
    const m = this.model;
    const replies = [
      qr(0x80, [0x80, 0x81, 0x86, 0x87, 0x88, 0x95, 0xa6]), // summary
      qr(0x81, [0x01, 0x00, ...be16(m.cols), ...be16(m.rows), 0x01, 0x00, 0x0a, 0x02, 0xe5, 0x00, 0x02, 0x00, 0x6f, 0x09, 0x0c, ...be16(m.rows * m.cols)]), // usable area
      qr(0x86, [0x00, 0x08, 0x00, 0xf4, 0xf1, 0xf1, 0xf2, 0xf2, 0xf3, 0xf3, 0xf4, 0xf4, 0xf5, 0xf5, 0xf6, 0xf6, 0xf7, 0xf7]), // color
      qr(0x87, [0x04, 0x00, 0xf0, 0xf1, 0xf1, 0xf2, 0xf2, 0xf4, 0xf4]), // highlighting
      qr(0x88, [0x00, 0x01, 0x02]), // reply modes
      qr(0x95, [0x00, 0x00, ...be16(DFT_BUFFER), ...be16(DFT_BUFFER), 0x01, 0x01]), // DDM: file transfer (IND$FILE)
      qr(0xa6, [0x00, 0x00, 0x0b, 0x01, 0x00, ...be16(80), ...be16(24), ...be16(m.cols), ...be16(m.rows)]), // implicit partition
    ];
    this.aid = AID.none;
    return Uint8Array.from([AID.sf, ...replies.flat()]);
  }

  // ---------- inbound ----------

  private header(aid: number): number[] {
    return [aid, ...encodeAddress(this.cursor, this.size)];
  }

  readModified(aid: number, all = false): Uint8Array {
    if (aid === AID.clear || aid === AID.pa1 || aid === AID.pa2 || aid === AID.pa3) return Uint8Array.of(aid);
    const out = this.header(aid);
    if (!this.formatted) {
      for (let p = 0; p < this.size; p++) if (this.chars[p]) out.push(this.chars[p]);
      return Uint8Array.from(out);
    }
    for (const f of this.fields()) {
      if (!(this.fa[f] & FA_MDT) && !all) continue;
      const cells = this.fieldCells(f);
      out.push(SBA, ...encodeAddress((f + 1) % this.size, this.size));
      for (const p of cells) if (this.chars[p]) out.push(this.chars[p]);
    }
    return Uint8Array.from(out);
  }

  readBuffer(aid: number): Uint8Array {
    const out = this.header(aid);
    for (let p = 0; p < this.size; p++) {
      if (this.fa[p] >= 0) out.push(SF, CODES[this.fa[p] & 0x3f]);
      else out.push(this.chars[p]);
    }
    return Uint8Array.from(out);
  }

  // ---------- keyboard ----------

  private sendAid(aid: number): KeyResult {
    const send = this.readModified(aid);
    this.aid = aid;
    this.locked = true;
    this.insert = false;
    this.message = 'X SYSTEM';
    if (aid === AID.clear) { this.clear(false); }
    return { send };
  }

  /** A typed character. */
  type(ch: string): KeyResult {
    if (this.locked) return { bell: true };
    const c = charToEbcdic(ch);
    if (c === undefined || c < 0x40) return { bell: true };
    if (this.isProtected(this.cursor)) { this.message = 'X PROT'; return { bell: true }; }
    const f = this.fieldStart(this.cursor);
    if (f >= 0 && (this.fa[f] & FA_NUMERIC) && !/[0-9.\-]/.test(ch)) { this.message = 'X NUM'; return { bell: true }; }
    const cells = f >= 0 ? this.fieldCells(f) : Array.from({ length: this.size }, (_, i) => i);
    const at = cells.indexOf(this.cursor);
    if (this.insert) {
      if (this.chars[cells[cells.length - 1]] !== 0) { this.message = 'X OVERFLOW'; return { bell: true }; }
      for (let k = cells.length - 1; k > at; k--) this.chars[cells[k]] = this.chars[cells[k - 1]];
    }
    this.chars[this.cursor] = c;
    this.setMdt(this.cursor);
    this.message = '';
    if (at === cells.length - 1 && f >= 0) this.cursor = this.nextUnprotected(this.cursor) ?? (this.cursor + 1) % this.size; // auto-skip
    else this.cursor = (this.cursor + 1) % this.size;
    return {};
  }

  /** Special keys by name. */
  key(name: string): KeyResult {
    const pf = /^pf(\d+)$/.exec(name);
    if (name === 'reset') { this.locked = false; this.insert = false; this.message = ''; return {}; }
    if (this.locked) return { bell: true };
    if (pf) { const n = Number(pf[1]); return n >= 1 && n <= 24 ? this.sendAid(AID.pf[n - 1]) : {}; }
    const size = this.size;
    switch (name) {
      case 'enter': return this.sendAid(AID.enter);
      case 'clear': return this.sendAid(AID.clear);
      case 'pa1': return this.sendAid(AID.pa1);
      case 'pa2': return this.sendAid(AID.pa2);
      case 'pa3': return this.sendAid(AID.pa3);
      case 'up': this.cursor = (this.cursor - this.cols + size) % size; break;
      case 'down': this.cursor = (this.cursor + this.cols) % size; break;
      case 'left': this.cursor = (this.cursor - 1 + size) % size; break;
      case 'right': this.cursor = (this.cursor + 1) % size; break;
      case 'tab': this.cursor = this.formatted ? this.nextUnprotected(this.cursor) ?? this.cursor : this.cursor; break;
      case 'backtab': {
        if (!this.formatted) break;
        const f = this.fieldStart(this.cursor);
        const start = (f + 1) % size;
        if (f >= 0 && !(this.fa[f] & FA_PROTECTED) && this.cursor !== start && this.fa[this.cursor] < 0) { this.cursor = start; break; }
        // The start of the previous unprotected field.
        for (let i = 2; i <= size + 1; i++) {
          const p = (this.cursor - i + size * 2) % size;
          if (this.fa[p] >= 0 && !(this.fa[p] & FA_PROTECTED) && this.fa[(p + 1) % size] < 0) { this.cursor = (p + 1) % size; break; }
        }
        break;
      }
      case 'home': this.cursor = this.formatted ? this.nextUnprotected(size - 1) ?? 0 : 0; break;
      case 'newline': {
        const nextRow = (Math.floor(this.cursor / this.cols) + 1) % this.rows * this.cols;
        this.cursor = this.formatted ? this.nextUnprotected((nextRow - 1 + size) % size) ?? nextRow : nextRow;
        break;
      }
      case 'insert': this.insert = !this.insert; break;
      case 'backspace': {
        if (this.isProtected(this.cursor)) { this.message = 'X PROT'; return { bell: true }; }
        const f = this.fieldStart(this.cursor);
        if (f >= 0 && this.cursor === (f + 1) % size) return { bell: true };
        this.cursor = (this.cursor - 1 + size) % size;
        return this.key('delete');
      }
      case 'delete': {
        if (this.isProtected(this.cursor)) { this.message = 'X PROT'; return { bell: true }; }
        const f = this.fieldStart(this.cursor);
        const cells = f >= 0 ? this.fieldCells(f) : Array.from({ length: size }, (_, i) => i);
        const at = cells.indexOf(this.cursor);
        for (let k = at; k < cells.length - 1; k++) this.chars[cells[k]] = this.chars[cells[k + 1]];
        this.chars[cells[cells.length - 1]] = 0;
        this.setMdt(this.cursor);
        break;
      }
      case 'eraseeof': {
        if (this.isProtected(this.cursor)) { this.message = 'X PROT'; return { bell: true }; }
        const f = this.fieldStart(this.cursor);
        const cells = f >= 0 ? this.fieldCells(f) : Array.from({ length: size }, (_, i) => i);
        for (const p of cells.slice(cells.indexOf(this.cursor))) this.chars[p] = 0;
        this.setMdt(this.cursor);
        break;
      }
      case 'eraseinput': this.eraseUnprotected(); break;
      default: return {};
    }
    this.message = '';
    return {};
  }

  // ---------- display ----------

  /** The screen as plain text rows (nulls and attribute positions as spaces, hidden fields blank). */
  text(): string[] {
    const rows: string[] = [];
    for (let r = 0; r < this.rows; r++) {
      let line = '';
      for (let c = 0; c < this.cols; c++) line += this.cellChar(r * this.cols + c);
      rows.push(line);
    }
    return rows;
  }

  private cellChar(p: number): string {
    if (this.fa[p] >= 0 || this.chars[p] === 0) return ' ';
    const f = this.fieldStart(p);
    if (f >= 0 && (this.fa[f] & FA_DISPLAY) === FA_DISPLAY) return ' ';
    const ch = ebcdicToChar(this.chars[p]);
    return ch < ' ' || (ch >= '\x7f' && ch < '\xa0') ? ' ' : ch;
  }

  /** SGR for a cell: 3279 base colors by field type, overridden by extended attributes. */
  private sgr(p: number): string {
    const f = this.fieldStart(p);
    const a = f >= 0 ? this.fa[f] : 0;
    const prot = (a & FA_PROTECTED) !== 0;
    const bright = (a & FA_DISPLAY) === 0x08;
    const fieldExt = f >= 0 ? this.ext[f] : NO_ATTR;
    const cell = this.fa[p] < 0 ? this.ext[p] : NO_ATTR;
    const fg = cell.fg || fieldExt.fg;
    const hl = cell.hl || fieldExt.hl;
    const COLOR: Record<number, number> = { 0xf1: 94, 0xf2: 91, 0xf3: 95, 0xf4: 92, 0xf5: 96, 0xf6: 93, 0xf7: 97 };
    const base = prot ? (bright ? 97 : 94) : (bright ? 91 : 92);
    const parts = [String(COLOR[fg] ?? base)];
    if (hl === 0xf1) parts.push('5');
    if (hl === 0xf2) parts.push('7');
    if (hl === 0xf4) parts.push('4');
    return parts.join(';');
  }

  /** Status line: keyboard state, insert mode and cursor position. */
  status(): string {
    const r = Math.floor(this.cursor / this.cols) + 1;
    const c = (this.cursor % this.cols) + 1;
    const left = `4A  ${this.message || (this.locked ? 'X SYSTEM' : '')}${this.note ? `  ${this.note}` : ''}`;
    const right = `${this.insert ? 'INS  ' : ''}${String(r).padStart(3, '0')}/${String(c).padStart(3, '0')}`;
    return left.padEnd(Math.max(left.length + 1, this.cols - right.length)) + right;
  }

  /** A full redraw as ANSI text, cut to the terminal's size. The status line goes below the screen if it fits. */
  render(termCols: number, termRows: number): string {
    const out: string[] = ['\x1b[?25l\x1b[0m\x1b[2J'];
    const rows = Math.min(this.rows, termRows);
    const cols = Math.min(this.cols, termCols);
    for (let r = 0; r < rows; r++) {
      out.push(`\x1b[${r + 1};1H`);
      let last = '';
      for (let c = 0; c < cols; c++) {
        const p = r * this.cols + c;
        const s = this.sgr(p);
        if (s !== last) { out.push(`\x1b[0;${s}m`); last = s; }
        out.push(this.cellChar(p));
      }
    }
    if (termRows > this.rows) out.push(`\x1b[0m\x1b[${this.rows + 1};1H\x1b[90m${this.status().slice(0, termCols)}`);
    const cr = Math.floor(this.cursor / this.cols);
    const cc = this.cursor % this.cols;
    out.push(`\x1b[0m\x1b[${Math.min(cr, rows - 1) + 1};${Math.min(cc, cols - 1) + 1}H\x1b[?25h`);
    return out.join('');
  }
}

/**
 * Splits text from the terminal's keyboard into 3270 keys. F1-F12 are PF1-PF12, Shift+F1-F12
 * PF13-PF24, Alt+1/2/3 PA1-PA3, Alt+C Clear, Esc or Ctrl+R Reset, End Erase EOF, Alt+E Erase Input.
 */
export function parseKeys(data: string): { key?: string; ch?: string }[] {
  const out: { key?: string; ch?: string }[] = [];
  const F: Record<string, number> = { P: 1, Q: 2, R: 3, S: 4, '15': 5, '17': 6, '18': 7, '19': 8, '20': 9, '21': 10, '23': 11, '24': 12 };
  const re = /\x1b\[(\d+)(?:;(\d+))?~|\x1b\[(?:1;(\d+))?([A-Z])|\x1bO([A-Z])|\x1b([0-9a-z])|\x1b|[\s\S]/gu;
  for (const m of data.matchAll(re)) {
    const [all, num, mod1, mod2, csiFinal, ssFinal, alt] = m;
    if (num !== undefined) {
      const shift = mod1 === '2';
      if (F[num]) out.push({ key: `pf${F[num] + (shift ? 12 : 0)}` });
      else if (num === '2') out.push({ key: 'insert' });
      else if (num === '3') out.push({ key: 'delete' });
      else if (num === '1' || num === '7') out.push({ key: 'home' });
      else if (num === '4' || num === '8') out.push({ key: 'eraseeof' });
      continue;
    }
    const fin = csiFinal ?? ssFinal;
    if (fin) {
      const shift = mod2 === '2';
      if (F[fin]) out.push({ key: `pf${F[fin] + (shift ? 12 : 0)}` });
      else {
        const k: Record<string, string> = { A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'eraseeof', Z: 'backtab' };
        if (k[fin]) out.push({ key: k[fin] });
      }
      continue;
    }
    if (alt) {
      const k: Record<string, string> = { '1': 'pa1', '2': 'pa2', '3': 'pa3', c: 'clear', e: 'eraseinput' };
      if (k[alt]) out.push({ key: k[alt] });
      continue;
    }
    switch (all) {
      case '\x1b': case '\x12': out.push({ key: 'reset' }); break;
      case '\r': out.push({ key: 'enter' }); break;
      case '\n': out.push({ key: 'newline' }); break;
      case '\t': out.push({ key: 'tab' }); break;
      case '\x7f': case '\x08': out.push({ key: 'backspace' }); break;
      default: if (all >= ' ') out.push({ ch: all });
    }
  }
  return out;
}

// Emulations other than the ANSI/VT family that xterm.js speaks natively: SCO ANSI, and the
// Wyse 50/60 and TeleVideo 910/925 character terminals. A filter in front of xterm.js turns their
// control sequences into xterm ones, and their keys are translated on the way out. Chosen by the
// session's terminal type (TERM), so the host's terminfo entry and the emulation always match.
// Pure, so testable.

export type Emulation = 'xterm' | 'scoansi' | 'wyse50' | 'wyse60' | 'tvi910' | 'tvi925';

/** Terminal types (TERM values) that switch on an emulation, with names for the session dialog. */
export const EMULATION_TERMS: [string, Emulation, string][] = [
  ['scoansi', 'scoansi', 'SCO ANSI (console)'],
  ['wy50', 'wyse50', 'Wyse 50'],
  ['wy60', 'wyse60', 'Wyse 60'],
  ['tvi910', 'tvi910', 'TeleVideo 910'],
  ['tvi925', 'tvi925', 'TeleVideo 925'],
];

export function emulationFor(termType: string | undefined): Emulation {
  const t = (termType ?? '').toLowerCase();
  const hit = EMULATION_TERMS.find(([term]) => term === t || t.startsWith(`${term}-`));
  if (hit) return hit[1];
  if (t === 'wyse50' || t === 'wyse-50') return 'wyse50';
  if (t === 'wyse60' || t === 'wyse-60') return 'wyse60';
  return 'xterm';
}

const ESC = 0x1b;
const enc = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

export interface EmulationHooks {
  /** Sends a reply to the host (cursor position reports). */
  reply(text: string): void;
  /** The cursor position, 0-based. */
  cursor(): { row: number; col: number };
}

/** Converts a stream from the host into sequences xterm.js understands. Keeps state across chunks. */
export interface EmulationFilter {
  filter(data: Uint8Array): Uint8Array;
}

export function createEmulationFilter(kind: Emulation, hooks: EmulationHooks): EmulationFilter | null {
  if (kind === 'scoansi') return new ScoFilter();
  if (kind === 'xterm') return null;
  return new WyseFilter(kind, hooks);
}

// ---------- Wyse 50/60 and TeleVideo 910/925 ----------

type WyseState =
  | { s: 'text' }
  | { s: 'esc' }
  | { s: 'addr'; row?: number }
  | { s: 'addr60'; row: string; col: string; part: 'row' | 'col' }
  | { s: 'arg'; cmd: number }
  | { s: 'skipTo'; end: number }
  | { s: 'skip'; n: number };

class WyseFilter implements EmulationFilter {
  private st: WyseState = { s: 'text' };

  constructor(private readonly kind: Emulation, private readonly hooks: EmulationHooks) {}

  filter(data: Uint8Array): Uint8Array {
    const out: number[] = [];
    const csi = (s: string) => out.push(ESC, 0x5b, ...enc(s));
    for (const b of data) {
      const st = this.st;
      switch (st.s) {
        case 'text':
          switch (b) {
            case ESC: this.st = { s: 'esc' }; break;
            case 0x0b: csi('A'); break; // VT: cursor up
            case 0x0c: csi('C'); break; // FF: cursor right
            case 0x1e: csi('H'); break; // RS: home
            case 0x1a: csi('H'); csi('2J'); break; // SUB: clear screen
            case 0x16: if (this.kind === 'tvi925') csi('B'); break; // ^V: cursor down on the 925
            case 0x00: case 0x0e: case 0x0f: case 0x7f: break; // padding and shift codes: nothing to show
            default: out.push(b);
          }
          break;
        case 'esc':
          this.st = { s: 'text' };
          this.escape(b, out, csi);
          break;
        case 'addr':
          if (st.row === undefined) { this.st = { s: 'addr', row: b - 32 }; break; }
          csi(`${Math.max(0, st.row) + 1};${Math.max(0, b - 32) + 1}H`);
          this.st = { s: 'text' };
          break;
        case 'addr60':
          // ESC a rr R ccc C: decimal row and column, 1-based.
          if (b >= 0x30 && b <= 0x39) { st[st.part] += String.fromCharCode(b); break; }
          if (b === 0x52 && st.part === 'row') { st.part = 'col'; break; } // R
          if (b === 0x43 && st.part === 'col') csi(`${Math.max(1, Number(st.row) || 1)};${Math.max(1, Number(st.col) || 1)}H`); // C
          this.st = { s: 'text' };
          break;
        case 'arg':
          this.st = { s: 'text' };
          this.withArg(st.cmd, b, out, csi);
          break;
        case 'skipTo':
          if (b === st.end) this.st = { s: 'text' };
          break;
        case 'skip':
          this.st = st.n > 1 ? { s: 'skip', n: st.n - 1 } : { s: 'text' };
          break;
      }
    }
    return Uint8Array.from(out);
  }

  private escape(b: number, out: number[], csi: (s: string) => void): void {
    const c = String.fromCharCode(b);
    switch (c) {
      case '=': this.st = { s: 'addr' }; return;
      case 'a': if (this.kind === 'wyse60') this.st = { s: 'addr60', row: '', col: '', part: 'row' }; return;
      case '*': case '+': case ':': case ';': csi('H'); csi('2J'); return; // clear screen
      case 'T': case 't': csi('K'); return; // erase to end of line
      case 'Y': case 'y': csi('J'); return; // erase to end of screen
      case 'E': csi('L'); return; // insert line
      case 'R': csi('M'); return; // delete line
      case 'Q': csi('@'); return; // insert character
      case 'W': csi('P'); return; // delete character
      case 'j': out.push(ESC, 0x4d); return; // reverse line feed
      case 'I': csi('Z'); return; // back tab
      case ')': csi('2m'); return; // protected fields show dim
      case '(': csi('22m'); return;
      case 'G': case '`': this.st = { s: 'arg', cmd: b }; return;
      case '?': {
        const { row, col } = this.hooks.cursor();
        this.hooks.reply(String.fromCharCode(row + 32, col + 32, 13));
        return;
      }
      case 'F': case 'f': case 'z': this.st = { s: 'skipTo', end: 0x0d }; return; // message or status line text
      case 'A': this.st = { s: 'skip', n: 2 }; return; // attribute for a message field
      case 'H': this.st = { s: 'skip', n: 1 }; return; // one graphics character
      default: return; // modes the screen doesn't need (keyboard locks, print, tab stops)
    }
  }

  private withArg(cmd: number, b: number, out: number[], csi: (s: string) => void): void {
    if (cmd === 0x60) { // ESC ` n: screen features
      if (b === 0x30) csi('?25l');
      else if (b === 0x31) csi('?25h');
      return;
    }
    // ESC G n: video attribute. Bits: 1 blank, 2 blink, 4 reverse, 8 underline; p..\x7f add dim.
    // On these terminals the attribute takes a character cell, shown as a space.
    const dim = b >= 0x70;
    const bits = (dim ? b - 0x70 : b - 0x30) & 0x0f;
    const sgr = ['0'];
    if (bits & 1) sgr.push('8');
    if (bits & 2) sgr.push('5');
    if (bits & 4) sgr.push('7');
    if (bits & 8) sgr.push('4');
    if (dim) sgr.push('2');
    csi(`${sgr.join(';')}m`);
    out.push(0x20);
  }
}

// ---------- SCO ANSI ----------

/** PC color order (as SCO uses) to ANSI order. */
const PC_TO_ANSI = [0, 4, 2, 6, 1, 5, 3, 7];

class ScoFilter implements EmulationFilter {
  /** Bytes of an unfinished "ESC [ =" sequence. */
  private pending: number[] = [];

  filter(data: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (const b of data) {
      const p = this.pending;
      if (p.length === 0) { if (b === ESC) p.push(b); else out.push(b); continue; }
      p.push(b);
      if (p.length === 2) { if (b !== 0x5b) { out.push(...p); p.length = 0; } continue; }
      if (p.length === 3) { if (b !== 0x3d) { out.push(...p); p.length = 0; } continue; }
      if ((b >= 0x30 && b <= 0x39) || b === 0x3b) { if (p.length > 16) { out.push(...p); p.length = 0; } continue; }
      // ESC [ = params final
      const params = String.fromCharCode(...p.slice(3, -1)).split(';').map((x) => Number(x) || 0);
      p.length = 0;
      out.push(...enc(this.private(b, params)));
    }
    return Uint8Array.from(out);
  }

  /** SCO private "ESC [ =" sequences: F/G set the normal foreground/background in PC colors. */
  private private(final: number, params: number[]): string {
    const color = (n: number, base: number) => {
      const v = PC_TO_ANSI[n & 7];
      return `\x1b[${(n & 8 ? base + 60 : base) + v}m`;
    };
    switch (String.fromCharCode(final)) {
      case 'F': return color(params[0], 30);
      case 'G': return color(params[0], 40);
      case 'C': return params[0] === 0 && params.length >= 2 && params[1] === 0 ? '\x1b[?25l' : '\x1b[?25h'; // cursor shape: 0;0 hides it
      default: return ''; // other console settings (bell, margins) don't apply here
    }
  }
}

// ---------- keys ----------

const XTERM_KEYS: Record<string, string> = {
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', home: '\x1b[H', end: '\x1b[F',
  ins: '\x1b[2~', del: '\x1b[3~', pgup: '\x1b[5~', pgdn: '\x1b[6~', bs: '\x7f',
};
const XTERM_ALT: Record<string, string> = { '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left', '\x1bOH': 'home', '\x1bOF': 'end', '\x1b[1~': 'home', '\x1b[4~': 'end' };
const XTERM_F = ['\x1bOP', '\x1bOQ', '\x1bOR', '\x1bOS', '\x1b[15~', '\x1b[17~', '\x1b[18~', '\x1b[19~', '\x1b[20~', '\x1b[21~', '\x1b[23~', '\x1b[24~'];
// Shift+F1..F12 from xterm.js.
const XTERM_SHIFT_F = ['\x1b[1;2P', '\x1b[1;2Q', '\x1b[1;2R', '\x1b[1;2S', '\x1b[15;2~', '\x1b[17;2~', '\x1b[18;2~', '\x1b[19;2~', '\x1b[20;2~', '\x1b[21;2~', '\x1b[23;2~', '\x1b[24;2~'];

function keyName(seq: string): string | null {
  for (const [name, s] of Object.entries(XTERM_KEYS)) if (s === seq) return name;
  return XTERM_ALT[seq] ?? null;
}

/** What a key sends in the emulation. Text that isn't a special key passes through unchanged. */
export function translateKeys(kind: Emulation, data: string): string {
  if (kind === 'xterm') return data;
  const fn = XTERM_F.indexOf(data);
  const sfn = XTERM_SHIFT_F.indexOf(data);
  const name = keyName(data);
  if (kind === 'scoansi') {
    // F1..F12 are ESC [ M..X; shifted ESC [ Y..Z and a..j.
    if (fn >= 0) return `\x1b[${String.fromCharCode(0x4d + fn)}`;
    if (sfn >= 0) return `\x1b[${'YZabcdefghij'[sfn]}`;
    const sco: Record<string, string> = { home: '\x1b[H', end: '\x1b[F', pgup: '\x1b[I', pgdn: '\x1b[G', ins: '\x1b[L', del: '\x7f', bs: '\x08' };
    return name && sco[name] ? sco[name] : data;
  }
  // Wyse and TeleVideo: function keys are ^A, a letter and CR (shifted: lower case letters).
  if (fn >= 0) return `\x01${String.fromCharCode(0x40 + fn)}\r`;
  if (sfn >= 0) return `\x01${String.fromCharCode(0x60 + sfn)}\r`;
  const wyse: Record<string, string> = {
    up: '\x0b', down: kind === 'tvi925' ? '\x16' : '\x0a', right: '\x0c', left: '\x08', home: '\x1e',
    bs: '\x08', del: '\x1bW', ins: '\x1bQ', pgup: '\x1bJ', pgdn: '\x1bK', end: '\x1bT',
  };
  return name && wyse[name] ? wyse[name] : data;
}

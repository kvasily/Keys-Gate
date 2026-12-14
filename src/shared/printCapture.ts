// Printer pass-through for host printing. A host can send ESC [ 5 i to start sending data to the
// local printer instead of the screen, and ESC [ 4 i to stop (printer controller mode). ESC [ ? 5 i
// and ESC [ ? 4 i turn auto print on and off: each line shown on screen is also printed.
// This filter takes the bytes off the connection, returns what should reach the screen, and
// hands finished print jobs to `onJob`. Pure, so it can be tested without a terminal.

const ESC = 0x1b;
const START = [ESC, 0x5b, 0x35, 0x69]; // ESC [ 5 i
const STOP = [ESC, 0x5b, 0x34, 0x69]; // ESC [ 4 i
const AUTO_ON = [ESC, 0x5b, 0x3f, 0x35, 0x69]; // ESC [ ? 5 i
const AUTO_OFF = [ESC, 0x5b, 0x3f, 0x34, 0x69]; // ESC [ ? 4 i
/** Jobs longer than this are cut, so a stuck host can't fill memory. */
export const MAX_JOB_BYTES = 8 * 1024 * 1024;

export class PrintCapture {
  private controller = false;
  private auto = false;
  private job: number[] = [];
  private autoLine: number[] = [];
  private autoJob: number[] = [];
  /** A possible control sequence split across two chunks. */
  private pending: number[] = [];

  constructor(private readonly onJob: (bytes: Uint8Array, kind: 'controller' | 'auto') => void, public enabled = true) {}

  get capturing(): boolean { return this.controller; }

  /** Returns the bytes to show on screen. */
  filter(data: Uint8Array): Uint8Array {
    if (!this.enabled && !this.controller && !this.auto) return data;
    const input = this.pending.length ? Uint8Array.from([...this.pending, ...data]) : data;
    this.pending = [];
    const screen: number[] = [];
    for (let i = 0; i < input.length; i++) {
      const b = input[i];
      if (b === ESC) {
        const m = this.match(input, i);
        if (m === 'partial') { this.pending = [...input.subarray(i)]; break; }
        if (m) {
          i += m.length - 1;
          this.command(m.seq);
          continue;
        }
      }
      if (this.controller) {
        if (this.job.length < MAX_JOB_BYTES) this.job.push(b);
        continue;
      }
      screen.push(b);
      if (this.auto) {
        this.autoLine.push(b);
        if (b === 0x0a) { this.autoJob.push(...this.autoLine); this.autoLine = []; }
      }
    }
    return Uint8Array.from(screen);
  }

  /** Ends any job in progress (e.g. when the connection closes) and prints what was captured. */
  flush(): void {
    if (this.controller) { this.controller = false; this.emit(this.job, 'controller'); this.job = []; }
    if (this.auto) this.endAuto();
    this.pending = [];
  }

  private match(input: Uint8Array, i: number): { seq: 'start' | 'stop' | 'auto-on' | 'auto-off'; length: number } | 'partial' | null {
    const seqs: [typeof START, 'start' | 'stop' | 'auto-on' | 'auto-off'][] = [[START, 'start'], [STOP, 'stop'], [AUTO_ON, 'auto-on'], [AUTO_OFF, 'auto-off']];
    let partial = false;
    for (const [s, name] of seqs) {
      let k = 0;
      while (k < s.length && i + k < input.length && input[i + k] === s[k]) k++;
      if (k === s.length) return { seq: name, length: s.length };
      if (i + k === input.length) partial = true;
    }
    return partial ? 'partial' : null;
  }

  private command(seq: 'start' | 'stop' | 'auto-on' | 'auto-off'): void {
    if (!this.enabled && seq !== 'stop' && seq !== 'auto-off') return;
    switch (seq) {
      case 'start': this.controller = true; this.job = []; return;
      case 'stop':
        if (this.controller) { this.controller = false; this.emit(this.job, 'controller'); this.job = []; }
        return;
      case 'auto-on': this.auto = true; this.autoLine = []; this.autoJob = []; return;
      case 'auto-off': if (this.auto) this.endAuto(); return;
    }
  }

  private endAuto(): void {
    this.auto = false;
    this.autoJob.push(...this.autoLine);
    this.emit(this.autoJob, 'auto');
    this.autoJob = [];
    this.autoLine = [];
  }

  private emit(bytes: number[], kind: 'controller' | 'auto'): void {
    if (bytes.length) this.onJob(Uint8Array.from(bytes), kind);
  }
}

/** Makes captured bytes printable text: escape sequences removed, form feeds become page breaks. */
export function printableText(bytes: Uint8Array): { pages: string[] } {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  // eslint-disable-next-line no-control-regex
  const pages = text.split('\f').map((p) => p.replace(/[\x00-\x08\x0b\x0e-\x1f\x7f]/g, ''));
  while (pages.length > 1 && !pages[pages.length - 1].trim()) pages.pop();
  return { pages };
}

// Paste preview and slow send: when to ask before pasting, and sending text a piece at a time
// with pauses, for hosts and consoles that drop characters when text arrives all at once.
// Pure functions with no Electron or DOM imports, so they can be unit-tested.

export interface PasteStats {
  lines: number;
  chars: number;
}

/** Lines and characters in pasted text. One trailing line break does not count as another line. */
export function pasteStats(text: string): PasteStats {
  const body = text.replace(/\r?\n$/, '');
  return { lines: body ? body.split(/\r\n|\r|\n/).length : text ? 1 : 0, chars: text.length };
}

export interface PasteConfirmPrefs {
  confirmMultilinePaste: boolean;
  /** Also ask when a paste holds at least this many characters (0 turns this off). */
  pasteConfirmChars: number;
}

/** Whether pasting this text should show the preview first. */
export function needsPasteConfirm(text: string, p: PasteConfirmPrefs): boolean {
  if (!p.confirmMultilinePaste) return false;
  const s = pasteStats(text);
  return s.lines > 1 || (p.pasteConfirmChars > 0 && s.chars >= p.pasteConfirmChars);
}

/** Line breaks become carriage returns, which is what pressing Enter sends. */
export function toTerminalText(text: string): string {
  return text.replace(/\r?\n/g, '\r');
}

export interface SlowSendOptions {
  /** Pause after each line, in milliseconds. */
  lineDelay: number;
  /** Pause after each character, in milliseconds (0 sends each line whole). */
  charDelay: number;
}

export const DEFAULT_SLOW_SEND: SlowSendOptions = { lineDelay: 200, charDelay: 0 };
export const MAX_PASTE_DELAY = 10000;

export function clampDelay(v: unknown, d: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_PASTE_DELAY) : d;
}

export interface SendStep {
  text: string;
  /** Pause after sending this piece. */
  wait: number;
  /** Line number (from 1) this piece belongs to. */
  line: number;
}

/**
 * Splits text into the pieces a slow send writes. Each line ends with a carriage return and is
 * followed by the line delay; with a character delay, a line goes out one character at a time.
 */
export function slowSendSteps(text: string, opts: SlowSendOptions): SendStep[] {
  const t = toTerminalText(text);
  const steps: SendStep[] = [];
  const lines = t.split('\r');
  lines.forEach((ln, i) => {
    const last = i === lines.length - 1;
    const piece = last ? ln : ln + '\r';
    if (!piece) return;
    const line = i + 1;
    if (opts.charDelay > 0) {
      const chars = Array.from(piece);
      chars.forEach((c, j) => steps.push({ text: c, line, wait: j === chars.length - 1 && !last ? Math.max(opts.lineDelay, opts.charDelay) : opts.charDelay }));
    } else {
      steps.push({ text: piece, line, wait: last ? 0 : opts.lineDelay });
    }
  });
  if (steps.length) steps[steps.length - 1].wait = 0;
  return steps;
}

export interface SlowSendHooks {
  /** Writes one piece; returning false stops the send (the session went away). */
  write(text: string): boolean;
  sleep(ms: number): Promise<void>;
  /** Called after each piece with the line reached and the total. */
  progress?(line: number, lines: number): void;
  cancelled(): boolean;
}

/** Sends text slowly. Resolves with true when everything was sent. */
export async function sendSlowly(text: string, opts: SlowSendOptions, hooks: SlowSendHooks): Promise<boolean> {
  const steps = slowSendSteps(text, opts);
  const lines = steps.length ? steps[steps.length - 1].line : 0;
  for (const s of steps) {
    if (hooks.cancelled()) return false;
    if (!hooks.write(s.text)) return false;
    hooks.progress?.(s.line, lines);
    if (s.wait > 0) await hooks.sleep(s.wait);
  }
  return !hooks.cancelled();
}

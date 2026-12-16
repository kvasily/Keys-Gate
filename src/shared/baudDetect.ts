// Finding a serial device's baud rate: the device's reply to a carriage return is read at each
// speed in turn. At the right speed it is clean text (a prompt, a login banner); at a wrong one the
// bytes arrive mis-framed and come out as nulls, high bytes and control characters.
import { COMMON_BAUD_RATES } from './types';

/** Speeds to try, most likely first, so the search usually ends early. Then the rest of the list. */
export const BAUD_PROBE_ORDER: number[] = (() => {
  const likely = [9600, 115200, 38400, 57600, 19200, 4800, 2400, 1200, 230400, 460800, 921600];
  return [...likely, ...COMMON_BAUD_RATES.filter((b) => !likely.includes(b))];
})();

/** A score this high is a clear answer: stop trying other speeds. */
export const CLEAR_SCORE = 0.9;
/** Below this, no speed gave readable text. */
export const MIN_SCORE = 0.6;

/**
 * How much a reply looks like text, from 0 (noise) to 1 (clean text). -1 when nothing came back.
 * Printable ASCII and line breaks count for it; nulls, bytes 0x80 and up and other control bytes
 * against it. A reply of only blank lines scores lower than one with words in it.
 */
export function scoreSerialReply(bytes: Uint8Array): number {
  if (!bytes.length) return -1;
  let good = 0;
  let letters = 0;
  for (const b of bytes) {
    if (b === 0x0d || b === 0x0a || b === 0x09 || (b >= 0x20 && b < 0x7f)) good++;
    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) || (b >= 0x30 && b <= 0x39) || b === 0x3e || b === 0x23 || b === 0x24 || b === 0x3a) letters++;
  }
  let score = good / bytes.length;
  // One or two stray bytes say little either way.
  if (bytes.length < 3) score *= 0.8;
  // Only spaces and line breaks: the speed may be right, but there is nothing to read.
  if (letters === 0) score *= 0.7;
  return Math.round(score * 1000) / 1000;
}

export interface BaudTry { baudRate: number; score: number; bytes: number; sample: string }
export interface BaudSearch { baudRate: number | null; tries: BaudTry[]; error?: string }

/** The best speed from the tries, or null when none gave readable text. Ties go to the earlier try. */
export function pickBaud(tries: BaudTry[]): number | null {
  let best: BaudTry | null = null;
  for (const t of tries) if (t.score >= MIN_SCORE && (!best || t.score > best.score)) best = t;
  return best?.baudRate ?? null;
}

/** A short, readable piece of the reply, for showing what was seen. */
export function replySample(bytes: Uint8Array): string {
  const text = Array.from(bytes, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : b === 0x0a || b === 0x0d ? ' ' : '·')).join('');
  return text.replace(/\s+/g, ' ').trim().slice(-60);
}

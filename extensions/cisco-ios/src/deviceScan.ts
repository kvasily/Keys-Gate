// "Learn Commands from This Device": what the device in the tab says it accepts, read from its own
// "?" help in each mode. The device's help text is kept on this computer only, never shipped.
// This file reads the device's answers; deviceScanUi.ts talks to the device. No DOM here.
import { parseIosLine, type IosMode } from './iosHelp';
import { terminalLines } from './runConfig';

export interface DeviceEntry {
  /** The keyword or argument, such as "access-list", "<1-99>" or "<cr>". */
  word: string;
  /** The device's own one-line description (may be empty). */
  text: string;
}

export interface ModeScan {
  /** What "?" lists at the mode's prompt. */
  top: DeviceEntry[];
  /** What "<word> ?" lists, for the few words worth a second look (show, ip, switchport...). */
  sub: Record<string, DeviceEntry[]>;
}

export interface DeviceScan {
  /** Model and IOS version, which decide the commands; the same for every device of a kind. */
  key: string;
  hostname: string;
  model: string;
  version: string;
  /** ISO time of the scan. */
  scannedAt: string;
  modes: Partial<Record<IosMode, ModeScan>>;
  /** Interface and router process used for those modes, for the record. */
  sample: { interface?: string; router?: string; line?: string };
}

/** Words whose sub-commands are also read, per mode, when the mode lists them. */
export const SECOND_LOOK: Partial<Record<IosMode, string[]>> = {
  user: ['show'],
  exec: ['show', 'debug', 'clear', 'copy'],
  global: ['ip', 'ipv6', 'spanning-tree', 'vlan', 'service', 'router'],
  interface: ['ip', 'ipv6', 'switchport', 'spanning-tree', 'channel-group'],
  line: ['transport', 'login'],
  router: ['network', 'passive-interface'],
};

/** Removes the clutter the device adds around a list, keeping only its lines. */
const isPromptLine = (line: string) => {
  const p = parseIosLine(line);
  return !!(p.mode && p.prompt);
};

/**
 * Reads what "?" printed. Entries are indented keywords followed by their description; a
 * description that wraps continues on lines indented to the description's column.
 */
export function parseHelpList(lines: string[]): DeviceEntry[] {
  const out: DeviceEntry[] = [];
  let descCol = -1;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || isPromptLine(line)) { descCol = -1; continue; }
    if (/^\S.*:$/.test(line) || /^%/.test(line.trim())) { descCol = -1; continue; } // "Exec commands:" or an error
    const indent = line.length - line.trimStart().length;
    const prev = out[out.length - 1];
    if (prev && descCol > 0 && indent >= descCol - 1) { prev.text = `${prev.text} ${line.trim()}`.trim(); continue; }
    const m = /^(\s{0,6})(\S+)(?:(\s{2,})(.*))?$/.exec(line);
    if (!m || m[1].length === 0 && !/^[<A-Za-z0-9]/.test(m[2])) { descCol = -1; continue; }
    out.push({ word: m[2], text: (m[4] ?? '').trim() });
    descCol = m[4] !== undefined ? m[1].length + m[2].length + m[3].length : -1;
  }
  // The same word twice means the list was read twice (a repaint): keep the first.
  const seen = new Set<string>();
  return out.filter((e) => !seen.has(e.word) && seen.add(e.word));
}

/** Whether the device is back at a prompt after what we typed (the first line is our own echo). */
export function backAtPrompt(raw: string): boolean {
  const lines = terminalLines(raw);
  let last = lines.length - 1;
  while (last > 0 && !lines[last].trim()) last--;
  return last > 0 && isPromptLine(lines[last]);
}

/** The lines a command or "?" printed: without our echo and the prompt at the end. */
export function answerLines(raw: string): string[] {
  const lines = terminalLines(raw);
  let last = lines.length - 1;
  while (last > 0 && !lines[last].trim()) last--;
  if (last > 0 && isPromptLine(lines[last])) last--;
  return lines.slice(1, last + 1);
}

/** The first physical interface in "show ip interface brief" (to read interface mode). */
export function firstInterface(lines: string[]): string | undefined {
  for (const l of lines) {
    const m = /^((?:Fast|Gigabit|TenGigabit|TwentyFiveGig|Forty|Hundred)?Ethernet\d\S*|Serial\d\S*)\s/i.exec(l.trim());
    if (m && !m[1].includes('.')) return m[1];
  }
  return undefined;
}

/** A routing process that already exists, such as "router ospf 1", from the running config. */
export function existingRouter(lines: string[]): string | undefined {
  for (const l of lines) {
    const m = /^router\s+(ospf|eigrp|rip|bgp)(\s+\S+)?\s*$/i.exec(l.trim());
    if (m) return m[0].trim();
  }
  return undefined;
}

/** Model and version from "show version". */
export function deviceIdentity(lines: string[]): { model: string; version: string } {
  const text = lines.join('\n');
  const version = /Version\s+([\w.()\-:]+)/.exec(text)?.[1]?.replace(/,$/, '') ?? '';
  const model = /^[Cc]isco\s+(\S+)\s.*(?:processor|bytes of memory)/m.exec(text)?.[1]
    ?? /^Model number\s*:\s*(\S+)/mi.exec(text)?.[1]
    ?? /^[Cc]isco\s+(\S+)\s+\(/m.exec(text)?.[1] ?? '';
  return { model, version };
}

export const scanKey = (model: string, version: string) => `${model || 'unknown'}|${version || 'unknown'}`;

export interface ScanHit {
  mode: IosMode;
  /** The command as typed: "show ip" for a second-level entry, or the word itself. */
  command: string;
  text: string;
}

/** Every command the scan found, optionally for one mode only. */
export function scanEntries(scan: DeviceScan, mode?: IosMode): ScanHit[] {
  const out: ScanHit[] = [];
  for (const [m, ms] of Object.entries(scan.modes) as [IosMode, ModeScan][]) {
    if (mode && m !== mode) continue;
    for (const e of ms.top) if (e.word !== '<cr>') out.push({ mode: m, command: e.word, text: e.text });
    for (const [word, list] of Object.entries(ms.sub)) {
      for (const e of list) if (e.word !== '<cr>') out.push({ mode: m, command: `${word} ${e.word}`, text: e.text });
    }
  }
  return out;
}

/** Commands from the scan that match every word of the query (in the command or its text). */
export function searchScan(scan: DeviceScan, query: string, mode?: IosMode): ScanHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored = scanEntries(scan, mode).map((hit) => {
    const cmd = hit.command.toLowerCase();
    const text = hit.text.toLowerCase();
    let score = 0;
    const parts = cmd.split(' ');
    for (const [i, w] of words.entries()) {
      if (parts[i]?.startsWith(w)) score += 3; // typed like an abbreviation: "sh ip"
      else if (cmd.includes(w)) score += 2;
      else if (text.includes(w)) score += 1;
      else return { hit, score: 0 };
    }
    return { hit, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.hit.command.localeCompare(b.hit.command)).map((s) => s.hit);
}

/** Keeps the saved scans small: the newest few kinds of device. */
export function keepNewest(scans: DeviceScan[], max = 6): DeviceScan[] {
  return [...scans].sort((a, b) => b.scannedAt.localeCompare(a.scannedAt)).slice(0, max);
}

// Keyboard, mouse and bell behaviour, key mappings, tab groups, send targets and workspaces.
// Pure types and functions, shared by the main process and the UI.
import type { MenuAction } from './api';
import type { SessionConfig } from './types';
import { DEFAULT_SLOW_SEND, clampDelay } from './pasteSend';

// ---------- terminal behaviour ----------

export type RightClickAction = 'paste-or-copy' | 'menu' | 'paste';
export type BellStyle = 'none' | 'visual' | 'sound' | 'both';
export type CursorStyle = 'block' | 'underline' | 'bar';

export interface TerminalBehavior {
  /** Alt+key sends Escape then the key (for Emacs and readline); Alt menu shortcuts are turned off. */
  altSendsMeta: boolean;
  copyOnSelect: boolean;
  rightClick: RightClickAction;
  middleClickPaste: boolean;
  /** Characters that end a word when double-clicking to select. */
  wordSeparators: string;
  bell: BellStyle;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  /** Ask before pasting text with more than one line. */
  confirmMultilinePaste: boolean;
  /** Also preview a paste of at least this many characters on one line (0 turns it off). */
  pasteConfirmChars: number;
  /** Slow send pauses, in milliseconds, remembered from the paste preview. */
  pasteLineDelay: number;
  pasteCharDelay: number;
  /** The paste preview offers Send Slowly first (last choice made there). */
  pasteSlowly: boolean;
  /** Let the host print through ESC [ 5 i ... ESC [ 4 i (each job opens the print dialog). */
  hostPrinting: boolean;
  /** Screen reader support: output is mirrored to an accessible text area the reader follows. */
  screenReader: boolean;
  /** Let the host switch between 80 and 132 columns (DECCOLM); the font shrinks to fit when needed. */
  hostColumnSwitch: boolean;
  /** Address used by Search the Web; %s is replaced by the selected text. */
  webSearchUrl: string;
}

export const DEFAULT_WEB_SEARCH = 'https://duckduckgo.com/?q=%s';

/** The search address for some selected text, or null when the template isn't an http(s) address. */
export function webSearchLink(template: string, text: string): string | null {
  const t = (template || DEFAULT_WEB_SEARCH).trim();
  if (!/^https?:\/\/[^\s]+$/i.test(t)) return null;
  const q = encodeURIComponent(text.replace(/\s+/g, ' ').trim().slice(0, 500));
  return t.includes('%s') ? t.split('%s').join(q) : t + q;
}

/**
 * Font size that fits `want` columns where `fitCols` fit at `font`, rounded down to half points.
 * Unchanged when they already fit.
 */
export function fontForColumns(font: number, fitCols: number, want: number): number {
  if (fitCols >= want || fitCols <= 0) return font;
  return Math.max(4, Math.floor((font * fitCols) / want * 2) / 2);
}

export const DEFAULT_BEHAVIOR: TerminalBehavior = {
  altSendsMeta: false,
  copyOnSelect: false,
  rightClick: 'paste-or-copy',
  middleClickPaste: true,
  wordSeparators: ' ()[]{}\',"`;:|<>',
  bell: 'visual',
  cursorStyle: 'block',
  cursorBlink: true,
  confirmMultilinePaste: true,
  pasteConfirmChars: 1000,
  pasteLineDelay: DEFAULT_SLOW_SEND.lineDelay,
  pasteCharDelay: DEFAULT_SLOW_SEND.charDelay,
  pasteSlowly: false,
  hostPrinting: true,
  screenReader: false,
  hostColumnSwitch: true,
  webSearchUrl: DEFAULT_WEB_SEARCH,
};

function clampChars(v: unknown, d: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 1_000_000) : d;
}

export function normaliseBehavior(raw: unknown): TerminalBehavior {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<TerminalBehavior>;
  const pick = <T>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);
  return {
    altSendsMeta: typeof r.altSendsMeta === 'boolean' ? r.altSendsMeta : DEFAULT_BEHAVIOR.altSendsMeta,
    copyOnSelect: typeof r.copyOnSelect === 'boolean' ? r.copyOnSelect : DEFAULT_BEHAVIOR.copyOnSelect,
    rightClick: pick(r.rightClick, ['paste-or-copy', 'menu', 'paste'] as const, DEFAULT_BEHAVIOR.rightClick),
    middleClickPaste: typeof r.middleClickPaste === 'boolean' ? r.middleClickPaste : DEFAULT_BEHAVIOR.middleClickPaste,
    wordSeparators: typeof r.wordSeparators === 'string' ? r.wordSeparators : DEFAULT_BEHAVIOR.wordSeparators,
    bell: pick(r.bell, ['none', 'visual', 'sound', 'both'] as const, DEFAULT_BEHAVIOR.bell),
    cursorStyle: pick(r.cursorStyle, ['block', 'underline', 'bar'] as const, DEFAULT_BEHAVIOR.cursorStyle),
    cursorBlink: typeof r.cursorBlink === 'boolean' ? r.cursorBlink : DEFAULT_BEHAVIOR.cursorBlink,
    confirmMultilinePaste: typeof r.confirmMultilinePaste === 'boolean' ? r.confirmMultilinePaste : DEFAULT_BEHAVIOR.confirmMultilinePaste,
    pasteConfirmChars: clampChars(r.pasteConfirmChars, DEFAULT_BEHAVIOR.pasteConfirmChars),
    pasteLineDelay: clampDelay(r.pasteLineDelay, DEFAULT_BEHAVIOR.pasteLineDelay),
    pasteCharDelay: clampDelay(r.pasteCharDelay, DEFAULT_BEHAVIOR.pasteCharDelay),
    pasteSlowly: typeof r.pasteSlowly === 'boolean' ? r.pasteSlowly : DEFAULT_BEHAVIOR.pasteSlowly,
    hostPrinting: typeof r.hostPrinting === 'boolean' ? r.hostPrinting : DEFAULT_BEHAVIOR.hostPrinting,
    screenReader: typeof r.screenReader === 'boolean' ? r.screenReader : DEFAULT_BEHAVIOR.screenReader,
    hostColumnSwitch: typeof r.hostColumnSwitch === 'boolean' ? r.hostColumnSwitch : DEFAULT_BEHAVIOR.hostColumnSwitch,
    webSearchUrl: typeof r.webSearchUrl === 'string' && webSearchLink(r.webSearchUrl, 'x') ? r.webSearchUrl : DEFAULT_BEHAVIOR.webSearchUrl,
  };
}

// ---------- key mapping ----------

export interface KeyMapping {
  id: string;
  /** Normalised combination, e.g. "Ctrl+Shift+F5" (see keyCombo). */
  key: string;
  kind: 'send' | 'action';
  /** For 'send': text with \r \n \t \e \\ \xHH escapes. */
  text?: string;
  action?: MenuAction;
}

/** App actions a key can run. */
export const MAPPABLE_ACTIONS: { action: MenuAction; label: string }[] = [
  { action: 'quick-connect', label: 'Quick Connect' },
  { action: 'search-web', label: 'Search the web for the selection' },
  { action: 'toggle-132-columns', label: '80 / 132 columns' },
  { action: 'new-local-shell', label: 'New local shell' },
  { action: 'reconnect', label: 'Reconnect' },
  { action: 'duplicate-tab', label: 'Clone session' },
  { action: 'close-tab', label: 'Close tab' },
  { action: 'next-tab', label: 'Next tab' },
  { action: 'prev-tab', label: 'Previous tab' },
  { action: 'copy', label: 'Copy' },
  { action: 'paste', label: 'Paste' },
  { action: 'clear-scrollback', label: 'Clear scrollback' },
  { action: 'find', label: 'Find' },
  { action: 'open-sftp', label: 'Open SFTP tab' },
  { action: 'toggle-logging', label: 'Start or stop logging' },
  { action: 'toggle-command-window', label: 'Command window' },
  { action: 'run-script', label: 'Run script' },
];

export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * Turns a key event into a stable name like "Ctrl+Alt+K" or "Shift+F5". Letters use the
 * physical key (code) so Shift and keyboard layout do not change the name. Returns null for
 * a lone modifier.
 */
export function keyCombo(e: KeyLike): string | null {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'OS'].includes(e.key)) return null;
  let name: string;
  if (e.code && /^Key[A-Z]$/.test(e.code)) name = e.code.slice(3);
  else if (e.code && /^Digit\d$/.test(e.code)) name = e.code.slice(5);
  else if (e.code && /^Numpad/.test(e.code)) name = e.code;
  else if (e.key === ' ') name = 'Space';
  else if (e.key.length === 1) name = e.key.toUpperCase();
  else name = e.key;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Meta'].filter(Boolean);
  return [...mods, name].join('+');
}

export function findMapping(mappings: KeyMapping[], e: KeyLike): KeyMapping | undefined {
  const combo = keyCombo(e);
  return combo ? mappings.find((m) => m.key === combo) : undefined;
}

/** Ready-made mappings users often want, offered as one-click additions. */
export const KEYMAP_PRESETS: { label: string; mapping: Omit<KeyMapping, 'id'> }[] = [
  { label: 'Backspace sends Ctrl+H (some network gear)', mapping: { key: 'Backspace', kind: 'send', text: '\\x08' } },
  { label: 'Shift+Insert pastes', mapping: { key: 'Shift+Insert', kind: 'action', action: 'paste' } },
  { label: 'Ctrl+Insert copies', mapping: { key: 'Ctrl+Insert', kind: 'action', action: 'copy' } },
  { label: 'Ctrl+Break sends a break (Ctrl+C)', mapping: { key: 'Ctrl+Pause', kind: 'send', text: '\\x03' } },
  { label: 'Delete sends DEL (0x7F) instead of ESC [3~', mapping: { key: 'Delete', kind: 'send', text: '\\x7f' } },
  { label: 'Home sends ESC [1~ (VT220 Find)', mapping: { key: 'Home', kind: 'send', text: '\\x1b[1~' } },
  { label: 'End sends ESC [4~ (VT220 Select)', mapping: { key: 'End', kind: 'send', text: '\\x1b[4~' } },
  { label: 'Ctrl+Shift+C copies', mapping: { key: 'Ctrl+Shift+C', kind: 'action', action: 'copy' } },
  { label: 'Ctrl+Shift+V pastes', mapping: { key: 'Ctrl+Shift+V', kind: 'action', action: 'paste' } },
];

// ---------- tab groups and send targets ----------

/** Original palette for tab group markers. */
export const GROUP_COLORS = ['#e3b341', '#c678dd', '#5aa2e8', '#e06c6c', '#98c379', '#d19a66', '#56b6c2', '#4cc3b5'];

export function groupColor(name: string, all: string[]): string {
  const i = all.indexOf(name);
  return GROUP_COLORS[(i < 0 ? 0 : i) % GROUP_COLORS.length];
}

/** 'current' | 'all' | 'visible' | 'group:<name>' */
export type SendTargetSpec = string;

export interface TabState {
  id: string;
  connected: boolean;
  active: boolean;
  visible: boolean;
  group?: string;
}

/** Which tabs a send goes to. Only connected terminals ever receive text. */
export function resolveTargets(tabs: TabState[], target: SendTargetSpec): string[] {
  const live = tabs.filter((t) => t.connected);
  if (target === 'all') return live.map((t) => t.id);
  if (target === 'visible') return live.filter((t) => t.visible).map((t) => t.id);
  if (target.startsWith('group:')) {
    const g = target.slice(6);
    return live.filter((t) => t.group === g).map((t) => t.id);
  }
  return live.filter((t) => t.active).map((t) => t.id);
}

export function describeTarget(target: SendTargetSpec): string {
  if (target === 'all') return 'all sessions';
  if (target === 'visible') return 'visible sessions';
  if (target.startsWith('group:')) return `group ${target.slice(6)}`;
  return 'the active session';
}

// ---------- workspaces ----------

export interface WorkspaceTab {
  kind: 'terminal' | 'sftp';
  /** A saved session; used when it still exists. */
  sessionId?: string;
  /** A copy for sessions that were never saved (Quick Connect, local shells). Secrets removed. */
  session?: SessionConfig;
  title?: string;
  group?: string;
  /** false: the tab was open beside a split screen, not in it. */
  tiled?: boolean;
  /** Tabs with the same number share a pane of the split screen. */
  pane?: number;
  /** The tab its pane was showing. */
  front?: boolean;
}

export interface Workspace {
  id: string;
  name: string;
  layout: string;
  activeIndex: number;
  tabs: WorkspaceTab[];
  savedAt: string;
}

/** Picks the session to open for a workspace tab, preferring the saved one. */
export function workspaceSession(tab: WorkspaceTab, saved: SessionConfig[]): SessionConfig | undefined {
  return (tab.sessionId && saved.find((s) => s.id === tab.sessionId)) || tab.session;
}

/** A session without any saved secret: password, proxy password, secret logon steps. */
export function stripSecrets(s: SessionConfig): SessionConfig {
  return {
    ...s,
    encryptedPassword: undefined,
    proxy: s.proxy ? { ...s.proxy, encryptedPassword: undefined } : undefined,
    logonActions: s.logonActions?.map((a) => (a.encryptedSend ? { expect: a.expect, send: a.send } : a)),
  };
}

export function parseWorkspaces(raw: unknown): Workspace[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((w): w is Workspace => !!w && typeof w === 'object' && typeof w.id === 'string' && typeof w.name === 'string' && Array.isArray(w.tabs));
}

/** Reads a line or letter spacing field: clamped to [min, max]; undefined when it is the default. */
export function spacingValue(text: string, min: number, max: number, dflt: number): number | undefined {
  const n = Number(text);
  if (!text.trim() || !Number.isFinite(n)) return undefined;
  const v = Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
  return v === dflt ? undefined : v;
}

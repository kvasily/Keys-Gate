// Pure logic for logging, keyword highlighting and button bar text.
import { larpSpeed } from './larp';
import { normaliseCommands } from './sessionTools';
import { DEFAULT_CUSTOMIZATION, normaliseCustomization } from './customMenu';
import { clampBrightness, normaliseSchemes, type ColorScheme } from './themes';
import { DEFAULT_BEHAVIOR, normaliseBehavior, type KeyMapping, type TerminalBehavior } from './terminalPrefs';
import { DEFAULT_PASSWORD_VAULT, normalisePasswordVault, type PasswordVaultSettings } from './passwordVault';

export interface LogOptions {
  auto: boolean; // start logging when the session connects
  pathTemplate: string; // supports %S %H %Y %M %D %h %m %s
  mode: 'plain' | 'raw'; // plain strips escape sequences
  timestamps: boolean; // plain mode only: prefix each line with the time
  /** Add to an existing file (true) or start it afresh (false). */
  append?: boolean;
  /** Written when logging starts / stops. Supports %S %H %Y %M %D %h %m %s, \n for new lines. */
  header?: string;
  footer?: string;
  /** Plain mode: text put before every line, with the same codes. Replaces the plain timestamp. */
  linePrefix?: string;
  /** Start a new file at midnight (the file name should include the date). */
  newFileDaily?: boolean;
}

export const DEFAULT_LOG_HEADER = '===== %S (%H) log started %Y-%M-%D %h:%m:%s =====\\n';
export const DEFAULT_LOG_FOOTER = '===== log stopped %Y-%M-%D %h:%m:%s =====\\n';

/** Expands log header, footer and line prefix codes: %S session, %H host, %Y %M %D date, %h %m %s time, %% and \n. */
export function expandLogText(template: string, sessionName: string, host: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const map: Record<string, string> = {
    S: sessionName, H: host, Y: String(now.getFullYear()), M: pad(now.getMonth() + 1), D: pad(now.getDate()),
    h: pad(now.getHours()), m: pad(now.getMinutes()), s: pad(now.getSeconds()), '%': '%',
  };
  return template.replace(/%([SHYMDhms%])/g, (_m, k: string) => map[k]).replace(/\\n/g, '\n');
}

/** Puts a prefix (made fresh for each line, so times are current) at the start of every line. */
export class LinePrefixer {
  private atLineStart = true;

  constructor(private readonly prefix: () => string) {}

  push(text: string): string {
    let out = '';
    for (const ch of text) {
      if (this.atLineStart) { out += this.prefix(); this.atLineStart = false; }
      out += ch;
      if (ch === '\n') this.atLineStart = true;
    }
    return out;
  }
}

export const DEFAULT_LOG: LogOptions = {
  auto: false,
  pathTemplate: '%S-%Y%M%D-%h%m%s.log',
  mode: 'plain',
  timestamps: false,
  append: true,
  header: DEFAULT_LOG_HEADER,
  footer: '',
  linePrefix: '',
  newFileDaily: false,
};

export interface KeywordRule {
  id: string;
  pattern: string;
  regex: boolean;
  caseSensitive: boolean;
  color: string; // #rrggbb
  enabled: boolean;
}

/** 'current' | 'all' | 'visible' | 'group:<name>' (see terminalPrefs.resolveTargets) */
export type ButtonTarget = string;

export interface ButtonDef {
  id: string;
  label: string;
  text: string; // with escapes: \r \n \t \e \\ \xHH
  target: ButtonTarget;
  /** When set, the button runs this script file in the active tab instead of sending text. */
  script?: string;
  /** Arguments for the script, split like a command line ("quoted words" stay together). */
  scriptArgs?: string;
}

/** Splits a command-line style string into words; double or single quotes group words. */
export function splitArgs(line: string | undefined): string[] {
  const out: string[] = [];
  if (!line) return out;
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) cur += line[++i];
      else cur += c;
    } else if (c === '"' || c === "'") { quote = c; has = true; }
    else if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; }
    else { cur += c; has = true; }
  }
  if (cur || has) out.push(cur);
  return out;
}

export interface AppSettings {
  version: 1;
  buttons: ButtonDef[];
  keywords: KeywordRule[];
  showButtonBar: boolean;
  showCommandWindow: boolean;
  commandSendToAll: boolean;
  terminalScheme: string;
  uiTheme: 'dark' | 'light' | 'system';
  /** Brightness of the app around the terminal, in percent (50-150, 100 as made). */
  appBrightness?: number;
  /** Brightness of the terminal screen, in percent (50-150, 100 as made). */
  terminalBrightness?: number;
  /** Show the color key under the terminal for schemes that have one (on unless turned off). */
  showColorKey?: boolean;
  /** Key’s Ampersand: draw "&" as the app's own mark outside terminals (off unless turned on). */
  keysAmpersand?: boolean;
  /** How long to remember key passphrases: minutes, 0 until the app closes, -1 never. */
  passphraseCacheMinutes: number;
  behavior: TerminalBehavior;
  keymap: KeyMapping[];
  /** Where the command window sends: 'current' | 'all' | 'visible' | 'group:<name>' */
  commandTarget: string;
  /** Reopen the tabs that were open when the app last closed. */
  restoreTabs: boolean;
  /** Look for a new release when the app starts. Unset until the installer or the first start asks. */
  checkUpdates?: boolean;
  /** Offer newer versions of installed extensions when the app checks for updates by itself (on unless turned off). Check for Updates always lists them. */
  offerExtensionUpdates?: boolean;
  /** Interface language; "auto" (or unset) follows the system. */
  language?: import('./i18n').LanguageSetting;
  /** Show an icon in the system tray with saved sessions; the app keeps running there when the window closes. */
  trayIcon?: boolean;
  /** Lock the app after this many minutes without keyboard or mouse use; 0 is off. */
  autoLockMinutes?: number;
  /** Ask for the lock (or master) password before showing anything when the app starts. */
  appLockOnStart?: boolean;
  /** Lock the app when the computer's screen locks or it goes to sleep. */
  appLockOnSleep?: boolean;
  transfer: TransferSettings;
  /** Template that new sessions start from (host-specific fields are ignored). */
  defaultSession?: import('./types').SessionConfig;
  /** The command library (Tools > Command Manager). */
  commands: import('./sessionTools').SavedCommand[];
  /** The app's own SSH agent. */
  agent: AgentSettings;
  /** Custom menu, hidden toolbar buttons and kiosk mode. */
  custom: import('./customMenu').Customization;
  /** Color schemes the user made or customized. */
  customSchemes: ColorScheme[];
  /** How fast LARP Mode streams its made-up logs. */
  larpSpeed?: import('./larp').LarpSpeed;
  /** Password vault options and the file last opened. */
  passwordVault: PasswordVaultSettings;
  /** The shell the Local button opens; unset means the system's default shell. */
  localShell?: import('./types').ShellInfo;
}

/** Everything the Appearance dialog changes about how the window looks. */
export interface Appearance {
  scheme: string;
  ui: AppSettings['uiTheme'];
  appBrightness: number;
  terminalBrightness: number;
  colorKey: boolean;
  keysAmpersand: boolean;
}

export function appearanceOf(s: AppSettings): Appearance {
  return {
    scheme: s.terminalScheme, ui: s.uiTheme, appBrightness: clampBrightness(s.appBrightness),
    terminalBrightness: clampBrightness(s.terminalBrightness), colorKey: s.showColorKey !== false,
    keysAmpersand: s.keysAmpersand === true,
  };
}

export interface AgentSettings {
  /** auto: the app's agent when it holds keys, else the system agent. */
  mode: 'auto' | 'builtin' | 'system';
  /** Add a key to the app's agent after it is used to log in. */
  addOnLogin: boolean;
  /** Minutes a key stays in the agent; 0 until the app closes. */
  lifetimeMinutes: number;
  /** Ask before each use of a key. */
  confirm: boolean;
}

export const DEFAULT_AGENT: AgentSettings = { mode: 'auto', addOnLogin: false, lifetimeMinutes: 0, confirm: false };

export interface TransferSettings {
  /** Folder for files received by ZMODEM and YMODEM. Empty: the Downloads folder. */
  downloadDir: string;
  /** Start a ZMODEM transfer as soon as the remote side runs sz or rz. */
  zmodemAuto: boolean;
}

export const DEFAULT_TRANSFER: TransferSettings = { downloadDir: '', zmodemAuto: true };

/** The app lock options shown in Tools > App Lock. */
export interface AppLockOptions {
  /** Minutes without keyboard or mouse use before the app locks; 0 is off. */
  autoLockMinutes: number;
  onStart: boolean;
  onSleep: boolean;
}

export const AUTO_LOCK_CHOICES: [number, string][] = [[0, 'Off'], [5, 'After 5 minutes'], [10, 'After 10 minutes'], [15, 'After 15 minutes'], [30, 'After 30 minutes'], [60, 'After 1 hour']];

/**
 * Checks the App Lock form. Returns an error, or null when it can be saved.
 * `hasPassword`: a lock or master password exists already.
 */
export function checkAppLockForm(f: { hasPassword: boolean; next: string; again: string; options: AppLockOptions }): string | null {
  if (f.next || f.again) {
    if (f.next.length < 4) return 'Use at least 4 characters.';
    if (f.next !== f.again) return 'The two passwords are different.';
  }
  const wantsLock = f.options.onStart || f.options.onSleep || f.options.autoLockMinutes > 0;
  if (wantsLock && !f.hasPassword && !f.next) return 'Choose a password first. Without one there is nothing to unlock with.';
  return null;
}

export const DEFAULT_SETTINGS: AppSettings = {
  version: 1,
  buttons: [],
  keywords: [
    { id: 'kw-error', pattern: '\\b(error|failed|failure|fatal|denied)\\b', regex: true, caseSensitive: false, color: '#e06c6c', enabled: true },
    { id: 'kw-warn', pattern: '\\b(warn|warning|deprecated)\\b', regex: true, caseSensitive: false, color: '#e3b341', enabled: true },
    { id: 'kw-ok', pattern: '\\b(ok|success|succeeded|passed)\\b', regex: true, caseSensitive: false, color: '#4cc38a', enabled: true },
  ],
  showButtonBar: true,
  showCommandWindow: false,
  commandSendToAll: false,
  terminalScheme: 'slate',
  uiTheme: 'dark',
  passphraseCacheMinutes: 0,
  behavior: DEFAULT_BEHAVIOR,
  keymap: [],
  commandTarget: 'current',
  restoreTabs: false,
  transfer: DEFAULT_TRANSFER,
  commands: [],
  agent: DEFAULT_AGENT,
  custom: DEFAULT_CUSTOMIZATION,
  customSchemes: [],
  passwordVault: DEFAULT_PASSWORD_VAULT,
};

export function normaliseSettings(raw: unknown): AppSettings {
  const r = (raw ?? {}) as Partial<AppSettings>;
  return {
    ...DEFAULT_SETTINGS,
    ...r,
    version: 1,
    buttons: Array.isArray(r.buttons) ? r.buttons : [],
    keywords: Array.isArray(r.keywords) ? r.keywords : DEFAULT_SETTINGS.keywords,
    behavior: normaliseBehavior(r.behavior),
    keymap: Array.isArray(r.keymap) ? r.keymap.filter((m) => m && typeof m.key === 'string' && (m.kind === 'send' || m.kind === 'action')) : [],
    transfer: { ...DEFAULT_TRANSFER, ...(r.transfer ?? {}) },
    commands: normaliseCommands(r.commands),
    agent: normaliseAgent(r.agent),
    custom: normaliseCustomization(r.custom),
    customSchemes: normaliseSchemes(r.customSchemes),
    larpSpeed: larpSpeed(r.larpSpeed),
    passwordVault: normalisePasswordVault(r.passwordVault),
    localShell: normaliseShell(r.localShell),
    appBrightness: clampBrightness(r.appBrightness),
    terminalBrightness: clampBrightness(r.terminalBrightness),
    showColorKey: r.showColorKey !== false,
    keysAmpersand: r.keysAmpersand === true,
    // Older settings only had "send to all" on or off.
    commandTarget: typeof r.commandTarget === 'string' ? r.commandTarget : r.commandSendToAll ? 'all' : 'current',
  };
}

function normaliseShell(raw: unknown): import('./types').ShellInfo | undefined {
  const s = raw as Partial<import('./types').ShellInfo> | undefined;
  if (!s || typeof s.shell !== 'string' || !s.shell) return undefined;
  const env = s.env && typeof s.env === 'object' ? Object.fromEntries(Object.entries(s.env).filter(([, v]) => typeof v === 'string')) : undefined;
  return { name: typeof s.name === 'string' && s.name ? s.name : s.shell, shell: s.shell, args: Array.isArray(s.args) ? s.args.filter((a) => typeof a === 'string') : [], ...(env ? { env } : {}) };
}

function normaliseAgent(raw: unknown): AgentSettings {
  const a = (raw ?? {}) as Partial<AgentSettings>;
  return {
    mode: a.mode === 'builtin' || a.mode === 'system' ? a.mode : 'auto',
    addOnLogin: a.addOnLogin === true,
    lifetimeMinutes: Number.isFinite(a.lifetimeMinutes) && a.lifetimeMinutes! > 0 ? Math.floor(a.lifetimeMinutes!) : 0,
    confirm: a.confirm === true,
  };
}

/** Expands \r \n \t \e \\ and \xHH escapes in button text. */
export function unescapeSendText(s: string): string {
  return s.replace(/\\(x[0-9a-fA-F]{2}|[rnte\\])/g, (_m, c: string) => {
    switch (c[0]) {
      case 'r': return '\r';
      case 'n': return '\n';
      case 't': return '\t';
      case 'e': return '\x1b';
      case '\\': return '\\';
      default: return String.fromCharCode(parseInt(c.slice(1), 16));
    }
  });
}

/** Expands a log path template. %S session name (made file-safe), %H host, %Y%M%D date, %h%m%s time. */
export function expandLogPath(template: string, sessionName: string, host: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const safe = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').trim() || 'session';
  const map: Record<string, string> = {
    S: safe(sessionName), H: safe(host), Y: String(now.getFullYear()), M: pad(now.getMonth() + 1), D: pad(now.getDate()),
    h: pad(now.getHours()), m: pad(now.getMinutes()), s: pad(now.getSeconds()), '%': '%',
  };
  return template.replace(/%([SHYMDhms%])/g, (_m, k: string) => map[k]);
}

/**
 * Removes terminal escape sequences from a stream of text, keeping state between chunks.
 * Handles CSI, OSC (BEL or ST terminated), DCS/SOS/PM/APC strings and two-byte ESC sequences.
 * Carriage returns before newlines are dropped; lone CRs are kept out of the output.
 */
export class EscapeStripper {
  private state: 'text' | 'esc' | 'csi' | 'str' | 'str-esc' = 'text';

  push(input: string): string {
    let out = '';
    for (const ch of input) {
      const c = ch.charCodeAt(0);
      switch (this.state) {
        case 'text':
          if (c === 0x1b) this.state = 'esc';
          else if (c === 0x9b) this.state = 'csi';
          else if (ch === '\n' || ch === '\t' || c >= 0x20) out += ch === '\x7f' ? '' : ch;
          else if (ch === '\b') out = out.slice(0, -1);
          break;
        case 'esc':
          if (ch === '[') this.state = 'csi';
          else if (ch === ']' || ch === 'P' || ch === 'X' || ch === '^' || ch === '_') this.state = 'str';
          else if (c >= 0x20 && c <= 0x2f) this.state = 'esc'; // intermediate bytes, e.g. ESC ( B
          else this.state = 'text';
          break;
        case 'csi':
          if (c >= 0x40 && c <= 0x7e) this.state = 'text';
          break;
        case 'str':
          if (c === 0x07) this.state = 'text';
          else if (c === 0x1b) this.state = 'str-esc';
          break;
        case 'str-esc':
          this.state = ch === '\\' ? 'text' : 'str';
          break;
      }
    }
    return out;
  }
}

/** Adds a timestamp at the start of every line, remembering whether a line is open across chunks. */
export class LineStamper {
  private atLineStart = true;

  constructor(private readonly clock: () => Date = () => new Date()) {}

  push(text: string): string {
    let out = '';
    for (const ch of text) {
      if (this.atLineStart) {
        out += `[${stamp(this.clock())}] `;
        this.atLineStart = false;
      }
      out += ch;
      if (ch === '\n') this.atLineStart = true;
    }
    return out;
  }
}

function stamp(d: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export interface KeywordMatch {
  start: number;
  end: number; // exclusive
  color: string;
}

/** Compiles enabled rules once; invalid regexes are skipped. */
export function compileKeywords(rules: KeywordRule[]): { re: RegExp; color: string }[] {
  const out: { re: RegExp; color: string }[] = [];
  for (const r of rules) {
    if (!r.enabled || !r.pattern) continue;
    const source = r.regex ? r.pattern : r.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      out.push({ re: new RegExp(source, r.caseSensitive ? 'g' : 'gi'), color: r.color });
    } catch { /* invalid pattern: ignore */ }
  }
  return out;
}

/** Finds non-overlapping matches; earlier rules win where matches overlap. */
export function findKeywordMatches(line: string, compiled: { re: RegExp; color: string }[]): KeywordMatch[] {
  const taken: KeywordMatch[] = [];
  for (const { re, color } of compiled) {
    re.lastIndex = 0;
    for (let m = re.exec(line); m; m = re.exec(line)) {
      if (m[0].length === 0) { re.lastIndex++; continue; }
      const start = m.index, end = m.index + m[0].length;
      if (!taken.some((t) => start < t.end && end > t.start)) taken.push({ start, end, color });
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

/**
 * The answerback text with session variables filled in: %n session name, %h host, %u username,
 * %p port, %% a percent sign. Escapes such as \r are handled by unescapeSendText afterwards.
 */
export function expandAnswerback(text: string, s: { name: string; host: string; username?: string; port: number }): string {
  return text.replace(/%([nhup%])/g, (_m, c: string) =>
    c === 'n' ? s.name : c === 'h' ? s.host : c === 'u' ? (s.username ?? '') : c === 'p' ? String(s.port || '') : '%');
}

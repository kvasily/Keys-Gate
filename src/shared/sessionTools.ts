// Session-level helpers: the default session template, bulk edits, the connect bar parser,
// logon actions (wait for text, then send), and the saved command library. Pure, so testable.
import { DEFAULT_LOG, EscapeStripper, unescapeSendText } from './productivity';
import type { KeyMapping } from './terminalPrefs';
import { DEFAULT_PORTS, newSession, type Protocol, type SessionConfig } from './types';

// ---------- default session ----------

/** Fields that belong to one host and so never come from the default session. */
const PER_HOST: (keyof SessionConfig)[] = ['id', 'name', 'host', 'description', 'encryptedPassword', 'forwards', 'serial', 'local'];

/** The part of the default session that new sessions inherit. */
export function templateFields(template: SessionConfig | undefined): Partial<SessionConfig> {
  if (!template) return {};
  const out: Partial<SessionConfig> = structuredClone(template);
  for (const k of PER_HOST) delete out[k];
  return out;
}

/** A new session built on the default session; `partial` wins over the template. */
export function sessionFromTemplate(template: SessionConfig | undefined, partial: Partial<SessionConfig> & { id: string }): SessionConfig {
  const base = templateFields(template);
  const protocol = partial.protocol ?? base.protocol ?? 'ssh2';
  // Keep the template's port only when it is for the same protocol.
  const port = partial.port ?? (base.protocol === protocol && base.port ? base.port : DEFAULT_PORTS[protocol]);
  return newSession({
    ...base,
    ...partial,
    protocol,
    port,
    terminal: { ...(base.terminal ?? {}), ...(partial.terminal ?? {}) } as SessionConfig['terminal'],
  });
}

// ---------- bulk edit ----------

/** The settings that can be changed on many sessions at once. Only fields that are set are applied. */
export interface BulkPatch {
  username?: string;
  loginId?: string | null;
  privateKeyPath?: string | null;
  keepAliveSeconds?: number;
  agentForwarding?: boolean;
  x11?: boolean;
  reconnect?: boolean;
  logAuto?: boolean;
  jumpSessionId?: string | null;
  terminalType?: string;
  fontFamily?: string;
  fontSize?: number;
  scrollback?: number;
  scheme?: string | null;
}

export function applyBulk(s: SessionConfig, p: BulkPatch): SessionConfig {
  const out = structuredClone(s);
  const net = out.protocol === 'ssh2' || out.protocol === 'telnet' || out.protocol === 'rlogin';
  const ssh = out.protocol === 'ssh2';
  if (p.username !== undefined && net && out.protocol !== 'telnet') out.username = p.username;
  if (p.loginId !== undefined && net) out.loginId = p.loginId || undefined;
  if (p.privateKeyPath !== undefined && ssh) out.privateKeyPath = p.privateKeyPath || undefined;
  if (p.keepAliveSeconds !== undefined) out.keepAliveSeconds = Math.max(0, p.keepAliveSeconds);
  if (p.agentForwarding !== undefined && ssh) out.agentForwarding = p.agentForwarding;
  if (p.x11 !== undefined && ssh) out.x11 = { ...(out.x11 ?? {}), enabled: p.x11 };
  if (p.reconnect !== undefined && out.protocol !== 'local') out.reconnect = { maxAttempts: out.reconnect?.maxAttempts ?? 10, enabled: p.reconnect };
  if (p.logAuto !== undefined) out.logging = { ...DEFAULT_LOG, ...(out.logging ?? {}), auto: p.logAuto };
  if (p.jumpSessionId !== undefined && net && out.id !== p.jumpSessionId) {
    out.proxy = p.jumpSessionId ? { type: 'jump', jumpSessionId: p.jumpSessionId } : undefined;
  }
  if (p.terminalType !== undefined) out.terminal.terminalType = p.terminalType;
  if (p.fontFamily !== undefined) out.terminal.fontFamily = p.fontFamily;
  if (p.fontSize !== undefined) out.terminal.fontSize = p.fontSize;
  if (p.scrollback !== undefined) out.terminal.scrollback = p.scrollback;
  if (p.scheme !== undefined) out.terminal.scheme = p.scheme || undefined;
  return out;
}

// ---------- connect bar ----------

const SCHEMES: Record<string, Protocol> = { ssh: 'ssh2', ssh2: 'ssh2', telnet: 'telnet', telnets: 'telnet', rlogin: 'rlogin', raw: 'raw', rdp: 'rdp', tn3270: 'tn3270', tn3270s: 'tn3270', ftp: 'ftp', ftps: 'ftp', ftpes: 'ftp' };
/** telnets:// is Telnet over TLS, normally on port 992. */
const TLS_SCHEMES: Record<string, number> = { telnets: 992, tn3270s: 992, ftps: 990, ftpes: 21 };

export interface ConnectTarget {
  protocol: Protocol;
  host: string;
  port: number;
  username: string;
  tls?: import('./types').TlsOptions;
  /** ftps:// is implicit FTPS (port 990); ftpes:// is explicit (AUTH TLS on port 21). */
  ftp?: { implicit?: boolean };
}

/**
 * Parses what was typed in the connect bar: "host", "user@host", "host:2222", "user@[::1]:22",
 * "ssh://user@host:22", "telnet://host", "telnet host 23", "ssh -p 2222 user@host".
 */
export function parseConnectTarget(input: string): ConnectTarget | null {
  let text = input.trim();
  if (!text) return null;
  let protocol: Protocol = 'ssh2';
  let port: number | undefined;
  let username = '';
  let tlsPort: number | undefined;
  const url = /^([a-z0-9]+):\/\/(.*)$/i.exec(text);
  if (url) {
    const p = SCHEMES[url[1].toLowerCase()];
    if (!p) return null;
    protocol = p;
    tlsPort = TLS_SCHEMES[url[1].toLowerCase()];
    text = url[2].replace(/\/.*$/, '');
  } else {
    const words = text.split(/\s+/);
    const cmd = SCHEMES[words[0].toLowerCase()];
    if (cmd && words.length > 1) {
      protocol = cmd;
      tlsPort = TLS_SCHEMES[words[0].toLowerCase()];
      const rest: string[] = [];
      for (let i = 1; i < words.length; i++) {
        if (words[i] === '-p' && protocol === 'ssh2') port = Number(words[++i]);
        else if (words[i] === '-l') username = words[++i] ?? '';
        else rest.push(words[i]);
      }
      // "telnet host 23"
      if (rest.length === 2 && /^\d+$/.test(rest[1])) { port = Number(rest[1]); rest.pop(); }
      if (rest.length !== 1) return null;
      text = rest[0];
    } else if (words.length > 1) {
      return null;
    }
  }
  const at = text.lastIndexOf('@');
  if (at >= 0) { username = decodeURIComponent(text.slice(0, at)); text = text.slice(at + 1); }
  let host = text;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (v6) { host = v6[1]; if (v6[2]) port = Number(v6[2]); }
  else {
    const hp = /^([^:]+):(\d+)$/.exec(text);
    if (hp) { host = hp[1]; port = Number(hp[2]); }
  }
  if (!host || !/^[A-Za-z0-9._:%-]+$/.test(host)) return null;
  const finalPort = port ?? tlsPort ?? DEFAULT_PORTS[protocol];
  if (!Number.isInteger(finalPort) || finalPort < 1 || finalPort > 65535) return null;
  const out: ConnectTarget = { protocol, host, port: finalPort, username };
  if (tlsPort) out.tls = { enabled: true };
  if (protocol === 'ftp' && tlsPort === 990) out.ftp = { implicit: true };
  return out;
}

/** Saved sessions matching connect bar text: name, host or folder words, best first. */
export function searchSessions(sessions: SessionConfig[], query: string, limit = 8): SessionConfig[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored: [number, SessionConfig][] = [];
  for (const s of sessions) {
    const name = s.name.toLowerCase();
    const host = s.host.toLowerCase();
    let score = -1;
    if (name === q) score = 100;
    else if (name.startsWith(q)) score = 80;
    else if (host.startsWith(q)) score = 70;
    else if (name.includes(q)) score = 50;
    else if (host.includes(q) || `${s.username}@${s.host}`.toLowerCase().includes(q)) score = 40;
    else if (fuzzyScore(q, name) > 0) score = 10 + fuzzyScore(q, name);
    if (score >= 0) scored.push([score, s]);
  }
  return scored.sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).slice(0, limit).map(([, s]) => s);
}

/** Letters of the query in order inside the text: higher for tighter matches, 0 for none. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase(), t = text.toLowerCase();
  let ti = 0, gaps = 0, last = -1;
  for (const c of q) {
    const i = t.indexOf(c, ti);
    if (i < 0) return 0;
    if (last >= 0) gaps += i - last - 1;
    last = i;
    ti = i + 1;
  }
  return Math.max(1, 30 - gaps);
}

// ---------- logon actions ----------

/** One step after connecting: wait until `expect` appears (empty: don't wait), then send. */
export interface LogonAction {
  expect: string;
  /** Text with \r \n \t \e \xHH escapes. */
  send?: string;
  /** A secret to send instead (e.g. a password), encrypted with the OS keychain, base64. */
  encryptedSend?: string;
}

export const LOGON_STEP_TIMEOUT_MS = 30_000;

export interface LogonCallbacks {
  send(text: string): void;
  decrypt(encrypted: string): string | null;
  /** Called once: with no error when all steps ran, or with why it stopped. */
  done(error?: string): void;
}

/**
 * Runs a session's logon actions against its output. Matching ignores escape sequences and
 * looks only at text that arrived after the previous step.
 */
export class LogonRunner {
  private step = 0;
  private seen = '';
  private stripper = new EscapeStripper();
  private decoder = new TextDecoder();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private finished = false;

  constructor(private readonly actions: LogonAction[], private readonly cb: LogonCallbacks, private readonly timeoutMs = LOGON_STEP_TIMEOUT_MS) {}

  start(): void {
    this.advance();
  }

  get running(): boolean {
    return !this.finished;
  }

  feed(data: Uint8Array): void {
    if (this.finished) return;
    this.seen = (this.seen + this.stripper.push(this.decoder.decode(data, { stream: true }))).slice(-8192);
    this.advance();
  }

  stop(reason?: string): void {
    this.finish(reason);
  }

  private advance(): void {
    while (!this.finished && this.step < this.actions.length) {
      const a = this.actions[this.step];
      if (a.expect) {
        const at = this.seen.indexOf(a.expect);
        if (at < 0) return this.arm();
        this.seen = this.seen.slice(at + a.expect.length);
      }
      let text = a.send ? unescapeSendText(a.send) : '';
      if (a.encryptedSend) {
        const secret = this.cb.decrypt(a.encryptedSend);
        if (secret === null) return this.finish(`Logon action ${this.step + 1}: the saved secret could not be decrypted on this computer.`);
        text = secret + text;
      }
      if (text) this.cb.send(text);
      this.step++;
      this.disarm();
    }
    if (this.step >= this.actions.length) this.finish();
  }

  private arm(): void {
    if (this.timer) return;
    const step = this.step;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.step === step) this.finish(`Logon actions stopped: "${this.actions[step].expect}" did not appear within ${Math.round(this.timeoutMs / 1000)} seconds.`);
    }, this.timeoutMs);
  }

  private disarm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private finish(error?: string): void {
    if (this.finished) return;
    this.finished = true;
    this.disarm();
    this.cb.done(error);
  }
}

// ---------- command library ----------

export interface SavedCommand {
  id: string;
  name: string;
  /** Folder path, "/" separated; empty for the top level. */
  folder: string;
  /** Text with \r \n \t \e \xHH escapes. */
  text: string;
  /** Optional key combination (see keyCombo) that sends it. */
  key?: string;
}

export function normaliseCommands(raw: unknown): SavedCommand[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is SavedCommand => !!c && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.text === 'string')
    .map((c) => ({ id: c.id, name: c.name, folder: typeof c.folder === 'string' ? c.folder.replace(/^\/+|\/+$/g, '') : '', text: c.text, ...(c.key ? { key: c.key } : {}) }));
}

/** Commands with a key, as key mappings. Mappings the user made themselves come first and win. */
export function commandKeymaps(commands: SavedCommand[]): KeyMapping[] {
  return commands.filter((c) => c.key).map((c) => ({ id: `cmd-${c.id}`, key: c.key!, kind: 'send', text: c.text }));
}

/** Commands matching a picker query by name, folder or text, best first. */
export function filterCommands(commands: SavedCommand[], query: string): SavedCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands].sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
  const scored = commands.map((c) => {
    const label = `${c.folder ? c.folder + '/' : ''}${c.name}`.toLowerCase();
    let s = 0;
    if (c.name.toLowerCase().startsWith(q)) s = 100;
    else if (label.includes(q)) s = 60;
    else if (c.text.toLowerCase().includes(q)) s = 30;
    else s = fuzzyScore(q, label);
    return [s, c] as const;
  });
  return scored.filter(([s]) => s > 0).sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).map(([, c]) => c);
}

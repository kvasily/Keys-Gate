// "What am I looking at?": reads the lines on a terminal screen connected to a Cisco IOS device
// and says what each one is: the prompt and its mode, the command typed, error messages, log
// messages, interface and neighbor states, routes and configuration lines. Each line gets a tone
// (for its color) and, where it helps, a short note. Notes are fixed English sentences so they
// can be translated; what varies (names, addresses) stays in the line itself. Pure, so testable.
import { lookupIos, modeFromPrompt, type IosCommand, type IosMode } from './iosHelp';

export type LineKind = 'prompt' | 'error' | 'caret' | 'log' | 'config' | 'comment' | 'heading' | 'status' | 'route' | 'neighbor' | 'more' | 'output';
export type Tone = 'good' | 'bad' | 'warn' | 'info' | 'muted' | 'plain';
export type SpanClass = 'host' | 'mode' | 'keyword' | 'value' | 'negate' | 'good' | 'bad' | 'warn' | 'code' | 'name';

export interface Span { start: number; end: number; cls: SpanClass }

export interface ExplainedLine {
  text: string;
  kind: LineKind;
  tone: Tone;
  /** A fixed English sentence (translated for display). */
  note?: string;
  /** The command this line shows, for a link to its help. */
  command?: IosCommand;
  /** The mode a prompt line shows. */
  mode?: IosMode;
  spans: Span[];
}

export interface Explanation {
  /** The mode of the last prompt on screen: where you are now. */
  mode?: IosMode;
  prompt?: string;
  lines: ExplainedLine[];
}

/** What each mode is for and how to leave it. */
export const MODE_INFO: Record<IosMode, { about: string; leave: string }> = {
  user: {
    about: 'User EXEC: you can look at basic status, but not change anything or see the configuration.',
    leave: 'Type enable to go on to privileged EXEC. exit ends the session.',
  },
  exec: {
    about: 'Privileged EXEC: every show command, debugging, saving and reloading. Configuring starts from here.',
    leave: 'Type configure terminal to change the configuration. disable goes back to user EXEC; exit ends the session.',
  },
  global: {
    about: 'Global configuration: settings typed here apply to the whole device and take effect at once. From here you go into interfaces, lines, routing protocols and other sub-modes.',
    leave: 'end or Ctrl+Z goes back to privileged EXEC. Changes are lost on reload until you save them with copy running-config startup-config.',
  },
  interface: {
    about: 'Interface configuration: settings typed here apply only to the interface, or range of interfaces, you entered.',
    leave: 'exit goes back to global configuration; end goes back to privileged EXEC.',
  },
  line: {
    about: 'Line configuration: settings for the console or the remote access (vty) lines, such as passwords, time-outs and allowed protocols.',
    leave: 'exit goes back to global configuration; end goes back to privileged EXEC.',
  },
  router: {
    about: 'Routing protocol configuration: networks, neighbors and timers for the routing process you entered.',
    leave: 'exit goes back to global configuration; end goes back to privileged EXEC.',
  },
  vlan: {
    about: 'VLAN configuration: settings for the VLAN you entered, such as its name.',
    leave: 'exit goes back to global configuration and saves the VLAN; end goes back to privileged EXEC.',
  },
  acl: {
    about: 'Access list configuration: each permit or deny line you type is added to the list. Lines are checked from the top and the first match wins.',
    leave: 'exit goes back to global configuration; end goes back to privileged EXEC.',
  },
  dhcp: {
    about: 'DHCP pool configuration: the network, gateway and DNS servers this pool hands out.',
    leave: 'exit goes back to global configuration; end goes back to privileged EXEC.',
  },
};

export const NOTES = {
  prompt: 'The prompt: the device is waiting for a command. The name is the device\'s hostname; the part in brackets is the mode; # means privileged, > means user EXEC.',
  unknownCommand: 'A command this help does not know. Type ? after it on the device to see what it accepts.',
  invalid: 'The device did not understand the command. The ^ marks where it stopped: a typing mistake, or a command that belongs to another mode.',
  caret: 'Points at the place in the command above where the device stopped understanding it.',
  incomplete: 'The command needs more words. Type it again with a space and ? at the end to see what can follow.',
  ambiguous: 'The shortened word could mean more than one command. Type more of it.',
  unknownHost: 'A word that is not a command was taken as a host name to connect to. Check the spelling; "no ip domain-lookup" stops the long wait.',
  more: 'More output is waiting. Space shows the next page, Enter the next line, q stops. "terminal length 0" turns paging off.',
  configStart: 'The start of a configuration listing.',
  configEnd: 'The end of the configuration listing.',
  bang: 'A separator between parts of the configuration. It does nothing.',
  ifUpUp: 'Up and working: the link is connected and the protocol is running.',
  ifAdminDown: 'Turned off with the shutdown command. Type "no shutdown" on the interface to turn it on.',
  ifDownDown: 'Down: no cable, nothing at the other end, or the other end is turned off.',
  ifUpDown: 'The link is up but the protocol is not: often a keepalive, encapsulation or clocking mismatch with the other end.',
  ifBriefHeader: 'Columns: the interface, its IPv4 address, whether the address is valid (OK?), how it was set (Method), then the link status and the protocol status.',
  portConnected: 'Connected: something is plugged in and the link is up.',
  portNotConnect: 'Not connected: nothing is plugged in, or the other end is turned off.',
  portErrDisabled: 'Shut down by the switch because of an error, such as BPDU Guard or port security. Fix the cause, then shutdown and no shutdown the port.',
  portDisabled: 'Turned off with the shutdown command.',
  portInactive: 'The port is in a VLAN that does not exist on this switch.',
  portStatusHeader: 'Columns: the port, its description, status, VLAN (or "trunk"), duplex, speed and type.',
  routeCodes: 'The legend for the letters at the start of each route.',
  routeConnected: 'C: a network directly connected to one of this router\'s interfaces.',
  routeLocal: 'L: this router\'s own address on an interface.',
  routeStatic: 'S: a static route from the configuration. S* is the default route.',
  routeOspf: 'O: learned from OSPF. [110/20] means administrative distance 110 and metric 20; "via" is the next router.',
  routeEigrp: 'D: learned from EIGRP. The numbers in brackets are the administrative distance and the metric.',
  routeBgp: 'B: learned from BGP. The numbers in brackets are the administrative distance and the metric.',
  routeRip: 'R: learned from RIP. The second number in brackets is the hop count.',
  routeOther: 'A route. The letter at the start says where it was learned; see the legend above it.',
  gatewaySet: 'The gateway of last resort: where traffic goes when no other route matches.',
  gatewayNotSet: 'No default route: traffic for networks not in this table is dropped.',
  subnetted: 'A heading that groups the routes inside a larger network.',
  ospfFull: 'FULL: fully adjacent. The two routers have exchanged their routing information.',
  ospf2Way: '2WAY: normal between two routers on a LAN when neither is the designated router.',
  ospfStuck: 'Stuck while exchanging databases: very often the MTU differs on the two ends.',
  ospfInit: 'INIT: hellos arrive from the neighbor, but it does not see ours. Check access lists and the other side\'s settings.',
  ospfDown: 'No hellos heard from this neighbor recently.',
  logEmergency: 'A log message of severity 0 to 2 (emergency, alert or critical): something serious is wrong.',
  logError: 'A log message of severity 3 (error): something failed, such as an interface going down.',
  logWarning: 'A log message of severity 4 (warning): something to look at, not yet a failure.',
  logNotice: 'A log message of severity 5 or 6 (notice or informational): a normal event worth recording.',
  logDebug: 'A log message of severity 7 (debugging): output from a debug command.',
  logLinkUp: 'An interface came up: the link is connected.',
  logLinkDown: 'An interface went down: the cable was unplugged or the other end stopped.',
  logLinkAdmin: 'An interface was turned off with the shutdown command.',
  logProtoUp: 'The line protocol on an interface came up: it can pass traffic now.',
  logProtoDown: 'The line protocol on an interface went down: it can not pass traffic.',
  logConfigured: 'Someone left configuration mode, so the configuration changed. It is not saved until copy running-config startup-config.',
  logRestart: 'The device started up.',
  logOspf: 'An OSPF neighbor changed state. "FULL" means the adjacency came up; "DOWN" means it was lost.',
  logEigrp: 'An EIGRP neighbor came up or went down.',
  logBgp: 'A BGP neighbor session came up or went down.',
  logBpduGuard: 'BPDU Guard shut the port because a switch was plugged into it.',
  logErrDisable: 'The switch shut a port down because of an error (err-disabled).',
  logPortSecurity: 'Port security saw a MAC address it does not allow on the port.',
  logNativeVlan: 'CDP found a native VLAN mismatch: the two ends of a trunk use different native VLANs.',
  logDuplex: 'CDP found a duplex mismatch with the device at the other end.',
  logLoginOk: 'Someone logged in.',
  logLoginFail: 'A login failed: wrong username or password.',
} as const;

const LOG_NOTES: Record<string, string> = {
  'SYS-5-CONFIG_I': NOTES.logConfigured,
  'SYS-5-RESTART': NOTES.logRestart,
  'OSPF-5-ADJCHG': NOTES.logOspf,
  'DUAL-5-NBRCHANGE': NOTES.logEigrp,
  'BGP-5-ADJCHANGE': NOTES.logBgp,
  'SPANTREE-2-BLOCK_BPDUGUARD': NOTES.logBpduGuard,
  'PM-4-ERR_DISABLE': NOTES.logErrDisable,
  'PORT_SECURITY-2-PSECURE_VIOLATION': NOTES.logPortSecurity,
  'CDP-4-NATIVE_VLAN_MISMATCH': NOTES.logNativeVlan,
  'CDP-4-DUPLEX_MISMATCH': NOTES.logDuplex,
  'SEC_LOGIN-5-LOGIN_SUCCESS': NOTES.logLoginOk,
  'SEC_LOGIN-4-LOGIN_FAILED': NOTES.logLoginFail,
};

/** Every note and mode text, for the translation catalogs and their test. */
export function explainTexts(): string[] {
  return [...Object.values(NOTES), ...Object.values(MODE_INFO).flatMap((m) => [m.about, m.leave])];
}

const PROMPT = /^(\s*)([A-Za-z0-9][\w.\-]*)(\([^)]*\))?([>#])/;
const CONFIG_COMMANDS = new Set(['show running-config', 'show running-config interface', 'show startup-config']);

type Table = 'brief' | 'status' | 'route' | 'ospf' | null;

function statusTone(link: string, proto: string): { tone: Tone; note: string } {
  if (/administratively down/.test(link)) return { tone: 'muted', note: NOTES.ifAdminDown };
  if (link === 'up' && proto === 'up') return { tone: 'good', note: NOTES.ifUpUp };
  if (link === 'up') return { tone: 'warn', note: NOTES.ifUpDown };
  return { tone: 'bad', note: NOTES.ifDownDown };
}

/** Marks every occurrence of `word` in the line. */
function mark(text: string, re: RegExp, cls: SpanClass): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) {
    out.push({ start: m.index!, end: m.index! + m[0].length, cls });
  }
  return out;
}

/** Colors the words of a command: keywords, values, and a leading "no" or "do". */
function commandSpans(text: string, from: number, command: IosCommand | undefined): Span[] {
  const spans: Span[] = [];
  const words = command ? command.cmd.split(' ').length : 0;
  let n = 0;
  for (const m of text.slice(from).matchAll(/\S+/g)) {
    const start = from + m.index!;
    const end = start + m[0].length;
    if (n === 0 && /^(no|do|default)$/i.test(m[0]) && !(command && command.cmd.split(' ')[0].toLowerCase().startsWith(m[0].toLowerCase()))) {
      spans.push({ start, end, cls: 'negate' });
      continue;
    }
    spans.push({ start, end, cls: n < words ? 'keyword' : 'value' });
    n++;
  }
  return spans;
}

function sectionMode(cmd: IosCommand | undefined): IosMode {
  if (!cmd) return 'global';
  if (cmd.cmd.startsWith('interface')) return 'interface';
  if (cmd.cmd.startsWith('line ')) return 'line';
  if (cmd.cmd.startsWith('router ')) return 'router';
  if (cmd.cmd === 'vlan') return 'vlan';
  if (cmd.cmd.startsWith('ip access-list')) return 'acl';
  if (cmd.cmd === 'ip dhcp pool') return 'dhcp';
  return 'global';
}

export function explainScreen(lines: string[]): Explanation {
  const out: ExplainedLine[] = [];
  let mode: IosMode | undefined;
  let prompt: string | undefined;
  let inConfig = false;
  let section: IosMode = 'global';
  let table: Table = null;

  for (const text of lines) {
    const line: ExplainedLine = { text, kind: 'output', tone: 'plain', spans: [] };
    out.push(line);
    const trimmed = text.trim();
    if (!trimmed) continue;

    // ----- a prompt, with or without a command after it -----
    const p = PROMPT.exec(text);
    const pMode = p ? modeFromPrompt(p[2] + (p[3] ?? '') + p[4]) : undefined;
    if (p && pMode) {
      mode = pMode;
      prompt = p[2] + (p[3] ?? '') + p[4];
      const hostStart = p[1].length;
      line.kind = 'prompt';
      line.mode = pMode;
      line.tone = 'info';
      line.spans.push({ start: hostStart, end: hostStart + p[2].length, cls: 'host' });
      if (p[3]) line.spans.push({ start: hostStart + p[2].length, end: hostStart + p[2].length + p[3].length, cls: 'mode' });
      const after = p[0].length;
      const typed = text.slice(after).trim();
      inConfig = false;
      table = null;
      if (!typed) { line.note = NOTES.prompt; continue; }
      const found = lookupIos(text).matches[0];
      line.command = found;
      line.note = found ? found.text : NOTES.unknownCommand;
      line.spans.push(...commandSpans(text, after, found));
      if (found) {
        inConfig = CONFIG_COMMANDS.has(found.cmd);
        section = 'global';
        table = found.cmd === 'show ip interface brief' || found.cmd === 'show ipv6 interface brief' ? 'brief'
          : found.cmd === 'show interfaces status' ? 'status'
            : found.cmd === 'show ip route' || found.cmd === 'show ipv6 route' ? 'route'
              : found.cmd === 'show ip ospf neighbor' ? 'ospf' : null;
      }
      continue;
    }

    // ----- messages from the command line itself -----
    if (/--More--/.test(text)) { Object.assign(line, { kind: 'more', tone: 'info', note: NOTES.more }); continue; }
    if (/^\s*\^\s*$/.test(text)) { Object.assign(line, { kind: 'caret', tone: 'bad', note: NOTES.caret }); line.spans.push({ start: text.indexOf('^'), end: text.indexOf('^') + 1, cls: 'bad' }); continue; }
    if (/^%\s*(Invalid input detected|Unrecognized command)/i.test(trimmed)) { Object.assign(line, { kind: 'error', tone: 'bad', note: NOTES.invalid }); continue; }
    if (/^%\s*Incomplete command/i.test(trimmed)) { Object.assign(line, { kind: 'error', tone: 'bad', note: NOTES.incomplete }); continue; }
    if (/^%\s*Ambiguous command/i.test(trimmed)) { Object.assign(line, { kind: 'error', tone: 'bad', note: NOTES.ambiguous }); continue; }
    if (/^%\s*(Unknown command or computer name|Bad IP address or host name)|^Translating ".*"\.\.\.domain server/i.test(trimmed)) { Object.assign(line, { kind: 'error', tone: 'bad', note: NOTES.unknownHost }); continue; }

    // ----- log messages: %FACILITY-SEVERITY-MNEMONIC: text -----
    const log = /%([A-Z0-9_]+)-([0-7])-([A-Z0-9_]+):/.exec(text);
    if (log) {
      const sev = Number(log[2]);
      const code = `${log[1]}-${log[2]}-${log[3]}`;
      line.kind = 'log';
      line.tone = sev <= 3 ? 'bad' : sev === 4 ? 'warn' : sev === 7 ? 'muted' : 'info';
      line.spans.push({ start: log.index, end: log.index + log[0].length, cls: 'code' });
      if (/^(LINK-\d-UPDOWN|LINEPROTO-\d-UPDOWN)$/.test(code)) {
        const proto = log[1] === 'LINEPROTO';
        const admin = /administratively down/.test(text);
        const up = /changed state to up/.test(text);
        line.tone = admin ? 'muted' : up ? 'good' : 'bad';
        line.note = admin ? NOTES.logLinkAdmin : proto ? (up ? NOTES.logProtoUp : NOTES.logProtoDown) : (up ? NOTES.logLinkUp : NOTES.logLinkDown);
        line.spans.push(...mark(text, /\b(up|down)\b/, up ? 'good' : 'bad'));
      } else {
        line.note = LOG_NOTES[code] ?? (sev <= 2 ? NOTES.logEmergency : sev === 3 ? NOTES.logError : sev === 4 ? NOTES.logWarning : sev === 7 ? NOTES.logDebug : NOTES.logNotice);
        if (code === 'OSPF-5-ADJCHG') line.tone = /to FULL/.test(text) ? 'good' : /to DOWN/.test(text) ? 'bad' : 'info';
        if (code === 'DUAL-5-NBRCHANGE' || code === 'BGP-5-ADJCHANGE') line.tone = /\bup\b/i.test(text) ? 'good' : 'bad';
      }
      continue;
    }

    // ----- interface states, wherever they appear -----
    const ifLine = /^(\S+) is (up|down|administratively down), line protocol is (up|down)/.exec(text);
    if (ifLine) {
      const s = statusTone(ifLine[2], ifLine[3]);
      Object.assign(line, { kind: 'status', tone: s.tone, note: s.note });
      line.spans.push({ start: 0, end: ifLine[1].length, cls: 'name' });
      continue;
    }

    // ----- configuration listings -----
    if (inConfig) {
      line.kind = 'config';
      if (/^Building configuration|^Current configuration/.test(trimmed)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.configStart }); continue; }
      if (trimmed === '!') { Object.assign(line, { kind: 'comment', tone: 'muted', note: NOTES.bang }); continue; }
      if (trimmed === 'end' && !/^\s/.test(text)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.configEnd }); inConfig = false; continue; }
      const indented = /^\s/.test(text);
      const found = lookupIos(trimmed, indented ? section : 'global').matches[0];
      if (!indented) section = sectionMode(found);
      if (found) {
        line.command = found;
        line.note = found.text;
        line.tone = 'plain';
        const first = text.length - text.trimStart().length;
        line.spans.push(...commandSpans(text, first, found));
      }
      continue;
    }

    // ----- tables from show commands -----
    if (table === 'brief') {
      if (/^Interface\s+IP-Address\s+OK\?/.test(text)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.ifBriefHeader }); continue; }
      const row = /^(\S+)\s+.*?\s(administratively down|up|down|deleted)\s+(up|down)\s*$/.exec(text);
      if (row) {
        const s = statusTone(row[2], row[3]);
        Object.assign(line, { kind: 'status', tone: s.tone, note: s.note });
        line.spans.push({ start: 0, end: row[1].length, cls: 'name' });
        const at = text.lastIndexOf(row[2], text.length - row[3].length - 1);
        line.spans.push({ start: at, end: text.length, cls: s.tone === 'good' ? 'good' : s.tone === 'muted' ? 'value' : s.tone === 'warn' ? 'warn' : 'bad' });
      }
      continue;
    }
    if (table === 'status') {
      if (/^Port\s+Name\s+Status/.test(text)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.portStatusHeader }); continue; }
      const st = /\s(connected|notconnect|err-disabled|disabled|inactive)\s/.exec(text);
      if (st) {
        const map: Record<string, [Tone, string]> = {
          connected: ['good', NOTES.portConnected], notconnect: ['bad', NOTES.portNotConnect], 'err-disabled': ['bad', NOTES.portErrDisabled],
          disabled: ['muted', NOTES.portDisabled], inactive: ['warn', NOTES.portInactive],
        };
        const [tone, note] = map[st[1]];
        Object.assign(line, { kind: 'status', tone, note });
        line.spans.push({ start: 0, end: text.search(/\s|$/), cls: 'name' }, { start: st.index + 1, end: st.index + 1 + st[1].length, cls: tone === 'good' ? 'good' : tone === 'warn' ? 'warn' : tone === 'muted' ? 'value' : 'bad' });
      }
      continue;
    }
    if (table === 'route') {
      if (/^Codes:/.test(trimmed)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.routeCodes }); continue; }
      if (/^Gateway of last resort is not set/.test(trimmed)) { Object.assign(line, { kind: 'route', tone: 'warn', note: NOTES.gatewayNotSet }); continue; }
      if (/^Gateway of last resort is/.test(trimmed)) { Object.assign(line, { kind: 'route', tone: 'info', note: NOTES.gatewaySet }); continue; }
      if (/is (variably )?subnetted/.test(trimmed)) { Object.assign(line, { kind: 'heading', tone: 'muted', note: NOTES.subnetted }); continue; }
      const r = /^([A-Za-z])(\*?)\s?((?:[A-Z][A-Z0-9]?)?)\s+([\d.:a-fA-F]+\/?\d*)/.exec(text);
      if (r) {
        const code = r[1];
        const note = code === 'C' ? NOTES.routeConnected : code === 'L' ? NOTES.routeLocal : code === 'S' ? NOTES.routeStatic : code === 'O' ? NOTES.routeOspf
          : code === 'D' ? NOTES.routeEigrp : code === 'B' ? NOTES.routeBgp : code === 'R' ? NOTES.routeRip : NOTES.routeOther;
        Object.assign(line, { kind: 'route', tone: 'plain', note });
        line.spans.push({ start: 0, end: r[1].length + r[2].length + (r[3] ? r[3].length + 1 : 0), cls: 'code' });
        const net = text.indexOf(r[4], 1);
        line.spans.push({ start: net, end: net + r[4].length, cls: 'name' });
      }
      continue;
    }
    if (table === 'ospf') {
      const st = /\s(FULL|2WAY|INIT|EXSTART|EXCHANGE|LOADING|DOWN|ATTEMPT)\//.exec(text);
      if (st) {
        const s = st[1];
        const [tone, note]: [Tone, string] = s === 'FULL' ? ['good', NOTES.ospfFull] : s === '2WAY' ? ['info', NOTES.ospf2Way]
          : s === 'INIT' ? ['warn', NOTES.ospfInit] : s === 'DOWN' ? ['bad', NOTES.ospfDown] : ['warn', NOTES.ospfStuck];
        Object.assign(line, { kind: 'neighbor', tone, note });
        line.spans.push({ start: st.index + 1, end: st.index + 1 + s.length, cls: tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'value' });
      }
      continue;
    }
  }

  for (const l of out) l.spans.sort((a, b) => a.start - b.start);
  return { mode, prompt, lines: out };
}

/** Splits a line into pieces with the class of each span ('' for plain text). Overlaps keep the first. */
export function splitSpans(text: string, spans: Span[]): { text: string; cls: SpanClass | '' }[] {
  const out: { text: string; cls: SpanClass | '' }[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start < at || s.end <= s.start) continue;
    if (s.start > at) out.push({ text: text.slice(at, s.start), cls: '' });
    out.push({ text: text.slice(s.start, s.end), cls: s.cls });
    at = s.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), cls: '' });
  return out;
}


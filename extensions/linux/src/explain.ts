// "What am I looking at?" for a Linux shell: reads the lines on the terminal screen and says what
// each one is: the prompt (who you are, which computer, which folder, root or not), the command
// typed, error messages, file listings, disk and memory figures, service states, network
// interfaces, logs, and whether you are inside an editor or a pager. Each line gets a tone (for
// its color) and, where it helps, a short note. Notes are fixed English sentences so they can be
// translated; what varies (names, numbers) stays in the line itself. Pure, so testable.
import { explainCommandLine, parseEnvLine, parsePrompt, parsePromptHeader, parseSigilLine, type LinuxCommand, type PromptParts } from './linuxHelp';

export type ShellMode = 'user' | 'root' | 'vim' | 'nano' | 'pager' | 'password' | 'python';
export type LineKind = 'prompt' | 'error' | 'warning' | 'listing' | 'disk' | 'memory' | 'service' | 'network' | 'log' | 'heading' | 'progress' | 'output';
export type Tone = 'good' | 'bad' | 'warn' | 'info' | 'muted' | 'plain';
export type SpanClass = 'user' | 'host' | 'path' | 'root' | 'keyword' | 'option' | 'value' | 'good' | 'bad' | 'warn' | 'code' | 'name';

export interface Span { start: number; end: number; cls: SpanClass }

export interface ExplainedLine {
  text: string;
  kind: LineKind;
  tone: Tone;
  /** A fixed English sentence (translated for display). */
  note?: string;
  /** The command this line runs, for a link to its help. */
  command?: LinuxCommand;
  spans: Span[];
}

export interface Explanation {
  /** Where you are now: from the last prompt, or an editor or pager filling the screen. */
  mode?: ShellMode;
  prompt?: string;
  user?: string;
  host?: string;
  path?: string;
  /** Git Bash or MSYS2 on Windows: the environment the prompt names, such as MINGW64 or UCRT64. */
  system?: string;
  /** An active environment named in brackets, such as a Python virtual environment. */
  env?: string;
  /** The index in `lines` of the last prompt's command line, if any. */
  promptLine?: number;
  lines: ExplainedLine[];
}

export const MODE_LABELS: Record<ShellMode, string> = {
  user: 'Shell', root: 'Root shell', vim: 'vim editor', nano: 'nano editor', pager: 'Pager', password: 'Password prompt', python: 'Python',
};

/** What each mode means and how to get out of it. */
export const MODE_INFO: Record<ShellMode, { about: string; leave: string }> = {
  user: {
    about: 'A shell as an ordinary user: commands run with your own rights. Put sudo in front of a command that changes the system.',
    leave: 'exit (or Ctrl+D) closes this shell; in an SSH session that disconnects.',
  },
  root: {
    about: 'A root shell (the prompt ends in #): every command runs as the administrator, with nothing to stop a mistake. Take extra care with rm, mv and anything that writes to disks.',
    leave: 'exit (or Ctrl+D) goes back to your own user, or disconnects if you logged in as root.',
  },
  vim: {
    about: 'The vim text editor. It has modes: in normal mode keys are commands; press i to type text, and Esc to stop typing.',
    leave: 'Press Esc, then type :wq and Enter to save and quit, or :q! and Enter to quit without saving.',
  },
  nano: {
    about: 'The nano text editor. Type to change the text; the keys at the bottom use ^ for Ctrl.',
    leave: 'Ctrl+O then Enter saves; Ctrl+X quits (it asks whether to save changes).',
  },
  pager: {
    about: 'A pager (less or more) is showing long output one screen at a time.',
    leave: 'Space shows the next page, / searches, q quits.',
  },
  password: {
    about: 'A program is asking for a password. Nothing appears on the screen while you type it: that is normal.',
    leave: 'Type the password and press Enter, or Ctrl+C to give up.',
  },
  python: {
    about: 'The Python interpreter (>>> prompt): lines are Python code, not shell commands.',
    leave: 'exit() or Ctrl+D goes back to the shell.',
  },
};

export const NOTES = {
  promptUser: 'The prompt: the shell is waiting for a command. user@host is who you are and which computer; then the folder you are in (~ is your home folder); $ means an ordinary user.',
  promptRoot: 'The prompt of a root shell: # means every command runs as the administrator.',
  promptEnv: 'The name in brackets before the prompt is an active environment, such as a Python virtual environment or a conda environment.',
  promptPlain: 'The prompt: the shell is waiting for a command. # means root, $ an ordinary user.',
  promptHeader: 'The first line of a two-line prompt: who you are (user@computer) and the folder you are in (~ is your home folder). You type on the line below it, after the $.',
  promptHeaderMsys: 'The first line of the Git Bash (MSYS2) prompt: who you are (user@computer), the MSYS2 environment such as MINGW64 or UCRT64, and the folder you are in (~ is your home folder). You type on the line below it, after the $.',
  promptSigil: 'The prompt: the shell is waiting for a command. The line above says who you are and the folder; $ means an ordinary user, # means root.',
  msysShell: 'Git Bash (MSYS2) on Windows: a Linux-style bash shell. Most everyday commands work, Windows drives are under /c, /d and so on, and some Linux tools (such as man, apt and systemctl) are not there.',
  notFoundMsys: 'The shell could not find a program with that name: a typing mistake, or it is not installed. Git Bash comes with a small set of tools (no man page reader, for example: try the command followed by --help); a full MSYS2 install can add more with pacman.',
  unknownCommand: 'A command this help does not know. "man" followed by its name, or the name followed by --help, explains it.',
  sudoCommand: 'Runs as the administrator through sudo.',
  notFound: 'The shell could not find a program with that name: a typing mistake, or it is not installed. The package that provides it can be installed with apt, dnf or similar.',
  noSuchFile: 'The file or folder named does not exist where the command looked. Check the spelling and the folder you are in (pwd); names are case-sensitive.',
  denied: 'Your user is not allowed to do this. Run it with sudo if it is meant to change the system, or check the owner and permissions with ls -l.',
  notPermitted: 'The system refused the operation, even if the file permissions look right: it usually needs root.',
  notSudoer: 'Your user is not allowed to use sudo. An administrator has to add you to the sudo (or wheel) group.',
  sudoPassword: 'sudo is asking for YOUR password, not root\'s. Nothing shows while you type.',
  wrongPassword: 'The password was not accepted.',
  refused: 'Nothing is listening on that port at the other end, or a firewall rejected the connection.',
  timedOut: 'No answer arrived in time: the host is off, unreachable, or a firewall drops the traffic silently.',
  resolve: 'The name could not be turned into an address: check the spelling and the DNS settings (/etc/resolv.conf).',
  unreachable: 'No route to the host: check the address, the cable or Wi-Fi, and the gateway (ip route).',
  noSpace: 'The disk is full. "df -h" shows which one; "du" finds what fills it.',
  readOnly: 'The file system is mounted read-only, sometimes after the system found disk errors.',
  addressInUse: 'Another program already listens on that port. "sudo ss -tulpn" shows which one.',
  killed: 'The process was killed: often by the system when memory ran out (see "dmesg").',
  segfault: 'The program crashed (it touched memory it was not allowed to).',
  locked: 'Another package tool is running (perhaps automatic updates). Wait for it to finish, then try again.',
  errorLine: 'An error message.',
  warningLine: 'A warning: something to look at, not necessarily a failure.',
  hostKeyChanged: 'The server\'s identity key differs from the one remembered. If the server was not reinstalled, do not connect: someone may be in the middle.',
  hostKeyNew: 'The first connection to this server: check the fingerprint with its administrator if you can, then answer yes.',
  lsTotal: 'The space the listed files take, in blocks.',
  lsFile: 'A file. Columns: type and permissions, link count, owner, group, size, date changed and name.',
  lsDir: 'A folder (the d at the start). Columns: permissions, link count, owner, group, size, date changed and name.',
  lsLink: 'A symbolic link (l at the start): a shortcut to the path after ->.',
  lsOther: 'A special file, such as a device, pipe or socket.',
  lsWorldWritable: 'Anyone on the system can change this file (w in the last group of permissions). Usually that is too open.',
  lsSetuid: 'This program runs with its owner\'s rights whoever starts it (the s in the permissions). Normal for a few system tools such as passwd and sudo.',
  lsPerms: 'Permissions: three groups of rwx for the owner, the group and everyone else. r read, w write, x run (or open, for a folder), - not allowed.',
  dfHeader: 'Columns: the disk or partition, its size, space used and free, how full it is, and the folder it is mounted on.',
  dfOk: 'A mounted disk with room to spare.',
  dfHigh: 'This disk is getting full (over 75%).',
  dfFull: 'This disk is almost full (90% or more): programs may soon fail to write. Free up space.',
  memHeader: 'Columns: total memory, used, free, shared, buffers and cache, and available. "available" is what programs can still get.',
  memLine: 'Memory: "available" matters more than "free", because the system uses spare memory as a cache and gives it back when needed.',
  swapLine: 'Swap: disk space used as overflow when memory is full. A lot of swap in use makes the system slow.',
  svcRunning: 'The service is running.',
  svcFailed: 'The service failed. The log lines below, or "journalctl -u" with its name, say why.',
  svcInactive: 'The service is not running.',
  svcActivating: 'The service is starting (or restarting over and over: check its log).',
  svcLoaded: 'Where the service is defined, and whether it starts when the computer starts (enabled) or not (disabled).',
  svcProcess: 'The service\'s main process number and program.',
  ifUp: 'A network interface that is up. The words in < > are its flags.',
  ifDown: 'A network interface that is down: unplugged, turned off, or not configured.',
  ifLoopback: 'The loopback interface: the computer talking to itself (127.0.0.1). Always there.',
  ifInet: 'An IPv4 address on the interface above, with its prefix length (/24 is 255.255.255.0).',
  ifInet6: 'An IPv6 address on the interface above. fe80:: addresses are link-local, only used on the local network.',
  ifMac: 'The interface\'s hardware (MAC) address.',
  ifBrief: 'One interface per line: its name, state and addresses.',
  routeDefault: 'The default route: traffic for everything not listed elsewhere goes to this gateway.',
  route: 'A route: traffic for this network goes out on the named device.',
  pingReply: 'An answer from the host; time is how long the round trip took.',
  pingSummary: 'The summary: how many pings were sent, how many answers came back, and the times.',
  pingLoss: 'Some or all pings got no answer.',
  listenHeader: 'Columns: protocol, state, queues, the local address and port, the remote end, and (with -p) the program.',
  listening: 'A program waiting for connections on this port. 0.0.0.0 or * means every address; 127.0.0.1 means only this computer.',
  established: 'An open connection between this computer and another one.',
  psHeader: 'The column headings for the process list: the user, process number (PID), CPU and memory use, and the command.',
  logLine: 'A log line: time, computer, the program that wrote it, and the message.',
  logError: 'A log line about an error or failure.',
  aptFetch: 'The package tool is downloading package lists or packages.',
  aptSetup: 'A package is being unpacked or set up.',
  aptSummary: 'How many packages will be (or were) upgraded, installed and removed.',
  aptConfirm: 'The package tool is asking whether to go ahead: Y or Enter for yes, n for no.',
  pagerEnd: 'The end of the output in the pager. Press q to leave it.',
  pagerMore: 'More output is waiting. Space shows the next page, q stops.',
  vimStatus: 'vim\'s mode line: -- INSERT -- means typing goes into the file. Press Esc to stop typing.',
  vimTilde: 'A tilde marks a line past the end of the file in vim.',
  nanoKeys: 'nano\'s shortcut keys: ^ means Ctrl, M- means Alt.',
  pythonPrompt: 'The Python prompt: type Python code. exit() leaves.',
  motd: 'A welcome message shown when you log in.',
  lastLogin: 'When and from where this account last logged in. If you do not recognize it, tell the administrator.',
  exitCode: 'The command finished.',
} as const;

export function explainTexts(): string[] {
  return [...Object.values(NOTES), ...Object.values(MODE_INFO).flatMap((m) => [m.about, m.leave]), ...Object.values(MODE_LABELS)];
}

interface Rule { re: RegExp; kind: LineKind; tone: Tone; note: string }

/**
 * Line readers other extensions share under the topic "linux.screen" (the Ansible extension reads
 * its play output). Asked first for each output line; the first answer wins. The note is fixed
 * English text that the sharing extension translates.
 */
export interface ScreenReader {
  explainLine(line: string): { kind?: string; tone: string; note?: string } | null | undefined;
}
const READERS: ScreenReader[] = [];
const KINDS: LineKind[] = ['prompt', 'error', 'warning', 'listing', 'disk', 'memory', 'service', 'network', 'log', 'heading', 'progress', 'output'];
const TONES: Tone[] = ['good', 'bad', 'warn', 'info', 'muted', 'plain'];

/** Adds a line reader from another extension. False when it is not one. */
export function addScreenReader(r: unknown): boolean {
  const fn = (r as ScreenReader | null)?.explainLine;
  if (typeof fn !== 'function' || READERS.includes(r as ScreenReader)) return false;
  READERS.push(r as ScreenReader);
  return true;
}

function fromReaders(line: string): ExplainedLine | null {
  for (const r of READERS) {
    let got: ReturnType<ScreenReader['explainLine']>;
    try { got = r.explainLine(line); } catch { continue; }
    if (!got || !TONES.includes(got.tone as Tone)) continue;
    const kind = KINDS.includes(got.kind as LineKind) ? (got.kind as LineKind) : 'output';
    return { text: line, kind, tone: got.tone as Tone, note: typeof got.note === 'string' ? got.note : undefined, spans: [] };
  }
  return null;
}

// Checked in order; the first match wins.
const ERRORS: Rule[] = [
  { re: /command not found|: not found$|No command '.+' found/, kind: 'error', tone: 'bad', note: NOTES.notFound },
  { re: /is not in the sudoers file|may not run sudo/, kind: 'error', tone: 'bad', note: NOTES.notSudoer },
  { re: /^\[sudo\] password for |^Password:\s*$|password:\s*$/i, kind: 'prompt', tone: 'info', note: NOTES.sudoPassword },
  { re: /Sorry, try again|Authentication failure|Permission denied \(publickey/, kind: 'error', tone: 'bad', note: NOTES.wrongPassword },
  { re: /No such file or directory/, kind: 'error', tone: 'bad', note: NOTES.noSuchFile },
  { re: /Permission denied|are you root\?|Access denied/i, kind: 'error', tone: 'bad', note: NOTES.denied },
  { re: /Operation not permitted/, kind: 'error', tone: 'bad', note: NOTES.notPermitted },
  { re: /No space left on device/, kind: 'error', tone: 'bad', note: NOTES.noSpace },
  { re: /Read-only file system/, kind: 'error', tone: 'bad', note: NOTES.readOnly },
  { re: /Address already in use/, kind: 'error', tone: 'bad', note: NOTES.addressInUse },
  { re: /Connection refused/, kind: 'error', tone: 'bad', note: NOTES.refused },
  { re: /timed out|Connection timeout/i, kind: 'error', tone: 'bad', note: NOTES.timedOut },
  { re: /Could not resolve|Name or service not known|Temporary failure in name resolution|NXDOMAIN/, kind: 'error', tone: 'bad', note: NOTES.resolve },
  { re: /No route to host|Network is unreachable|Destination Host Unreachable/, kind: 'error', tone: 'bad', note: NOTES.unreachable },
  { re: /REMOTE HOST IDENTIFICATION HAS CHANGED/, kind: 'error', tone: 'bad', note: NOTES.hostKeyChanged },
  { re: /authenticity of host .* can't be established|Are you sure you want to continue connecting/, kind: 'warning', tone: 'warn', note: NOTES.hostKeyNew },
  { re: /Could not get lock|Unable to acquire the dpkg frontend lock|is held by process/, kind: 'error', tone: 'bad', note: NOTES.locked },
  { re: /^Killed$|Out of memory: Killed process/, kind: 'error', tone: 'bad', note: NOTES.killed },
  { re: /Segmentation fault/, kind: 'error', tone: 'bad', note: NOTES.segfault },
];

// Any other error or warning, checked after the lines this file knows by their shape.
const GENERIC: Rule[] = [
  { re: /^(E|Error|ERROR|error|fatal|FATAL)(:|\s\|)|\b(error|failed|failure)\b.*:|: (error|fatal):/i, kind: 'error', tone: 'bad', note: NOTES.errorLine },
  { re: /^(W|Warning|WARNING|warning):|\bwarning:/i, kind: 'warning', tone: 'warn', note: NOTES.warningLine },
];

const LS = /^([-dlcbps])([rwxsStT-]{9})[.+@]?\s+\d+\s+(\S+)\s+(\S+)\s+([\d,.]+[KMGTP]?)\s+(\w{3}\s+\d{1,2}\s+[\d:]{4,5}|\d{4}-\d\d-\d\d(?: [\d:]+)?)\s+(.+)$/;
const DF = /^(\S+)\s+(?:\S+\s+)?([\d.,]+[KMGTP]?i?)\s+([\d.,]+[KMGTP]?i?)\s+([\d.,]+[KMGTP]?i?)\s+(\d{1,3})%\s+(\/\S*)$/;
const SYSLOG = /^(\w{3}\s+\d{1,2}\s+\d\d:\d\d:\d\d|\d{4}-\d\d-\d\dT[\d:.+-]+)\s+(\S+)\s+([\w.@/-]+(?:\[\d+\])?):\s/;

function span(line: string, part: string | undefined, cls: SpanClass, from = 0): Span[] {
  if (!part) return [];
  const at = line.indexOf(part, from);
  return at < 0 ? [] : [{ start: at, end: at + part.length, cls }];
}

function explainPromptLine(line: string, p: PromptParts | null = parsePrompt(line), header = false): ExplainedLine | null {
  if (!p) return null;
  const spans: Span[] = [];
  let at = 0;
  if (p.env) { const s = span(line, `(${p.env})`, 'value'); spans.push(...s); at = s[0]?.end ?? 0; }
  const u = span(line, p.user, p.sigil === '#' ? 'root' : 'user', at); spans.push(...u); at = u[0]?.end ?? at;
  const hs = span(line, p.host, 'host', at); spans.push(...hs); at = hs[0]?.end ?? at;
  const ps = span(line, p.path, 'path', at); spans.push(...ps);
  const sigilAt = p.prompt.length - 1;
  spans.push({ start: sigilAt, end: sigilAt + 1, cls: p.sigil === '#' ? 'root' : 'code' });
  const root = p.sigil === '#';
  let note: string = header ? (root ? NOTES.promptRoot : NOTES.promptSigil) : p.user ? (root ? NOTES.promptRoot : NOTES.promptUser) : NOTES.promptPlain;
  let command: LinuxCommand | undefined;
  const rest = p.rest.trim();
  if (rest) {
    const cmds = explainCommandLine(rest);
    const restAt = line.indexOf(rest, p.prompt.length);
    let from = restAt;
    for (const c of cmds) {
      for (const w of c.wrappers) { const s = span(line, w, w === 'sudo' ? 'root' : 'keyword', from); spans.push(...s); from = s[0]?.end ?? from; }
      const s = span(line, c.name, 'keyword', from); spans.push(...s); from = s[0]?.end ?? from;
      for (const o of c.options) {
        if (o.typed.startsWith('-') && o.typed.length === 2) continue; // bundled letters: the whole word is marked below
        const os = span(line, o.typed, 'option', from); spans.push(...os);
      }
      for (const w of c.words) {
        if (/^-[A-Za-z0-9]{2,}$/.test(w)) spans.push(...span(line, w, 'option', from));
      }
    }
    const first = cmds[0];
    command = first?.command;
    note = first?.command ? first.command.text : first?.name ? NOTES.unknownCommand : note;
    if (first?.wrappers.includes('sudo') && first.command) note = first.command.text;
  }
  spans.sort((a, b) => a.start - b.start);
  return { text: line, kind: 'prompt', tone: root ? 'warn' : 'info', note: rest ? note : (p.env && !header ? NOTES.promptEnv : note), command, spans };
}

function explainOutputLine(line: string, prev: ExplainedLine | undefined): ExplainedLine {
  const plain = (kind: LineKind, tone: Tone, note?: string, spans: Span[] = []): ExplainedLine => ({ text: line, kind, tone, note, spans });
  const t = line.trim();

  // Editors and pagers
  if (/^-- (INSERT|VISUAL|REPLACE)( LINE| BLOCK)? --/.test(t)) return plain('heading', 'info', NOTES.vimStatus, span(line, t.split(' --')[0] + ' --', 'code'));
  if (/^~\s*$/.test(line)) return plain('output', 'muted', NOTES.vimTilde);
  if (/^\^G (Help|Get Help)|\^X (Exit|Close)|\^O Write Out/.test(t)) return plain('heading', 'info', NOTES.nanoKeys);
  if (/^\(END\)$|^lines \d+-\d+\/\d+ \(END\)$/.test(t)) return plain('heading', 'info', NOTES.pagerEnd, span(line, t, 'code'));
  if (/^--More--|^:$/.test(t)) return plain('heading', 'info', NOTES.pagerMore, span(line, t, 'code'));
  if (/^>>> |^\.\.\. /.test(line)) return plain('prompt', 'info', NOTES.pythonPrompt, span(line, '>>>', 'code'));

  const shared = READERS.length ? fromReaders(line) : null;
  if (shared) return shared;

  const byRule = (rules: Rule[]): ExplainedLine | null => {
    for (const r of rules) {
      const m = r.re.exec(line);
      if (m) return plain(r.kind, r.tone, r.note, [{ start: m.index, end: m.index + m[0].length, cls: r.tone === 'bad' ? 'bad' : r.tone === 'warn' ? 'warn' : 'code' }]);
    }
    return null;
  };
  const known = byRule(ERRORS);
  if (known) return known;

  // ls -l
  if (/^total \d+[KMG]?$/.test(t)) return plain('listing', 'muted', NOTES.lsTotal);
  const ls = LS.exec(line);
  if (ls) {
    const [, type, perms, owner, group, size, , name] = ls;
    const spans = [
      { start: 0, end: 10, cls: 'code' as const },
      ...span(line, owner, 'user', 11), ...span(line, group, 'name', line.indexOf(owner, 11) + owner.length),
      ...span(line, size, 'value', line.indexOf(group, 11) + group.length),
      ...span(line, name.split(' -> ')[0], type === 'd' ? 'path' : 'keyword', line.length - name.length),
    ];
    if (perms[7] === 'w' && type !== 'l' && !/[tT]$/.test(perms)) return plain('listing', 'warn', NOTES.lsWorldWritable, spans);
    if (/[sS]/.test(perms[2])) return plain('listing', 'warn', NOTES.lsSetuid, spans);
    const note = type === 'd' ? NOTES.lsDir : type === 'l' ? NOTES.lsLink : type === '-' ? NOTES.lsFile : NOTES.lsOther;
    return plain('listing', 'plain', note, spans);
  }

  // df
  if (/^Filesystem\s+(Size|1K-blocks|Type|Inodes)/.test(t)) return plain('heading', 'muted', NOTES.dfHeader);
  const df = DF.exec(line);
  if (df) {
    const pct = Number(df[5]);
    const tone: Tone = pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : 'good';
    const spans = [...span(line, df[1], 'name'), ...span(line, `${df[5]}%`, tone === 'good' ? 'good' : tone === 'warn' ? 'warn' : 'bad'), ...span(line, df[6], 'path', line.length - df[6].length)];
    return plain('disk', tone, pct >= 90 ? NOTES.dfFull : pct >= 75 ? NOTES.dfHigh : NOTES.dfOk, spans);
  }

  // free
  if (/^\s+total\s+used\s+free/.test(line)) return plain('heading', 'muted', NOTES.memHeader);
  if (/^Mem:\s/.test(t)) return plain('memory', 'info', NOTES.memLine, span(line, 'Mem:', 'name'));
  if (/^Swap:\s/.test(t)) return plain('memory', 'info', NOTES.swapLine, span(line, 'Swap:', 'name'));

  // systemctl status
  const active = /^Active: (\S+)(?: \(([^)]+)\))?/.exec(t);
  if (active) {
    const state = active[1];
    const tone: Tone = state === 'active' ? 'good' : state === 'failed' ? 'bad' : state === 'activating' || state === 'reloading' ? 'warn' : 'muted';
    const note = state === 'active' ? NOTES.svcRunning : state === 'failed' ? NOTES.svcFailed : tone === 'warn' ? NOTES.svcActivating : NOTES.svcInactive;
    return plain('service', tone, note, span(line, active[0].slice(8), tone === 'good' ? 'good' : tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'code'));
  }
  if (/^Loaded: /.test(t)) {
    const spans = [...span(line, 'enabled', 'good'), ...span(line, 'disabled', 'warn'), ...span(line, 'not-found', 'bad')];
    return plain('service', 'plain', NOTES.svcLoaded, spans);
  }
  if (/^Main PID: \d+/.test(t)) return plain('service', 'plain', NOTES.svcProcess, span(line, /\d+/.exec(t)![0], 'value'));
  if (/^[●○×]\s+\S+\.(service|socket|timer|mount)/.test(t)) {
    const bad = t.startsWith('×') || /failed/.test(t);
    return plain('service', bad ? 'bad' : 'info', undefined, span(line, t.split(/\s+/)[1], 'name'));
  }

  // ip addr / ip route
  const ifh = /^\d+: ([\w@.-]+): <([^>]*)>/.exec(line);
  if (ifh) {
    const name = ifh[1];
    const lo = name === 'lo';
    const up = /\bUP\b/.test(ifh[2]) && !/state DOWN/.test(line);
    return plain('network', lo ? 'muted' : up ? 'good' : 'bad', lo ? NOTES.ifLoopback : up ? NOTES.ifUp : NOTES.ifDown,
      [...span(line, name, 'name'), ...span(line, up ? 'UP' : 'DOWN', up ? 'good' : 'bad', ifh[0].length)]);
  }
  const inet = /^\s+inet(6?) ([\da-f.:]+\/\d+)/.exec(line);
  if (inet) return plain('network', 'plain', inet[1] ? NOTES.ifInet6 : NOTES.ifInet, span(line, inet[2], 'value'));
  if (/^\s+link\/ether [\da-f:]{17}/.test(line)) return plain('network', 'muted', NOTES.ifMac, span(line, /[\da-f:]{17}/.exec(line)![0], 'value'));
  const brief = /^([\w@.-]+)\s+(UP|DOWN|UNKNOWN)\s+([\da-f.:/\s]*)$/.exec(line);
  if (brief) return plain('network', brief[2] === 'DOWN' ? 'bad' : brief[1] === 'lo' ? 'muted' : 'good', NOTES.ifBrief, [...span(line, brief[1], 'name'), ...span(line, brief[2], brief[2] === 'DOWN' ? 'bad' : 'good', brief[1].length)]);
  if (/^default via [\d.:a-f]+/.test(t)) return plain('network', 'good', NOTES.routeDefault, span(line, /via (\S+)/.exec(t)![1], 'value'));
  if (/^[\d.]+\/\d+ (via|dev) /.test(t)) return plain('network', 'plain', NOTES.route, span(line, t.split(' ')[0], 'value'));

  // ping
  if (/bytes from .*time[=<][\d.]+ ?ms/.test(t)) return plain('network', 'good', NOTES.pingReply, span(line, /time[=<][\d.]+ ?ms/.exec(t)![0], 'good'));
  const loss = /(\d+(?:\.\d+)?)% packet loss/.exec(t);
  if (loss) {
    const bad = Number(loss[1]) > 0;
    return plain('network', Number(loss[1]) >= 100 ? 'bad' : bad ? 'warn' : 'good', bad ? NOTES.pingLoss : NOTES.pingSummary, span(line, loss[0], bad ? 'bad' : 'good'));
  }
  if (/^rtt |^round-trip /.test(t) || /^--- .* ping statistics ---$/.test(t)) return plain('network', 'muted', NOTES.pingSummary);

  // ss / netstat
  if (/^(Netid|Proto)\s+(State|Recv-Q)/.test(t)) return plain('heading', 'muted', NOTES.listenHeader);
  if (/^(tcp|udp|tcp6|udp6)\s+(\S+\s+)?\d+\s+\d+\s+\S+:\S+\s+\S+/.test(t) || /^(tcp|udp)\s+(LISTEN|UNCONN|ESTAB)/.test(t)) {
    if (/LISTEN|UNCONN/.test(t) || /^udp/.test(t)) {
      const port = /[\]*\d.:a-f%\w]+:(\d+|\*)\s/.exec(t.replace(/^\S+\s+(\S+\s+)?\d+\s+\d+\s+/, ''));
      return plain('network', 'info', NOTES.listening, port ? span(line, port[0].trim(), 'value') : []);
    }
    if (/ESTAB/.test(t)) return plain('network', 'plain', NOTES.established);
  }

  // ps / top
  if (/^\s*(USER|UID)\s+PID\s+/.test(line) || /^\s*PID\s+(USER|TTY)\s+/.test(line)) return plain('heading', 'muted', NOTES.psHeader);

  // apt / dnf
  if (/^(Get|Hit|Ign):\d+ /.test(t)) return plain('progress', 'muted', NOTES.aptFetch);
  if (/^(Setting up|Unpacking|Preparing to unpack|Installing|Upgrading|Cleanup|Verifying) /.test(t)) return plain('progress', 'muted', NOTES.aptSetup);
  if (/\d+ upgraded, \d+ newly installed|^(Install|Upgrade|Remove)\s+\d+ Packages?/.test(t)) return plain('progress', 'info', NOTES.aptSummary);
  if (/Do you want to continue\? \[Y\/n\]|Is this ok \[y\/N\]/.test(t)) return plain('prompt', 'info', NOTES.aptConfirm, span(line, /\[[Yy]\/[Nn]\]/.exec(t)![0], 'code'));

  // logs
  const log = SYSLOG.exec(line);
  if (log) {
    const bad = /\b(error|fail(ed|ure)?|fatal|panic|denied|refused|segfault|oom)\b/i.test(line.slice(log[0].length));
    return plain('log', bad ? 'bad' : 'plain', bad ? NOTES.logError : NOTES.logLine, [...span(line, log[1], 'code'), ...span(line, log[3], 'name', log[1].length + log[2].length)]);
  }

  // login banners
  if (/^Last login: /.test(t)) return plain('output', 'info', NOTES.lastLogin);
  if (/^(Welcome to |\s*\* (Documentation|Management|Support):)/.test(line)) return plain('output', 'muted', NOTES.motd);

  void prev;
  return byRule(GENERIC) ?? plain('output', 'plain');
}

/** Reads the screen, top to bottom. The mode is where you are now (the last prompt, editor or pager). */
export function explainScreen(screen: string[]): Explanation {
  const clean = screen.map((l) => l.replace(/\s+$/, ''));
  const lines: ExplainedLine[] = [];
  let last: PromptParts | null = null;
  let lastPromptIndex = -1;
  let system: string | undefined;
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i];
    // A two-line prompt: an optional "(env)" line, then "user@host [MINGW64] ~/folder", then "$ command".
    const header = parsePromptHeader(line);
    if (header && parseSigilLine(clean[i + 1] ?? '')) {
      const spans: Span[] = [...span(line, header.user, 'user'), ...span(line, header.host, 'host', header.user.length)];
      let at = header.user.length + 1 + header.host.length;
      if (header.system) { const s = span(line, header.system, 'value', at); spans.push(...s); at = s[0]?.end ?? at; }
      spans.push(...span(line, header.path, 'path', at));
      if (header.branch) spans.push(...span(line, `(${header.branch})`, 'name', at));
      lines.push({ text: line, kind: 'prompt', tone: 'info', note: header.system ? NOTES.promptHeaderMsys : NOTES.promptHeader, spans });
      const sigil = parseSigilLine(clean[i + 1])!;
      const envAbove = parseEnvLine(clean[i - 1] ?? '');
      if (envAbove && lines.length >= 2) lines[lines.length - 2] = { text: clean[i - 1], kind: 'prompt', tone: 'info', note: NOTES.promptEnv, spans: span(clean[i - 1], `(${envAbove})`, 'value') };
      const parts: PromptParts = { ...sigil, user: header.user, host: header.host, path: header.path, system: header.system, env: envAbove ?? undefined };
      const explained = explainPromptLine(clean[i + 1], parts, true)!;
      lines.push(explained);
      last = parts;
      lastPromptIndex = lines.length - 1;
      if (header.system) system = header.system;
      i++;
      continue;
    }
    const prompt = explainPromptLine(line);
    if (prompt) {
      lines.push(prompt);
      last = parsePrompt(line);
      lastPromptIndex = lines.length - 1;
      continue;
    }
    lines.push(explainOutputLine(line, lines[lines.length - 1]));
  }
  if (system) for (const l of lines) if (l.note === NOTES.notFound) l.note = NOTES.notFoundMsys;
  const tail = lines.slice(-4).map((l) => l.text.trim());
  const end = tail[tail.length - 1] ?? '';
  let mode: ShellMode | undefined;
  const tildes = lines.filter((l) => /^~\s*$/.test(l.text)).length;
  if (lines.some((l) => /^-- (INSERT|VISUAL|REPLACE)/.test(l.text.trim())) || tildes >= 3) mode = 'vim';
  else if (lines.some((l) => /\^X (Exit|Close)/.test(l.text)) || /^\s*GNU nano /.test(lines[0]?.text ?? '')) mode = 'nano';
  else if (/^\(END\)$|^--More--|^:$|\(END\)$/.test(end)) mode = 'pager';
  else if (/password[^:]*:\s*$/i.test(end) || /^Password:$/.test(end)) mode = 'password';
  else if (/^>>>/.test(end)) mode = 'python';
  else if (last) mode = last.sigil === '#' ? 'root' : 'user';
  return {
    mode, prompt: last?.prompt, user: last?.user, host: last?.host, path: last?.path, system: last?.system ?? system, env: last?.env,
    promptLine: lastPromptIndex >= 0 ? lastPromptIndex : undefined, lines,
  };
}

/** The mode for the badge: from the cursor line, or the screen when the cursor line alone can't tell. */
export function modeAtCursor(cursorLine: string, screen: string[]): ShellMode | undefined {
  const p = parsePrompt(cursorLine);
  if (p) return p.sigil === '#' ? 'root' : 'user';
  const r = explainScreen(screen.slice(-30));
  return r.mode === 'user' || r.mode === 'root' ? undefined : r.mode;
}

export function splitSpans(text: string, spans: Span[]): { text: string; cls: SpanClass | '' }[] {
  const out: { text: string; cls: SpanClass | '' }[] = [];
  let at = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    if (s.start < at || s.end <= s.start) continue;
    if (s.start > at) out.push({ text: text.slice(at, s.start), cls: '' });
    out.push({ text: text.slice(s.start, s.end), cls: s.cls });
    at = s.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), cls: '' });
  return out;
}

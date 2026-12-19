// Reads what ansible and ansible-playbook print: plays, tasks, each host's result, the recap at
// the end, and the reason a host failed, with a hint on what usually fixes it. Also explains single
// lines for the Linux extension's On Screen view. Notes and hints are fixed English sentences, so
// they can be translated. Pure, so testable.

export type HostStatus = 'ok' | 'changed' | 'skipped' | 'failed' | 'unreachable' | 'ignored' | 'rescued';

export interface HostResult {
  host: string;
  status: HostStatus;
  /** The loop item, for tasks with a loop. */
  item?: string;
  /** Ansible's own message (user data: never translated). */
  msg?: string;
}

export interface TaskRun {
  name: string;
  /** "TASK" or "RUNNING HANDLER". */
  handler: boolean;
  results: HostResult[];
}

export interface RecapLine {
  host: string;
  ok: number;
  changed: number;
  unreachable: number;
  failed: number;
  skipped: number;
  rescued: number;
  ignored: number;
}

export interface Failure {
  host: string;
  task: string;
  unreachable: boolean;
  msg: string;
  /** A fixed English hint, or undefined when none fits. */
  hint?: string;
}

export interface RunSummary {
  plays: string[];
  tasks: TaskRun[];
  recap: RecapLine[];
  failures: Failure[];
  /** Ad-hoc results (ansible without a playbook): one per host. */
  adhoc: HostResult[];
  /** An ERROR! line: Ansible stopped before running anything. */
  error?: string;
  warnings: string[];
  /** The recap was printed, or every ad-hoc host answered and the prompt came back. */
  finished: boolean;
}

export function emptySummary(): RunSummary {
  return { plays: [], tasks: [], recap: [], failures: [], adhoc: [], warnings: [], finished: false };
}

/** Removes colors and other escape sequences, and keeps what a carriage return left on the line. */
export function cleanLine(raw: string): string {
  const s = raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b[()][A-Z0-9]|\x1b[=>78]/g, '');
  const parts = s.replace(/\r+$/, '').split('\r');
  return parts[parts.length - 1].replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

/** The "msg" of a result's JSON, which may be cut off at the end of a line. */
export function messageOf(json: string): string | undefined {
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    for (const k of ['msg', 'stderr', 'reason']) if (typeof v[k] === 'string' && v[k]) return v[k] as string;
    if (Array.isArray(v.stderr_lines) && v.stderr_lines.length) return String(v.stderr_lines.join('\n'));
  } catch { /* fall through */ }
  const m = /"(?:msg|stderr|reason)"\s*:\s*"((?:[^"\\]|\\.)*)"?/.exec(json);
  if (!m) return undefined;
  try { return JSON.parse(`"${m[1]}"`) as string; } catch { return m[1]; }
}

export const HINTS = {
  becomePass: 'The task needs sudo and Ansible was not given the password: run again with -K (Ask for the sudo password).',
  becomeWrong: 'The sudo password was wrong, or this user may not use sudo on that host.',
  sshKey: 'The host refused the login: copy your SSH key to it (ssh-copy-id), give the right user, or use -k to type the password.',
  hostKey: 'The host is not in known_hosts yet, or its key changed: log in once with ssh to check and accept it.',
  timeout: 'Nothing answered at that address: check the address and port, that the host is on, and that a firewall lets SSH through.',
  refused: 'The host answered but nothing listens for SSH on that port: start the SSH service or fix the port.',
  resolve: 'The name could not be turned into an address: fix the host name or give its address (ansible_host).',
  python: 'There is no Python on the host where Ansible looked for it: install python3, or set ansible_python_interpreter.',
  noPackage: 'The package tool does not know that name: check the spelling, update the package lists, or the name may differ on this system.',
  noModule: 'Ansible does not know that module: check its name, or install the collection it comes from with ansible-galaxy.',
  missingDep: 'The module needs a program or Python library that is not on the host: install what the message names, or run without check mode if the module can install it itself.',
  noSsh: 'The control node has no ssh program: install the OpenSSH client there (the openssh-client package).',
  noFile: 'A file the task needs is missing: check the path, which is relative to the playbook for src and on the host for dest.',
  undefinedVar: 'A variable used here has no value: define it in vars, the inventory or with -e, or add a default.',
  syntax: 'The playbook has a mistake in its YAML near the line shown: often indenting, a tab, or a value that starts with {{ without quotes.',
  noHosts: 'No host matches: check the inventory (-i) and the host or group name.',
  locked: 'Another program is installing packages on the host right now: wait for it to finish and run again.',
  command: 'The command itself failed on the host: its own error is in the message.',
} as const;

/** A hint for a failure message, or undefined. */
export function hintFor(msg: string): string | undefined {
  const rules: [RegExp, string][] = [
    [/Missing sudo password|a password is required|sudo: a terminal is required/i, HINTS.becomePass],
    [/Incorrect sudo password|is not in the sudoers file|incorrect password attempts/i, HINTS.becomeWrong],
    [/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i, HINTS.hostKey],
    [/Permission denied \(|Authentication failed|Invalid\/incorrect password/i, HINTS.sshKey],
    [/Could not resolve hostname|Name or service not known|nodename nor servname/i, HINTS.resolve],
    [/Connection refused/i, HINTS.refused],
    [/timed out|No route to host|Network is unreachable/i, HINTS.timeout],
    [/python[\d.]*: (not found|No such file)|interpreter.*not found|No module named ['"]?ansible/i, HINTS.python],
    [/No package matching|Unable to find a match|No match for argument|no available installation candidate/i, HINTS.noPackage],
    [/couldn't resolve module\/action|was not found in configured module paths/i, HINTS.noModule],
    [/is undefined|undefined variable/i, HINTS.undefinedVar],
    [/Could not get lock|dpkg frontend lock|waiting for cache lock/i, HINTS.locked],
    [/must be installed|is required for this module|Failed to import the required Python library/i, HINTS.missingDep],
    [/Unable to execute ssh command|ssh: not found|No such file or directory: b?'ssh'/i, HINTS.noSsh],
    [/Could not find or access|No such file or directory|does not exist/i, HINTS.noFile],
    [/non-zero return code/i, HINTS.command],
  ];
  return rules.find(([re]) => re.test(msg))?.[1];
}

const RE = {
  play: /^PLAY \[(.*)\] \**\s*$/,
  task: /^(TASK|RUNNING HANDLER) \[(.*)\] \**\s*$/,
  recapHead: /^PLAY RECAP \**\s*$/,
  recap: /^(\S+)\s+:\s+ok=(\d+)\s+changed=(\d+)\s+unreachable=(\d+)\s+failed=(\d+)(?:\s+skipped=(\d+))?(?:\s+rescued=(\d+))?(?:\s+ignored=(\d+))?/,
  result: /^(ok|changed|skipping|fatal|failed|included): \[([^\]]+)\](?:: (FAILED!|UNREACHABLE!))?(?: => \(item=(.*?)\))?(?: \(item=(.*?)\))?(?: => (.*))?$/,
  adhoc: /^(\S+) \| (SUCCESS|CHANGED|FAILED!?|UNREACHABLE!)(?: \| rc=(\d+))?(?: >>| =>)?(.*)$/,
  // "ERROR! ..." up to ansible-core 2.18, "[ERROR]: ..." from 2.19.
  error: /^(?:ERROR! |\[ERROR\]: )(.*)$/,
  warning: /^\[(WARNING|DEPRECATION WARNING)\]: (.*)$/,
  ignoring: /^\.\.\.ignoring$/,
};

/** Reads the output of a run, line by line, as it arrives. */
export class RunReader {
  summary: RunSummary = emptySummary();
  private partial = '';
  private task: TaskRun | null = null;
  private inRecap = false;
  /** The last result line, waiting for a message on the next lines (multi-line JSON). */
  private pending: { failure?: Failure; result: HostResult; json: string } | null = null;

  /** Feeds raw terminal output. Returns true when something in the summary changed. */
  feed(chunk: string): boolean {
    const text = this.partial + chunk;
    const lines = text.split('\n');
    this.partial = lines.pop() ?? '';
    let changed = false;
    for (const l of lines) if (this.line(cleanLine(l))) changed = true;
    // Ad-hoc runs and early errors print no recap: the shell prompt coming back (a line still
    // waiting for input, ending in $, # or %) says they are done.
    const s = this.summary;
    if (!s.finished && (s.adhoc.length || s.error) && /\S[$#%]\s?$/.test(cleanLine(this.partial)) && !this.pending) {
      s.finished = true;
      changed = true;
    }
    return changed;
  }

  /** Reads the rest when the output is complete (as with lines read from the screen). */
  flush(): boolean {
    const p = this.partial;
    this.partial = '';
    const a = p ? this.line(cleanLine(p)) : false;
    const b = this.settle();
    return a || b;
  }

  private settle(): boolean {
    const p = this.pending;
    this.pending = null;
    if (!p || p.result.msg) return false;
    const msg = messageOf(p.json);
    if (!msg) return false;
    p.result.msg = msg;
    if (p.failure) { p.failure.msg = msg; p.failure.hint = hintFor(msg); }
    return true;
  }

  /** Reads one clean line. True when the summary changed. */
  line(line: string): boolean {
    const s = this.summary;
    const t = line.trimEnd();
    if (this.pending) {
      // A result's JSON spread over several lines ends with a "}" at the start of a line.
      if (/^\s/.test(t) || t === '}' || t.startsWith('"')) {
        this.pending.json += t;
        if (t === '}') return this.settle();
        return false;
      }
      this.settle();
    }
    let m: RegExpExecArray | null;
    if ((m = RE.play.exec(t))) { s.plays.push(m[1]); this.inRecap = false; this.task = null; return true; }
    if ((m = RE.task.exec(t))) {
      this.task = { name: m[2], handler: m[1] !== 'TASK', results: [] };
      s.tasks.push(this.task);
      return true;
    }
    if (RE.recapHead.test(t)) { this.inRecap = true; return true; }
    if (this.inRecap && (m = RE.recap.exec(t))) {
      const n = (i: number) => Number(m![i] ?? 0);
      const line: RecapLine = { host: m[1], ok: n(2), changed: n(3), unreachable: n(4), failed: n(5), skipped: n(6), rescued: n(7), ignored: n(8) };
      s.recap = [...s.recap.filter((r) => r.host !== line.host), line];
      s.finished = true;
      return true;
    }
    if ((m = RE.result.exec(t))) {
      const [, word, host, kind, item1, item2, rest] = m;
      if (word === 'included') return false;
      const status: HostStatus = word === 'ok' ? 'ok' : word === 'changed' ? 'changed' : word === 'skipping' ? 'skipped' : kind === 'UNREACHABLE!' ? 'unreachable' : 'failed';
      const result: HostResult = { host, status, item: item1 ?? item2 };
      if (!this.task) { this.task = { name: '', handler: false, results: [] }; s.tasks.push(this.task); }
      this.task.results.push(result);
      let failure: Failure | undefined;
      if (status === 'failed' || status === 'unreachable') {
        failure = { host, task: this.task.name, unreachable: status === 'unreachable', msg: '' };
        s.failures.push(failure);
      }
      if (rest !== undefined) {
        const msg = messageOf(rest);
        if (msg) { result.msg = msg; if (failure) { failure.msg = msg; failure.hint = hintFor(msg); } }
        else if (rest.trim().startsWith('{') && !rest.trim().endsWith('}')) this.pending = { failure, result, json: rest.trim() };
      }
      return true;
    }
    if (RE.ignoring.test(t)) {
      const last = s.failures.pop();
      if (last && this.task) {
        const r = [...this.task.results].reverse().find((x) => x.host === last.host && x.status === 'failed');
        if (r) r.status = 'ignored';
      }
      return true;
    }
    if ((m = RE.adhoc.exec(t))) {
      const [, host, word, , rest] = m;
      const status: HostStatus = word === 'SUCCESS' ? 'ok' : word === 'CHANGED' ? 'changed' : word === 'UNREACHABLE!' ? 'unreachable' : 'failed';
      const result: HostResult = { host, status };
      s.adhoc = [...s.adhoc.filter((r) => r.host !== host), result];
      let failure: Failure | undefined;
      if (status === 'failed' || status === 'unreachable') {
        failure = { host, task: '', unreachable: status === 'unreachable', msg: '' };
        s.failures = [...s.failures.filter((f) => f.host !== host || f.task), failure];
      }
      const json = rest.trim();
      if (json.startsWith('{')) {
        const msg = messageOf(json);
        if (msg) { result.msg = msg; if (failure) { failure.msg = msg; failure.hint = hintFor(msg); } }
        else if (!json.endsWith('}')) this.pending = { failure, result, json };
      }
      return true;
    }
    if ((m = RE.error.exec(t))) {
      // From 2.19 a failed task is also announced this way, before its fatal line: that one counts.
      if (/^Task failed/.test(m[1]) || s.tasks.length || s.adhoc.length) return false;
      s.error = m[1];
      if (t.startsWith('ERROR! ')) s.finished = true;
      return true;
    }
    if ((m = RE.warning.exec(t))) { s.warnings.push(m[2]); return true; }
    return false;
  }
}

/** Reads a whole text at once, such as the lines on the screen. */
export function readRun(lines: string[]): RunSummary {
  const r = new RunReader();
  for (const l of lines) r.line(cleanLine(l));
  r.flush();
  return r.summary;
}

/** Counts per host, from the recap when there is one, else from the results seen so far. */
export function hostTotals(s: RunSummary): RecapLine[] {
  if (s.recap.length) return s.recap;
  const by = new Map<string, RecapLine>();
  const get = (host: string) => {
    let r = by.get(host);
    if (!r) { r = { host, ok: 0, changed: 0, unreachable: 0, failed: 0, skipped: 0, rescued: 0, ignored: 0 }; by.set(host, r); }
    return r;
  };
  for (const res of [...s.tasks.flatMap((t) => t.results), ...s.adhoc]) {
    const r = get(res.host);
    if (res.status === 'ok') r.ok++;
    else if (res.status === 'changed') { r.ok++; r.changed++; }
    else if (res.status === 'skipped') r.skipped++;
    else if (res.status === 'failed') r.failed++;
    else if (res.status === 'unreachable') r.unreachable++;
    else if (res.status === 'ignored') { r.ok++; r.ignored++; }
  }
  return [...by.values()];
}

// ---------- single lines, for the Linux extension's On Screen view ----------

export const LINE_NOTES = {
  play: 'A play starts: Ansible works through its tasks on the hosts it names.',
  task: 'A task starts. The lines under it say how it went on each host.',
  handler: 'A handler runs: a task that waits until another task changed something, such as restarting a service after its settings changed.',
  ok: 'Ansible: nothing needed changing on this host, it was already as the task asks.',
  changed: 'Ansible: the task changed something on this host.',
  skipping: 'Ansible: skipped on this host, because its "when" condition was false.',
  fatal: 'Ansible: the task failed on this host, so Ansible runs no more tasks there. The msg part says why.',
  unreachable: 'Ansible could not log in to this host over SSH: check the address, the user, your key, and that SSH runs there.',
  itemFailed: 'Ansible: the task failed for one item of its loop on this host.',
  ignoring: 'The failure above is ignored (ignore_errors), so the play goes on.',
  recap: 'The summary: one line per host with how many tasks were ok, changed, unreachable or failed.',
  recapGood: 'This host finished with no failures.',
  recapBad: 'This host had failures or could not be reached: look for its fatal lines above.',
  error: 'Ansible stopped before running anything, usually because of a mistake in the playbook or a missing file. The lines after it point at the spot.',
  taskError: 'Ansible: a task failed. The lines below say on which host and why.',
  warning: 'A warning from Ansible: the run goes on, but read it.',
  noHosts: 'Ansible found no hosts: the inventory is missing or the pattern matches no host. Check -i and the host or group name.',
  adhocOk: 'Ansible: the module ran on this host and changed nothing.',
  adhocChanged: 'Ansible: the module ran on this host and changed something, or ran a command; its output follows.',
  adhocFailed: 'Ansible: the module failed on this host. The message after it says why.',
  pong: 'The host answered the ping: Ansible can log in and run Python there.',
} as const;

/** Explains one screen line, or null when it is not Ansible output. Shared as a "linux.screen" reader. */
export function explainAnsibleLine(raw: string): { kind: string; tone: string; note: string } | null {
  const t = cleanLine(raw).trimEnd();
  let m: RegExpExecArray | null;
  if (RE.play.test(t)) return { kind: 'heading', tone: 'info', note: LINE_NOTES.play };
  if ((m = RE.task.exec(t))) return { kind: 'heading', tone: 'info', note: m[1] === 'TASK' ? LINE_NOTES.task : LINE_NOTES.handler };
  if (RE.recapHead.test(t)) return { kind: 'heading', tone: 'info', note: LINE_NOTES.recap };
  if ((m = RE.recap.exec(t))) {
    const bad = Number(m[4]) + Number(m[5]) > 0;
    return { kind: 'output', tone: bad ? 'bad' : 'good', note: bad ? LINE_NOTES.recapBad : LINE_NOTES.recapGood };
  }
  if ((m = RE.result.exec(t))) {
    const [, word, , kind] = m;
    if (word === 'ok') return { kind: 'output', tone: 'good', note: LINE_NOTES.ok };
    if (word === 'changed') return { kind: 'output', tone: 'warn', note: LINE_NOTES.changed };
    if (word === 'skipping') return { kind: 'output', tone: 'muted', note: LINE_NOTES.skipping };
    if (kind === 'UNREACHABLE!') return { kind: 'error', tone: 'bad', note: LINE_NOTES.unreachable };
    if (word === 'failed') return { kind: 'error', tone: 'bad', note: LINE_NOTES.itemFailed };
    if (word === 'fatal') return { kind: 'error', tone: 'bad', note: LINE_NOTES.fatal };
  }
  if (RE.ignoring.test(t)) return { kind: 'warning', tone: 'warn', note: LINE_NOTES.ignoring };
  if ((m = RE.adhoc.exec(t))) {
    if (m[2] === 'SUCCESS') return { kind: 'output', tone: 'good', note: LINE_NOTES.adhocOk };
    if (m[2] === 'CHANGED') return { kind: 'output', tone: 'warn', note: LINE_NOTES.adhocChanged };
    if (m[2] === 'UNREACHABLE!') return { kind: 'error', tone: 'bad', note: LINE_NOTES.unreachable };
    return { kind: 'error', tone: 'bad', note: LINE_NOTES.adhocFailed };
  }
  if (/^\s*"ping": "pong"/.test(t)) return { kind: 'output', tone: 'good', note: LINE_NOTES.pong };
  if ((m = RE.error.exec(t))) return { kind: 'error', tone: 'bad', note: /^Task failed/.test(m[1]) ? LINE_NOTES.taskError : LINE_NOTES.error };
  if ((m = RE.warning.exec(t))) {
    const none = /provided hosts list is empty|Could not match supplied host pattern|No hosts matched/i.test(m[2]);
    return { kind: 'warning', tone: 'warn', note: none ? LINE_NOTES.noHosts : LINE_NOTES.warning };
  }
  return null;
}

/** Every English text this file shows, for the translation check. */
export function resultTexts(): string[] {
  return [...Object.values(HINTS), ...Object.values(LINE_NOTES)];
}

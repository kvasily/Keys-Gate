// Runs a user's automation script against one connection: JavaScript in a worker thread,
// Python in a child process of the user's own interpreter.
// Scripts are the user's own code and run with the user's permissions, like any local script.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { EscapeStripper } from '../shared/productivity';
import { PYTHON_BOOT } from './pythonBoot';

export interface ScriptHost {
  /** Sends to a connection: the script's own (no id) or another tab's. */
  send(text: string, connectionId?: string): boolean;
  prompt(message: string, secret: boolean): Promise<string | null>;
  log(line: string): void;
  done(error?: string): void;
  /** Open tabs in the same window. */
  tabs?(): ScriptTabInfo[];
  /** Opens a tab for a saved session name or a target such as user@host; resolves with its id once connected. */
  connect?(target: string, timeoutMs: number): Promise<string>;
  disconnect?(connectionId: string): void;
  /** SFTP over a tab's SSH connection (the script's own when no id is given). */
  sftp?(op: string, args: string[], connectionId?: string): Promise<unknown>;
  clipboardRead?(): string | Promise<string>;
  clipboardWrite?(text: string): void;
  /** Shows a message with an OK button; resolves when it is closed. */
  messageBox?(message: string, title: string): Promise<void>;
  /** Asks a yes/no question. */
  confirm?(message: string, title: string): Promise<boolean>;
  /** Asks for a file or folder to open, or a file to save. Null when cancelled. */
  chooseFile?(options: ScriptFileOptions): Promise<string | null>;
}

export interface ScriptFileOptions {
  title?: string;
  /** Ask for a path to save to instead of an existing file. */
  save?: boolean;
  /** Ask for a folder. */
  folder?: boolean;
  defaultPath?: string;
  /** File extensions to offer, without dots, e.g. ['txt', 'csv']. */
  extensions?: string[];
}

export interface ScriptTabInfo {
  id: string;
  name: string;
  host: string;
  protocol: string;
  connected: boolean;
}

export interface ScriptSessionInfo {
  name: string;
  host: string;
  protocol: string;
  username: string;
}

const MAX_BUFFER = 1024 * 1024;

// The worker bootstraps the `kg` API and runs the script body as an async function.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
let seq = 0;
const pending = new Map();
parentPort.on('message', (m) => {
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.error) p.reject(new Error(m.error)); else p.resolve(m.value);
});
const call = (op, args) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  parentPort.postMessage({ id, op, args });
});
const log = (...a) => parentPort.postMessage({ op: 'log', args: [a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')] });
const fs = require('node:fs/promises');
const pat = (p) => p instanceof RegExp ? { source: p.source, flags: p.flags } : String(p);
const sftpCalls = (tid) => Object.freeze(Object.fromEntries(
  ['list', 'upload', 'download', 'mkdir', 'remove', 'rename', 'exists', 'stat', 'realpath']
    .map((op) => [op, (...a) => call('sftp', [op, a.map(String), tid])]),
));
// Calls that work on one tab; tid null is the tab the script was started in.
const tabCalls = (tid) => ({
  send: (text) => call('send', [String(text), tid]),
  sendLine: (text = '') => call('send', [String(text) + '\\r', tid]),
  waitFor: (pattern, timeoutMs = 0) => call('waitFor', [pat(pattern), Number(timeoutMs) || 0, tid]),
  screen: () => call('screen', [tid]),
  disconnect: () => call('disconnect', [tid]),
  sftp: sftpCalls(tid),
});
const tabObject = (info) => Object.freeze({ ...info, ...tabCalls(info.id) });
const kg = Object.freeze({
  session: Object.freeze(workerData.session),
  ...tabCalls(null),
  sleep: (ms) => new Promise((r) => setTimeout(r, Number(ms) || 0)),
  prompt: (message, options) => call('prompt', [String(message), !!(options && options.secret)]),
  log,
  tabs: () => call('tabs', []).then((list) => list.map(tabObject)),
  tab: (id) => tabObject({ id: String(id) }),
  connect: (target, options) => call('connect', [String(target), Number(options && options.timeoutMs) || 30000]).then((id) => tabObject({ id })),
  clipboard: Object.freeze({
    read: () => call('clipboardRead', []),
    write: (text) => call('clipboardWrite', [String(text)]),
  }),
  args: Object.freeze([...workerData.args]),
  messageBox: (message, options) => call('messageBox', [String(message), String((options && options.title) || '')]),
  confirm: (message, options) => call('confirm', [String(message), String((options && options.title) || '')]),
  chooseFile: (options) => call('chooseFile', [{
    title: options && options.title ? String(options.title) : undefined,
    save: !!(options && options.save),
    folder: !!(options && options.folder),
    defaultPath: options && options.defaultPath ? String(options.defaultPath) : undefined,
    extensions: options && Array.isArray(options.extensions) ? options.extensions.map(String) : undefined,
  }]),
  readFile: (path) => fs.readFile(String(path), 'utf8'),
  writeFile: (path, text) => fs.writeFile(String(path), String(text)),
  appendFile: (path, text) => fs.appendFile(String(path), String(text)),
  fileExists: (path) => fs.access(String(path)).then(() => true, () => false),
});
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let fn;
try {
  fn = new AsyncFunction('kg', 'console', workerData.code);
} catch (e) {
  parentPort.postMessage({ op: 'done', error: 'Syntax error: ' + e.message });
}
if (fn) fn(kg, { log, info: log, warn: log, error: log }).then(
  () => parentPort.postMessage({ op: 'done' }),
  (e) => parentPort.postMessage({ op: 'done', error: (e && e.message) || String(e) }),
);
`;

interface Waiter {
  match: (text: string) => { index: number; end: number; text: string } | null;
  resolve: (v: string) => void;
  reject: (e: Error) => void;
  timer?: NodeJS.Timeout;
}

/** Output of one connection, as seen by the script. */
class Channel {
  buffer = '';
  private stripper = new EscapeStripper();
  private decoder = new TextDecoder();
  waiter: Waiter | null = null;

  push(data: Uint8Array): void {
    this.buffer += this.stripper.push(this.decoder.decode(data, { stream: true }));
    if (this.buffer.length > MAX_BUFFER) this.buffer = this.buffer.slice(-MAX_BUFFER / 2);
    this.check();
  }

  /** Output already matched is consumed, so the next waitFor only sees newer text. */
  check(): void {
    const w = this.waiter;
    if (!w) return;
    const m = w.match(this.buffer);
    if (!m) return;
    this.buffer = this.buffer.slice(m.end);
    this.waiter = null;
    if (w.timer) clearTimeout(w.timer);
    w.resolve(m.text);
  }

  cancel(error?: Error): void {
    const w = this.waiter;
    this.waiter = null;
    if (w?.timer) clearTimeout(w.timer);
    if (w && error) w.reject(error);
  }
}

type ScriptMessage = { id?: number; op: string; args?: unknown[]; error?: string };

/** Where a script runs; both runtimes speak the same request/reply messages. */
interface Runtime {
  post(msg: { id: number; value: unknown; error?: string }): void;
  terminate(): void;
}

export function isPythonScript(name: string): boolean {
  return /\.pyw?$/i.test(name);
}

/** Interpreters to try, in order. KEYSGATE_PYTHON names one explicitly. */
export function pythonCandidates(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string[] {
  if (env.KEYSGATE_PYTHON) return [env.KEYSGATE_PYTHON];
  return platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'];
}

function workerRuntime(code: string, session: object, args: string[], onMessage: (m: ScriptMessage) => void, onExit: (error?: string) => void): Runtime {
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { code, session, args } });
  worker.on('message', onMessage);
  worker.on('error', (err: Error) => onExit(err.message));
  worker.on('exit', () => onExit('Script stopped.'));
  return { post: (msg) => worker.postMessage(msg), terminate: () => void worker.terminate() };
}

function pythonRuntime(code: string, name: string, path: string | undefined, session: object, args: string[], onMessage: (m: ScriptMessage) => void, onExit: (error?: string) => void): Runtime {
  const candidates = pythonCandidates();
  let child: ReturnType<typeof spawn> | null = null;
  let stopped = false;
  let stderr = '';
  const start = (i: number): void => {
    if (stopped) return;
    if (i >= candidates.length) {
      onExit('Python was not found. Install Python 3, or set KEYSGATE_PYTHON to the interpreter to use.');
      return;
    }
    const argv = candidates[i] === 'py' ? ['-3', '-u', '-c', PYTHON_BOOT] : ['-u', '-c', PYTHON_BOOT];
    const c = spawn(candidates[i], argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    let started = false;
    c.once('spawn', () => {
      started = true;
      child = c;
      c.stdin!.write(JSON.stringify({ code, name, dir: path ? dirname(path) : '', session, args }) + '\n');
      if (stopped) c.kill();
    });
    c.once('error', (err: NodeJS.ErrnoException) => {
      if (!started && err.code === 'ENOENT') return start(i + 1);
      onExit(err.message);
    });
    c.stdin!.on('error', () => undefined);
    let buf = '';
    c.stdout!.setEncoding('utf8');
    c.stdout!.on('data', (d: string) => {
      buf += d;
      let n: number;
      while ((n = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, n).trim();
        buf = buf.slice(n + 1);
        if (!line) continue;
        try {
          onMessage(JSON.parse(line) as ScriptMessage);
        } catch {
          onMessage({ op: 'log', args: [line] });
        }
      }
    });
    c.stderr!.setEncoding('utf8');
    c.stderr!.on('data', (d: string) => { stderr = (stderr + d).slice(-2000); });
    c.on('close', (codeNum) => {
      if (!started) return;
      const detail = stderr.trim().split('\n').pop();
      onExit(codeNum ? `Python exited with code ${codeNum}${detail ? `: ${detail}` : ''}` : 'Script stopped.');
    });
  };
  start(0);
  return {
    post: (msg) => { if (child?.stdin?.writable) child.stdin.write(JSON.stringify(msg) + '\n'); },
    terminate: () => { stopped = true; child?.kill(); },
  };
}

export class ScriptRun {
  private runtime: Runtime;
  private channels = new Map<string, Channel>();
  private finished = false;

  /**
   * homeId: the connection the script was started in; output fed without an id goes there.
   * A name ending in .py runs as Python; path, when given, is added to Python's import path.
   * args are the script's arguments (kg.args).
   */
  constructor(readonly name: string, code: string, session: ScriptSessionInfo, private readonly host: ScriptHost, readonly homeId = '', path?: string, args: string[] = []) {
    this.channels.set(homeId, new Channel());
    const info = { ...session, id: homeId };
    const onMessage = (m: ScriptMessage) => void this.onMessage(m);
    const onExit = (error?: string) => this.finish(this.finished ? undefined : error);
    this.runtime = isPythonScript(name)
      ? pythonRuntime(code, name, path, info, args, onMessage, onExit)
      : workerRuntime(code, info, args, onMessage, onExit);
  }

  private channel(id: string): Channel {
    let c = this.channels.get(id);
    if (!c) this.channels.set(id, (c = new Channel()));
    return c;
  }

  /** Output from a connection in the script's window (its own when no id is given). */
  feed(data: Uint8Array, connectionId = this.homeId): void {
    if (!this.finished) this.channel(connectionId).push(data);
  }

  /** A connection closed: a waitFor on it fails instead of waiting for ever. */
  connectionClosed(connectionId: string): void {
    this.channels.get(connectionId)?.cancel(new Error('The session disconnected.'));
    if (connectionId !== this.homeId) this.channels.delete(connectionId);
  }

  stop(reason = 'Stopped by user.'): void {
    if (this.finished) return;
    this.finish(reason);
  }

  private finish(error?: string): void {
    if (this.finished) return;
    this.finished = true;
    for (const c of this.channels.values()) c.cancel();
    this.runtime.terminate();
    this.host.done(error);
  }

  private reply(id: number | undefined, value: unknown, error?: string): void {
    if (this.finished || id === undefined) return;
    this.runtime.post({ id, value, error });
  }

  private async onMessage(m: ScriptMessage): Promise<void> {
    const args = m.args ?? [];
    const target = (i: number) => (typeof args[i] === 'string' && args[i] !== this.homeId ? (args[i] as string) : undefined);
    try {
      switch (m.op) {
        case 'log':
          this.host.log(String(args[0]));
          return;
        case 'done':
          this.finished = true;
          for (const c of this.channels.values()) c.cancel();
          this.runtime.terminate();
          this.host.done(m.error);
          return;
        case 'send':
          return this.reply(m.id, this.host.send(String(args[0]), target(1)));
        case 'screen':
          return this.reply(m.id, this.channel((args[0] as string | null) ?? this.homeId).buffer.slice(-4096));
        case 'prompt':
          return this.reply(m.id, await this.host.prompt(String(args[0]), !!args[1]));
        case 'waitFor':
          return this.startWait(m.id, args[0] as string | { source: string; flags: string }, Number(args[1]) || 0, (args[2] as string | null) ?? this.homeId);
        case 'tabs':
          return this.reply(m.id, this.host.tabs?.() ?? []);
        case 'connect': {
          if (!this.host.connect) throw new Error('Opening sessions from a script is not available here.');
          const id = await this.host.connect(String(args[0]), Number(args[1]) || 30000);
          this.channel(id);
          return this.reply(m.id, id);
        }
        case 'disconnect': {
          const id = (args[0] as string | null) ?? this.homeId;
          this.host.disconnect?.(id);
          return this.reply(m.id, true);
        }
        case 'sftp': {
          if (!this.host.sftp) throw new Error('SFTP is not available here.');
          const id = (args[2] as string | null) ?? this.homeId;
          return this.reply(m.id, await this.host.sftp(String(args[0]), (args[1] as string[]) ?? [], id === this.homeId ? undefined : id));
        }
        case 'clipboardRead':
          return this.reply(m.id, (await this.host.clipboardRead?.()) ?? '');
        case 'messageBox':
          if (!this.host.messageBox) throw new Error('Message boxes are not available here.');
          await this.host.messageBox(String(args[0]), String(args[1] || '') || this.name);
          return this.reply(m.id, true);
        case 'confirm':
          if (!this.host.confirm) throw new Error('Questions are not available here.');
          return this.reply(m.id, await this.host.confirm(String(args[0]), String(args[1] || '') || this.name));
        case 'chooseFile': {
          if (!this.host.chooseFile) throw new Error('File pickers are not available here.');
          const o = (args[0] ?? {}) as ScriptFileOptions;
          return this.reply(m.id, await this.host.chooseFile({
            title: typeof o.title === 'string' ? o.title : undefined,
            save: !!o.save,
            folder: !!o.folder,
            defaultPath: typeof o.defaultPath === 'string' ? o.defaultPath : undefined,
            extensions: Array.isArray(o.extensions) ? o.extensions.map(String).map((e) => e.replace(/^\./, '')) : undefined,
          }));
        }
        case 'clipboardWrite':
          await this.host.clipboardWrite?.(String(args[0]));
          return this.reply(m.id, true);
      }
    } catch (err) {
      this.reply(m.id, null, (err as Error).message);
    }
  }

  private startWait(id: number | undefined, pattern: string | { source: string; flags: string }, timeoutMs: number, connectionId: string): void {
    let match: Waiter['match'];
    let label: string;
    if (typeof pattern === 'string') {
      label = JSON.stringify(pattern);
      match = (text) => {
        const i = text.indexOf(pattern);
        return i < 0 ? null : { index: i, end: i + pattern.length, text: pattern };
      };
    } else {
      let re: RegExp;
      try {
        re = new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));
      } catch (e) {
        return this.reply(id, null, (e as Error).message);
      }
      label = `/${pattern.source}/`;
      match = (text) => {
        const m = re.exec(text);
        return m ? { index: m.index, end: m.index + m[0].length, text: m[0] } : null;
      };
    }
    const channel = this.channel(connectionId);
    const waiter: Waiter = {
      match,
      resolve: (v) => this.reply(id, v),
      reject: (e) => this.reply(id, null, e.message),
    };
    if (timeoutMs > 0) {
      waiter.timer = setTimeout(() => {
        if (channel.waiter !== waiter) return;
        channel.waiter = null;
        waiter.reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`));
      }, timeoutMs);
    }
    channel.cancel(new Error('Another waitFor on the same tab replaced this one.'));
    channel.waiter = waiter;
    channel.check();
  }
}

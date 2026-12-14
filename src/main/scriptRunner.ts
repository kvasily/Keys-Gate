// Runs a user's JavaScript automation script in a worker thread against one connection.
// Scripts are the user's own code and run with the user's permissions, like any local script.
import { Worker } from 'node:worker_threads';
import { EscapeStripper } from '../shared/productivity';

export interface ScriptHost {
  send(text: string): boolean;
  prompt(message: string, secret: boolean): Promise<string | null>;
  log(line: string): void;
  done(error?: string): void;
}

export interface ScriptSessionInfo {
  name: string;
  host: string;
  protocol: string;
  username: string;
}

const MAX_BUFFER = 1024 * 1024;

// The worker bootstraps the `skrt` API and runs the script body as an async function.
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
const skrt = Object.freeze({
  session: Object.freeze(workerData.session),
  send: (text) => call('send', [String(text)]),
  sendLine: (text = '') => call('send', [String(text) + '\\r']),
  waitFor: (pattern, timeoutMs = 0) => call('waitFor', [pattern instanceof RegExp ? { source: pattern.source, flags: pattern.flags } : String(pattern), Number(timeoutMs) || 0]),
  sleep: (ms) => new Promise((r) => setTimeout(r, Number(ms) || 0)),
  prompt: (message, options) => call('prompt', [String(message), !!(options && options.secret)]),
  screen: () => call('screen', []),
  log,
});
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let fn;
try {
  fn = new AsyncFunction('skrt', 'console', workerData.code);
} catch (e) {
  parentPort.postMessage({ op: 'done', error: 'Syntax error: ' + e.message });
}
if (fn) fn(skrt, { log, info: log, warn: log, error: log }).then(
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

export class ScriptRun {
  private worker: Worker;
  private buffer = '';
  private stripper = new EscapeStripper();
  private decoder = new TextDecoder();
  private waiter: Waiter | null = null;
  private finished = false;

  constructor(readonly name: string, code: string, session: ScriptSessionInfo, private readonly host: ScriptHost) {
    this.worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { code, session } });
    this.worker.on('message', (m: { id?: number; op: string; args?: unknown[]; error?: string }) => void this.onMessage(m));
    this.worker.on('error', (err: Error) => this.finish(err.message));
    this.worker.on('exit', () => this.finish(this.finished ? undefined : 'Script stopped.'));
  }

  /** Output from the connection the script is attached to. */
  feed(data: Uint8Array): void {
    this.buffer += this.stripper.push(this.decoder.decode(data, { stream: true }));
    if (this.buffer.length > MAX_BUFFER) this.buffer = this.buffer.slice(-MAX_BUFFER / 2);
    this.checkWaiter();
  }

  stop(reason = 'Stopped by user.'): void {
    if (this.finished) return;
    this.finish(reason);
  }

  private finish(error?: string): void {
    if (this.finished) return;
    this.finished = true;
    if (this.waiter?.timer) clearTimeout(this.waiter.timer);
    this.waiter = null;
    void this.worker.terminate();
    this.host.done(error);
  }

  private reply(id: number | undefined, value: unknown, error?: string): void {
    if (this.finished || id === undefined) return;
    this.worker.postMessage({ id, value, error });
  }

  private async onMessage(m: { id?: number; op: string; args?: unknown[]; error?: string }): Promise<void> {
    const args = m.args ?? [];
    switch (m.op) {
      case 'log':
        this.host.log(String(args[0]));
        return;
      case 'done':
        this.finished = true;
        void this.worker.terminate();
        this.host.done(m.error);
        return;
      case 'send':
        return this.reply(m.id, this.host.send(String(args[0])), undefined);
      case 'screen':
        return this.reply(m.id, this.buffer.slice(-4096));
      case 'prompt': {
        const answer = await this.host.prompt(String(args[0]), !!args[1]);
        return this.reply(m.id, answer);
      }
      case 'waitFor':
        return this.startWait(m.id, args[0] as string | { source: string; flags: string }, Number(args[1]) || 0);
    }
  }

  private startWait(id: number | undefined, pattern: string | { source: string; flags: string }, timeoutMs: number): void {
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
    const waiter: Waiter = {
      match,
      resolve: (v) => this.reply(id, v),
      reject: (e) => this.reply(id, null, e.message),
    };
    if (timeoutMs > 0) {
      waiter.timer = setTimeout(() => {
        if (this.waiter !== waiter) return;
        this.waiter = null;
        waiter.reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`));
      }, timeoutMs);
    }
    this.waiter = waiter;
    this.checkWaiter();
  }

  /** Output already matched is consumed, so the next waitFor only sees newer text. */
  private checkWaiter(): void {
    const w = this.waiter;
    if (!w) return;
    const m = w.match(this.buffer);
    if (!m) return;
    this.buffer = this.buffer.slice(m.end);
    this.waiter = null;
    if (w.timer) clearTimeout(w.timer);
    w.resolve(m.text);
  }
}

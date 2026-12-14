// The headless command line (`keysgate --cli ...`, see shared/cliArgs.ts). Connects with the
// app's own connection classes and saved data, prints to stdout/stderr and returns an exit status.
// Electron-free: main.ts passes in the stores, the secret decryption and the terminal I/O.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { SFTPWrapper } from 'ssh2';
import { CLI_HELP, findSession, splitRemote, type CliCommand, type CliOptions } from '../shared/cliArgs';
import type { KnownHosts } from '../shared/knownHosts';
import { applyLogin, type SavedLogin } from '../shared/logins';
import { applySessionPolicy, sessionBlocked, type Policy } from '../shared/policy';
import { parseConnectTarget, sessionFromTemplate } from '../shared/sessionTools';
import type { ConnectionStatus, FolderNode, SessionConfig, SessionTree } from '../shared/types';
import type { AgentMode, Connection, ConnectionHost } from './connection';
import { createConnection } from './connectionFactory';
import type { BuiltinAgent } from './builtinAgent';
import { ScriptRun } from './scriptRunner';
import { runSftpOp, type ScriptSftpOp } from './scriptSftp';
import { SshConnection } from './sshConnection';

export interface CliIo {
  out(data: string | Uint8Array): void;
  err(text: string): void;
  /** Asks on the terminal; null when there is no terminal to ask on. */
  prompt(question: string, secret: boolean): Promise<string | null>;
}

export interface CliDeps {
  sessions(): SessionTree;
  logins(): SavedLogin[];
  defaultSession?(): SessionConfig | undefined;
  decrypt(encrypted: string): string | null;
  knownHosts(): KnownHosts;
  trustHostKey(host: string, port: number, keyType: string, fingerprint: string, key?: Buffer): void;
  policy: Policy;
  cwd: string;
  builtinAgent?(): BuiltinAgent | undefined;
  agentMode?(): AgentMode;
  cachedPassphrase?(path: string): string | undefined;
  rememberPassphrase?(path: string, pass: string): void;
}

/** Every saved session with its folder path. */
export function sessionEntries(tree: SessionTree): { path: string[]; session: SessionConfig }[] {
  const out: { path: string[]; session: SessionConfig }[] = [];
  const walk = (f: FolderNode, path: string[]) => {
    for (const c of f.children) {
      if (c.type === 'session') out.push({ path, session: c.session });
      else walk(c, [...path, c.name]);
    }
  };
  walk(tree.root, []);
  return out;
}

class CliError extends Error {}

export class Cli {
  constructor(private readonly deps: CliDeps, private readonly io: CliIo) {}

  async run(command: CliCommand, opts: CliOptions): Promise<number> {
    try {
      switch (command.cmd) {
        case 'help': this.io.out(CLI_HELP + '\n'); return 0;
        case 'list': return this.list(command.json);
        case 'exec': return await this.exec(command.target, command.command, opts);
        case 'run': return await this.runScript(command, opts);
        case 'get': return await this.transfer('get', command.remote, command.local, opts);
        case 'put': return await this.transfer('put', command.remote, command.local, opts);
      }
    } catch (err) {
      this.io.err(`keysgate: ${(err as Error).message}\n`);
      return 1;
    }
  }

  private list(json: boolean): number {
    const rows = sessionEntries(this.deps.sessions()).map(({ path, session: s }) => ({
      name: [...path, s.name].join('/'), protocol: s.protocol, host: s.host, port: s.port, username: s.username,
    }));
    if (json) { this.io.out(JSON.stringify(rows, null, 2) + '\n'); return 0; }
    if (!rows.length) { this.io.err('No saved sessions.\n'); return 0; }
    const w = Math.max(...rows.map((r) => r.name.length));
    for (const r of rows) this.io.out(`${r.name.padEnd(w)}  ${r.protocol.padEnd(6)}  ${r.username ? `${r.username}@` : ''}${r.host}${r.port ? `:${r.port}` : ''}\n`);
    return 0;
  }

  /** A saved session (by name or folder path) or a user@host target. Undefined if neither. */
  resolve(spec: string, opts: CliOptions): SessionConfig | undefined {
    const found = findSession(sessionEntries(this.deps.sessions()), spec);
    if (found.error) throw new CliError(found.error);
    let s = found.session;
    if (!s) {
      const t = parseConnectTarget(spec);
      if (!t || !/^[\w.\-:[\]%]+$/.test(t.host)) return undefined;
      s = sessionFromTemplate(this.deps.defaultSession?.(), { id: `cli-${randomUUID()}`, name: spec, protocol: t.protocol, host: t.host, port: t.port, username: t.username, ...(t.tls ? { tls: t.tls } : {}) });
    }
    s = applyLogin(s, this.deps.logins());
    if (opts.user) s = { ...s, username: opts.user };
    if (opts.port) s = { ...s, port: opts.port };
    return s;
  }

  private session(spec: string, opts: CliOptions): SessionConfig {
    const s = this.resolve(spec, opts);
    if (!s) throw new CliError(`No saved session or host called "${spec}". Try keysgate list.`);
    const blocked = sessionBlocked(s, this.deps.policy);
    if (blocked) throw new CliError(blocked);
    return applySessionPolicy(s, this.deps.policy);
  }

  /** The connection host: prompts on the terminal, host keys checked against the trusted list. */
  private host(opts: CliOptions, onData: (data: Uint8Array) => void, onStatus: (s: ConnectionStatus, m?: string) => void): ConnectionHost {
    const { deps, io } = this;
    return {
      knownHosts: () => deps.knownHosts(),
      trustHostKey: (h, p, t, f, k) => deps.trustHostKey(h, p, t, f, k),
      askHostKey: async (p) => {
        const where = p.port === 22 ? p.host : `[${p.host}]:${p.port}`;
        if (p.previousFingerprint) {
          io.err(`WARNING: the host key for ${where} has changed!\n  was ${p.previousFingerprint}\n  now ${p.fingerprint}\nRefusing to connect. If the change is expected, remove the old key in Tools > Trusted Host Keys.\n`);
          return 'reject';
        }
        if (deps.policy.strictHostKeys) { io.err(`The host key for ${where} is not trusted, and your administrator only allows trusted keys.\n`); return 'reject'; }
        if (opts.acceptNew) { io.err(`Trusting the new ${p.keyType} host key for ${where} (${p.fingerprint}).\n`); return 'accept-save'; }
        const a = await io.prompt(`The ${p.keyType} host key for ${where} is not known yet.\n  ${p.fingerprint}\nTrust it? (yes/no/once) `, false);
        if (a === null) { io.err(`The host key for ${where} is not known yet (${p.fingerprint}). Connect once in the app, or add --accept-new.\n`); return 'reject'; }
        return /^y(es)?$/i.test(a.trim()) ? 'accept-save' : /^once$/i.test(a.trim()) ? 'accept-once' : 'reject';
      },
      askCredentials: async (p) => {
        if (p.instructions && p.instructions !== p.title) io.err(`${p.instructions}\n`);
        const answers: string[] = [];
        for (const q of p.prompts) {
          const a = await io.prompt(q.prompt.endsWith(' ') ? q.prompt : `${q.prompt} `, !q.echo);
          if (a === null) return null;
          answers.push(a);
        }
        return answers;
      },
      decryptPassword: (enc) => deps.decrypt(enc),
      cachedPassphrase: (path) => deps.cachedPassphrase?.(path),
      rememberPassphrase: (path, pass) => deps.rememberPassphrase?.(path, pass),
      resolveSession: (id) => {
        const s = sessionEntries(deps.sessions()).find((e) => e.session.id === id)?.session;
        return s && applyLogin(s, deps.logins());
      },
      builtinAgent: () => deps.builtinAgent?.(),
      agentMode: () => deps.agentMode?.() ?? 'auto',
      onData: (_id, data) => onData(data),
      onStatus: (_id, s, m) => onStatus(s, m),
    };
  }

  /** Connects an SSH session in tunnel mode (logged in, no shell). */
  private async sshLogin(s: SessionConfig, opts: CliOptions): Promise<SshConnection> {
    if (s.protocol !== 'ssh2') throw new CliError(`${s.name} is not an SSH2 session.`);
    let lastMessage = '';
    const host = this.host(opts, (d) => this.io.err(Buffer.from(d).toString()), (st, m) => { if (m && (st === 'error' || st === 'disconnected')) lastMessage = m; });
    const conn = new SshConnection(`cli-${randomUUID()}`, s, host, undefined, 'tunnel');
    try {
      await conn.connectTunnel();
    } catch (err) {
      throw new CliError((err as Error).message || lastMessage || 'Could not connect.');
    }
    return conn;
  }

  private async exec(target: string, command: string, opts: CliOptions): Promise<number> {
    const conn = await this.sshLogin(this.session(target, opts), opts);
    try {
      const ch = await conn.exec(command);
      return await new Promise<number>((resolve) => {
        let code: number | null = null;
        const status = (c: unknown, signal?: unknown) => (typeof c === 'number' ? c : signal ? 128 : null);
        ch.on('data', (d: Buffer) => this.io.out(d));
        ch.stderr.on('data', (d: Buffer) => this.io.err(d.toString()));
        ch.on('exit', (c: unknown, signal?: unknown) => { code ??= status(c, signal); });
        // The exit status can arrive with (or, on a busy machine, be reported only on) the close.
        ch.on('close', (c: unknown, signal?: unknown) => { code ??= status(c, signal); setImmediate(() => resolve(code ?? 0)); });
      });
    } finally {
      conn.close();
    }
  }

  private async transfer(dir: 'get' | 'put', remoteSpec: string, localArg: string, opts: CliOptions): Promise<number> {
    const split = splitRemote(remoteSpec, (spec) => {
      try { return !!this.resolve(spec, opts); } catch { return true; } // ambiguous: let session() report it
    });
    if (!split) throw new CliError(`No saved session or host in "${remoteSpec}". Give it as SESSION:PATH.`);
    const conn = await this.sshLogin(this.session(split.session, opts), opts);
    try {
      const sftp = await conn.sftpChannel();
      const local = resolve(this.deps.cwd, localArg);
      if (dir === 'get') {
        const target = existsSync(local) && statSync(local).isDirectory() ? join(local, basename(split.path)) : local;
        await this.sftpCall(sftp, 'download', [split.path, target]);
        this.io.err(`Downloaded ${split.path} to ${target}\n`);
      } else {
        if (!existsSync(local) || !statSync(local).isFile()) throw new CliError(`No such file: ${local}`);
        let remote = split.path;
        if (remote === '.' || remote.endsWith('/')) remote = `${remote === '.' ? '' : remote}${basename(local)}`;
        else {
          const st = await this.sftpCall(sftp, 'stat', [remote]).catch(() => null) as { isDirectory?: boolean } | null;
          if (st?.isDirectory) remote = `${remote}/${basename(local)}`;
        }
        await this.sftpCall(sftp, 'upload', [local, remote]);
        this.io.err(`Uploaded ${local} to ${remote}\n`);
      }
      return 0;
    } finally {
      conn.close();
    }
  }

  private sftpCall(sftp: SFTPWrapper, op: ScriptSftpOp, args: string[]): Promise<unknown> {
    return runSftpOp(sftp, op, args);
  }

  private async runScript(c: Extract<CliCommand, { cmd: 'run' }>, opts: CliOptions): Promise<number> {
    if (this.deps.policy.disableScripts) throw new CliError('Scripts are turned off by your administrator.');
    const path = resolve(this.deps.cwd, c.script);
    let code: string;
    try { code = readFileSync(path, 'utf8'); } catch (err) { throw new CliError(`Cannot read the script: ${(err as Error).message}`); }
    const s = this.session(c.target, opts);
    const id = `cli-${randomUUID()}`;
    let run: ScriptRun | null = null;
    let conn: Connection | null = null;
    let finished: (code: number) => void = () => {};
    const result = new Promise<number>((res) => { finished = res; });
    let connected = false;
    let startError = '';
    const host = this.host(opts, (d) => {
      if (!c.quiet) this.io.out(d);
      run?.feed(d, id);
    }, (st, m) => {
      if (st === 'connected' && !connected) {
        connected = true;
        run = new ScriptRun(basename(path), code, { name: s.name, host: s.host, protocol: s.protocol, username: s.username }, {
          send: (text, cid = id) => { if (cid !== id) return false; conn?.write(text); return true; },
          tabs: () => [{ id, name: s.name, host: s.host, protocol: s.protocol, connected: true }],
          prompt: (message, secret) => this.io.prompt(`${message} `, secret),
          log: (line) => this.io.err(`${line}\n`),
          sftp: async (op, args, cid = id) => {
            if (cid !== id || !(conn instanceof SshConnection)) throw new Error('SFTP needs an SSH2 session.');
            return runSftpOp(await conn.sftpChannel(), op as ScriptSftpOp, args);
          },
          messageBox: async (message, title) => { this.io.err(`${title}: ${message}\n`); },
          confirm: async (message, title) => /^y(es)?$/i.test((await this.io.prompt(`${title}: ${message} (yes/no) `, false))?.trim() ?? ''),
          done: (error) => {
            if (error) this.io.err(`Script ${basename(path)}: ${error}\n`);
            finished(error ? 1 : 0);
          },
        }, id, path, c.args);
      }
      if (st === 'error' || st === 'disconnected') {
        if (!connected) { startError = m ?? 'Could not connect.'; finished(1); }
        else run?.connectionClosed(id);
      }
    });
    conn = createConnection(id, s, host, { cols: s.terminal.cols, rows: s.terminal.rows });
    conn.connect();
    const timer = c.timeoutSec > 0 ? setTimeout(() => { (run as ScriptRun | null)?.stop(`Timed out after ${c.timeoutSec} seconds.`); if (!run) finished(1); }, c.timeoutSec * 1000) : null;
    const status = await result;
    if (timer) clearTimeout(timer);
    if (startError) this.io.err(`keysgate: ${startError}\n`);
    conn.close();
    return status;
  }
}


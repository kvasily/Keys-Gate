// One SSH2 connection with an interactive shell. Electron-free: everything UI-related goes
// through the ConnectionHost interface so the class can be tested against a local ssh2 server.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client, utils, type ParsedKey, type AuthenticationType, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import { checkHostKey, keyTypeFromBlob } from '../shared/knownHosts';
import type { AuthMethod, HostKeyDecision, SessionConfig } from '../shared/types';
import type { Connection, ConnectionHost } from './connection';
import { textEncoder } from './encoding';
import { PortForwarder } from './portForwarder';
import { openTransport, usesProxy, type Transport } from './transport';
import type { Duplex } from 'node:stream';
import { resolveAlgorithms } from '../shared/sshAlgorithms';
import { FullAgent } from './sshAgent';
import type { BuiltinAgent } from './builtinAgent';
import { CardAgent, CardSession, findLibrary } from './pkcs11';
import {
  KRB5_MECH_OID, KerberosContext, cacheSource, defaultCachePath, getTgtWithPassword, kdcSender, loadConfig, memoryTgt, parsePrincipalName,
  principalString, rememberTgt, serviceCredential, type Credential, type TicketSource,
} from './kerberos';
import { SspiContext } from './sspi';
import { sshCatalog } from './sshCatalog';
import { certificateProblem, certifiedKey, parseCertificateLine } from './sshKeys';
import { COOKIE_NAME, bridgeX11, defaultDisplay, fakeCookie, parseDisplay, readLocalCookie, type DisplayTarget } from './x11';

export type { ConnectionHost, HostKeyDecision };

export function fingerprintOf(keyBlob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '');
}

export class SshConnection implements Connection {
  private client = new Client();
  private stream: ClientChannel | null = null;
  /** Set once connected in 'sftp' mode. */
  sftp: SFTPWrapper | null = null;
  private closed = false; // closed on purpose (user or rejected host key)
  private ended = false; // a final status was reported
  private shellOpened = false;
  private forwarder: PortForwarder | null = null;
  private cols: number;
  private rows: number;
  private transport: Transport | null = null;
  private tunnelWait: { resolve: () => void; reject: (e: Error) => void } | null = null;
  /** True once the remote shell reported an exit status, i.e. the session ended on purpose. */
  private shellExited = false;
  private ready = false;

  /**
   * mode 'shell' opens a terminal, 'sftp' an SFTP channel, and 'tunnel' only authenticates so the
   * connection can carry another session (jump host).
   */
  constructor(
    readonly id: string,
    private readonly session: SessionConfig,
    private readonly host: ConnectionHost,
    size?: { cols: number; rows: number },
    private readonly mode: 'shell' | 'sftp' | 'tunnel' = 'shell',
    private readonly chain: string[] = [session.id],
  ) {
    this.cols = size?.cols ?? session.terminal.cols;
    this.rows = size?.rows ?? session.terminal.rows;
  }

  connect(): void {
    const s = this.session;
    this.host.onStatus(this.id, 'connecting', `Connecting to ${s.host}:${s.port}...`);
    if (!usesProxy(s)) return this.start();
    const progress = (m: string) => { if (m) this.host.onData(this.id, Buffer.from(`\x1b[90m${m.replace(/\r?\n/g, '\r\n')}\x1b[0m\r\n`)); };
    openTransport(s, this.host, { progress, chain: this.chain }).then(
      (t) => {
        if (this.closed) return t.close();
        this.transport = t;
        this.start(t.sock);
      },
      (err: Error) => this.fail(err.message),
    );
  }

  /** Connects in tunnel mode and resolves once authenticated. */
  connectTunnel(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.tunnelWait = { resolve, reject };
      this.connect();
    });
  }

  /** Opens a TCP stream from the server to host:port (needs a ready connection). */
  forwardOut(host: string, port: number): Promise<Duplex> {
    return new Promise((resolve, reject) => {
      this.client.forwardOut('127.0.0.1', 0, host, port, (err, stream) => (err ? reject(err) : resolve(stream)));
    });
  }

  private start(sock?: Duplex): void {
    const s = this.session;
    this.tracing = !!s.trace && this.mode === 'shell';

    this.client
      .on('ready', () => void this.onReady())
      .on('error', (err) => this.fail(err.message))
      .on('close', () => { this.forwarder?.stop(); this.transport?.close(); this.finish('Connection closed.'); })
      .on('banner', (msg) => this.host.onData(this.id, Buffer.from(msg.replace(/\r?\n/g, '\r\n'))))
      .on('handshake', (n) => this.host.onInfo?.(this.id, { cipher: n.cs.cipher, mac: n.cs.mac, kex: n.kex, hostKey: n.serverHostKey, compress: n.cs.compress }));

    const config: ConnectConfig = {
      host: s.host,
      port: s.port,
      username: s.username,
      keepaliveInterval: s.keepAliveSeconds > 0 ? s.keepAliveSeconds * 1000 : 0,
      readyTimeout: 30000,
      tryKeyboard: s.authMethods.includes('keyboard-interactive'),
      hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => {
        this.verifyHostKey(key).then(verify, () => verify(false));
      },
      authHandler: this.makeAuthHandler(),
      ...(resolveAlgorithms(s.sshAlgorithms, sshCatalog()) ? { algorithms: resolveAlgorithms(s.sshAlgorithms, sshCatalog()) } : {}),
      ...(s.agentForwarding && this.chooseAgent() && this.mode !== 'tunnel' ? { agent: this.chooseAgent(), agentForward: true } : {}),
      ...(sock ? { sock } : {}),
      ...(this.tracing ? { debug: (line: string) => this.trace(line) } : {}),
    } as unknown as ConnectConfig;

    this.client.connect(config);
  }

  writeBytes(data: Uint8Array): void {
    this.stream?.write(Buffer.from(data));
  }

  private lastMethod: AuthMethod | null = null;
  private loginKey: { key: ParsedKey; path: string } | null = null;

  /** The agent to use: the built-in one or the system's (Pageant, or SSH_AUTH_SOCK), by the app setting. */
  private chooseAgent(): string | BuiltinAgent | undefined {
    const mode = this.host.agentMode?.() ?? 'auto';
    const builtin = this.host.builtinAgent?.();
    const system = agentPath();
    if (mode === 'builtin') return builtin;
    if (mode === 'system') return system;
    return builtin && builtin.size > 0 ? builtin : system ?? builtin;
  }

  /** Session option "Trace connection": print ssh2's protocol trace until the shell opens. */
  private tracing = false;
  private encoder?: (text: string) => Buffer;
  private trace(line: string): void {
    if (!this.tracing || /CHANNEL_(DATA|WINDOW_ADJUST)|Sending ignore/.test(line)) return;
    this.host.onData(this.id, Buffer.from(`\x1b[2m[trace] ${line.replace(/\r?\n/g, ' ')}\x1b[0m\r\n`));
  }

  private encodeText(text: string): Buffer {
    this.encoder ??= textEncoder(this.session.terminal?.encoding);
    return this.encoder(text);
  }

  write(data: string): void {
    this.stream?.write(this.encodeText(data));
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.stream?.setWindow(rows, cols, 0, 0);
  }

  /** RFC 4335 break (for serial consoles behind SSH console servers). Servers without support ignore it. */
  sendBreak(): string | null {
    const ch = this.stream as (ClientChannel & { sendBreak?(ms: number): boolean }) | null;
    if (!ch) return 'Not connected.';
    if (typeof ch.sendBreak !== 'function') return 'This SSH library build cannot send a break.';
    return ch.sendBreak(500) ? null : 'The session channel is not open.';
  }

  close(): void {
    this.closed = true;
    this.client.end();
    if (!this.ready) { this.transport?.close(); this.fail('Disconnected.'); }
  }

  private async verifyHostKey(key: Buffer): Promise<boolean> {
    const s = this.session;
    const keyType = keyTypeFromBlob(key);
    const fingerprint = fingerprintOf(key);
    const verdict = checkHostKey(this.host.knownHosts(), s.host, s.port, keyType, fingerprint);
    if (verdict.kind === 'trusted') return true;
    const decision = await this.host.askHostKey({
      requestId: randomUUID(),
      host: s.host,
      port: s.port,
      keyType,
      fingerprint,
      previousFingerprint: verdict.kind === 'changed' ? verdict.previous.fingerprint : undefined,
    });
    if (decision === 'accept-save') this.host.trustHostKey(s.host, s.port, keyType, fingerprint, key);
    if (decision === 'reject') this.closed = true;
    return decision !== 'reject';
  }

  private makeAuthHandler() {
    const queue: AuthMethod[] = [...this.session.authMethods];

    type Next = (method: Record<string, unknown> | false) => void;
    let passwordTries = 0;
    return (methodsLeft: AuthenticationType[] | null, partial: boolean | null, next: Next) => {
      const advance = async (): Promise<void> => {
        // A password the server turned down (saved or typed): ask again, twice at most.
        if (this.lastMethod === 'password' && !partial && (!methodsLeft || methodsLeft.includes('password')) && passwordTries < 2) {
          passwordTries++;
          const answers = await this.ask('Password', `Wrong password. Try again.\n${this.session.username}@${this.session.host}`, [{ prompt: 'Password:', echo: false }]);
          if (!answers) return next(false);
          return next({ type: 'password', username: this.session.username, password: answers[0] });
        }
        if (this.lastMethod === 'password' && !partial) this.lastMethod = null;
        while (queue.length) {
          const m = queue.shift()!;
          const wireName = m === 'smartcard' ? 'publickey' : m === 'kerberos' ? 'gssapi-with-mic' : m;
          if (methodsLeft && !methodsLeft.includes(wireName as AuthenticationType)) continue;
          const method = await this.buildMethod(m).catch((err: Error) => {
            this.host.onData(this.id, Buffer.from(`\r\n${err.message}\r\n`));
            return null;
          });
          if (method === 'cancel') return next(false);
          if (method) { this.lastMethod = m; return next(method); }
        }
        next(false);
      };
      void advance();
    };
  }

  private async buildMethod(m: AuthMethod): Promise<Record<string, unknown> | null | 'cancel'> {
    const s = this.session;
    switch (m) {
      case 'password': {
        let password = s.encryptedPassword ? this.host.decryptPassword(s.encryptedPassword) : null;
        if (password == null) {
          const answers = await this.ask('Password', `${s.username}@${s.host}`, [
            { prompt: 'Password:', echo: false },
          ]);
          if (!answers) return 'cancel';
          password = answers[0];
        }
        return { type: 'password', username: s.username, password };
      }
      case 'publickey': {
        if (!s.privateKeyPath) return null;
        const keyPath = expandHome(s.privateKeyPath);
        const key = readFileSync(keyPath);
        const plain = utils.parseKey(key);
        let parsed: ParsedKey;
        if (!(plain instanceof Error)) parsed = Array.isArray(plain) ? plain[0] : plain;
        else {
          if (!/passphrase|encrypted/i.test(plain.message)) throw new Error(`Cannot use ${s.privateKeyPath}: ${plain.message}`);
          const unlocked = await this.unlockKey(keyPath, key);
          if (unlocked === null) return 'cancel';
          // Hand over the already-decrypted key so the slow key derivation runs only once.
          parsed = unlocked;
        }
        this.loginKey = { key: parsed, path: keyPath };
        return { type: 'publickey', username: s.username, key: this.withCertificate(parsed, keyPath) };
      }
      case 'agent': {
        const agent = this.chooseAgent();
        if (!agent) return null;
        if (typeof agent !== 'string') return { type: 'agent', username: s.username, agent };
        // Our agent client also offers certificates and security keys the agent holds.
        return { type: 'agent', username: s.username, agent: agent === 'pageant' ? agent : new FullAgent(agent) };
      }
      case 'smartcard': return this.smartCardMethod();
      case 'kerberos': return this.kerberosMethod();
      case 'keyboard-interactive':
        return {
          type: 'keyboard-interactive',
          username: s.username,
          prompt: (
            name: string,
            instructions: string,
            _lang: string,
            prompts: { prompt: string; echo?: boolean }[],
            finish: (answers: string[]) => void,
          ) => {
            if (!prompts.length) return finish([]);
            this.ask(name || 'Authentication', instructions, prompts.map((p) => ({ prompt: p.prompt, echo: !!p.echo })))
              .then((a) => finish(a ?? []));
          },
        };
    }
  }

  /** Opens the card, asks for its PIN if needed, and offers its keys. The PIN is never stored. */
  private async smartCardMethod(): Promise<Record<string, unknown> | null | 'cancel'> {
    const s = this.session;
    const lib = findLibrary(s.pkcs11?.library);
    if (!lib) throw new Error('Smart card: no PKCS#11 library was found. Install OpenSC (or your card vendor\'s middleware), or set the library in the session\'s Authentication page.');
    const card = CardSession.open(lib, s.pkcs11?.token);
    this.cards.push(card);
    if (card.needsLogin) {
      for (let attempt = 0; ; attempt++) {
        const answers = await this.ask('Smart card PIN', `${card.tokenLabel || 'Smart card'}${attempt ? ' (wrong PIN, try again)' : ''}`, [{ prompt: 'PIN:', echo: false }]);
        if (!answers) return 'cancel';
        try {
          card.login(answers[0]);
          break;
        } catch (err) {
          // Cards lock after a few wrong PINs, so stop after the second retry.
          if ((err as Error).message !== 'Wrong PIN.' || attempt >= 2) throw new Error(`Smart card: ${(err as Error).message}`);
        }
      }
    }
    const keys = card.loadKeys();
    if (!keys.length) throw new Error(`Smart card: no RSA or ECDSA key with a public key or certificate was found on ${card.tokenLabel || 'the card'}.`);
    this.notice(`\x1b[90mSmart card ${card.tokenLabel}: offering ${keys.map((k) => k.label).join(', ')}\x1b[0m`);
    return { type: 'agent', username: s.username, agent: new CardAgent(card, keys) };
  }

  /**
   * Kerberos single sign-on: uses the ticket cache (kinit, or a domain login), or asks for the
   * Kerberos password when there is no ticket. A password-based ticket is kept in memory only.
   */
  private async kerberosMethod(): Promise<Record<string, unknown> | null | 'cancel'> {
    const s = this.session;
    const cfg = loadConfig();
    const send = kdcSender(cfg);
    let source: TicketSource | undefined;
    const cachePath = defaultCachePath();
    if (cachePath && existsSync(cachePath)) {
      try { source = cacheSource(cachePath); } catch (err) { this.notice(`\x1b[90mKerberos: could not read ${cachePath}: ${(err as Error).message}\x1b[0m`); }
    }
    const wanted = s.kerberos?.principal?.trim();
    // Windows: use the domain logon's ticket through SSPI, unless a ticket cache or another user was chosen.
    if (process.platform === 'win32' && !source && !wanted) {
      const viaSspi = await this.sspiMethod();
      if (viaSspi) return viaSspi;
    }
    const realm = cfg.defaultRealm ?? source?.client.realm;
    if (!wanted && !source && !realm) throw new Error('Kerberos: no ticket and no default realm. Run kinit, set default_realm in krb5.conf, or enter your principal (user@REALM) in the session.');
    const user = wanted ? parsePrincipalName(wanted, realm ?? '') : source?.client ?? parsePrincipalName(s.username, realm!);
    if (source && principalString(source.client).toLowerCase() !== principalString(user).toLowerCase()) source = undefined;
    let tgt: Credential | undefined = source?.tgt(user.realm) ? undefined : memoryTgt(principalString(user));
    if (!source?.tgt(user.realm) && !tgt) {
      const answers = await this.ask('Kerberos password', principalString(user), [{ prompt: 'Password:', echo: false }]);
      if (!answers) return 'cancel';
      tgt = await getTgtWithPassword(user, answers[0], send);
      rememberTgt(tgt);
    }
    const cred = await serviceCredential({ host: s.host, servicePrincipal: s.kerberos?.servicePrincipal, source, tgt, cfg, send });
    const ctx = new KerberosContext(cred);
    this.notice(`\x1b[90mKerberos: logging in as ${principalString(cred.client)} to ${principalString(cred.server)}\x1b[0m`);
    return {
      type: 'gssapi-with-mic',
      username: s.username || user.names[0],
      gssapi: {
        mechOid: ctx.mechOid,
        step: (t: Buffer | null) => ctx.step(t),
        get complete() { return ctx.complete; },
        getMic: (d: Buffer) => ctx.getMic(d),
        onError: (m: string) => this.notice(`\x1b[33mKerberos: ${m}\x1b[0m`),
      },
    };
  }

  /** Kerberos through Windows SSPI; null (after a note) when there is no usable domain logon. */
  private async sspiMethod(): Promise<Record<string, unknown> | null> {
    const s = this.session;
    const target = s.kerberos?.servicePrincipal?.trim() || `host/${s.host}`;
    let ctx: SspiContext;
    try {
      ctx = await SspiContext.start(target);
    } catch (err) {
      this.notice(`\x1b[90mKerberos: Windows sign-in ticket not usable (${(err as Error).message}); asking for a password instead.\x1b[0m`);
      return null;
    }
    this.sspi = ctx;
    this.notice(`\x1b[90mKerberos: logging in with your Windows sign-in to ${target}\x1b[0m`);
    return {
      type: 'gssapi-with-mic',
      username: s.username || process.env.USERNAME || '',
      gssapi: {
        mechOid: KRB5_MECH_OID,
        step: (t: Buffer | null) => ctx.step(t),
        get complete() { return ctx.complete; },
        getMic: (d: Buffer) => ctx.getMic(d),
        onError: (m: string) => this.notice(`\x1b[33mKerberos: ${m}\x1b[0m`),
      },
    };
  }

  private sspi: SspiContext | null = null;

  private cards: CardSession[] = [];

  private closeCards(): void {
    this.sspi?.close();
    this.sspi = null;
    for (const c of this.cards) c.close();
    this.cards = [];
  }

  /** Uses the key's OpenSSH certificate when there is one (set in the session, or <key>-cert.pub). */
  private withCertificate(key: ParsedKey, keyPath: string): ParsedKey {
    const s = this.session;
    const path = s.certificatePath ? expandHome(s.certificatePath) : existsSync(`${keyPath}-cert.pub`) ? `${keyPath}-cert.pub` : '';
    if (!path) return key;
    let cert;
    try {
      cert = parseCertificateLine(readFileSync(path, 'utf8'));
    } catch (err) {
      if (!s.certificatePath) return key; // a stray file next to the key: carry on without it
      throw new Error(`Cannot use the certificate ${path}: ${(err as Error).message}`);
    }
    const problem = certificateProblem(cert);
    if (problem) {
      this.host.onData(this.id, Buffer.from(`\x1b[33m${problem} Trying the key without it.\x1b[0m\r\n`));
      return key;
    }
    try {
      return certifiedKey(key, cert);
    } catch (err) {
      if (!s.certificatePath) return key;
      throw new Error(`Cannot use the certificate ${path}: ${(err as Error).message}`);
    }
  }

  /** Decrypts an encrypted key with the cached passphrase, or by asking (three tries). */
  private async unlockKey(path: string, key: Buffer): Promise<ParsedKey | null> {
    const open = (pass: string): ParsedKey | null => {
      const parsed = utils.parseKey(key, pass);
      if (parsed instanceof Error) return null;
      return Array.isArray(parsed) ? parsed[0] : parsed;
    };
    const cached = this.host.cachedPassphrase?.(path);
    const fromCache = cached !== undefined ? open(cached) : null;
    if (fromCache) return fromCache;
    let instructions = path;
    for (let attempt = 0; attempt < 3; attempt++) {
      const answers = await this.ask('Key passphrase', instructions, [{ prompt: 'Passphrase:', echo: false }]);
      if (!answers) return null;
      const parsed = open(answers[0]);
      if (parsed) {
        this.host.rememberPassphrase?.(path, answers[0]);
        return parsed;
      }
      instructions = `Wrong passphrase. Try again.\n${path}`;
    }
    throw new Error('Wrong passphrase for the private key.');
  }

  private ask(title: string, instructions: string, prompts: { prompt: string; echo: boolean }[]) {
    return this.host.askCredentials({ requestId: randomUUID(), connectionId: this.id, title, instructions, prompts });
  }

  private async onReady(): Promise<void> {
    this.ready = true;
    this.closeCards(); // logged in: log out of the card right away

    if (this.mode === 'tunnel') {
      this.shellOpened = true;
      this.tunnelWait?.resolve();
      this.tunnelWait = null;
      return;
    }
    if (this.mode === 'sftp') return this.openSftp();
    const rules = this.session.forwards ?? [];
    if (rules.some((r) => r.enabled)) {
      this.forwarder = new PortForwarder(this.client);
      const results = await this.forwarder.start(rules);
      const lines = results.map((r) => (r.ok ? `\x1b[90m\u2713 ${r.message}\x1b[0m` : `\x1b[33m\u2717 ${r.message}\x1b[0m`));
      if (lines.length) this.host.onData(this.id, Buffer.from(lines.join('\r\n') + '\r\n'));
    }
    if (this.lastMethod === 'publickey' && this.loginKey) this.host.keyUsed?.(this.loginKey.key, this.loginKey.path);
    this.loginKey = null;
    if (this.session.agentForwarding && !this.chooseAgent()) {
      this.host.onData(this.id, Buffer.from('\x1b[33mAgent forwarding is on, but no SSH agent is running.\x1b[0m\r\n'));
    }
    void this.openShell();
  }

  private extraSftp: Promise<SFTPWrapper> | null = null;

  /** Runs a command (needs a ready connection, e.g. tunnel mode). Resolves with its channel. */
  exec(command: string): Promise<import('ssh2').ClientChannel> {
    if (!this.ready) return Promise.reject(new Error('Not connected.'));
    return new Promise((resolve, reject) => {
      this.client.exec(command, (err, ch) => (err ? reject(err) : resolve(ch)));
    });
  }

  /** An SFTP channel alongside the shell, for scripts. Opened once and reused. */
  sftpChannel(): Promise<SFTPWrapper> {
    if (this.sftp) return Promise.resolve(this.sftp);
    if (!this.ready) return Promise.reject(new Error('Not connected.'));
    this.extraSftp ??= new Promise<SFTPWrapper>((resolve, reject) => {
      this.client.sftp((err, sftp) => {
        if (err) { this.extraSftp = null; return reject(new Error(`The server does not offer SFTP: ${err.message}`)); }
        sftp.on('close', () => { this.extraSftp = null; });
        resolve(sftp);
      });
    });
    return this.extraSftp;
  }

  private openSftp(): void {
    this.client.sftp((err, sftp) => {
      if (err) return this.fail(`The server does not offer SFTP: ${err.message}`);
      this.sftp = sftp;
      this.shellOpened = true;
      sftp.on('close', () => this.client.end());
      this.host.onStatus(this.id, 'connected', `SFTP connected to ${this.session.host}`);
    });
  }

  private async openShell(): Promise<void> {
    const x11 = await this.prepareX11();
    this.startShell(x11);
  }

  /** Sets up X11 forwarding for this session, if it is on. Returns the request options for the shell. */
  private async prepareX11(): Promise<{ single: boolean; screen: number; protocol: string; cookie: string } | undefined> {
    const opts = this.session.x11;
    if (!opts?.enabled) return undefined;
    const display = opts.display?.trim() || defaultDisplay();
    let target: DisplayTarget;
    try {
      target = parseDisplay(display);
    } catch (err) {
      this.notice(`\x1b[33mX11 forwarding is off: ${(err as Error).message}\x1b[0m`);
      return undefined;
    }
    const fake = fakeCookie();
    const real = await readLocalCookie(display);
    this.client.on('x11', (_info, accept) => {
      bridgeX11(accept(), { fake, real, target, onError: (m) => this.notice(`\x1b[33m${m}\x1b[0m`) });
    });
    return { single: false, screen: target.screen, protocol: COOKIE_NAME, cookie: fake.toString('hex') };
  }

  private startShell(x11?: { single: boolean; screen: number; protocol: string; cookie: string }): void {
    const t = this.session.terminal;
    const pty = { term: t.terminalType, cols: this.cols, rows: this.rows };
    this.client.shell(pty, x11 ? { x11 } : {}, (err, stream) => {
      if (err && x11 && /X11/i.test(err.message)) {
        this.notice('\x1b[33mThe server refused X11 forwarding (is X11Forwarding enabled in sshd_config?).\x1b[0m');
        return this.startShell(undefined);
      }
      if (err) return this.fail(err.message);
      this.stream = stream;
      this.shellOpened = true;
      if (this.tracing) this.trace('Shell open; trace ends here.');
      this.tracing = false;
      const via = x11 ? ' (X11 forwarding on)' : '';
      this.host.onStatus(this.id, 'connected', `Connected to ${this.session.host}${via}`);
      stream.on('data', (d: Buffer) => this.host.onData(this.id, d));
      stream.stderr.on('data', (d: Buffer) => this.host.onData(this.id, d));
      stream.on('exit', () => { this.shellExited = true; });
      stream.on('close', () => { this.shellExited = true; this.client.end(); });
    });
  }

  private notice(message: string): void {
    this.host.onData(this.id, Buffer.from(`${message}\r\n`));
  }

  private fail(message: string): void {
    this.closeCards();
    if (this.ended) return;
    this.ended = true;
    this.tunnelWait?.reject(new Error(this.closed ? 'Disconnected.' : message));
    this.tunnelWait = null;
    this.host.onStatus(this.id, this.closed ? 'disconnected' : 'error', this.closed ? 'Disconnected.' : message);
  }

  private finish(message: string): void {
    this.closeCards();
    if (this.ended) return;
    this.ended = true;
    this.tunnelWait?.reject(new Error('The connection closed before logging in.'));
    this.tunnelWait = null;
    if (!this.shellOpened && !this.closed) {
      this.host.onStatus(this.id, 'error', 'Connection closed before a shell opened.');
    } else if (this.mode === 'shell' && !this.closed && !this.shellExited) {
      // The link dropped without the remote shell exiting: report it as an error so
      // auto-reconnect can kick in.
      this.host.onStatus(this.id, 'error', 'Connection lost.');
    } else {
      this.host.onStatus(this.id, 'disconnected', message);
    }
    this.stream = null;
  }
}

/** ~/x means x in the home folder, as in OpenSSH config files. */
export function expandHome(p: string): string {
  return p === '~' ? homedir() : /^~[\\/]/.test(p) ? join(homedir(), p.slice(2)) : p;
}

/** The local SSH agent: Pageant on Windows, otherwise the socket in SSH_AUTH_SOCK. */
function agentPath(): string | undefined {
  return process.platform === 'win32' ? 'pageant' : process.env.SSH_AUTH_SOCK || undefined;
}

// One SSH2 connection with an interactive shell. Electron-free: everything UI-related goes
// through the ConnectionHost interface so the class can be tested against a local ssh2 server.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client, type AuthenticationType, type ClientChannel, type ConnectConfig } from 'ssh2';
import { checkHostKey, keyTypeFromBlob, type KnownHosts } from '../shared/knownHosts';
import type { AuthMethod, ConnectionStatus, CredentialPrompt, HostKeyPrompt, SessionConfig } from '../shared/types';

export type HostKeyDecision = 'accept-save' | 'accept-once' | 'reject';

export interface ConnectionHost {
  knownHosts(): KnownHosts;
  trustHostKey(host: string, port: number, keyType: string, fingerprint: string): void;
  askHostKey(prompt: HostKeyPrompt): Promise<HostKeyDecision>;
  /** Resolves with one answer per prompt, or null if the user cancelled. */
  askCredentials(prompt: CredentialPrompt): Promise<string[] | null>;
  decryptPassword(encrypted: string): string | null;
  onData(connectionId: string, data: Uint8Array): void;
  onStatus(connectionId: string, status: ConnectionStatus, message?: string): void;
}

export function fingerprintOf(keyBlob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '');
}

export class SshConnection {
  private client = new Client();
  private stream: ClientChannel | null = null;
  private closed = false; // closed on purpose (user or rejected host key)
  private ended = false; // a final status was reported
  private shellOpened = false;
  private cols: number;
  private rows: number;

  constructor(
    readonly id: string,
    private readonly session: SessionConfig,
    private readonly host: ConnectionHost,
    size?: { cols: number; rows: number },
  ) {
    this.cols = size?.cols ?? session.terminal.cols;
    this.rows = size?.rows ?? session.terminal.rows;
  }

  connect(): void {
    const s = this.session;
    this.host.onStatus(this.id, 'connecting', `Connecting to ${s.host}:${s.port}...`);

    this.client
      .on('ready', () => this.openShell())
      .on('error', (err) => this.fail(err.message))
      .on('close', () => this.finish('Connection closed.'))
      .on('banner', (msg) => this.host.onData(this.id, Buffer.from(msg.replace(/\r?\n/g, '\r\n'))));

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
    } as unknown as ConnectConfig;

    this.client.connect(config);
  }

  write(data: string): void {
    this.stream?.write(data);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.stream?.setWindow(rows, cols, 0, 0);
  }

  close(): void {
    this.closed = true;
    this.client.end();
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
    if (decision === 'accept-save') this.host.trustHostKey(s.host, s.port, keyType, fingerprint);
    if (decision === 'reject') this.closed = true;
    return decision !== 'reject';
  }

  private makeAuthHandler() {
    const queue: AuthMethod[] = [...this.session.authMethods];

    type Next = (method: Record<string, unknown> | false) => void;
    return (methodsLeft: AuthenticationType[] | null, _partial: boolean | null, next: Next) => {
      const advance = async (): Promise<void> => {
        while (queue.length) {
          const m = queue.shift()!;
          if (methodsLeft && !methodsLeft.includes(m as AuthenticationType)) continue;
          const method = await this.buildMethod(m).catch((err: Error) => {
            this.host.onData(this.id, Buffer.from(`\r\n${err.message}\r\n`));
            return null;
          });
          if (method === 'cancel') return next(false);
          if (method) return next(method);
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
        const key = readFileSync(s.privateKeyPath);
        const encrypted = /ENCRYPTED|aes\d+-ctr|bcrypt/.test(key.toString('latin1').slice(0, 4096));
        let passphrase: string | undefined;
        if (encrypted) {
          const answers = await this.ask('Key passphrase', s.privateKeyPath, [
            { prompt: 'Passphrase:', echo: false },
          ]);
          if (!answers) return 'cancel';
          passphrase = answers[0];
        }
        return { type: 'publickey', username: s.username, key, passphrase };
      }
      case 'agent': {
        const agent = process.platform === 'win32' ? 'pageant' : process.env.SSH_AUTH_SOCK;
        if (!agent) return null;
        return { type: 'agent', username: s.username, agent };
      }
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

  private ask(title: string, instructions: string, prompts: { prompt: string; echo: boolean }[]) {
    return this.host.askCredentials({ requestId: randomUUID(), connectionId: this.id, title, instructions, prompts });
  }

  private openShell(): void {
    const t = this.session.terminal;
    this.client.shell({ term: t.terminalType, cols: this.cols, rows: this.rows }, (err, stream) => {
      if (err) return this.fail(err.message);
      this.stream = stream;
      this.shellOpened = true;
      this.host.onStatus(this.id, 'connected', `Connected to ${this.session.host}`);
      stream.on('data', (d: Buffer) => this.host.onData(this.id, d));
      stream.stderr.on('data', (d: Buffer) => this.host.onData(this.id, d));
      stream.on('close', () => this.client.end());
    });
  }

  private fail(message: string): void {
    if (this.ended) return;
    this.ended = true;
    this.host.onStatus(this.id, this.closed ? 'disconnected' : 'error', this.closed ? 'Disconnected.' : message);
  }

  private finish(message: string): void {
    if (this.ended) return;
    this.ended = true;
    if (!this.shellOpened && !this.closed) {
      this.host.onStatus(this.id, 'error', 'Connection closed before a shell opened.');
    } else {
      this.host.onStatus(this.id, 'disconnected', message);
    }
    this.stream = null;
  }
}

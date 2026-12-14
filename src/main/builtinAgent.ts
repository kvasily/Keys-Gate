// The app's own SSH agent: keeps unlocked private keys in memory (never on disk), signs for
// logins with the "SSH agent" method, and answers forwarded agent requests from servers, so agent
// forwarding works without Pageant or ssh-agent. Electron-free.
import { createHash, randomUUID } from 'node:crypto';
import type { Duplex } from 'node:stream';
import { AgentProtocol, BaseAgent, type AgentInboundRequest, type ParsedKey } from 'ssh2';
import { derToSshEcdsa } from './sshKeys';
import type { AgentKey } from '../shared/types';

export type AgentKeyEntry = AgentKey;

interface Held extends AgentKeyEntry {
  key: ParsedKey;
  publicBlob: Buffer;
}

export function sshFingerprint(publicBlob: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(publicBlob).digest('base64').replace(/=+$/, '');
}

type SignOptions = { hash?: 'sha1' | 'sha256' | 'sha512' };

export class BuiltinAgent extends BaseAgent<ParsedKey> {
  private held: Held[] = [];
  /** Asked before a key marked "confirm" signs; resolve true to allow. */
  confirmUse?: (entry: AgentKeyEntry, purpose: 'login' | 'forwarded') => Promise<boolean>;
  /** Called after keys are added, removed or expire. */
  onChange?: () => void;

  constructor(private readonly now = () => Date.now()) {
    super();
  }

  /** Adds an unlocked private key. Adding the same key again replaces its settings. */
  add(key: ParsedKey, opts: { comment?: string; source?: string; lifetimeMinutes?: number; confirm?: boolean } = {}): AgentKeyEntry {
    if (!key.isPrivateKey()) throw new Error('Only private keys can be added to the agent.');
    if (key.type.startsWith('sk-') || key.type.includes('-cert-')) throw new Error(`Keys of type ${key.type} can't be held by the built-in agent.`);
    const publicBlob = key.getPublicSSH();
    this.held = this.held.filter((h) => !h.publicBlob.equals(publicBlob));
    const entry: Held = {
      id: randomUUID(),
      type: key.type,
      comment: opts.comment ?? key.comment ?? '',
      fingerprint: sshFingerprint(publicBlob),
      source: opts.source ?? '',
      addedAt: this.now(),
      expiresAt: opts.lifetimeMinutes && opts.lifetimeMinutes > 0 ? this.now() + opts.lifetimeMinutes * 60_000 : 0,
      confirm: !!opts.confirm,
      key,
      publicBlob,
    };
    this.held.push(entry);
    this.onChange?.();
    return this.describe(entry);
  }

  remove(id: string): boolean {
    const before = this.held.length;
    this.held = this.held.filter((h) => h.id !== id);
    if (this.held.length !== before) this.onChange?.();
    return this.held.length !== before;
  }

  clear(): number {
    const n = this.held.length;
    this.held = [];
    if (n) this.onChange?.();
    return n;
  }

  has(publicBlob: Buffer): boolean {
    return this.live().some((h) => h.publicBlob.equals(publicBlob));
  }

  list(): AgentKeyEntry[] {
    return this.live().map((h) => this.describe(h));
  }

  get size(): number {
    return this.live().length;
  }

  private describe(h: Held): AgentKeyEntry {
    const { key: _k, publicBlob: _b, ...rest } = h;
    return { ...rest };
  }

  private live(): Held[] {
    const t = this.now();
    const expired = this.held.filter((h) => h.expiresAt && h.expiresAt <= t);
    if (expired.length) {
      this.held = this.held.filter((h) => !expired.includes(h));
      this.onChange?.();
    }
    return this.held;
  }

  /** Signs in the SSH wire format the agent protocol uses (ECDSA as two mpints). */
  private async signWith(blob: Buffer, data: Buffer, options: SignOptions, purpose: 'login' | 'forwarded'): Promise<Buffer> {
    const h = this.live().find((x) => x.publicBlob.equals(blob));
    if (!h) throw new Error('That key is not in the agent.');
    if (h.confirm) {
      const ok = await (this.confirmUse?.(this.describe(h), purpose) ?? Promise.resolve(false));
      if (!ok) throw new Error('Use of the key was refused.');
    }
    const algo = h.type === 'ssh-rsa' ? options.hash ?? 'sha1' : undefined;
    const sig = (h.key.sign as (d: Buffer, a?: string) => Buffer | Error)(data, algo);
    if (sig instanceof Error) throw sig;
    return h.type.startsWith('ecdsa-') ? derToSshEcdsa(sig) : sig;
  }

  getIdentities(cb: (err: Error | undefined, keys?: ParsedKey[]) => void): void {
    cb(undefined, this.live().map((h) => h.key));
  }

  sign(pubKey: ParsedKey | Buffer, data: Buffer, options: SignOptions | ((err?: Error, sig?: Buffer) => void), cb?: (err?: Error, sig?: Buffer) => void): void {
    const done = (typeof options === 'function' ? options : cb)!;
    const opts = typeof options === 'function' ? {} : options;
    const blob = Buffer.isBuffer(pubKey) ? pubKey : pubKey.getPublicSSH();
    this.signWith(blob, data, opts ?? {}, 'login').then((s) => done(undefined, s), (e: Error) => done(e));
  }

  /** A stream that speaks the agent protocol, for a server's forwarded agent channel. */
  getStream(cb: (err: Error | undefined, stream?: Duplex) => void): void {
    const proto = new AgentProtocol(false);
    proto.on('identities', (req: AgentInboundRequest) => {
      proto.getIdentitiesReply(req, this.live().map((h) => h.key));
    });
    proto.on('sign', (req: AgentInboundRequest, pubKey: ParsedKey, data: Buffer, flags: SignOptions) => {
      this.signWith(pubKey.getPublicSSH(), data, flags ?? {}, 'forwarded').then(
        (sig) => proto.signReply(req, sig),
        () => proto.failureReply(req),
      );
    });
    cb(undefined, proto);
  }
}

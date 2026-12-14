// Phase 20: the app's own SSH agent (login and forwarding), and importing/exporting host keys.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentProtocol, Server, utils, type ParsedKey } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { BuiltinAgent, sshFingerprint } from '../src/main/builtinAgent';
import { openKeyFile } from '../src/main/agentIpc';
import { KnownHostsStore, fingerprintOfBlob } from '../src/main/knownHostsStore';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { formatOpenSshKnownHosts, parseOpenSshKnownHosts } from '../src/shared/knownHosts';
import { normaliseSettings } from '../src/shared/productivity';
import { newSession, type ConnectionStatus, type SessionConfig } from '../src/shared/types';
import { keyPair } from './helpers/keys';

const parse = (text: string, pass?: string): ParsedKey => {
  const k = utils.parseKey(text, pass);
  if (k instanceof Error) throw k;
  return Array.isArray(k) ? k[0] : k;
};

const hostKey = keyPair('ed25519').private;
let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

interface ServerOpts {
  /** Public keys the server accepts. */
  allowed: ParsedKey[];
  /** On agent forwarding, the server asks the forwarded agent to sign this. */
  forwardedSign?: (agent: AgentProtocol) => void;
}

// ssh2's server has no call for opening an agent channel back to the client, so the test does what
// its other server-initiated channels (x11, forwarded-tcpip) do internally.
function openAgentChannel(client: unknown, cb: (stream: NodeJS.ReadWriteStream & import('node:stream').Duplex) => void): void {
  const c = client as { _chanMgr: { add(f: unknown): number }; _protocol: { openssh_authAgent(ch: number, win: number, max: number): void } };
  const wrapper = Object.assign((err: Error | undefined, stream: never) => { if (!err) cb(stream); }, { type: 'auth-agent@openssh.com' });
  const ch = c._chanMgr.add(wrapper);
  c._protocol.openssh_authAgent(ch, 2 * 1024 * 1024, 64 * 1024);
}

function startServer(o: ServerOpts): Promise<number> {
  return new Promise((resolve) => {
    server = new Server({ hostKeys: [hostKey] }, (client) => {
      client
        .on('authentication', (ctx) => {
          if (ctx.method !== 'publickey') return ctx.reject(['publickey']);
          const match = o.allowed.find((k) => k.getPublicSSH().equals(ctx.key.data));
          if (!match) return ctx.reject(['publickey']);
          if (!ctx.signature) return ctx.accept(); // the "would you accept this key" query
          if (match.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true) ctx.accept();
          else ctx.reject(['publickey']);
        })
        .on('ready', () => {
          client.on('session', (accept) => {
            const session = accept();
            session.on('auth-agent', (acc) => {
              acc?.();
              openAgentChannel(client, (stream) => {
                const proto = new AgentProtocol(true);
                proto.pipe(stream).pipe(proto);
                o.forwardedSign?.(proto);
              });
            });
            session.on('pty', (acc) => acc?.());
            session.on('shell', (acc) => { const s = acc(); s.write('welcome\r\n'); });
          });
        })
        .on('error', () => {});
    }).listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port));
  });
}

function makeHost(extra: Partial<ConnectionHost> = {}) {
  const statuses: ConnectionStatus[] = [];
  let output = '';
  const host: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async () => null,
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString(); },
    onStatus: (_id, s) => { statuses.push(s); },
    ...extra,
  };
  const until = (pred: () => boolean, ms = 5000) => new Promise<void>((resolve, reject) => {
    const started = Date.now();
    const t = setInterval(() => {
      if (pred()) { clearInterval(t); resolve(); } else if (Date.now() - started > ms) { clearInterval(t); reject(new Error(`timeout; statuses=${statuses} output=${JSON.stringify(output)}`)); }
    }, 20);
  });
  return { host, statuses, out: () => output, until };
}

const session = (port: number, extra: Partial<SessionConfig> = {}) =>
  newSession({ id: 's', host: '127.0.0.1', port, username: 'ann', authMethods: ['agent'], ...extra });

describe('built-in SSH agent', () => {
  it('holds keys, lists them, expires them and removes them', () => {
    let now = 1_000_000;
    const agent = new BuiltinAgent(() => now);
    const changes: number[] = [];
    agent.onChange = () => changes.push(agent.size);
    const a = parse(keyPair('ed25519', { comment: 'one' }).private);
    const b = parse(keyPair('ecdsa', { bits: 256 }).private);
    const ea = agent.add(a, { source: '/keys/a', lifetimeMinutes: 10 });
    agent.add(b, { comment: 'two' });
    expect(agent.list().map((k) => k.comment)).toEqual(['one', 'two']);
    expect(ea.fingerprint).toBe(sshFingerprint(a.getPublicSSH()));
    expect(ea.expiresAt).toBe(now + 600_000);
    agent.add(a, { comment: 'again' }); // same key: replaced, not doubled
    expect(agent.size).toBe(2);
    now += 11 * 60_000;
    expect(agent.size).toBe(2); // the replacement has no lifetime
    const id = agent.list().find((k) => k.comment === 'two')!.id;
    expect(agent.remove(id)).toBe(true);
    expect(agent.has(b.getPublicSSH())).toBe(false);
    expect(agent.clear()).toBe(1);
    expect(changes.at(-1)).toBe(0);
    expect(() => agent.add(parse(keyPair().public))).toThrow(/private/);
  });

  it('drops a key once its lifetime has passed', () => {
    let now = 0;
    const agent = new BuiltinAgent(() => now);
    agent.add(parse(keyPair().private), { lifetimeMinutes: 1 });
    now = 59_000;
    expect(agent.size).toBe(1);
    now = 61_000;
    expect(agent.size).toBe(0);
  });

  for (const type of ['ed25519', 'rsa', 'ecdsa'] as const) {
    it(`logs in with an ${type} key held by the agent`, async () => {
      const key = parse(keyPair(type, type === 'rsa' ? { bits: 2048 } : type === 'ecdsa' ? { bits: 256 } : {}).private);
      const port = await startServer({ allowed: [key] });
      const agent = new BuiltinAgent();
      agent.add(key);
      const h = makeHost({ builtinAgent: () => agent, agentMode: () => 'auto' });
      const conn = new SshConnection('c', session(port), h.host);
      conn.connect();
      await h.until(() => h.out().includes('welcome'));
      expect(h.statuses).toContain('connected');
      conn.close();
    });
  }

  it('fails the login when a key that asks first is refused', async () => {
    const key = parse(keyPair().private);
    const port = await startServer({ allowed: [key] });
    const agent = new BuiltinAgent();
    const asked: string[] = [];
    agent.confirmUse = async (_e, purpose) => { asked.push(purpose); return false; };
    agent.add(key, { confirm: true });
    const h = makeHost({ builtinAgent: () => agent, agentMode: () => 'builtin' });
    new SshConnection('c', session(port), h.host).connect();
    await h.until(() => h.statuses.includes('error') || h.statuses.includes('disconnected'));
    expect(h.statuses).not.toContain('connected');
    expect(asked).toEqual(['login']);
  });

  it('answers a server through agent forwarding', async () => {
    const key = parse(keyPair().private);
    let result: { ids?: number; verified?: boolean; error?: string } | null = null;
    const port = await startServer({
      allowed: [key],
      forwardedSign: (proto) => {
        proto.getIdentities((err, keys) => {
          if (err || !keys?.length) { result = { error: String(err ?? 'no keys') }; return; }
          const data = Buffer.from('challenge from the far side');
          proto.sign(keys[0], data, {}, (e2, sig) => {
            result = e2 || !sig ? { error: String(e2) } : { ids: keys.length, verified: key.verify(data, sig) === true };
          });
        });
      },
    });
    const agent = new BuiltinAgent();
    const asked: string[] = [];
    agent.confirmUse = async (_e, purpose) => { asked.push(purpose); return true; };
    agent.add(key, { confirm: true });
    const h = makeHost({ builtinAgent: () => agent, agentMode: () => 'builtin' });
    const conn = new SshConnection('c', session(port, { agentForwarding: true }), h.host);
    conn.connect();
    await h.until(() => result !== null);
    expect(result).toEqual({ ids: 1, verified: true });
    expect(asked).toEqual(['login', 'forwarded']);
    conn.close();
  });

  it('tells the app which key file logged in, so it can be added to the agent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-agent-'));
    try {
      const pair = keyPair('ed25519', { passphrase: 'open sesame', cipher: 'aes256-ctr', rounds: 4 });
      const path = join(dir, 'id_ed25519');
      writeFileSync(path, pair.private);
      const key = parse(pair.private, 'open sesame');
      const port = await startServer({ allowed: [key] });
      const used: string[] = [];
      const h = makeHost({ keyUsed: (k, p) => used.push(`${k.type} ${p}`), cachedPassphrase: () => 'open sesame' });
      const conn = new SshConnection('c', session(port, { authMethods: ['publickey'], privateKeyPath: path }), h.host);
      conn.connect();
      await h.until(() => h.out().includes('welcome'));
      expect(used).toEqual([`ssh-ed25519 ${path}`]);
      conn.close();

      // The agent dialog opens key files the same way.
      expect(openKeyFile(readFileSync(path))).toBeNull();
      expect(openKeyFile(readFileSync(path), 'wrong')).toBeNull();
      expect(openKeyFile(readFileSync(path), 'open sesame')?.type).toBe('ssh-ed25519');
      expect(() => openKeyFile(Buffer.from(pair.public))).toThrow(/public key/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads agent settings with safe defaults', () => {
    expect(normaliseSettings({}).agent).toEqual({ mode: 'auto', addOnLogin: false, lifetimeMinutes: 0, confirm: false });
    expect(normaliseSettings({ agent: { mode: 'odd', lifetimeMinutes: -5, addOnLogin: true } }).agent).toEqual({ mode: 'auto', addOnLogin: true, lifetimeMinutes: 0, confirm: false });
    expect(normaliseSettings({ agent: { mode: 'system', lifetimeMinutes: 60.5, confirm: true } }).agent.lifetimeMinutes).toBe(60);
  });
});

describe('trusted host keys', () => {
  const k1 = parse(keyPair('ed25519').public).getPublicSSH().toString('base64');
  const k2 = parse(keyPair('ecdsa', { bits: 256 }).public).getPublicSSH().toString('base64');

  it('reads an OpenSSH known_hosts file', () => {
    const text = [
      '# comment',
      `alpha.example,10.0.0.1 ssh-ed25519 ${k1}`,
      `[beta.example]:2200 ecdsa-sha2-nistp256 ${k2} comment here`,
      `|1|abc=|def= ssh-ed25519 ${k1}`,
      `@cert-authority *.example ssh-ed25519 ${k1}`,
      `*.wild ssh-ed25519 ${k1}`,
      `gamma.example ssh-rsa ${k1}`, // type doesn't match the key
      `alpha.example ecdsa-sha2-nistp256 ${k2}`, // last key for a host wins
    ].join('\n');
    const r = parseOpenSshKnownHosts(text);
    expect(r.hashed).toBe(1);
    expect(r.skipped).toBe(3);
    expect(r.entries).toEqual([
      { id: 'alpha.example', keyType: 'ecdsa-sha2-nistp256', key: k2 },
      { id: '10.0.0.1', keyType: 'ssh-ed25519', key: k1 },
      { id: '[beta.example]:2200', keyType: 'ecdsa-sha2-nistp256', key: k2 },
    ]);
  });

  it('imports, keeps or replaces differing keys, removes and exports', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-hosts-'));
    try {
      const file = join(dir, 'known_hosts.json');
      const store = new KnownHostsStore(file);
      store.trust('alpha.example', 22, 'ssh-ed25519', fingerprintOfBlob(Buffer.from(k1, 'base64')), Buffer.from(k1, 'base64'));
      store.trust('old.example', 22, 'ssh-rsa', 'SHA256:legacy');
      const entries = parseOpenSshKnownHosts(`alpha.example ecdsa-sha2-nistp256 ${k2}\nbeta.example ssh-ed25519 ${k1}\n`).entries;
      expect(store.import(entries, false)).toEqual({ added: 1, replaced: 0, conflicts: ['alpha.example'] });
      expect(store.all()['alpha.example'].keyType).toBe('ssh-ed25519');
      expect(store.import(entries, true)).toEqual({ added: 0, replaced: 1, conflicts: [] });
      expect(store.all()['alpha.example'].fingerprint).toBe(fingerprintOfBlob(Buffer.from(k2, 'base64')));

      // Saved to disk, and read back by a new store.
      expect(Object.keys(new KnownHostsStore(file).all()).sort()).toEqual(['alpha.example', 'beta.example', 'old.example']);

      // An entry with no stored key can't be exported.
      expect(formatOpenSshKnownHosts(store.all())).toBe(`alpha.example ecdsa-sha2-nistp256 ${k2}\nbeta.example ssh-ed25519 ${k1}\n`);
      store.trust('gamma.example', 2222, 'ssh-ed25519', 'x', Buffer.from(k1, 'base64'));
      const out = formatOpenSshKnownHosts(store.all());
      expect(out).toContain(`[gamma.example]:2222 ssh-ed25519 ${k1}`);
      // Round trip through the OpenSSH format.
      expect(parseOpenSshKnownHosts(out).entries.map((e) => e.id).sort()).toEqual(['[gamma.example]:2222', 'alpha.example', 'beta.example']);

      expect(store.remove(['old.example', 'nope'])).toBe(1);
      expect(Object.keys(new KnownHostsStore(file).all())).not.toContain('old.example');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

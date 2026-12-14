// Phase 13: SSH algorithm choices, compression, OpenSSH certificates and FIDO (sk-) keys.
// The interop part runs against a real OpenSSH server when sshd and ssh-keygen are installed.
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as edSign, type KeyObject } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utils } from 'ssh2';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { sshCatalog } from '../src/main/sshCatalog';
import { WireReader, certificateProblem, derToSshEcdsa, parseCertificateLine, wireString } from '../src/main/sshKeys';
import { cleanList, describeAlgorithms, legacyPrefs, resolveAlgorithms } from '../src/shared/sshAlgorithms';
import { newSession, type ConnectionStatus, type SessionConfig } from '../src/shared/types';
import type { ConnectionInfo } from '../src/shared/api';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('SSH algorithm choices', () => {
  const cat = sshCatalog();

  it('leaves defaults alone and cleans saved lists', () => {
    expect(resolveAlgorithms(undefined, cat)).toBeUndefined();
    expect(resolveAlgorithms({ cipher: [...cat.cipher.defaults] }, cat)).toBeUndefined();
    expect(cleanList(cat, 'cipher', ['aes256-ctr', 'bogus', 'aes256-ctr', 3])).toEqual(['aes256-ctr']);
    expect(cleanList(cat, 'cipher', ['bogus'])).toBeUndefined();
    expect(resolveAlgorithms({ cipher: ['aes256-ctr', 'nope'], compression: true }, cat)).toEqual({
      cipher: ['aes256-ctr'],
      compress: ['zlib@openssh.com', 'zlib', 'none'],
    });
  });

  it('offers legacy algorithms after the defaults', () => {
    const p = legacyPrefs(cat);
    expect(p.cipher!.slice(0, cat.cipher.defaults.length)).toEqual(cat.cipher.defaults);
    expect(p.cipher).toContain('aes128-cbc');
    expect(p.kex).toContain('diffie-hellman-group1-sha1');
    expect(describeAlgorithms(p, cat)).toMatch(/legacy allowed/);
    expect(describeAlgorithms({ compression: true }, cat)).toBe('compression');
    expect(describeAlgorithms(undefined, cat)).toBe('Defaults');
  });
});

describe('OpenSSH certificates', () => {
  it('reads a certificate', () => {
    const cert = parseCertificateLine(fixture('ed25519-cert.pub'));
    expect(cert.type).toBe('ssh-ed25519-cert-v01@openssh.com');
    expect(cert.baseType).toBe('ssh-ed25519');
    expect(cert.keyId).toBe('alice@example');
    expect(cert.principals).toEqual(['alice', 'admin']);
    expect(cert.serial).toBe(42n);
    expect(cert.certType).toBe(1);
    // The certified key is the plain public key that goes with it.
    const pub = utils.parseKey(fixture('ed25519-certified.pub'));
    if (pub instanceof Error || Array.isArray(pub)) throw pub;
    expect(cert.publicKey.equals(pub.getPublicSSH())).toBe(true);
    expect(certificateProblem(cert, new Date('2030-01-01'))).toBeNull();
    expect(certificateProblem(cert, new Date('2019-06-01'))).toMatch(/not valid until 2020-01-01/);
    expect(certificateProblem(cert, new Date('2100-01-01'))).toMatch(/expired/);
    expect(() => parseCertificateLine(fixture('ed25519-certified.pub'))).toThrow(/Not an OpenSSH certificate/);
  });

  it('converts ECDSA signatures to SSH form', () => {
    const der = Buffer.from('3006020100020180', 'hex'); // r = 0, s = 0x80 (needs a leading zero)
    const r = new WireReader(derToSshEcdsa(der));
    expect(r.string()).toEqual(Buffer.from([0]));
    expect(r.string()).toEqual(Buffer.from([0, 0x80]));
  });
});

// ---------- against a real OpenSSH server ----------

const SSHD = ['/usr/sbin/sshd', '/usr/local/sbin/sshd'].find((p) => existsSync(p));
const hasKeygen = spawnSync('ssh-keygen', ['-?']).error === undefined;
const hasAgent = spawnSync('ssh-agent', ['-h']).error === undefined;
const canRun = !!SSHD && hasKeygen && process.platform !== 'win32';

describe.skipIf(!canRun)('against OpenSSH', () => {
  const user = userInfo().username;
  let dir: string;
  let sshd: ChildProcess;
  let port: number;
  let agent: ChildProcess | null = null;
  let fake: Server | null = null;

  const keygen = (...args: string[]) => execFileSync('ssh-keygen', ['-q', ...args], { stdio: 'pipe' });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'skrt-sshd-'));
    keygen('-t', 'ed25519', '-N', '', '-f', join(dir, 'host'));
    keygen('-t', 'ed25519', '-N', '', '-f', join(dir, 'ca'));
    for (const t of ['ed25519', 'rsa', 'ecdsa']) {
      keygen('-t', t, '-N', '', '-f', join(dir, `id_${t}`));
      keygen('-s', join(dir, 'ca'), '-I', `test-${t}`, '-n', user, '-V', '-5m:+1h', join(dir, `id_${t}.pub`));
    }
    keygen('-t', 'ed25519', '-N', '', '-f', join(dir, 'id_expired'));
    keygen('-s', join(dir, 'ca'), '-I', 'old', '-n', user, '-V', '20200101:20200102', join(dir, 'id_expired.pub'));
    writeFileSync(join(dir, 'authorized_keys'), '');
    port = await freePort();
    writeFileSync(join(dir, 'sshd_config'), [
      `Port ${port}`, 'ListenAddress 127.0.0.1', `HostKey ${join(dir, 'host')}`, `PidFile ${join(dir, 'pid')}`,
      `AuthorizedKeysFile ${join(dir, 'authorized_keys')}`, `TrustedUserCAKeys ${join(dir, 'ca.pub')}`,
      'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'UsePAM no', 'StrictModes no',
      'PermitRootLogin yes', 'LogLevel ERROR',
    ].join('\n') + '\n');
    sshd = spawn(SSHD!, ['-D', '-e', '-f', join(dir, 'sshd_config')], { stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    sshd.stderr!.on('data', (d) => { log += d; });
    await waitForPort(port, () => log);
  }, 60000);

  afterAll(() => {
    sshd?.kill();
    agent?.kill();
    fake?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function session(extra: Partial<SessionConfig>): SessionConfig {
    return { ...newSession({ id: 's', name: 't', host: '127.0.0.1', port, username: user }), ...extra };
  }

  it.each(['ed25519', 'rsa', 'ecdsa'])('logs in with an %s key and its certificate', async (t) => {
    const r = await run(session({ authMethods: ['publickey'], privateKeyPath: join(dir, `id_${t}`) }), port);
    expect(r.statuses).toContain('connected');
    expect(r.output).toContain('hi-42');
  }, 30000);

  it('uses a certificate chosen in the session and refuses a mismatched one', async () => {
    const ok = await run(session({ authMethods: ['publickey'], privateKeyPath: join(dir, 'id_rsa'), certificatePath: join(dir, 'id_ed25519-cert.pub') }), port);
    expect(ok.statuses.at(-1)).toBe('error');
    expect(ok.output).toMatch(/certificate is for a different key/);
  }, 30000);

  it('warns about an expired certificate and does not get in with the bare key', async () => {
    const r = await run(session({ authMethods: ['publickey'], privateKeyPath: join(dir, 'id_expired') }), port);
    expect(r.output).toMatch(/expired on 2020-01-02/);
    expect(r.statuses).not.toContain('connected');
  }, 30000);

  it('uses the chosen cipher and compression', async () => {
    const r = await run(session({ authMethods: ['publickey'], privateKeyPath: join(dir, 'id_ed25519'), sshAlgorithms: { cipher: ['aes256-ctr'], hmac: ['hmac-sha2-512'], compression: true } }), port);
    expect(r.statuses).toContain('connected');
    expect(r.info).toMatchObject({ cipher: 'aes256-ctr', mac: 'hmac-sha2-512', compress: 'zlib@openssh.com' });
    expect(r.output).toContain('hi-42');
  }, 30000);

  it.skipIf(!hasAgent)('logs in with a certificate held by ssh-agent', async () => {
    const sock = join(dir, 'agent.sock');
    agent = spawn('ssh-agent', ['-D', '-a', sock], { stdio: 'ignore' });
    await waitFor(() => existsSync(sock));
    execFileSync('ssh-add', [join(dir, 'id_rsa')], { env: { ...process.env, SSH_AUTH_SOCK: sock }, stdio: 'pipe' });
    const list = execFileSync('ssh-add', ['-l'], { env: { ...process.env, SSH_AUTH_SOCK: sock } }).toString();
    expect(list).toMatch(/RSA-CERT/);
    const r = await withAgent(sock, () => run(session({ authMethods: ['agent'] }), port));
    expect(r.statuses).toContain('connected');
    expect(r.output).toContain('hi-42');
  }, 30000);

  it('logs in with a FIDO security key through an agent', async () => {
    // A stand-in agent that holds a software "security key" and signs the way a FIDO token does.
    const sk = generateKeyPairSync('ed25519');
    const raw = Buffer.from(sk.publicKey.export({ format: 'jwk' }).x!, 'base64url');
    const app = 'ssh:';
    const blob = Buffer.concat([wireString('sk-ssh-ed25519@openssh.com'), wireString(raw), wireString(app)]);
    writeFileSync(join(dir, 'authorized_keys'), `sk-ssh-ed25519@openssh.com ${blob.toString('base64')} fido\n`);
    const sock = join(dir, 'fake.sock');
    let signed = 0;
    fake = fakeSkAgent(sock, blob, sk.privateKey, app, () => signed++);
    await new Promise<void>((r) => fake!.listen(sock, r));
    const r = await withAgent(sock, () => run(session({ authMethods: ['agent'] }), port));
    expect(signed).toBe(1);
    expect(r.statuses).toContain('connected');
    expect(r.output).toContain('hi-42');
  }, 30000);
});

// ---------- helpers ----------

async function withAgent<T>(sock: string, fn: () => Promise<T>): Promise<T> {
  const old = process.env.SSH_AUTH_SOCK;
  process.env.SSH_AUTH_SOCK = sock;
  try {
    return await fn();
  } finally {
    if (old === undefined) delete process.env.SSH_AUTH_SOCK; else process.env.SSH_AUTH_SOCK = old;
  }
}

function fakeSkAgent(path: string, blob: Buffer, priv: KeyObject, app: string, onSign: () => void): Server {
  return createServer((c) => {
    let buf = Buffer.alloc(0);
    c.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const msg = buf.subarray(4, 4 + buf.readUInt32BE(0));
        buf = buf.subarray(4 + msg.length);
        const reply = (type: number, body: Buffer) => {
          const head = Buffer.alloc(5);
          head.writeUInt32BE(body.length + 1);
          head[4] = type;
          c.write(Buffer.concat([head, body]));
        };
        if (msg[0] === 11) {
          const n = Buffer.alloc(4);
          n.writeUInt32BE(1);
          reply(12, Buffer.concat([n, wireString(blob), wireString('fido')]));
        } else if (msg[0] === 13) {
          const r = new WireReader(msg.subarray(1));
          r.string();
          const data = r.string();
          onSign();
          const flags = 0x01; // user present
          const counter = Buffer.alloc(4);
          counter.writeUInt32BE(7);
          const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();
          const sig = edSign(null, Buffer.concat([sha(app), Buffer.from([flags]), counter, sha(data)]), priv);
          reply(14, wireString(Buffer.concat([wireString('sk-ssh-ed25519@openssh.com'), wireString(sig), Buffer.from([flags]), counter])));
        } else {
          reply(5, Buffer.alloc(0));
        }
      }
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

async function waitFor(pred: () => boolean, ms = 10000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function waitForPort(port: number, log: () => string): Promise<void> {
  const end = Date.now() + 10000;
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = require('node:net').connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (ok) return;
    if (Date.now() > end) throw new Error(`sshd did not start: ${log()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Connects, runs a command if a shell opens, and reports what happened. */
async function run(s: SessionConfig, _port: number) {
  const statuses: ConnectionStatus[] = [];
  let output = '';
  let message = '';
  let info: ConnectionInfo | undefined;
  const host: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async () => null,
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString(); },
    onStatus: (_id, st, m) => { statuses.push(st); if (m) message = m; },
    onInfo: (_id, i) => { info = i; },
  };
  const conn = new SshConnection('c1', s, host, { cols: 80, rows: 24 });
  conn.connect();
  const end = Date.now() + 15000;
  let sent = false;
  while (Date.now() < end) {
    const last = statuses.at(-1);
    if (last === 'error' || last === 'disconnected') break;
    if (last === 'connected' && !sent) { sent = true; conn.write('echo hi-$((40+2))\r'); }
    if (output.includes('hi-42')) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  conn.close();
  return { statuses, output, message, info };
}

describe('OpenSSH config algorithms', async () => {
  const { parseSshConfig } = await import('../src/shared/importExport');
  const { fromOpenSshList } = await import('../src/shared/sshAlgorithms');
  const cat = sshCatalog();
  it('reads Ciphers, MACs, KexAlgorithms, Compression and CertificateFile', () => {
    expect(fromOpenSshList('+aes128-cbc', cat, 'cipher')).toEqual([...cat.cipher.defaults, 'aes128-cbc']);
    expect(fromOpenSshList('-aes*-ctr', cat, 'cipher')).toEqual(cat.cipher.defaults.filter((n) => !/^aes.*-ctr$/.test(n)));
    expect(fromOpenSshList('^chacha20-poly1305@openssh.com', cat, 'cipher')![0]).toBe('chacha20-poly1305@openssh.com');
    let n = 0;
    const [s] = parseSshConfig([
      'Host oldswitch', '  HostName 10.0.0.9', '  Ciphers aes128-cbc,3des-cbc', '  KexAlgorithms +diffie-hellman-group1-sha1',
      '  MACs hmac-sha1', '  Compression yes', '  CertificateFile ~/.ssh/id_ed25519-cert.pub',
    ].join('\n'), (p) => `${p}${++n}`, cat);
    expect(s.sshAlgorithms).toEqual({ cipher: ['aes128-cbc', '3des-cbc'], kex: [...cat.kex.defaults, 'diffie-hellman-group1-sha1'], hmac: ['hmac-sha1'], compression: true });
    expect(s.certificatePath).toBe('~/.ssh/id_ed25519-cert.pub');
  });
});

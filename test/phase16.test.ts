// Phase 16: break over SSH (patched ssh2), smart card login through PKCS#11 (SoftHSM stands in
// for the card), answerback and screen-reader settings.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server, utils } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import type { KnownHosts } from '../src/shared/knownHosts';
import { CardSession, ecBlob, loadPkcs11Module, rsaBlob, unwrapEcPoint } from '../src/main/pkcs11';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { normaliseBehavior } from '../src/shared/terminalPrefs';
import { newSession, type ConnectionStatus } from '../src/shared/types';
import { keyPair } from './helpers/keys';

const hostKey = keyPair('ed25519').private;
let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

/** A server that accepts any of `allowed` public keys and records channel requests it sees. */
function startServer(allowed: Buffer[]) {
  const inbound: string[] = [];
  return new Promise<{ port: number; inbound: string[]; algos: string[] }>((resolve) => {
    const algos: string[] = [];
    server = new Server({ hostKeys: [hostKey], debug: (m) => { if (m.includes('Inbound: CHANNEL_REQUEST')) inbound.push(m); } }, (client) => {
      client.on('authentication', (ctx) => {
        if (ctx.method !== 'publickey') return ctx.reject(['publickey']);
        if (!allowed.some((b) => b.equals(ctx.key.data))) return ctx.reject(['publickey']);
        if (!ctx.signature) return ctx.accept(); // the "would you accept this key" query
        const key = utils.parseKey(ctx.key.data);
        if (key instanceof Error) return ctx.reject();
        const k = Array.isArray(key) ? key[0] : key;
        algos.push(`${ctx.key.algo}/${ctx.hashAlgo ?? ''}`);
        if (k.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true) ctx.accept(); else ctx.reject();
      }).on('ready', () => {
        client.on('session', (accept) => {
          const session = accept();
          session.on('pty', (acc) => acc?.());
          session.on('shell', (acc) => { acc().write('welcome\r\n'); });
        });
      }).on('error', () => {});
    }).listen(0, '127.0.0.1', () => resolve({ port: (server!.address() as AddressInfo).port, inbound, algos }));
  });
}

function makeHost(pin: string | null) {
  const known: KnownHosts = {};
  const statuses: ConnectionStatus[] = [];
  const prompts: string[] = [];
  let output = '';
  const host: ConnectionHost = {
    knownHosts: () => known,
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async (p) => { prompts.push(p.title); return pin === null ? null : p.prompts.map(() => pin); },
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString(); },
    onStatus: (_id, s) => { statuses.push(s); },
  };
  const until = (pred: () => boolean, what = '') => new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => { clearInterval(i); reject(new Error(`timeout ${what}; statuses=${statuses} output=${JSON.stringify(output)}`)); }, 8000);
    const i = setInterval(() => { if (pred()) { clearTimeout(t); clearInterval(i); resolve(); } }, 20);
  });
  return { host, statuses, prompts, out: () => output, until };
}

describe('break over SSH', () => {
  it('sends an RFC 4335 break request on the shell channel', async () => {
    const key = keyPair('ed25519');
    const pub = utils.parseKey(key.public);
    const blob = (Array.isArray(pub) ? pub[0] : pub as { getPublicSSH(): Buffer }).getPublicSSH();
    const { port, inbound } = await startServer([blob]);
    const dir = mkdtempSync(join(tmpdir(), 'brk-'));
    writeFileSync(join(dir, 'id'), key.private);
    const h = makeHost(null);
    const conn = new SshConnection('b', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['publickey'], privateKeyPath: join(dir, 'id') }), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.out().includes('welcome'), 'shell');
    expect(conn.sendBreak()).toBeNull();
    await h.until(() => inbound.some((m) => m.includes('break')), 'break request');
    conn.close();
  });
});

describe('PKCS#11 helpers', () => {
  it('builds SSH key blobs and unwraps EC points', () => {
    const point = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]);
    expect(unwrapEcPoint(Buffer.concat([Buffer.from([4, 65]), point]))).toEqual(point);
    expect(unwrapEcPoint(point)).toEqual(point);
    const ec = ecBlob('06082a8648ce3d030107', point)!;
    expect(ec.subarray(4, 23).toString()).toBe('ecdsa-sha2-nistp256');
    const rsa = rsaBlob(Buffer.from([0x80, 1]), Buffer.from([1, 0, 1]));
    expect(rsa.toString('hex')).toBe('000000077373682d727361' + '00000003010001' + '00000003008001');
  });
});

// SoftHSM acts as the smart card. Its library, and pkcs11-tool to make keys, come from the
// softhsm2 and opensc packages (installed in CI on Linux).
const softhsm = ['/usr/lib/softhsm/libsofthsm2.so', '/usr/local/lib/softhsm/libsofthsm2.so'].find((p) => existsSync(p));
const tool = spawnSync('sh', ['-c', 'command -v pkcs11-tool && command -v softhsm2-util']).status === 0;
const canTest = !!softhsm && tool && !!loadPkcs11Module() && process.platform !== 'win32';

function makeCard(): void {
  const dir = mkdtempSync(join(tmpdir(), 'hsm-'));
  mkdirSync(join(dir, 'tokens'));
  writeFileSync(join(dir, 'softhsm2.conf'), `directories.tokendir = ${join(dir, 'tokens')}\nobjectstore.backend = file\nlog.level = ERROR\n`);
  // Must be set before the library is first initialised in this process.
  process.env.SOFTHSM2_CONF = join(dir, 'softhsm2.conf');
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { env: process.env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr}`);
  };
  run('softhsm2-util', ['--init-token', '--free', '--label', 'Test Card', '--pin', '123456', '--so-pin', '12345678']);
  run('pkcs11-tool', ['--module', softhsm!, '--login', '--pin', '123456', '--keypairgen', '--key-type', 'rsa:2048', '--id', '01', '--label', 'Auth RSA']);
  run('pkcs11-tool', ['--module', softhsm!, '--login', '--pin', '123456', '--keypairgen', '--key-type', 'EC:prime256v1', '--id', '02', '--label', 'Auth EC']);
}

describe.skipIf(!canTest)('smart card login (SoftHSM)', () => {
  let blobs: Buffer[] = [];
  it('lists the card keys after the PIN', () => {
    makeCard();
    const card = CardSession.open(softhsm!);
    expect(card.tokenLabel).toBe('Test Card');
    // Public keys can be read before the PIN, for authorized_keys.
    expect(card.publicKeys().map((k) => k.label).sort()).toEqual(['Auth EC', 'Auth RSA']);
    expect(card.needsLogin).toBe(true);
    expect(() => card.login('000000')).toThrow('Wrong PIN.');
    card.login('123456');
    const keys = card.loadKeys();
    expect(keys.map((k) => [k.label, k.type]).sort()).toEqual([['Auth EC', 'ecdsa-sha2-nistp256'], ['Auth RSA', 'ssh-rsa']]);
    expect(keys[0].openssh).toMatch(/^(ssh-rsa|ecdsa-sha2-nistp256) AAAA/);
    blobs = keys.map((k) => k.blob);
    card.close();
  });

  for (const which of ['ssh-rsa', 'ecdsa-sha2-nistp256']) {
    it(`logs in to an SSH server with the card's ${which} key`, async () => {
      const card = CardSession.open(softhsm!);
      card.login('123456');
      const blob = card.loadKeys().find((k) => k.type === which)!.blob;
      card.close();
      const { port, algos } = await startServer([blob]);
      const h = makeHost('123456');
      const conn = new SshConnection('c', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['smartcard'], pkcs11: { library: softhsm, token: 'Test Card' } }), h.host, { cols: 80, rows: 24 });
      conn.connect();
      await h.until(() => h.out().includes('welcome'), 'shell');
      expect(h.prompts).toEqual(['Smart card PIN']);
      // RSA signs with SHA-2 (rsa-sha2-256 or -512), never SHA-1.
      expect(algos[0]).toMatch(which === 'ssh-rsa' ? /^ssh-rsa\/sha(256|512)$/ : /^ecdsa-sha2-nistp256\/$/);
      conn.close();
    });
  }

  it('stops when the PIN prompt is cancelled', async () => {
    const { port } = await startServer(blobs);
    const h = makeHost(null);
    const conn = new SshConnection('c', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['smartcard'], pkcs11: { library: softhsm } }), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.statuses.includes('error') || h.statuses.includes('disconnected'), 'end');
    expect(h.out()).not.toContain('welcome');
  });
});

describe('terminal behavior defaults', () => {
  it('keeps screen-reader mode off and fills in missing settings', () => {
    const b = normaliseBehavior({ screenReader: true });
    expect(b.screenReader).toBe(true);
    expect(normaliseBehavior({}).screenReader).toBe(false);
  });
});

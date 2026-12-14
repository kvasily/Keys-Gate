import { afterEach, describe, expect, it } from 'vitest';
import { keyPair } from './helpers/keys';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, Server, utils } from 'ssh2';
import { describeKey, fingerprintOfPublicLine, generateKey, importKey, listKeys } from '../src/main/keyStore';
import { PortForwarder } from '../src/main/portForwarder';
import { parseSocksGreeting, parseSocksRequest, validateForward } from '../src/shared/forwarding';
import type { PortForward } from '../src/shared/types';

describe('key store', () => {
  it('generates, lists, describes and imports keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'skrt-keys-'));
    const ed = generateKey({ algorithm: 'ed25519', comment: 'me@laptop', path: join(dir, 'id_ed25519') });
    expect(ed.type).toBe('ssh-ed25519');
    expect(ed.comment).toBe('me@laptop');
    expect(ed.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    if (process.platform !== 'win32') expect(statSync(ed.path).mode & 0o777).toBe(0o600);

    const enc = generateKey({ algorithm: 'ecdsa', bits: 256, comment: 'locked', passphrase: 'pw', path: join(dir, 'id_ecdsa') });
    expect(enc.type).toBe('ecdsa-sha2-nistp256');
    expect(enc.encrypted).toBe(true);
    expect(enc.fingerprint).toBeDefined(); // from the .pub file

    expect(() => generateKey({ algorithm: 'ed25519', comment: '', path: join(dir, 'id_ed25519') })).toThrow(/exists/);

    writeFileSync(join(dir, 'notes.txt'), 'hello');
    expect(listKeys([dir, join(dir, 'missing')]).map((k) => k.type).sort()).toEqual(['ecdsa-sha2-nistp256', 'ssh-ed25519']);

    const other = mkdtempSync(join(tmpdir(), 'skrt-import-'));
    const imported = importKey(ed.path, other);
    expect(imported.fingerprint).toBe(ed.fingerprint);
    expect(() => importKey(join(dir, 'notes.txt'), other)).toThrow();
    expect(describeKey(join(dir, 'notes.txt'))).toBeNull();
  });

  it('always makes Ed25519 keys that can be read back (ssh2 drops a leading zero byte 1 time in 256)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ed-many-'));
    let unreadable = 0;
    for (let i = 0; i < 1500; i++) {
      const k = generateKey({ algorithm: 'ed25519', comment: '', path: join(dir, `k${i}`) });
      if (utils.parseKey(readFileSync(k.path)) instanceof Error) unreadable++;
    }
    expect(unreadable).toBe(0);
  }, 60_000); // writes 1500 files; slow on Windows runners

  it('fingerprints a public key line like OpenSSH', () => {
    const line = keyPair('ed25519').public;
    expect(fingerprintOfPublicLine(line)).toMatch(/^SHA256:/);
    expect(fingerprintOfPublicLine('garbage')).toBeUndefined();
  });
});

describe('forwarding helpers', () => {
  const rule = (p: Partial<PortForward>): PortForward => ({ id: 'r', type: 'local', enabled: true, bindHost: '127.0.0.1', bindPort: 8080, destHost: 'db', destPort: 5432, ...p });
  it('validates rules', () => {
    expect(validateForward(rule({}))).toBeNull();
    expect(validateForward(rule({ bindPort: 0 }))).toMatch(/Listen port/);
    expect(validateForward(rule({ type: 'remote', bindPort: 0 }))).toBeNull();
    expect(validateForward(rule({ destHost: '' }))).toMatch(/destination host/);
    expect(validateForward(rule({ type: 'dynamic', destHost: '', destPort: 0 }))).toBeNull();
  });
  it('parses SOCKS5 greetings and requests', () => {
    expect(parseSocksGreeting(Uint8Array.of(5))).toEqual({ kind: 'need-more' });
    expect(parseSocksGreeting(Uint8Array.of(5, 1, 0))).toMatchObject({ kind: 'greeting', consumed: 3 });
    expect(parseSocksGreeting(Uint8Array.of(5, 1, 2))).toMatchObject({ kind: 'error' });
    expect(parseSocksGreeting(Uint8Array.of(4, 1, 0))).toMatchObject({ kind: 'error' });
    expect(parseSocksRequest(Uint8Array.of(5, 1, 0, 1, 10, 0, 0, 5, 0x1f, 0x90))).toEqual({ kind: 'connect', consumed: 10, host: '10.0.0.5', port: 8080 });
    const name = [...new TextEncoder().encode('example.com')];
    expect(parseSocksRequest(Uint8Array.of(5, 1, 0, 3, name.length, ...name, 0, 80))).toMatchObject({ host: 'example.com', port: 80 });
    expect(parseSocksRequest(Uint8Array.of(5, 2, 0, 1, 0, 0, 0, 0, 0, 0))).toMatchObject({ kind: 'error' });
    expect(parseSocksRequest(Uint8Array.of(5, 1, 0, 3, 5, 97))).toEqual({ kind: 'need-more' });
  });
});

// ---------- integration: forwarding through a real ssh2 session ----------

const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function listen(server: NetServer): Promise<number> {
  closers.push(() => server.close());
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
}

/** An "upstream" TCP service that replies with a prefix so we can tell who answered. */
async function upstream(tag: string): Promise<number> {
  return listen(createServer((s) => s.on('data', (d) => s.write(`${tag}:${d}`))));
}

async function sshServer(onForwardIn: (client: import('ssh2').Connection, addr: string, port: number) => void): Promise<number> {
  const hostKey = keyPair('ed25519').private;
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => ctx.accept()).on('ready', () => {
      client.on('tcpip', (accept, _reject, info) => {
        const ch = accept();
        const sock = connect(info.destPort, info.destIP);
        sock.pipe(ch).pipe(sock);
        sock.on('error', () => ch.close());
      });
      client.on('request', (accept, _reject, name, info) => {
        if (name !== 'tcpip-forward') return _reject?.();
        const port = (info as { bindPort: number }).bindPort || 40000;
        accept?.(port);
        onForwardIn(client, (info as { bindAddr: string }).bindAddr, port);
      });
    }).on('error', () => {});
  });
  closers.push(() => server.close());
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
}

function sshClient(port: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    closers.push(() => c.end());
    c.on('ready', () => resolve(c)).on('error', reject).connect({ host: '127.0.0.1', port, username: 'u', password: 'p' });
  });
}

function roundTrip(sock: Socket, send: Uint8Array | string, expectText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let got = '';
    const t = setTimeout(() => reject(new Error(`timeout, got ${JSON.stringify(got)}`)), 3000);
    sock.on('data', (d) => { got += d.toString('latin1'); if (got.includes(expectText)) { clearTimeout(t); resolve(got); } });
    sock.write(send);
  });
}

describe('PortForwarder', () => {
  it('forwards local and SOCKS connections through the server', async () => {
    const svc = await upstream('svc');
    const client = await sshClient(await sshServer(() => {}));
    const fwd = new PortForwarder(client);
    closers.push(() => fwd.stop());
    const results = await fwd.start([
      { id: 'a', type: 'local', enabled: true, bindHost: '127.0.0.1', bindPort: 0, destHost: '127.0.0.1', destPort: svc },
      { id: 'b', type: 'dynamic', enabled: true, bindHost: '127.0.0.1', bindPort: 0, destHost: '', destPort: 0 },
      { id: 'c', type: 'local', enabled: false, bindHost: '127.0.0.1', bindPort: 1, destHost: 'x', destPort: 1 },
    ]);
    // Port 0 is rejected for local and dynamic rules, and disabled rules are skipped.
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(results).toHaveLength(2);

    const free = async () => { const s = createServer(); const p = await listen(s); s.close(); return p; };
    const [lp, sp] = [await free(), await free()];
    const ok = await fwd.start([
      { id: 'a', type: 'local', enabled: true, bindHost: '127.0.0.1', bindPort: lp, destHost: '127.0.0.1', destPort: svc },
      { id: 'b', type: 'dynamic', enabled: true, bindHost: '127.0.0.1', bindPort: sp, destHost: '', destPort: 0 },
    ]);
    expect(ok.map((r) => r.ok)).toEqual([true, true]);

    const local = connect(lp, '127.0.0.1');
    closers.push(() => local.destroy());
    expect(await roundTrip(local, 'ping', 'svc:ping')).toBe('svc:ping');

    const socks = connect(sp, '127.0.0.1');
    closers.push(() => socks.destroy());
    await roundTrip(socks, Uint8Array.of(5, 1, 0), '\x05\x00');
    const host = [...new TextEncoder().encode('127.0.0.1')];
    const reply = await roundTrip(socks, Uint8Array.of(5, 1, 0, 3, host.length, ...host, svc >> 8, svc & 255), '\x05\x00\x00\x01');
    expect(reply.charCodeAt(1)).toBe(0);
    expect(await roundTrip(socks, 'hey', 'svc:hey')).toContain('svc:hey');
  });

  it('accepts remote forwards and connects them to a local service', async () => {
    const svc = await upstream('home');
    let trigger: (() => void) | null = null;
    const result = new Promise<string>((resolve) => {
      void sshServer((conn, addr, port) => {
        trigger = () => conn.forwardOut(addr, port, '127.0.0.1', 5555, (err, ch) => {
          if (err) return resolve(`error ${err.message}`);
          ch.on('data', (d: Buffer) => resolve(d.toString()));
          ch.write('knock');
        });
      }).then(async (sshPort) => {
        const client = await sshClient(sshPort);
        const fwd = new PortForwarder(client);
        closers.push(() => fwd.stop());
        const r = await fwd.start([{ id: 'r', type: 'remote', enabled: true, bindHost: '127.0.0.1', bindPort: 9000, destHost: '127.0.0.1', destPort: svc }]);
        expect(r[0].ok).toBe(true);
        trigger!();
      });
    });
    expect(await result).toBe('home:knock');
  });
});

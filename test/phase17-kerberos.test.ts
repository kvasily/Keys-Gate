// Phase 17: Kerberos. Crypto against published test vectors, then a real MIT KDC and an OpenSSH
// server with GSSAPIAuthentication, both started here as the current user (Linux CI installs
// krb5-kdc, krb5-admin-server, krb5-user and openssh-server).
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cacheSource, forgetTgts, getServiceTicket, getTgtWithPassword, kdcSender, parseKrb5Conf, parsePrincipalName, readCache, realmForHost,
} from '../src/main/kerberos';
import { ctsDecrypt, ctsEncrypt, decrypt, encrypt, nfold, stringToKey } from '../src/main/krbCrypto';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { newSession, type ConnectionStatus } from '../src/shared/types';

describe('Kerberos crypto (RFC 3961/3962/8009)', () => {
  it('n-fold matches RFC 3961', () => {
    expect(nfold(Buffer.from('012345'), 64).toString('hex')).toBe('be072631276b1955');
    expect(nfold(Buffer.from('password'), 56).toString('hex')).toBe('78a07b6caf85fa');
    expect(nfold(Buffer.from('kerberos'), 128).toString('hex')).toBe('6b65726265726f737b9b5b2b93132b93');
  });
  it('string-to-key matches RFC 3962', () => {
    const p = Buffer.from([0, 0, 0, 1]);
    expect(stringToKey(17, 'password', 'ATHENA.MIT.EDUraeburn', p).value.toString('hex')).toBe('42263c6e89f4fc28b8df68ee09799f15');
    expect(stringToKey(18, 'password', 'ATHENA.MIT.EDUraeburn', p).value.toString('hex')).toBe('fe697b52bc0d3ce14432ba036a92e65bbb52280990a2fa27883998d72af30161');
  });
  it('ciphertext stealing matches RFC 3962 and round-trips', () => {
    const key = Buffer.from('636869636b656e207465726979616b69', 'hex');
    expect(ctsEncrypt(key, Buffer.from('4920776f756c64206c696b652074686520', 'hex')).toString('hex')).toBe('c6353568f2bf8cb4d8a580362da7ff7f97');
    for (const n of [16, 17, 31, 32, 33, 64, 70]) {
      const p = Buffer.from([...Array(n).keys()]);
      expect(ctsDecrypt(key, ctsEncrypt(key, p))).toEqual(p);
    }
  });
  it('encrypts and checks integrity for every supported type', () => {
    for (const et of [17, 18, 19, 20]) {
      const k = { etype: et, value: Buffer.alloc(et === 17 || et === 19 ? 16 : 32, 9) };
      const c = encrypt(k, 5, Buffer.from('hello kerberos'));
      expect(decrypt(k, 5, c).toString()).toBe('hello kerberos');
      c[3] ^= 1;
      expect(() => decrypt(k, 5, c)).toThrow(/integrity/);
    }
  });
  it('reads krb5.conf realms and domain mappings', () => {
    const cfg = parseKrb5Conf('[libdefaults]\n default_realm = EXAMPLE.COM\n[realms]\n EXAMPLE.COM = {\n  kdc = kdc1.example.com:88\n  kdc = kdc2.example.com\n }\n[domain_realm]\n .corp.example.com = CORP.EXAMPLE.COM\n');
    expect(cfg.defaultRealm).toBe('EXAMPLE.COM');
    expect(cfg.kdcs['EXAMPLE.COM']).toEqual(['kdc1.example.com:88', 'kdc2.example.com']);
    expect(realmForHost(cfg, 'db1.corp.example.com', 'EXAMPLE.COM')).toBe('CORP.EXAMPLE.COM');
    expect(realmForHost(cfg, 'web.example.com', 'EXAMPLE.COM')).toBe('EXAMPLE.COM');
  });
});

const bin = (name: string) => ['/usr/sbin', '/usr/bin', '/usr/local/sbin'].map((d) => join(d, name)).find(existsSync);
const tools = ['krb5kdc', 'kdb5_util', 'kadmin.local', 'kinit', 'sshd'].map(bin);
const canRun = process.platform !== 'win32' && tools.every(Boolean) && spawnSync('ssh-keygen', ['-?']).error === undefined;

function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); }); });
}
async function waitForPort(port: number, log: () => string): Promise<void> {
  const end = Date.now() + 15000;
  for (;;) {
    const ok = await new Promise<boolean>((resolve) => { const s = connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); resolve(true); }); s.on('error', () => resolve(false)); });
    if (ok) return;
    if (Date.now() > end) throw new Error(`did not start: ${log()}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(!canRun)('Kerberos login against MIT Kerberos and OpenSSH', () => {
  const user = userInfo().username;
  const realm = 'KEYSGATE.TEST';
  let dir: string;
  let kdc: ChildProcess;
  let sshd: ChildProcess;
  let sshPort: number;
  let env: NodeJS.ProcessEnv;
  const saved = { KRB5_CONFIG: process.env.KRB5_CONFIG, KRB5CCNAME: process.env.KRB5CCNAME };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'kg-krb-'));
    const kdcPort = await freePort();
    sshPort = await freePort();
    writeFileSync(join(dir, 'krb5.conf'), `[libdefaults]\n default_realm = ${realm}\n dns_lookup_kdc = false\n rdns = false\n[realms]\n ${realm} = {\n  kdc = 127.0.0.1:${kdcPort}\n }\n`);
    writeFileSync(join(dir, 'kdc.conf'), `[kdcdefaults]\n kdc_ports = ${kdcPort}\n kdc_tcp_ports = ${kdcPort}\n[realms]\n ${realm} = {\n  database_name = ${join(dir, 'principal')}\n  key_stash_file = ${join(dir, 'stash')}\n  acl_file = ${join(dir, 'kadm5.acl')}\n  supported_enctypes = aes256-cts-hmac-sha1-96:normal aes128-cts-hmac-sha1-96:normal aes256-cts-hmac-sha384-192:normal aes128-cts-hmac-sha256-128:normal\n }\n`);
    env = { ...process.env, KRB5_CONFIG: join(dir, 'krb5.conf'), KRB5_KDC_PROFILE: join(dir, 'kdc.conf'), KRB5CCNAME: `FILE:${join(dir, 'ccache')}` };
    const run = (cmd: string, args: string[], input?: string) => execFileSync(bin(cmd)!, args, { env, input, stdio: ['pipe', 'pipe', 'pipe'] });
    run('kdb5_util', ['create', '-s', '-P', 'masterpw', '-r', realm]);
    run('kadmin.local', ['-q', `addprinc -pw userpw ${user}`]);
    run('kadmin.local', ['-q', `addprinc -pw preauthpw +requires_preauth preauth`]);
    run('kadmin.local', ['-q', 'addprinc -randkey host/localhost']);
    run('kadmin.local', ['-q', `ktadd -k ${join(dir, 'keytab')} host/localhost`]);
    let kdcLog = '';
    kdc = spawn(bin('krb5kdc')!, ['-n', '-P', join(dir, 'kdc.pid')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    kdc.stderr!.on('data', (d) => { kdcLog += d; });
    await waitForPort(kdcPort, () => kdcLog);
    run('kinit', [user], 'userpw\n');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'host')]);
    writeFileSync(join(dir, 'sshd_config'), [
      `Port ${sshPort}`, 'ListenAddress 127.0.0.1', `HostKey ${join(dir, 'host')}`, `PidFile ${join(dir, 'sshd.pid')}`,
      'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'PubkeyAuthentication no',
      'GSSAPIAuthentication yes', 'GSSAPIStrictAcceptorCheck no', 'UsePAM no', 'StrictModes no', 'PermitRootLogin yes', 'LogLevel ERROR',
    ].join('\n') + '\n');
    let sshLog = '';
    sshd = spawn(bin('sshd')!, ['-D', '-e', '-f', join(dir, 'sshd_config')], { env: { ...env, KRB5_KTNAME: join(dir, 'keytab') }, stdio: ['ignore', 'ignore', 'pipe'] });
    sshd.stderr!.on('data', (d) => { sshLog += d; });
    await waitForPort(sshPort, () => sshLog);
    process.env.KRB5_CONFIG = env.KRB5_CONFIG;
    process.env.KRB5CCNAME = env.KRB5CCNAME;
  }, 60000);

  afterAll(() => {
    sshd?.kill();
    kdc?.kill();
    process.env.KRB5_CONFIG = saved.KRB5_CONFIG;
    process.env.KRB5CCNAME = saved.KRB5CCNAME;
    if (saved.KRB5_CONFIG === undefined) delete process.env.KRB5_CONFIG;
    if (saved.KRB5CCNAME === undefined) delete process.env.KRB5CCNAME;
  });

  const cfg = () => parseKrb5Conf(require('node:fs').readFileSync(env.KRB5_CONFIG!, 'utf8'));

  it('reads the ticket cache written by kinit', () => {
    const { principal, creds } = readCache(require('node:fs').readFileSync(join(dir, 'ccache')));
    expect(`${principal.names.join('/')}@${principal.realm}`).toBe(`${user}@${realm}`);
    expect(creds.some((c) => c.server.names[0] === 'krbtgt')).toBe(true);
  });

  it('gets tickets from the KDC with a password, for every encryption type', async () => {
    const send = kdcSender(cfg());
    for (const et of [18, 17, 20, 19] as const) {
      const tgt = await getTgtWithPassword(parsePrincipalName('preauth', realm), 'preauthpw', send, [et]);
      expect(tgt.key.etype).toBe(et);
      const st = await getServiceTicket(tgt, { names: ['host', 'localhost'], realm }, send, [et]);
      expect(st.server.names).toEqual(['host', 'localhost']);
    }
    await expect(getTgtWithPassword(parsePrincipalName('preauth', realm), 'wrong', send)).rejects.toThrow(/wrong password/);
    await expect(getTgtWithPassword(parsePrincipalName('nobody', realm), 'x', send)).rejects.toThrow(/not known/);
  });

  function makeHost(password: string | null) {
    const statuses: ConnectionStatus[] = [];
    const prompts: string[] = [];
    let output = '';
    const host: ConnectionHost = {
      knownHosts: () => ({}), trustHostKey: () => {}, askHostKey: async () => 'accept-once',
      askCredentials: async (p) => { prompts.push(p.title); return password === null ? null : p.prompts.map(() => password); },
      decryptPassword: () => null,
      onData: (_id, d) => { output += Buffer.from(d).toString(); },
      onStatus: (_id, s) => { statuses.push(s); },
    };
    const until = (pred: () => boolean, what: string) => new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(i); reject(new Error(`timeout ${what}; statuses=${statuses} output=${JSON.stringify(output)}`)); }, 15000);
      const i = setInterval(() => { if (pred()) { clearTimeout(t); clearInterval(i); resolve(); } }, 50);
    });
    return { host, statuses, prompts, out: () => output, until };
  }

  const kerberosSession = (extra: Partial<import('../src/shared/types').SessionConfig> = {}) =>
    newSession({ id: 'k', host: 'localhost', port: sshPort, username: user, authMethods: ['kerberos'], ...extra });

  it('logs in to OpenSSH with the ticket from kinit, without asking anything', async () => {
    const h = makeHost(null);
    const conn = new SshConnection('k1', kerberosSession(), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.statuses.includes('connected'), 'connected');
    expect(h.prompts).toEqual([]);
    expect(h.out()).toContain(`logging in as ${user}@${realm} to host/localhost@${realm}`);
    conn.write('echo krb-$((40+2))\n');
    await h.until(() => h.out().includes('krb-42'), 'shell');
    conn.close();
  }, 30000);

  it('asks for the Kerberos password when there is no ticket, and remembers it in memory', async () => {
    process.env.KRB5CCNAME = `FILE:${join(dir, 'no-such-cache')}`;
    forgetTgts();
    try {
      const h = makeHost('userpw');
      const conn = new SshConnection('k2', kerberosSession(), h.host, { cols: 80, rows: 24 });
      conn.connect();
      await h.until(() => h.statuses.includes('connected'), 'connected');
      expect(h.prompts).toEqual(['Kerberos password']);
      conn.close();
      const again = makeHost(null);
      const c2 = new SshConnection('k3', kerberosSession(), again.host, { cols: 80, rows: 24 });
      c2.connect();
      await again.until(() => again.statuses.includes('connected'), 'connected again');
      expect(again.prompts).toEqual([]);
      c2.close();
    } finally {
      process.env.KRB5CCNAME = env.KRB5CCNAME;
      forgetTgts();
    }
  }, 30000);

  it('fails cleanly when the server principal is unknown', async () => {
    const h = makeHost(null);
    const conn = new SshConnection('k4', kerberosSession({ kerberos: { servicePrincipal: `host/elsewhere@${realm}` } }), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.statuses.includes('error') || h.statuses.includes('disconnected'), 'end');
    expect(h.out()).toMatch(/not registered in Kerberos/);
  }, 30000);

  it('uses the cache through cacheSource', () => {
    const src = cacheSource(join(dir, 'ccache'));
    expect(src.tgt(realm)).toBeTruthy();
  });
});

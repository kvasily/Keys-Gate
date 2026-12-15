// Keys and messages must work with GnuPG. Skipped when gpg is not installed, and on Windows,
// where the gpg on PATH (from Git) is an MSYS build that does not take Windows temp paths.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PgpKeyring, type Sealer } from '../src/main/pgpKeyring';

const hasGpg = process.platform !== 'win32' && spawnSync('gpg', ['--version']).status === 0;
const sealer: Sealer = { encrypt: (p) => 'sealed:' + Buffer.from(p).toString('base64'), decrypt: (v) => Buffer.from(v.slice(7), 'base64').toString() };

describe.skipIf(!hasGpg)('PGP interop with GnuPG', () => {
  const home = mkdtempSync(join(tmpdir(), 'kg-gnupg-'));
  const gpg = (args: string[], input?: string | Buffer) =>
    execFileSync('gpg', ['--homedir', home, '--batch', '--yes', '--pinentry-mode', 'loopback', '--passphrase', '', '--trust-model', 'always', ...args], { input, stdio: ['pipe', 'pipe', 'pipe'] });

  it('exchanges keys, encrypted messages and signatures both ways', async () => {
    const ring = new PgpKeyring(join(mkdtempSync(join(tmpdir(), 'kg-pgp-')), 'ring.json'), sealer);
    const mine = await ring.generate({ name: 'App User', email: 'app@example.net', algorithm: 'curve25519' });

    gpg(['--quick-generate-key', 'Gpg User <gpg@example.net>', 'ed25519', 'sign', 'never']);
    const fpr = gpg(['--list-keys', '--with-colons', 'gpg@example.net']).toString().split('\n').find((l) => l.startsWith('fpr:'))!.split(':')[9];
    gpg(['--quick-add-key', fpr, 'cv25519', 'encr', 'never']);

    // GnuPG's public key into the app; the app's public key into GnuPG.
    await ring.import(gpg(['--armor', '--export', 'gpg@example.net']).toString());
    const appPub = join(home, 'app.asc');
    writeFileSync(appPub, ring.exportPublic(mine.fingerprint));
    gpg(['--import', appPub]);

    // App encrypts and signs for GnuPG.
    const toGpg = await ring.encrypt({ data: 'from the app', recipients: [fpr.toLowerCase()], signer: mine.fingerprint, armor: true }) as string;
    const out = spawnSync('gpg', ['--homedir', home, '--batch', '--trust-model', 'always', '--status-fd', '2', '--decrypt'], { input: toGpg });
    expect(out.stdout.toString()).toBe('from the app');
    expect(out.stderr.toString()).toMatch(/GOODSIG/);

    // GnuPG encrypts and signs for the app.
    const toApp = gpg(['--armor', '--encrypt', '--sign', '--local-user', 'gpg@example.net', '--recipient', 'app@example.net'], 'from gpg').toString();
    const r = await ring.decrypt({ data: toApp });
    expect(r.data).toBe('from gpg');
    expect(r.signatures[0]).toMatchObject({ valid: true, signer: 'Gpg User <gpg@example.net>' });

    // Clear-signed text from the app verifies in GnuPG, and the other way round.
    const clear = await ring.sign({ data: 'signed by the app\n', signer: mine.fingerprint, mode: 'cleartext', armor: true }) as string;
    const f = join(home, 'clear.asc');
    writeFileSync(f, clear);
    expect(spawnSync('gpg', ['--homedir', home, '--batch', '--verify', f]).status).toBe(0);
    const gpgClear = gpg(['--clearsign', '--local-user', 'gpg@example.net'], 'signed by gpg\n').toString();
    expect((await ring.verify({ data: gpgClear })).signatures[0].valid).toBe(true);

    // Private key exported by the app is readable by GnuPG.
    const sec = join(home, 'sec.asc');
    writeFileSync(sec, await ring.exportPrivate(mine.fingerprint));
    gpg(['--import', sec]);
    expect(gpg(['--list-secret-keys', 'app@example.net']).toString()).toContain(mine.fingerprint.toUpperCase());
    expect(readFileSync(sec, 'utf8')).toContain('PRIVATE KEY BLOCK');
  }, 60_000);
});

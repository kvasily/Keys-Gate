import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as openpgp from 'openpgp';
import { describe, expect, it } from 'vitest';
import { LOCKED_MESSAGE, PgpKeyring, PgpPassphraseNeeded, formatFingerprint, type Sealer } from '../src/main/pgpKeyring';

/** A stand-in for the vault: reversible, but visibly not plain text. */
function fakeSealer(): Sealer & { locked: boolean } {
  return {
    locked: false,
    encrypt(plain) { return this.locked ? null : 'sealed:' + Buffer.from(plain).toString('base64'); },
    decrypt(v) { return this.locked || !v.startsWith('sealed:') ? null : Buffer.from(v.slice(7), 'base64').toString(); },
  };
}

const tmpRing = (sealer = fakeSealer()) => {
  const path = join(mkdtempSync(join(tmpdir(), 'kg-pgp-')), 'pgp-keyring.json');
  return { path, sealer, ring: new PgpKeyring(path, sealer) };
};

describe('PGP keyring', () => {
  it('generates a key and never writes the private key in plain text', async () => {
    const { ring, path } = tmpRing();
    const k = await ring.generate({ name: 'Alice', email: 'alice@example.net', algorithm: 'curve25519' });
    expect(k.primaryUserId).toBe('Alice <alice@example.net>');
    expect(k.algorithm).toBe('Ed25519');
    expect(k.hasPrivate && k.canEncrypt).toBe(true);
    expect(k.passphrase).toBe(false);
    expect(k.expires).toBeNull();
    const disk = readFileSync(path, 'utf8');
    expect(disk).toContain('BEGIN PGP PUBLIC KEY BLOCK');
    expect(disk).not.toContain('PRIVATE KEY BLOCK');
    expect(formatFingerprint(k.fingerprint)).toMatch(/^([0-9A-F]{4} ){9}[0-9A-F]{4}$/);
    // Reopened from disk.
    const again = await new PgpKeyring(path, fakeSealer()).list();
    expect(again.map((x) => x.fingerprint)).toEqual([k.fingerprint]);
  });

  it('encrypts, decrypts and checks the signature, asking for passphrases', async () => {
    const { ring } = tmpRing();
    const alice = await ring.generate({ name: 'Alice', email: 'alice@example.net', algorithm: 'curve25519', passphrase: 'alice pass' });
    const bob = await ring.generate({ name: 'Bob', email: 'bob@example.net', algorithm: 'curve25519', passphrase: 'bob pass' });
    await expect(ring.encrypt({ data: 'hi', recipients: [bob.fingerprint], signer: alice.fingerprint, armor: true })).rejects.toBeInstanceOf(PgpPassphraseNeeded);
    const msg = await ring.encrypt({ data: 'meet at noon', recipients: [bob.fingerprint], signer: alice.fingerprint, passphrase: 'alice pass', armor: true }) as string;
    expect(msg).toContain('BEGIN PGP MESSAGE');
    const need = await ring.decrypt({ data: msg }).catch((e) => e);
    expect(need).toBeInstanceOf(PgpPassphraseNeeded);
    expect(need.fingerprint).toBe(bob.fingerprint);
    const wrong = await ring.decrypt({ data: msg, passphrases: { [bob.fingerprint]: 'nope' } }).catch((e) => e);
    expect(wrong.wrong).toBe(true);
    const r = await ring.decrypt({ data: msg, passphrases: { [bob.fingerprint]: 'bob pass' } });
    expect(r.data).toBe('meet at noon');
    expect(r.signatures).toMatchObject([{ valid: true, fingerprint: alice.fingerprint, signer: 'Alice <alice@example.net>' }]);
  });

  it('encrypts binary data without armor', async () => {
    const { ring } = tmpRing();
    const me = await ring.generate({ name: 'Me', email: '', algorithm: 'curve25519' });
    const bytes = new Uint8Array([0, 1, 2, 255, 254]);
    const enc = await ring.encrypt({ data: bytes, recipients: [me.fingerprint], armor: false });
    expect(enc).toBeInstanceOf(Uint8Array);
    const r = await ring.decrypt({ data: enc, binary: true });
    expect(Array.from(r.data as Uint8Array)).toEqual([0, 1, 2, 255, 254]);
    expect(r.signatures).toEqual([]);
  });

  it('signs cleartext, detached and inline, and verifies them', async () => {
    const { ring } = tmpRing();
    const me = await ring.generate({ name: 'Signer', email: 'signer@example.net', algorithm: 'curve25519' });
    const clear = await ring.sign({ data: 'hello\n', signer: me.fingerprint, mode: 'cleartext', armor: true }) as string;
    expect(clear).toContain('BEGIN PGP SIGNED MESSAGE');
    expect((await ring.verify({ data: clear })).signatures[0].valid).toBe(true);
    const tampered = clear.replace('hello', 'jello');
    expect((await ring.verify({ data: tampered })).signatures[0].valid).toBe(false);

    const data = new Uint8Array([9, 8, 7]);
    const sig = await ring.sign({ data, signer: me.fingerprint, mode: 'detached', armor: true });
    expect((await ring.verify({ data, signature: sig })).signatures[0].valid).toBe(true);
    expect((await ring.verify({ data: new Uint8Array([9, 8, 6]), signature: sig })).signatures[0].valid).toBe(false);

    const inline = await ring.sign({ data: 'inline text', signer: me.fingerprint, mode: 'inline', armor: false });
    const v = await ring.verify({ data: inline });
    expect(Buffer.from(v.data as Uint8Array).toString()).toBe('inline text');
    expect(v.signatures[0].valid).toBe(true);
  });

  it('reports signatures from keys it does not have', async () => {
    const stranger = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'Stranger' }], format: 'object' });
    const message = await openpgp.createCleartextMessage({ text: 'who am I' });
    const signed = await openpgp.sign({ message, signingKeys: stranger.privateKey });
    const { ring } = tmpRing();
    const [s] = (await ring.verify({ data: signed })).signatures;
    expect(s.valid).toBe(false);
    expect(s.problem).toMatch(/not in the keyring/);
  });

  it('imports and exports keys, merges duplicates and removes them', async () => {
    const src = tmpRing();
    const k = await src.ring.generate({ name: 'Carol', email: 'carol@example.net', algorithm: 'curve25519', passphrase: 'carol pass' });
    const pub = src.ring.exportPublic(k.fingerprint);
    const priv = await src.ring.exportPrivate(k.fingerprint);
    expect(priv).toContain('BEGIN PGP PRIVATE KEY BLOCK');
    // Still protected by its passphrase after export.
    expect((await openpgp.readPrivateKey({ armoredKey: priv })).isDecrypted()).toBe(false);

    const dst = tmpRing();
    expect(await dst.ring.import(pub)).toEqual({ added: [k.fingerprint], updated: [] });
    expect((await dst.ring.list())[0].hasPrivate).toBe(false);
    expect(await dst.ring.import(priv)).toEqual({ added: [], updated: [k.fingerprint] });
    const [after] = await dst.ring.list();
    expect(after.hasPrivate && after.passphrase).toBe(true);
    await expect(dst.ring.import('not a key')).rejects.toThrow(/No OpenPGP keys/);

    dst.ring.remove(k.fingerprint, true);
    expect((await dst.ring.list())[0].hasPrivate).toBe(false);
    dst.ring.remove(k.fingerprint);
    expect(await dst.ring.list()).toEqual([]);
  });

  it('changes and removes a passphrase', async () => {
    const { ring } = tmpRing();
    const k = await ring.generate({ name: 'Dan', email: '', algorithm: 'curve25519', passphrase: 'old pass' });
    await expect(ring.changePassphrase(k.fingerprint, 'bad', 'new pass')).rejects.toMatchObject({ wrong: true });
    await ring.changePassphrase(k.fingerprint, 'old pass', 'new pass');
    await expect(ring.sign({ data: 'x', signer: k.fingerprint, passphrase: 'new pass', mode: 'cleartext', armor: true })).resolves.toContain('SIGNATURE');
    await ring.changePassphrase(k.fingerprint, 'new pass', '');
    expect((await ring.list())[0].passphrase).toBe(false);
    await expect(ring.sign({ data: 'x', signer: k.fingerprint, mode: 'cleartext', armor: true })).resolves.toContain('SIGNATURE');
  });

  it('needs the vault unlocked for private keys, and follows master password changes', async () => {
    const { ring, sealer, path } = tmpRing();
    const k = await ring.generate({ name: 'Eve', email: '', algorithm: 'curve25519', expiresDays: 30 });
    expect((await ring.list())[0].expires).not.toBeNull();
    sealer.locked = true;
    await expect(ring.exportPrivate(k.fingerprint)).rejects.toThrow(LOCKED_MESSAGE);
    await expect(ring.generate({ name: 'X', email: '', algorithm: 'curve25519' })).rejects.toThrow(LOCKED_MESSAGE);
    expect(await ring.list()).toHaveLength(1); // public data still readable
    sealer.locked = false;
    ring.reencrypt((old) => 'sealed2:' + old);
    expect(readFileSync(path, 'utf8')).toContain('sealed2:sealed:');
    ring.reencrypt(() => undefined); // a key that can't be converted loses only its private part
    expect((await ring.list())[0].hasPrivate).toBe(false);
  });

  it('refuses bad input when generating', async () => {
    const { ring } = tmpRing();
    await expect(ring.generate({ name: '', email: '', algorithm: 'curve25519' })).rejects.toThrow(/name or an email/);
    await expect(ring.generate({ name: 'A', email: 'nope', algorithm: 'curve25519' })).rejects.toThrow(/email/);
  });
});

describe('PGP key manager window', () => {
  it('suggests sensible output file names', async () => {
    const { pgpOutputName } = await import('../src/main/pgpOutputName');
    expect(pgpOutputName('/x/report.pdf', 'encrypt', false)).toBe('/x/report.pdf.gpg');
    expect(pgpOutputName('/x/report.pdf', 'encrypt', true)).toBe('/x/report.pdf.asc');
    expect(pgpOutputName('/x/report.pdf', 'sign', false, 'detached')).toBe('/x/report.pdf.sig');
    expect(pgpOutputName('/x/report.pdf.gpg', 'decrypt', false)).toBe('/x/report.pdf');
    expect(pgpOutputName('/x/blob', 'decrypt', false)).toBe('/x/blob.out');
  });

  it('has Japanese text for everything it shows', async () => {
    const { hasTranslation } = await import('../src/shared/i18n');
    const src = readFileSync(new URL('../src/renderer/pgpManager.ts', import.meta.url), 'utf8');
    // Text in h(...) and btn(...) calls and in the option tables; user data goes through raw().
    const texts = new Set<string>();
    for (const m of src.matchAll(/(?:h\('(?:p|div|span|label|summary|option|button|strong)'[^)]*?\}, |btn\(|, )'((?:[^'\\]|\\.)+)'/g)) texts.add(m[1].replace(/\\'/g, "'"));
    for (const m of src.matchAll(/\[(?:'[a-z0-9]+'|\d+), '([^']+)'\]/g)) texts.add(m[1]);
    const strip = (t: string) => t.replace(/(\.\.\.|:)$/, '');
    const ignore = new Set(['RSA 4096', 'RSA 3072', 'Enter']);
    const missing = [...texts].filter((t) => /^[A-Z0-9]/.test(t) || /^[a-z ]+$/.test(t))
      .filter((t) => !/\b(btn|mono|muted|small)\b/.test(t) && t.trim() && t !== 'public')
      .filter((t) => !ignore.has(t) && !hasTranslation('ja', t) && !hasTranslation('ja', strip(t)));
    expect(missing).toEqual([]);
    expect(texts.size).toBeGreaterThan(60);
  });
});

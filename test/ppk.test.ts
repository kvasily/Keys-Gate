// PuTTY key import. The PPK files are built here from freshly generated keys, following the
// published file format, then decoded, rewritten as OpenSSH keys and loaded with ssh2.
import { describe, expect, it } from 'vitest';
import { argon2id } from 'hash-wasm';
import { createCipheriv, createHash, createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import { utils } from 'ssh2';
import { PassphraseError, publicLine, readPpk, sshString, writeOpenSshKey } from '../src/main/ppk';

const b64u = (s: string) => Buffer.from(s, 'base64url');
const mpint = (b: Buffer) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.subarray(i); return b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };

function keyParts(kind: 'ed25519' | 'rsa' | 'ecdsa') {
  if (kind === 'ed25519') {
    const j = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    return { type: 'ssh-ed25519', pub: Buffer.concat([sshString('ssh-ed25519'), sshString(b64u(j.x!))]), priv: sshString(b64u(j.d!)) };
  }
  if (kind === 'rsa') {
    const j = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' });
    const m = (s: string) => sshString(mpint(b64u(s)));
    return { type: 'ssh-rsa', pub: Buffer.concat([sshString('ssh-rsa'), m(j.e!), m(j.n!)]), priv: Buffer.concat([m(j.d!), m(j.p!), m(j.q!), m(j.qi!)]) };
  }
  const j = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  const q = Buffer.concat([Buffer.from([4]), b64u(j.x!), b64u(j.y!)]);
  return { type: 'ecdsa-sha2-nistp256', pub: Buffer.concat([sshString('ecdsa-sha2-nistp256'), sshString('nistp256'), sshString(q)]), priv: sshString(mpint(b64u(j.d!))) };
}

async function makePpk(kind: 'ed25519' | 'rsa' | 'ecdsa', version: 2 | 3, passphrase = '') {
  const k = keyParts(kind);
  const comment = `test-${kind}`;
  const enc = passphrase ? 'aes256-cbc' : 'none';
  let priv = k.priv;
  if (passphrase) priv = Buffer.concat([priv, randomBytes((16 - (priv.length % 16)) % 16)]);
  const extra: string[] = [];
  let key = Buffer.alloc(32); let iv = Buffer.alloc(16); let macKey: Buffer;
  if (version === 2) {
    const pass = Buffer.from(passphrase);
    const sha1 = (...p: Buffer[]) => createHash('sha1').update(Buffer.concat(p)).digest();
    key = Buffer.concat([sha1(u32(0), pass), sha1(u32(1), pass)]).subarray(0, 32);
    macKey = sha1(Buffer.from('putty-private-key-file-mac-key'), pass);
  } else if (passphrase) {
    const salt = randomBytes(16);
    extra.push('Key-Derivation: Argon2id', 'Argon2-Memory: 8192', 'Argon2-Passes: 2', 'Argon2-Parallelism: 1', `Argon2-Salt: ${salt.toString('hex')}`);
    const out = Buffer.from(await argon2id({ password: passphrase, salt, parallelism: 1, memorySize: 8192, iterations: 2, hashLength: 80, outputType: 'binary' }));
    key = out.subarray(0, 32); iv = out.subarray(32, 48); macKey = out.subarray(48);
  } else {
    macKey = Buffer.alloc(0);
  }
  const mac = createHmac(version === 3 ? 'sha256' : 'sha1', macKey)
    .update(Buffer.concat([sshString(k.type), sshString(enc), sshString(comment), sshString(k.pub), sshString(priv)])).digest('hex');
  let stored = priv;
  if (passphrase) { const c = createCipheriv('aes-256-cbc', key, iv); c.setAutoPadding(false); stored = Buffer.concat([c.update(priv), c.final()]); }
  const lines = (b: Buffer) => b.toString('base64').match(/.{1,64}/g)!;
  const pl = lines(k.pub); const vl = lines(stored);
  const text = [`PuTTY-User-Key-File-${version}: ${k.type}`, `Encryption: ${enc}`, `Comment: ${comment}`,
    `Public-Lines: ${pl.length}`, ...pl, ...extra, `Private-Lines: ${vl.length}`, ...vl, `Private-MAC: ${mac}`, ''].join('\r\n');
  return { text, pub: k.pub, comment };
}

function loadsInSsh2(openssh: string, pub: Buffer, passphrase?: string) {
  const parsed = utils.parseKey(openssh, passphrase);
  if (parsed instanceof Error) throw parsed;
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  expect(key.getPublicSSH().equals(pub)).toBe(true);
  const data = Buffer.from('sign me');
  expect(key.verify(data, key.sign(data))).toBe(true);
}


describe('PuTTY key import', () => {
  for (const kind of ['ed25519', 'rsa', 'ecdsa'] as const) {
    it(`converts an unprotected v2 ${kind} key`, async () => {
      const f = await makePpk(kind, 2);
      const k = await readPpk(f.text);
      expect(publicLine(k)).toBe(`${k.type} ${f.pub.toString('base64')} ${f.comment}`);
      loadsInSsh2(writeOpenSshKey(k), f.pub);
    });
  }

  it('converts a protected v2 key and keeps it protected', async () => {
    const f = await makePpk('ed25519', 2, 'correct horse');
    await expect(readPpk(f.text)).rejects.toThrow(PassphraseError);
    await expect(readPpk(f.text, 'wrong')).rejects.toThrow(/not correct/);
    const out = writeOpenSshKey(await readPpk(f.text, 'correct horse'), 'correct horse');
    expect(utils.parseKey(out)).toBeInstanceOf(Error); // needs the passphrase
    loadsInSsh2(out, f.pub, 'correct horse');
  });

  it('converts an unprotected v3 key', async () => {
    const f = await makePpk('rsa', 3);
    loadsInSsh2(writeOpenSshKey(await readPpk(f.text)), f.pub);
  });

  it('converts a protected v3 (Argon2) key', async () => {
    const f = await makePpk('ecdsa', 3, 'pw');
    await expect(readPpk(f.text, 'nope')).rejects.toThrow(PassphraseError);
    loadsInSsh2(writeOpenSshKey(await readPpk(f.text, 'pw')), f.pub);
  });

  it('notices a damaged file', async () => {
    const f = await makePpk('ed25519', 2);
    await expect(readPpk(f.text.replace(/Comment: .*/, 'Comment: edited'))).rejects.toThrow(/damaged/);
  });
});

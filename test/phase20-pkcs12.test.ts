import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { utils, type ParsedKey } from 'ssh2';
import { describe, expect, it } from 'vitest';
import { Pkcs12PasswordError, pkcs12Kdf, pkcs12ToOpenSsh, readPkcs12 } from '../src/main/pkcs12';

// Files made with OpenSSL 3: `openssl pkcs12 -export` (PBES2/AES-256 and a SHA-256 MAC), with
// -legacy (RC2-40 certificates, 3DES key), with -keypbe/-certpbe PBE-SHA1-3DES, and key-only
// Ed25519 (no password) and P-256 ones.
const fx = (name: string) => readFileSync(join(__dirname, 'fixtures', 'p12', name));

describe('PKCS#12 import', () => {
  it('reads modern, legacy and 3DES files and turns the key into an OpenSSH key', () => {
    for (const [file, pw, type] of [
      ['modern.p12', 's3cret', 'ssh-rsa'], ['legacy.p12', 's3cret', 'ssh-rsa'], ['des.p12', 's3cret', 'ssh-rsa'],
      ['ed-nopass.p12', '', 'ssh-ed25519'], ['ec.p12', 'pw', 'ecdsa-sha2-nistp256'],
    ] as const) {
      const c = readPkcs12(fx(file), pw);
      expect(c.keys.length, file).toBe(1);
      const out = pkcs12ToOpenSsh(fx(file), pw, '');
      const parsed = utils.parseKey(out.text) as ParsedKey | Error;
      if (parsed instanceof Error) throw new Error(`${file}: ${parsed.message}`);
      expect(parsed.type, file).toBe(type);
      // The SSH key signs, and the public half matches the PKCS#12 key.
      const sig = parsed.sign(Buffer.from('data'));
      expect(parsed.verify(Buffer.from('data'), sig as Buffer)).toBe(true);
      const pubFromP12 = createPublicKey(c.keys[0].key).export({ format: 'jwk' });
      expect(createPublicKey(parsed.getPublicPEM()).export({ format: 'jwk' })).toEqual(pubFromP12);
    }
  });

  it('keeps the friendly name and reads certificates where it can', () => {
    const c = readPkcs12(fx('modern.p12'), 's3cret');
    expect(c.keys[0].name).toBe('Ann work key');
    expect(c.certificates.length).toBe(1);
    expect(readPkcs12(fx('legacy.p12'), 's3cret').certificates.length).toBe(0); // RC2-40: skipped, the key still loads
  });

  it('protects the new key with a passphrase', () => {
    const out = pkcs12ToOpenSsh(fx('modern.p12'), 's3cret');
    expect(out.text).toContain('OPENSSH PRIVATE KEY');
    expect(utils.parseKey(out.text)).toBeInstanceOf(Error);
    expect(utils.parseKey(out.text, 's3cret')).not.toBeInstanceOf(Error);
  });

  it('says when the password is wrong or the file is not PKCS#12', () => {
    expect(() => readPkcs12(fx('modern.p12'), 'nope')).toThrow(Pkcs12PasswordError);
    expect(() => readPkcs12(fx('des.p12'), 'nope')).toThrow(/password is wrong/);
    expect(() => readPkcs12(Buffer.from('hello world'), 'x')).toThrow(/not a PKCS#12 file/);
  });

  it('derives keys as RFC 7292 appendix B describes', () => {
    // Vector from the PKCS#12 test suite used by several implementations (password "smeg", SHA-1).
    const salt = Buffer.from('0a58cf64530d823f', 'hex');
    expect(pkcs12Kdf('sha1', 'smeg', salt, 1, 1, 24).toString('hex')).toBe('8aaae6297b6cb04642ab5b077851284eb7128f1a2a7fbca3');
    expect(pkcs12Kdf('sha1', 'smeg', salt, 2, 1, 8).toString('hex')).toBe('79993dfe048d3b76');
  });
});

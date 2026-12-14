import { describe, expect, it } from 'vitest';
import { parseLaunchArgs } from '../src/shared/launchArgs';
import { ScriptRecorder } from '../src/shared/scriptRecorder';
import { SecretVault, isMasterSealed, mapSecrets, type Keychain } from '../src/main/vault';

describe('launch arguments', () => {
  it('reads targets, sessions and flags', () => {
    const r = parseLaunchArgs(['--no-sandbox', 'admin@10.0.0.1:2222', '-s', 'Core switch', '--session=Lab', '-l', 'root', '-p', '2200', 'box', '--telnet', 'sw1:2323', 'ssh://me@h.example.com', '--local']);
    expect(r.errors).toEqual([]);
    expect(r.requests).toEqual([
      { kind: 'target', target: { protocol: 'ssh2', host: '10.0.0.1', port: 2222, username: 'admin' } },
      { kind: 'session', name: 'Core switch' },
      { kind: 'session', name: 'Lab' },
      { kind: 'target', target: { protocol: 'ssh2', host: 'box', port: 2200, username: 'root' } },
      { kind: 'target', target: { protocol: 'telnet', host: 'sw1', port: 2323, username: '' } },
      { kind: 'target', target: { protocol: 'ssh2', host: 'h.example.com', port: 22, username: 'me' } },
      { kind: 'local' },
    ]);
  });
  it('skips the app folder and reports mistakes', () => {
    const r = parseLaunchArgs(['.', '/home/me/app', 'bad host!', '-p', 'x', '--session']);
    expect(r.requests).toEqual([]);
    expect(r.errors).toEqual(['Not a host to connect to: bad host!', 'Not a port number: x', '--session needs a value.']);
  });
});

describe('script recorder', () => {
  const out = (r: ScriptRecorder, s: string) => r.onOutput(Buffer.from(s));
  it('turns prompts and typed lines into waitFor and sendLine, and never records passwords', () => {
    const r = new ScriptRecorder('router');
    out(r, 'Welcome\r\nUsername: ');
    r.onInput('admi'); r.onInput('nn\x7f'); r.onInput('\r');
    out(r, 'admin\r\nPassword: ');
    r.onInput('hunter2\r');
    out(r, '\r\n\x1b[1mrouter#\x1b[0m ');
    r.onInput('show ver\r');
    out(r, 'Version 1\r\nrouter# ');
    r.onInput('\x03');
    const script = r.toScript();
    expect(script).not.toContain('hunter2');
    expect(script.split('\n').filter((l) => l.startsWith('await'))).toEqual([
      'await skrt.waitFor("Username:", 30000);',
      'await skrt.sendLine("admin");',
      'await skrt.waitFor("Password:", 30000);',
      'await skrt.sendLine(await skrt.prompt("Password:", { secret: true }));',
      'await skrt.waitFor("router#", 30000);',
      'await skrt.sendLine("show ver");',
      'await skrt.send("\\u0003");',
    ]);
  });
});

const fakeKeychain = (available = true): Keychain => ({
  available: () => available,
  encrypt: (s) => Buffer.from('KC:' + s),
  decrypt: (b) => { const s = b.toString(); if (!s.startsWith('KC:')) throw new Error('bad'); return s.slice(3); },
});

describe('master password vault', () => {
  const N = 1 << 10; // fast for tests
  it('uses the keychain until a master password is set, then needs unlocking', () => {
    const v = new SecretVault(fakeKeychain(), null, N);
    const kc = v.encrypt('pw1')!;
    expect(v.decrypt(kc)).toBe('pw1');
    let store = { sessions: [{ encryptedPassword: kc, proxy: { encryptedPassword: kc } }], logonActions: [{ expect: 'x', encryptedSend: kc }] };
    const r = v.setMaster('correct horse', (convert) => { store = mapSecrets(store, convert); });
    expect(r.dropped).toBe(0);
    expect(isMasterSealed(store.sessions[0].encryptedPassword)).toBe(true);
    expect(v.decrypt(store.logonActions[0].encryptedSend)).toBe('pw1');

    const later = new SecretVault(fakeKeychain(), r.file, N);
    expect(later.locked).toBe(true);
    expect(later.decrypt(store.sessions[0].encryptedPassword)).toBeNull();
    expect(later.encrypt('x')).toBeNull();
    expect(later.unlock('wrong')).toBe(false);
    expect(later.unlock('correct horse')).toBe(true);
    expect(later.decrypt(store.sessions[0].proxy.encryptedPassword)).toBe('pw1');

    // Remove it again: back to the keychain.
    later.setMaster(null, (convert) => { store = mapSecrets(store, convert); });
    expect(store.sessions[0].encryptedPassword).toBe(kc);
    expect(later.hasMaster).toBe(false);
  });
  it('drops secrets it cannot read and refuses short passwords', () => {
    const v = new SecretVault(fakeKeychain(), null, N);
    let store = { a: { encryptedPassword: 'garbage' }, b: { encryptedPassword: v.encrypt('ok')! } };
    expect(() => v.setMaster('short', () => {})).toThrow(/8 characters/);
    expect(v.setMaster('long enough', (c) => { store = mapSecrets(store, c); }).dropped).toBe(1);
    expect(store.a).toEqual({});
    expect(v.decrypt(store.b.encryptedPassword)).toBe('ok');
  });
  it('cannot remove the master password where there is no keychain', () => {
    const v = new SecretVault(fakeKeychain(false), null, N);
    expect(v.encrypt('x')).toBeNull();
    v.setMaster('long enough', () => {});
    expect(v.encrypt('x')).not.toBeNull();
    expect(() => v.setMaster(null, () => {})).toThrow(/no keychain/);
  });
});

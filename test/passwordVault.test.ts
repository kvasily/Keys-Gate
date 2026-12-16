import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import { KdbxVault, LINK_FIELD, vaultErrorMessage, type KdfSettings } from '../src/main/kdbxVault';
import {
  generatePassword, generatorBits, groupTree, normalisePasswordVault, passwordStrength, searchEntries, sortEntries,
  DEFAULT_GENERATOR, pgpKeyLink, sshKeyLink, type VaultEntry,
} from '../src/shared/passwordVault';

const dir = mkdtempSync(join(tmpdir(), 'kg-kdbx-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
// Small Argon2 settings keep the tests quick; the format is the same.
const FAST: KdfSettings = { memoryKiB: 1024, iterations: 1, parallelism: 1 };

describe('password vault file', () => {
  it('creates a KDBX 4 file with Argon2id and reads it back', async () => {
    const path = join(dir, 'a.kdbx');
    const v = await KdbxVault.create(path, 'correct horse', null, 'Mine', FAST);
    const snap = v.snapshot();
    const servers = await v.addGroup(snap.rootId, 'Servers');
    const id = await v.addEntry(servers, { title: 'Lab router', username: 'admin', url: 'ssh://10.0.0.1', notes: 'rack 3', password: 'p@ss wörd' });

    const raw = readFileSync(path);
    expect(raw.readUInt32LE(0)).toBe(0x9aa2d903); // KDBX signature
    expect(raw.readUInt16LE(10)).toBe(4); // major version 4

    const again = await KdbxVault.open(path, 'correct horse');
    expect(again.name).toBe('Mine');
    const s2 = again.snapshot();
    const e = s2.entries.find((x) => x.id === id)!;
    expect(e).toMatchObject({ title: 'Lab router', username: 'admin', url: 'ssh://10.0.0.1', notes: 'rack 3', hasPassword: true, groupPath: 'Servers', inRecycleBin: false });
    expect(again.secret(id)).toEqual({ title: 'Lab router', username: 'admin', password: 'p@ss wörd' });
    expect(s2.recycleBinId).toBeTruthy();

    // Read independently with kdbxweb to be sure it's the standard layout other apps expect.
    const creds = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('correct horse'));
    const db = await kdbxweb.Kdbx.load(new Uint8Array(raw).buffer, creds);
    expect(db.header.kdfParameters!.get('$UUID')).toBeTruthy();
    expect(kdbxweb.ByteUtils.bytesToBase64(db.header.kdfParameters!.get('$UUID') as ArrayBuffer)).toBe(kdbxweb.Consts.KdfId.Argon2id);
    const entry = [...db.getDefaultGroup().allEntries()].find((x) => x.uuid.id === id)!;
    expect(entry.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue);
  });

  it('rejects a wrong password with a clear message', async () => {
    const path = join(dir, 'b.kdbx');
    await KdbxVault.create(path, 'right', null, 'B', FAST);
    const err = await KdbxVault.open(path, 'wrong').catch((e) => e);
    expect(vaultErrorMessage(err)).toBe('The master password or key file is not right.');
    const bad = join(dir, 'not.kdbx');
    writeFileSync(bad, 'hello world, not a database');
    expect(vaultErrorMessage(await KdbxVault.open(bad, 'x').catch((e) => e))).toBe('This is not a password database file.');
  });

  it('works with a key file, alone or with a password', async () => {
    const key = await KdbxVault.newKeyFile();
    expect(new TextDecoder().decode(key)).toContain('<KeyFile>');
    const path = join(dir, 'c.kdbx');
    await KdbxVault.create(path, '', key, 'C', FAST);
    await expect(KdbxVault.open(path, '', key)).resolves.toBeTruthy();
    await expect(KdbxVault.open(path, 'x', key)).rejects.toBeTruthy();
    const v = await KdbxVault.open(path, '', key);
    await v.changeKey('pw', key);
    await expect(KdbxVault.open(path, 'pw', key)).resolves.toBeTruthy();
    await expect(KdbxVault.open(path, 'pw')).rejects.toBeTruthy();
  });

  it('will not create over an existing file or without any key', async () => {
    const path = join(dir, 'd.kdbx');
    writeFileSync(path, 'keep me');
    await expect(KdbxVault.create(path, 'pw', null, 'D', FAST)).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe('keep me');
    await expect(KdbxVault.create(join(dir, 'e.kdbx'), '', null, 'E', FAST)).rejects.toThrow(/password/);
  });

  it('edits keep history, deletes go to the recycle bin first', async () => {
    const path = join(dir, 'f.kdbx');
    const v = await KdbxVault.create(path, 'pw', null, 'F', FAST);
    const root = v.snapshot().rootId;
    const id = await v.addEntry(root, { title: 'One', username: 'u', url: '', notes: '', password: 'old' });
    await v.updateEntry(id, { title: 'One', username: 'u', url: '', notes: '' });
    expect(v.secret(id)!.password).toBe('old'); // undefined keeps the password
    await v.updateEntry(id, { title: 'One!', username: 'u2', url: '', notes: '', password: 'new' });
    expect(v.secret(id)).toMatchObject({ username: 'u2', password: 'new' });

    await v.deleteEntry(id);
    expect(v.snapshot().entries.find((e) => e.id === id)!.inRecycleBin).toBe(true);
    await v.deleteEntry(id);
    expect(v.hasEntry(id)).toBe(false);

    const g = await v.addGroup(root, 'Temp');
    await v.renameGroup(g, 'Temp 2');
    expect(v.snapshot().groups.find((x) => x.id === g)!.name).toBe('Temp 2');
    await v.deleteGroup(g);
    await v.emptyRecycleBin();
    expect(v.snapshot().groups.some((x) => x.id === g)).toBe(false);
    await expect(v.deleteGroup(root)).rejects.toThrow();

    const db = await kdbxweb.Kdbx.load(new Uint8Array(readFileSync(path)).buffer, new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('pw')));
    expect(db.deletedObjects.length).toBeGreaterThan(0);
  });

  it('merges changes another program saved meanwhile instead of overwriting them', async () => {
    const path = join(dir, 'g.kdbx');
    const a = await KdbxVault.create(path, 'pw', null, 'G', FAST);
    const root = a.snapshot().rootId;
    const b = await KdbxVault.open(path, 'pw');
    const fromB = await b.addEntry(root, { title: 'from B', username: '', url: '', notes: '', password: 'b' });
    // Make sure the file's time differs even on coarse file systems.
    const later = new Date(Date.now() + 5000);
    utimesSync(path, later, later);
    const fromA = await a.addEntry(root, { title: 'from A', username: '', url: '', notes: '', password: 'a' });
    const reopened = await KdbxVault.open(path, 'pw');
    expect(reopened.secret(fromA)!.password).toBe('a');
    expect(reopened.secret(fromB)!.password).toBe('b');
  });

  it('saves secrets from other dialogs in their own group and finds them by link', async () => {
    const path = join(dir, 'links.kdbx');
    const v = await KdbxVault.create(path, 'pw', null, 'L', FAST);
    const a = await v.saveSecret('Key’s Gate', { title: 'SSH key id_a', username: '', url: '', notes: '', password: 'one' }, sshKeyLink('/k/id_a'));
    const b = await v.saveSecret('Key’s Gate', { title: 'PGP key', username: '', url: '', notes: '', password: 'two' });
    const groups = v.snapshot().groups.filter((g) => g.name === 'Key’s Gate');
    expect(groups).toHaveLength(1); // made once, then reused
    expect(v.findLinked(sshKeyLink('/k/id_a'))).toBe(a);
    expect(v.findLinked(pgpKeyLink('abcd'))).toBeNull();
    await v.addLink(b, pgpKeyLink('abcd'));
    await v.addLink(b, pgpKeyLink('ABCD')); // same link, not added twice
    await v.addLink(b, sshKeyLink('/k/id_b'));
    expect(v.findLinked(pgpKeyLink('ABCD'))).toBe(b);
    expect(v.findLinked(sshKeyLink('/k/id_b'))).toBe(b);
    // The link survives saving and is visible to other apps as an ordinary extra field.
    const again = await KdbxVault.open(path, 'pw');
    expect(again.findLinked(pgpKeyLink('abcd'))).toBe(b);
    expect(again.snapshot().entries.find((e) => e.id === b)!.custom).toEqual([{ name: LINK_FIELD, protected: false, value: 'pgp:ABCD\nssh-key:/k/id_b' }]);
    // A deleted entry no longer fills anything.
    await again.deleteEntry(a);
    expect(again.findLinked(sshKeyLink('/k/id_a'))).toBeNull();
  });

  it('reads entries written by kdbxweb directly, including extra fields', async () => {
    const creds = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('x'));
    const db = kdbxweb.Kdbx.create(creds, 'Other');
    db.setKdf(kdbxweb.Consts.KdfId.Aes); // older key derivation, still common
    const e = db.createEntry(db.getDefaultGroup());
    e.fields.set('Title', 'Web');
    e.fields.set('UserName', 'me');
    e.fields.set('Password', kdbxweb.ProtectedValue.fromString('s3cret'));
    e.fields.set('PIN', kdbxweb.ProtectedValue.fromString('1234'));
    e.fields.set('Account', 'A-1');
    const path = join(dir, 'h.kdbx');
    writeFileSync(path, new Uint8Array(await db.save()));
    const v = await KdbxVault.open(path, 'x');
    const entry = v.snapshot().entries[0];
    expect(entry.custom).toEqual([{ name: 'PIN', protected: true, value: undefined }, { name: 'Account', protected: false, value: 'A-1' }]);
    expect(v.field(entry.id, 'PIN')).toBe('1234');
    expect(v.secret(entry.id)!.password).toBe('s3cret');
  });
});

describe('password vault helpers', () => {
  const entry = (p: Partial<VaultEntry>): VaultEntry => ({ id: p.title ?? 'x', groupId: 'g', groupPath: '', title: '', username: '', url: '', notes: '', hasPassword: true, tags: [], custom: [], modified: 0, inRecycleBin: false, ...p });

  it('searches every word, never passwords, and skips the recycle bin', () => {
    const list = [
      entry({ title: 'Lab router', username: 'admin', groupPath: 'Servers' }),
      entry({ title: 'Mail', url: 'https://mail.example.com', tags: ['work'] }),
      entry({ title: 'Old router', inRecycleBin: true }),
    ];
    expect(searchEntries(list, 'router').map((e) => e.title)).toEqual(['Lab router']);
    expect(searchEntries(list, 'router', true).length).toBe(2);
    expect(searchEntries(list, 'servers admin').length).toBe(1);
    expect(searchEntries(list, 'WORK').map((e) => e.title)).toEqual(['Mail']);
    expect(searchEntries(list, '').length).toBe(2);
    expect(sortEntries([entry({ title: 'b' }), entry({ title: 'A' })]).map((e) => e.title)).toEqual(['A', 'b']);
  });

  it('orders groups as a tree with the recycle bin last', () => {
    const t = groupTree([
      { id: 'r', name: 'Root', parentId: null, isRecycleBin: false },
      { id: 'bin', name: 'Recycle Bin', parentId: 'r', isRecycleBin: true },
      { id: 'z', name: 'Zeta', parentId: 'r', isRecycleBin: false },
      { id: 'a', name: 'alpha', parentId: 'r', isRecycleBin: false },
      { id: 'a1', name: 'child', parentId: 'a', isRecycleBin: false },
    ]);
    expect(t.map((x) => `${x.depth}${x.group.id}`)).toEqual(['0r', '1a', '2a1', '1z', '1bin']);
  });

  it('generates passwords with every chosen kind of character', () => {
    for (let i = 0; i < 50; i++) {
      const pw = generatePassword({ ...DEFAULT_GENERATOR, length: 12 });
      expect(pw).toHaveLength(12);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[0-9]/);
      expect(pw).toMatch(/[^A-Za-z0-9]/);
    }
    const digits = generatePassword({ length: 30, upper: false, lower: false, digits: true, symbols: false, avoidAmbiguous: true, exclude: '9' });
    expect(digits).toMatch(/^[2-8]{30}$/);
    expect(() => generatePassword({ ...DEFAULT_GENERATOR, upper: false, lower: false, digits: false, symbols: false })).toThrow();
    expect(generatorBits({ length: 10, upper: false, lower: false, digits: true, symbols: false, avoidAmbiguous: false })).toBe(33);
  });

  it('draws characters evenly', () => {
    const counts = new Map<string, number>();
    const o = { length: 1000, upper: false, lower: false, digits: true, symbols: false, avoidAmbiguous: false };
    for (let i = 0; i < 20; i++) for (const c of generatePassword(o)) counts.set(c, (counts.get(c) ?? 0) + 1);
    for (const n of counts.values()) expect(Math.abs(n - 2000)).toBeLessThan(300);
  });

  it('rates passwords and cleans settings', () => {
    expect(passwordStrength('aaaa').label).toBe('weak');
    expect(passwordStrength('Tr0ub4dor&3-horse-Battery').label).not.toBe('weak');
    expect(normalisePasswordVault({ autoLockMinutes: -3, clipboardSeconds: 5.7, lockOnSleep: false })).toEqual({ autoLockMinutes: 10, clipboardSeconds: 5, lockOnSleep: false, lastFile: undefined, lastKeyFile: undefined });
  });
});

describe('sign-in links', () => {
  it('names the protocol, user, server and port', async () => {
    const { loginLink } = await import('../src/shared/passwordVault');
    expect(loginLink('ssh', '10.67.0.29', 22, 'admin')).toBe('login:ssh://admin@10.67.0.29:22');
    expect(loginLink('telnet', 'Router.Lab', 23)).toBe('login:telnet://router.lab:23');
    expect(loginLink('ssh', 'h', undefined, 'u')).toBe('login:ssh://u@h');
  });
});

describe('fixing an entry from a session', () => {
  it('renames the user in the username and in a title that names it', async () => {
    const { usernamePatch } = await import('../src/shared/passwordVault');
    expect(usernamePatch({ title: 'admn@10.67.0.29', username: 'admn' }, 'admin')).toEqual({ username: 'admin', title: 'admin@10.67.0.29' });
    expect(usernamePatch({ title: 'Lab (admn@cml)', username: 'admn' }, 'admin')).toEqual({ username: 'admin', title: 'Lab (admin@cml)' });
    expect(usernamePatch({ title: 'Lab router', username: 'admn' }, 'admin')).toEqual({ username: 'admin' });
    expect(usernamePatch({ title: 'x@y', username: '' }, 'admin')).toEqual({ username: 'admin' });
  });

  it('changes only the given fields and keeps the old values in history', async () => {
    const path = join(dir, 'patch.kdbx');
    const v = await KdbxVault.create(path, 'pw', null, 'P', FAST);
    const id = await v.addEntry(v.snapshot().rootId, { title: 'admn@lab', username: 'admn', url: 'ssh://lab:22', notes: 'keep me', password: 'old' });
    await v.patchEntry(id, { username: 'admin', title: 'admin@lab' });
    await v.patchEntry(id, { password: 'new' });
    const again = await KdbxVault.open(path, 'pw');
    expect(again.secret(id)).toEqual({ title: 'admin@lab', username: 'admin', password: 'new' });
    expect(again.snapshot().entries.find((e) => e.id === id)).toMatchObject({ url: 'ssh://lab:22', notes: 'keep me' });
    const creds = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('pw'));
    const db = await kdbxweb.Kdbx.load(new Uint8Array(readFileSync(path)).buffer, creds);
    const entry = [...db.getDefaultGroup().allEntries()].find((x) => x.uuid.id === id)!;
    expect(entry.history.map((h) => h.fields.get('UserName'))).toEqual(['admn', 'admin']);
  });
});

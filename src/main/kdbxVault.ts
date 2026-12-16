// The password vault: a .kdbx (KDBX 4) password database, read and written with kdbxweb (MIT).
// Files made here open in other password managers that use the same format, and theirs open here.
// Argon2 comes from hash-wasm (MIT). Electron-free so it can be unit-tested.
import { randomUUID } from 'node:crypto';
import { readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import * as kdbxweb from 'kdbxweb';
import { argon2d, argon2id } from 'hash-wasm';
import type { VaultEntry, VaultEntryInput, VaultEntryPatch, VaultGroup, VaultSnapshot } from '../shared/passwordVault';

let argonReady = false;

/** Gives kdbxweb an Argon2 implementation (it ships without one). */
function useArgon2(): void {
  if (argonReady) return;
  argonReady = true;
  kdbxweb.CryptoEngine.setArgon2Impl(async (password, salt, memory, iterations, length, parallelism, type, version) => {
    if (version !== 0x13) throw new Error('This file uses an old Argon2 version that is not supported.');
    const fn = type === kdbxweb.CryptoEngine.Argon2TypeArgon2id ? argon2id : argon2d;
    const out = await fn({
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory, // KiB, as kdbxweb passes it
      iterations,
      parallelism,
      hashLength: length,
      outputType: 'binary',
    });
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  });
}

/** Key derivation settings for new vaults: Argon2id, 64 MiB, 3 passes, 2 lanes. */
export interface KdfSettings { memoryKiB: number; iterations: number; parallelism: number }
export const DEFAULT_KDF: KdfSettings = { memoryKiB: 64 * 1024, iterations: 3, parallelism: 2 };

const STD_FIELDS = new Set(['Title', 'UserName', 'Password', 'URL', 'Notes']);
/** Extra field on entries the app links to a key or account, one link per line. */
export const LINK_FIELD = 'KeysGate Link';

function text(v: kdbxweb.KdbxEntryField | undefined): string {
  if (v === undefined) return '';
  return v instanceof kdbxweb.ProtectedValue ? v.getText() : v;
}

function toBuffer(data: Uint8Array): ArrayBuffer {
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

async function credentials(password: string, keyFile?: Uint8Array | null): Promise<kdbxweb.KdbxCredentials> {
  const c = new kdbxweb.KdbxCredentials(password ? kdbxweb.ProtectedValue.fromString(password) : null, keyFile ?? null);
  await c.ready;
  return c;
}

/** Turns kdbxweb's errors into sentences a user can act on. */
export function vaultErrorMessage(err: unknown): string {
  if (err instanceof kdbxweb.KdbxError) {
    switch (err.code) {
      case kdbxweb.Consts.ErrorCodes.InvalidKey: return 'The master password or key file is not right.';
      case kdbxweb.Consts.ErrorCodes.BadSignature: return 'This is not a password database file.';
      case kdbxweb.Consts.ErrorCodes.InvalidVersion: return 'This password database version is not supported.';
      case kdbxweb.Consts.ErrorCodes.FileCorrupt: return 'The password database file is damaged.';
      case kdbxweb.Consts.ErrorCodes.Unsupported: return 'This password database uses a feature that is not supported.';
      default: return err.message;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export class KdbxVault {
  private mtimeMs = 0;
  private writing: Promise<void> = Promise.resolve();

  private constructor(readonly path: string, private db: kdbxweb.Kdbx) {}

  /** Makes a new, empty vault file. Fails if the file already exists. */
  static async create(path: string, password: string, keyFile?: Uint8Array | null, name = 'Passwords', kdf = DEFAULT_KDF): Promise<KdbxVault> {
    useArgon2();
    if (!password && !keyFile) throw new Error('Use a master password, a key file, or both.');
    const db = kdbxweb.Kdbx.create(await credentials(password, keyFile), name);
    db.setVersion(4);
    db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
    const p = db.header.kdfParameters!;
    p.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(kdf.memoryKiB * 1024));
    p.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(kdf.iterations));
    p.set('P', kdbxweb.VarDictionary.ValueType.UInt32, kdf.parallelism);
    db.createRecycleBin();
    const v = new KdbxVault(path, db);
    await v.write(true);
    return v;
  }

  static async open(path: string, password: string, keyFile?: Uint8Array | null): Promise<KdbxVault> {
    useArgon2();
    const [data, st] = await Promise.all([readFile(path), stat(path)]);
    const db = await kdbxweb.Kdbx.load(toBuffer(data), await credentials(password, keyFile));
    const v = new KdbxVault(path, db);
    v.mtimeMs = st.mtimeMs;
    return v;
  }

  /** Makes a random key file (the common XML key file format, version 2). */
  static async newKeyFile(): Promise<Uint8Array> {
    return kdbxweb.KdbxCredentials.createRandomKeyFile(2);
  }

  get name(): string {
    return this.db.meta.name || '';
  }

  private get recycleBin(): kdbxweb.KdbxGroup | undefined {
    return this.db.meta.recycleBinEnabled && this.db.meta.recycleBinUuid ? this.db.getGroup(this.db.meta.recycleBinUuid) : undefined;
  }

  private inBin(g: kdbxweb.KdbxGroup | undefined): boolean {
    const bin = this.recycleBin;
    for (let x = g; x; x = x.parentGroup) if (x === bin) return true;
    return false;
  }

  /** Everything the window shows, without passwords. */
  snapshot(): VaultSnapshot {
    const root = this.db.getDefaultGroup();
    const groups: VaultGroup[] = [];
    const entries: VaultEntry[] = [];
    const bin = this.recycleBin;
    const walk = (g: kdbxweb.KdbxGroup, parent: string | null, path: string[]) => {
      const here = parent === null ? [] : [...path, g.name ?? ''];
      groups.push({ id: g.uuid.id, name: g.name ?? '', parentId: parent, isRecycleBin: g === bin });
      for (const e of g.entries) entries.push(this.describe(e, here));
      for (const c of g.groups) walk(c, g.uuid.id, here);
    };
    walk(root, null, []);
    return { path: this.path, name: this.name, rootId: root.uuid.id, recycleBinId: bin?.uuid.id ?? null, groups, entries };
  }

  private describe(e: kdbxweb.KdbxEntry, path: string[]): VaultEntry {
    const custom: { name: string; protected: boolean; value?: string }[] = [];
    for (const [k, v] of e.fields) {
      if (STD_FIELDS.has(k)) continue;
      const isProtected = v instanceof kdbxweb.ProtectedValue;
      custom.push({ name: k, protected: isProtected, value: isProtected ? undefined : v as string });
    }
    return {
      id: e.uuid.id,
      groupId: e.parentGroup!.uuid.id,
      groupPath: path.join(' / '),
      title: text(e.fields.get('Title')),
      username: text(e.fields.get('UserName')),
      url: text(e.fields.get('URL')),
      notes: text(e.fields.get('Notes')),
      hasPassword: text(e.fields.get('Password')).length > 0,
      tags: [...e.tags],
      custom,
      modified: e.times.lastModTime?.getTime() ?? 0,
      expires: e.times.expires && e.times.expiryTime ? e.times.expiryTime.getTime() : undefined,
      inRecycleBin: this.inBin(e.parentGroup),
    };
  }

  private entry(id: string): kdbxweb.KdbxEntry {
    for (const e of this.db.getDefaultGroup().allEntries()) if (e.uuid.id === id) return e;
    throw new Error('That entry is no longer in the vault.');
  }

  private group(id: string): kdbxweb.KdbxGroup {
    const g = this.db.getGroup(id);
    if (!g) throw new Error('That group is no longer in the vault.');
    return g;
  }

  hasEntry(id: string): boolean {
    for (const e of this.db.getDefaultGroup().allEntries()) if (e.uuid.id === id) return true;
    return false;
  }

  /** The entry's username and password, for logging in or copying. null if it's gone. */
  secret(id: string): { username: string; password: string; title: string } | null {
    if (!this.hasEntry(id)) return null;
    const e = this.entry(id);
    return { username: text(e.fields.get('UserName')), password: text(e.fields.get('Password')), title: text(e.fields.get('Title')) };
  }

  /** A protected custom field's value. */
  field(id: string, name: string): string | null {
    if (!this.hasEntry(id)) return null;
    const v = this.entry(id).fields.get(name);
    return v === undefined ? null : text(v);
  }

  async addGroup(parentId: string, name: string): Promise<string> {
    const g = this.db.createGroup(this.group(parentId), name.trim() || 'New group');
    await this.save();
    return g.uuid.id;
  }

  async renameGroup(id: string, name: string): Promise<void> {
    const g = this.group(id);
    g.name = name.trim() || g.name;
    g.times.update();
    await this.save();
  }

  /** Moves a group to the recycle bin, or deletes it for good if it's already there. */
  async deleteGroup(id: string): Promise<void> {
    const g = this.group(id);
    if (g === this.db.getDefaultGroup() || g === this.recycleBin) throw new Error('This group cannot be deleted.');
    this.discard(g, g.parentGroup);
    await this.save();
  }

  async addEntry(groupId: string, input: VaultEntryInput): Promise<string> {
    const e = this.db.createEntry(this.group(groupId));
    this.apply(e, input);
    await this.save();
    return e.uuid.id;
  }

  async updateEntry(id: string, input: VaultEntryInput): Promise<void> {
    const e = this.entry(id);
    e.pushHistory(); // other password managers show the old values under the entry's history
    this.apply(e, input);
    this.db.cleanup({ historyRules: true });
    await this.save();
  }

  /** Changes only the given fields of an entry, keeping the old values in its history. */
  async patchEntry(id: string, patch: VaultEntryPatch): Promise<void> {
    const e = this.entry(id);
    e.pushHistory();
    if (patch.title !== undefined) e.fields.set('Title', patch.title);
    if (patch.username !== undefined) e.fields.set('UserName', patch.username);
    if (patch.password !== undefined) e.fields.set('Password', kdbxweb.ProtectedValue.fromString(patch.password));
    e.times.update();
    this.db.cleanup({ historyRules: true });
    await this.save();
  }

  private apply(e: kdbxweb.KdbxEntry, input: VaultEntryInput): void {
    e.fields.set('Title', input.title);
    e.fields.set('UserName', input.username);
    e.fields.set('URL', input.url);
    e.fields.set('Notes', input.notes);
    if (input.password !== undefined) e.fields.set('Password', kdbxweb.ProtectedValue.fromString(input.password));
    else if (!e.fields.has('Password')) e.fields.set('Password', kdbxweb.ProtectedValue.fromString(''));
    if (input.tags) e.tags = input.tags.map((t) => t.trim()).filter(Boolean);
    e.times.update();
  }

  /** Moves an entry to the recycle bin, or deletes it for good if it's already there. */
  async deleteEntry(id: string): Promise<void> {
    const e = this.entry(id);
    this.discard(e, e.parentGroup);
    await this.save();
  }

  private discard(obj: kdbxweb.KdbxEntry | kdbxweb.KdbxGroup, parent: kdbxweb.KdbxGroup | undefined): void {
    if (this.inBin(parent) || !this.recycleBin) this.db.move(obj, null); // gone for good, remembered as deleted
    else this.db.remove(obj);
  }

  /** The group with this name directly under the top group, made if missing. */
  private ensureGroup(name: string): kdbxweb.KdbxGroup {
    const root = this.db.getDefaultGroup();
    return root.groups.find((g) => g.name === name && g !== this.recycleBin) ?? this.db.createGroup(root, name);
  }

  /**
   * Saves a secret the app made or was given (a key passphrase, a login) as a new entry in
   * `groupName`, optionally linked to what it unlocks so it can be filled in later.
   */
  async saveSecret(groupName: string, input: VaultEntryInput, link?: string): Promise<string> {
    const e = this.db.createEntry(this.ensureGroup(groupName));
    this.apply(e, input);
    if (link) e.fields.set(LINK_FIELD, link);
    await this.save();
    return e.uuid.id;
  }

  /** Adds a link (such as "ssh-key:/path" or "pgp:FINGERPRINT") to an entry; an entry can carry several. */
  async addLink(id: string, link: string): Promise<void> {
    const e = this.entry(id);
    const links = text(e.fields.get(LINK_FIELD)).split('\n').filter(Boolean);
    if (links.includes(link)) return;
    e.fields.set(LINK_FIELD, [...links, link].join('\n'));
    e.times.update();
    await this.save();
  }

  /** The newest entry outside the recycle bin that carries this link. */
  findLinked(link: string): string | null {
    let best: kdbxweb.KdbxEntry | null = null;
    for (const e of this.db.getDefaultGroup().allEntries()) {
      if (this.inBin(e.parentGroup)) continue;
      if (!text(e.fields.get(LINK_FIELD)).split('\n').includes(link)) continue;
      if (!best || (e.times.lastModTime?.getTime() ?? 0) > (best.times.lastModTime?.getTime() ?? 0)) best = e;
    }
    return best?.uuid.id ?? null;
  }

  async moveEntry(id: string, groupId: string): Promise<void> {
    this.db.move(this.entry(id), this.group(groupId));
    await this.save();
  }

  async emptyRecycleBin(): Promise<void> {
    const bin = this.recycleBin;
    if (!bin) return;
    for (const g of [...bin.groups]) this.db.move(g, null);
    for (const e of [...bin.entries]) this.db.move(e, null);
    await this.save();
  }

  /** Changes the master password and/or key file. */
  async changeKey(password: string, keyFile?: Uint8Array | null): Promise<void> {
    if (!password && !keyFile) throw new Error('Use a master password, a key file, or both.');
    await this.db.credentials.setPassword(password ? kdbxweb.ProtectedValue.fromString(password) : null);
    await this.db.credentials.setKeyFile(keyFile ?? null);
    this.db.meta.keyChanged = new Date();
    await this.save();
  }

  /**
   * Writes the vault. If another program changed the file since it was read here, its changes
   * are merged in first (it must still open with the same key), so neither side's edits are lost.
   */
  save(): Promise<void> {
    const run = this.writing.then(() => this.write(false));
    this.writing = run.catch(() => undefined);
    return run;
  }

  private async write(fresh: boolean): Promise<void> {
    if (!fresh) {
      const st = await stat(this.path).catch(() => null);
      if (st && st.mtimeMs !== this.mtimeMs) {
        const remote = await kdbxweb.Kdbx.load(toBuffer(await readFile(this.path)), this.db.credentials);
        this.db.merge(remote);
      }
    }
    const data = new Uint8Array(await this.db.save());
    const tmp = `${this.path}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await writeFile(tmp, data, { mode: 0o600, flag: fresh ? 'wx' : 'w' });
      if (fresh && (await stat(this.path).catch(() => null))) throw new Error('A file with that name already exists.');
      await rename(tmp, this.path);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
    this.mtimeMs = (await stat(this.path)).mtimeMs;
  }
}

// Keeps the Notes panel's notes in notes.json. A folder with a password is kept encrypted: its
// contents (notes and subfolders, nested locked folders included) are one AES-256-GCM box whose
// key comes from the password through scrypt. Keys of unlocked folders stay in memory only until
// the folder is locked again or the app quits. The window always gets a "view": the tree with
// unlocked folders opened and the others marked sealed and empty. Electron-free, so testable.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { NOTES_ROOT_ID, emptyNotes, findNote, parseNotes, type Note, type NoteFolder, type NoteNode, type NotesTree } from '../shared/notes';

interface SealedBox { v: 1; salt: string; N: number; iv: string; tag: string; data: string }

interface FileFolder { type: 'folder'; id: string; name: string; children: (Note | FileFolder)[]; lock?: SealedBox }
interface FileTree { version: 1; root: FileFolder }

interface FolderKey { key: Buffer; salt: Buffer; N: number }

const DEFAULT_N = 1 << 15;

export type UnlockResult = { ok: true; tree: NotesTree } | { ok: false; error: string; waitMs?: number };

function isBox(v: unknown): v is SealedBox {
  const b = v as SealedBox | null;
  return !!b && b.v === 1 && typeof b.salt === 'string' && typeof b.iv === 'string' && typeof b.tag === 'string' && typeof b.data === 'string' && Number.isInteger(b.N);
}

function derive(password: string, salt: Buffer, N: number): Buffer {
  return scryptSync(password.normalize('NFC'), salt, 32, { N, r: 8, p: 1, maxmem: 256 * N * 8 });
}

function seal(children: FileFolder['children'], k: FolderKey): SealedBox {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k.key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(children), 'utf8'), c.final()]);
  return { v: 1, salt: k.salt.toString('base64'), N: k.N, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
}

/** The box's contents, or null when the key is wrong or the box was changed. */
function open(box: SealedBox, key: Buffer): FileFolder['children'] | null {
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    const text = Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8');
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? (v as FileFolder['children']) : null;
  } catch {
    return null;
  }
}

/** Reads a folder from disk, keeping boxes as they are. */
function readFolder(raw: unknown, isRoot = false): FileFolder | null {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || o.type !== 'folder') return null;
  const name = isRoot ? 'Notes' : String(o.name ?? '').slice(0, 200) || 'Folder';
  const out: FileFolder = { type: 'folder', id: isRoot ? NOTES_ROOT_ID : String(o.id ?? ''), name, children: [] };
  if (!/^[\w-]{1,80}$/.test(out.id)) return null;
  if (isBox(o.lock)) out.lock = o.lock;
  for (const c of Array.isArray(o.children) ? o.children : []) {
    const cc = c as Record<string, unknown>;
    if (cc?.type === 'folder') { const f = readFolder(cc); if (f) out.children.push(f); }
    else {
      // parseNotes checks a note's fields.
      const n = parseNotes({ version: 1, root: { type: 'folder', id: NOTES_ROOT_ID, children: [cc] } }).root.children[0];
      if (n?.type === 'note') out.children.push(n);
    }
  }
  return out;
}

export class NotesStore {
  private file: FileTree;
  private readonly keys = new Map<string, FolderKey>();
  /** The last box seen for each folder with a password, for saving it while it stays locked. */
  private readonly boxes = new Map<string, SealedBox>();
  private lastView: NotesTree = emptyNotes();
  private failures = 0;
  private blockedUntil = 0;

  constructor(private readonly path: string | null, private readonly N = DEFAULT_N, private readonly now = () => Date.now()) {
    this.file = { version: 1, root: { type: 'folder', id: NOTES_ROOT_ID, name: 'Notes', children: [] } };
    if (path && existsSync(path)) {
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as { version?: number; root?: unknown };
        const root = raw?.version === 1 ? readFolder(raw.root, true) : null;
        if (root) this.file = { version: 1, root };
      } catch { /* unreadable: starts empty, and the file is left alone until the next save */ }
    }
  }

  /** The notes as the window shows them. */
  view(): NotesTree {
    const toView = (f: FileFolder): NoteFolder => {
      const out: NoteFolder = { type: 'folder', id: f.id, name: f.name, children: [] };
      let kids: FileFolder['children'] | null = f.children;
      if (f.lock) {
        out.protected = true;
        this.boxes.set(f.id, f.lock);
        const k = this.keys.get(f.id);
        kids = k ? open(f.lock, k.key) : null;
        if (!kids) { out.sealed = true; kids = []; }
      }
      out.children = kids.map((c): NoteNode => (c.type === 'folder' ? toView(c) : { ...c }));
      return out;
    };
    this.lastView = { version: 1, root: toView(this.file.root) };
    return structuredClone(this.lastView);
  }

  /** Saves the window's notes. Folders that are still locked keep what they had. */
  save(view: NotesTree): NotesTree {
    const clean = parseNotes(view);
    const toFile = (v: NoteFolder): FileFolder => {
      const kids = v.children.map((c) => (c.type === 'folder' ? toFile(c) : c));
      const out: FileFolder = { type: 'folder', id: v.id, name: v.name, children: kids };
      // Taking a password off needs the password (unprotect), so a known box always stays.
      if (v.protected || this.boxes.has(v.id)) {
        const k = this.keys.get(v.id);
        const box = k && !v.sealed ? seal(kids, k) : this.boxes.get(v.id);
        if (!box) throw new Error(`The folder "${v.name}" is locked, and its contents could not be kept.`);
        out.lock = box;
        out.children = [];
        this.boxes.set(v.id, box);
      }
      return out;
    };
    this.file = { version: 1, root: toFile(clean.root) };
    this.write();
    return this.view();
  }

  /** Gives a folder a password: its contents are encrypted from now on. It stays unlocked. */
  protect(view: NotesTree, folderId: string, password: string): NotesTree {
    if (password.length < 4) throw new Error('Use at least 4 characters.');
    const tree = parseNotes(view);
    const hit = findNote(tree.root, folderId);
    if (!hit || hit.node.type !== 'folder' || hit.node.id === NOTES_ROOT_ID) throw new Error('That folder is gone.');
    if (hit.node.protected) throw new Error('This folder already has a password.');
    const salt = randomBytes(16);
    this.keys.set(folderId, { key: derive(password, salt, this.N), salt, N: this.N });
    hit.node.protected = true;
    hit.node.sealed = false;
    return this.save(tree);
  }

  private checkWait(): number {
    const t = this.now();
    return t < this.blockedUntil ? this.blockedUntil - t : 0;
  }

  private failed(): void {
    this.failures++;
    if (this.failures >= 5) this.blockedUntil = this.now() + Math.min(60_000, 1000 * 2 ** (this.failures - 5));
  }

  /** The folder's contents with `password`, or null when it is wrong. */
  private tryPassword(folderId: string, password: string): { key: FolderKey } | { error: string; waitMs?: number } {
    const wait = this.checkWait();
    if (wait) return { error: `Too many wrong tries. Wait ${Math.ceil(wait / 1000)} seconds.`, waitMs: wait };
    const box = this.boxes.get(folderId);
    if (!box) return { error: 'This folder has no password.' };
    const salt = Buffer.from(box.salt, 'base64');
    const key = derive(password, salt, box.N);
    if (!open(box, key)) { this.failed(); return { error: 'That password is not right.' }; }
    this.failures = 0;
    return { key: { key, salt, N: box.N } };
  }

  /** Opens a locked folder for this run of the app. */
  unlock(view: NotesTree, folderId: string, password: string): UnlockResult {
    this.save(view);
    const r = this.tryPassword(folderId, password);
    if ('error' in r) return { ok: false, error: r.error, waitMs: r.waitMs };
    this.keys.set(folderId, r.key);
    return { ok: true, tree: this.view() };
  }

  /** Locks one folder (and the locked folders inside it), or every folder when no id is given. */
  lock(view: NotesTree | null, folderId?: string): NotesTree {
    if (view) this.save(view);
    if (folderId === undefined) this.keys.clear();
    else {
      const hit = findNote(this.lastView.root, folderId);
      const forget = (n: NoteNode) => { if (n.type === 'folder') { this.keys.delete(n.id); n.children.forEach(forget); } };
      if (hit) forget(hit.node);
      this.keys.delete(folderId);
    }
    return this.view();
  }

  /** Takes the password off a folder (it must be the right one): its contents are kept in the clear again. */
  unprotect(view: NotesTree, folderId: string, password: string): UnlockResult {
    this.save(view);
    const r = this.tryPassword(folderId, password);
    if ('error' in r) return { ok: false, error: r.error, waitMs: r.waitMs };
    this.keys.set(folderId, r.key);
    const tree = this.view(); // opened with the key, so its contents are there
    const hit = findNote(tree.root, folderId);
    if (hit?.node.type === 'folder') { hit.node.protected = false; hit.node.sealed = false; }
    this.keys.delete(folderId);
    this.boxes.delete(folderId);
    return { ok: true, tree: this.save(tree) };
  }

  /** True when some folder is unlocked now. */
  get anyUnlocked(): boolean {
    return this.keys.size > 0;
  }

  private write(): void {
    if (!this.path) return;
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.file, null, 1), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

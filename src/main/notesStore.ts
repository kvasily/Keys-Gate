// Keeps the Notes panel's notes in notes.json. A folder with a password is kept encrypted: its
// contents (notes and subfolders, nested locked folders included) are one AES-256-GCM box whose
// key comes from the password through scrypt. Keys of unlocked folders stay in memory only until
// the folder is locked again or the app quits. The window always gets a "view": the tree with
// unlocked folders opened and the others marked sealed and empty. Electron-free, so testable.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { NoteFormat } from '../shared/noteFormat';
import { NOTES_ROOT_ID, addNote, addNoteFolder, emptyNotes, findNote, nodeName, parseNotes, topmostNotes, type ExportChoices, type Note, type NoteFolder, type NoteNode, type NotesTree } from '../shared/notes';

export interface SealedBox { v: 1; salt: string; N: number; iv: string; tag: string; data: string }

interface FileFolder { type: 'folder'; id: string; name: string; children: (Note | FileFolder)[]; lock?: SealedBox }
interface FileTree { version: 1; root: FileFolder }

interface FolderKey { key: Buffer; salt: Buffer; N: number }

const DEFAULT_N = 1 << 15;

/** What an export holds: notes and folders in the clear, and folders that stay encrypted. */
export type ExportItem =
  | { type: 'note'; name: string; text: string; format?: NoteFormat; updated: number }
  | { type: 'folder'; name: string; children: ExportItem[] }
  | { type: 'locked'; name: string; id?: string; box: SealedBox };

export type CollectResult = { ok: true; items: ExportItem[] } | { ok: false; error: string; waitMs?: number; folderId: string };

export type ImportResult =
  /** `folders`: the id each opened folder has now, in the order of lockedItems. */
  | { ok: true; tree: NotesTree; folders: (string | null)[] }
  | { ok: false; error: string; /** Which locked folder has a wrong password. */ index?: number };

/** The locked folders among imported items, outer ones first. */
export function lockedItems(items: ExportItem[]): (ExportItem & { type: 'locked' })[] {
  return items.flatMap((i) => (i.type === 'locked' ? [i] : i.type === 'folder' ? lockedItems(i.children) : []));
}

export type UnlockResult = { ok: true; tree: NotesTree } | { ok: false; error: string; waitMs?: number };

/** The highest scrypt cost accepted from a file (128 MB of memory), so that one can't stop the app. */
const MAX_N = 1 << 17;

export function isBox(v: unknown): v is SealedBox {
  const b = v as SealedBox | null;
  return !!b && b.v === 1 && typeof b.salt === 'string' && typeof b.iv === 'string' && typeof b.tag === 'string' && typeof b.data === 'string' && Number.isInteger(b.N) && b.N > 1 && b.N <= MAX_N && (b.N & (b.N - 1)) === 0;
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

const newId = () => `n-${randomUUID()}`;

function idsInFile(kids: FileFolder['children']): Set<string> {
  return new Set(kids.flatMap((c) => [c.id, ...(c.type === 'folder' ? idsInFile(c.children) : [])]));
}

/** Every id in a tree that can be seen now. */
function idsIn(root: NoteFolder): Set<string> {
  return new Set([root.id, ...root.children.flatMap((c) => (c.type === 'folder' ? [...idsIn(c)] : [c.id]))]);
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
    return { ok: true, tree: this.openWith(folderId, r.key) };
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
    const tree = this.openWith(folderId, r.key); // its contents are there now
    const hit = findNote(tree.root, folderId);
    if (hit?.node.type === 'folder') { hit.node.protected = false; hit.node.sealed = false; }
    this.keys.delete(folderId);
    this.boxes.delete(folderId);
    return { ok: true, tree: this.save(tree) };
  }

  /**
   * Gathers notes and folders for an export. What a folder's password protects stays encrypted
   * with that password, unless `choices` has the right password for the folder: it is asked for
   * even while the folder is unlocked here. Nothing is unlocked or locked in the app by this.
   */
  collect(view: NotesTree, ids: string[], choices: ExportChoices): CollectResult {
    const shown = this.save(view);
    const opened = new Map<string, FolderKey>();
    for (const [folderId, password] of Object.entries(choices)) {
      const r = this.tryPassword(folderId, password);
      if ('error' in r) return { ok: false, error: r.error, waitMs: r.waitMs, folderId };
      opened.set(folderId, r.key);
    }
    const contents = (f: FileFolder, key?: FolderKey): FileFolder['children'] => (f.lock ? (key && open(f.lock, key.key)) ?? [] : f.children);
    const toItem = (n: Note | FileFolder): ExportItem => {
      if (n.type === 'note') return { type: 'note', name: n.title, text: n.text, ...(n.format && { format: n.format }), updated: n.updated };
      const key = opened.get(n.id);
      if (n.lock && !key) return { type: 'locked', name: n.name, id: n.id, box: n.lock };
      return { type: 'folder', name: n.name, children: contents(n, key).map(toItem) };
    };
    /** The item, and the nearest folder with a password around it. */
    const locate = (f: FileFolder, id: string, guard: FileFolder | null): { node: Note | FileFolder; guard: FileFolder | null } | null => {
      const around = f.lock ? f : guard;
      for (const c of contents(f, this.keys.get(f.id))) {
        if (c.id === id) return { node: c, guard: around };
        const hit = c.type === 'folder' ? locate(c, id, around) : null;
        if (hit) return hit;
      }
      return null;
    };
    const items: ExportItem[] = [];
    const kept = new Map<string, { folder: FileFolder; nodes: FileFolder['children'] }>();
    for (const id of topmostNotes(shown.root, ids)) {
      const hit = locate(this.file.root, id, null);
      if (!hit) continue;
      const { node, guard } = hit;
      if (!guard || opened.has(guard.id) || (node.type === 'folder' && node.lock)) { items.push(toItem(node)); continue; }
      const group = kept.get(guard.id) ?? { folder: guard, nodes: [] };
      group.nodes.push(node);
      kept.set(guard.id, group);
    }
    // Part of a locked folder: only that part goes in a new box, under the folder's own password.
    for (const { folder, nodes } of kept.values()) items.push({ type: 'locked', name: folder.name, id: folder.id, box: seal(nodes, this.keys.get(folder.id)!) });
    return { ok: true, items };
  }

  /**
   * Adds imported notes to a folder. `passwords` has one for each of lockedItems(items): the folder
   * is opened with it and keeps it as its password. Folders without one are left out.
   */
  importItems(view: NotesTree, targetId: string, items: ExportItem[], passwords: (string | null)[], copySuffix = '(imported)'): ImportResult {
    const tree = this.save(view);
    const locked = lockedItems(items);
    const contents = new Map<ExportItem, FileFolder['children']>();
    for (const [index, item] of locked.entries()) {
      const password = passwords[index];
      if (!password) continue;
      const kids = open(item.box, derive(password, Buffer.from(item.box.salt, 'base64'), item.box.N));
      if (!kids) return { ok: false, error: 'That password is not right.', index };
      contents.set(item, kids);
    }
    const taken = idsIn(tree.root);
    const keys = new Map<string, FolderKey>();
    const folders: (string | null)[] = locked.map(() => null);
    const add = (list: ExportItem[], parentId: string) => {
      const parent = findNote(tree.root, parentId)?.node;
      const siblings = new Set(parent?.type === 'folder' ? parent.children.map((c) => `${c.type} ${nodeName(c)}`) : []);
      for (const item of list) {
        if (item.type === 'locked' && !contents.has(item)) continue;
        const kind = item.type === 'note' ? 'note' : 'folder';
        const name = parentId === targetId && siblings.has(`${kind} ${item.name}`) ? `${item.name} ${copySuffix}` : item.name;
        if (item.type === 'note') { addNote(tree, parentId, { id: newId(), title: name, text: item.text, ...(item.format && { format: item.format }), updated: item.updated || this.now() }); continue; }
        // A folder that is gone from the app comes back as itself; beside the original it is a copy.
        const back = item.type === 'locked' && item.id && !taken.has(item.id) ? item.id : null;
        const folder = addNoteFolder(tree, parentId, back ?? newId(), name);
        taken.add(folder.id);
        if (item.type === 'folder') { add(item.children, folder.id); continue; }
        const index = locked.indexOf(item);
        const salt = randomBytes(16);
        keys.set(folder.id, { key: derive(passwords[index]!, salt, this.N), salt, N: this.N });
        folder.protected = true;
        folder.children = this.adopt(contents.get(item)!, taken, !back);
        folders[index] = folder.id;
      }
    };
    add(items, targetId);
    for (const [id, key] of keys) this.keys.set(id, key);
    return { ok: true, tree: this.save(tree), folders };
  }

  /**
   * Contents of an opened box as the window shows them, folders with their own password sealed.
   * Ids already in use (or all, with `fresh`) are replaced: two items with one id would be taken
   * for the same item, and one of them lost.
   */
  private adopt(kids: FileFolder['children'], taken: Set<string>, fresh: boolean): NoteNode[] {
    const clean = readFolder({ type: 'folder', id: 'imported', children: kids })?.children ?? [];
    const idFor = (id: string) => { const v = fresh || taken.has(id) ? newId() : id; taken.add(v); return v; };
    const adoptNode = (c: Note | FileFolder): NoteNode => {
      const id = idFor(c.id);
      if (c.type === 'note') return { ...c, id };
      const out: NoteFolder = { type: 'folder', id, name: c.name, children: [] };
      if (!c.lock) { out.children = c.children.map(adoptNode); return out; }
      out.protected = true;
      out.sealed = true;
      this.keys.delete(id);
      this.boxes.set(id, c.lock);
      return out;
    };
    return clean.map(adoptNode);
  }

  /** Unlocks a folder whose key is known to fit. An imported copy may hold the same ids as this one. */
  private openWith(folderId: string, key: FolderKey): NotesTree {
    const tree = this.view();
    const folder = findNote(tree.root, folderId)?.node;
    const kids = open(this.boxes.get(folderId)!, key.key) ?? [];
    this.keys.set(folderId, key);
    if (folder?.type !== 'folder' || !folder.sealed) return this.view();
    const taken = idsIn(tree.root);
    if (![...idsInFile(kids)].some((id) => taken.has(id))) return this.view();
    folder.sealed = false;
    folder.children = this.adopt(kids, taken, false);
    return this.save(tree);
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

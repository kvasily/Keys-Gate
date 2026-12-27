// Notes: text the user keeps beside the sessions (commands, configs, playbooks), in folders.
// A folder can have its own password: its contents are then kept encrypted on disk and stay
// hidden until it is unlocked (main does the encryption, see main/notesStore.ts). A note can be
// set to read-only, and can be linked to a kind of note an extension offers ("Cisco IOS
// configuration"), which gives it actions such as applying it to the device in front.
// Pure tree helpers, no Electron or Node imports, so testable and usable from both processes.

import { carryFormat, parseFormat, type NoteFormat } from './noteFormat';

export interface Note {
  type: 'note';
  id: string;
  /** User data: never translated. */
  title: string;
  /** Always plain: what extensions send to a device. */
  text: string;
  /** How the text looks (headings, bold, lists). None for a plain note. */
  format?: NoteFormat;
  /** Set by the user so nothing changes the text by accident (editing, Copy to Notes, extensions). */
  readOnly?: boolean;
  /** "<extension id>/<kind id>" when the note is linked to a kind an extension offers. */
  kind?: string;
  /** Last change, ms since 1970. */
  updated: number;
}

export interface NoteFolder {
  type: 'folder';
  id: string;
  name: string;
  children: NoteNode[];
  /** Has its own password. */
  protected?: boolean;
  /** Has a password and isn't unlocked now: children is empty until it is. */
  sealed?: boolean;
}

export type NoteNode = Note | NoteFolder;

export interface NotesTree {
  version: 1;
  root: NoteFolder;
}

export const NOTES_ROOT_ID = 'notes-root';

export function emptyNotes(): NotesTree {
  return { version: 1, root: { type: 'folder', id: NOTES_ROOT_ID, name: 'Notes', children: [] } };
}

/** Link name for a folder's password in the password vault (vaultAssist's `link`). */
export function notesFolderLink(folderId: string): string {
  return `notes-folder:${folderId}`;
}

export function nodeName(n: NoteNode): string {
  return n.type === 'folder' ? n.name : n.title;
}

export function findNote(folder: NoteFolder, id: string): { node: NoteNode; parent: NoteFolder | null } | null {
  if (folder.id === id) return { node: folder, parent: null };
  for (const child of folder.children) {
    if (child.id === id) return { node: child, parent: folder };
    if (child.type === 'folder') {
      const hit = findNote(child, id);
      if (hit) return hit;
    }
  }
  return null;
}

/** Ids of the folders from the root down to (and including) the one holding `id`. */
export function notePath(root: NoteFolder, id: string): string[] {
  const walk = (f: NoteFolder, trail: string[]): string[] | null => {
    for (const c of f.children) {
      if (c.id === id) return [...trail, f.id];
      if (c.type === 'folder') {
        const hit = walk(c, [...trail, f.id]);
        if (hit) return hit;
      }
    }
    return null;
  };
  return id === root.id ? [] : (walk(root, []) ?? []);
}

function sortChildren(folder: NoteFolder): void {
  folder.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return nodeName(a).localeCompare(nodeName(b), undefined, { sensitivity: 'base', numeric: true });
  });
}

function requireOpenFolder(tree: NotesTree, id: string): NoteFolder {
  const hit = findNote(tree.root, id);
  if (!hit || hit.node.type !== 'folder') throw new Error('That folder is gone.');
  if (hit.node.sealed) throw new Error('Unlock the folder first.');
  return hit.node;
}

export function addNoteFolder(tree: NotesTree, parentId: string, id: string, name: string): NoteFolder {
  const parent = requireOpenFolder(tree, parentId);
  const folder: NoteFolder = { type: 'folder', id, name: name.trim() || 'New folder', children: [] };
  parent.children.push(folder);
  sortChildren(parent);
  return folder;
}

export function addNote(tree: NotesTree, parentId: string, note: Omit<Note, 'type' | 'updated'> & { updated?: number }): Note {
  const parent = requireOpenFolder(tree, parentId);
  const n: Note = { type: 'note', ...note, title: note.title.trim() || 'Untitled', updated: note.updated ?? Date.now() };
  parent.children.push(n);
  sortChildren(parent);
  return n;
}

export function renameNoteNode(tree: NotesTree, id: string, name: string): void {
  const hit = findNote(tree.root, id);
  if (!hit || !hit.parent) return;
  const v = name.trim();
  if (!v) return;
  if (hit.node.type === 'folder') hit.node.name = v;
  else { hit.node.title = v; hit.node.updated = Date.now(); }
  sortChildren(hit.parent);
}

/**
 * Changes a note's text. Refused (false) when the note is read-only, so nothing (Copy to Notes,
 * an extension) writes over a note the user set aside.
 */
export function setNoteText(tree: NotesTree, id: string, text: string): boolean {
  const hit = findNote(tree.root, id);
  if (!hit || hit.node.type !== 'note' || hit.node.readOnly) return false;
  if (hit.node.text === text) return true;
  setFormat(hit.node, carryFormat(hit.node.text, text, hit.node.format));
  hit.node.text = text;
  hit.node.updated = Date.now();
  return true;
}

function setFormat(note: Note, format: NoteFormat | undefined): void {
  if (format) note.format = format;
  else delete note.format;
}

/** Changes a note's text together with its look, from the editor. False when it is read-only. */
export function setNoteContent(tree: NotesTree, id: string, text: string, format: NoteFormat | undefined): boolean {
  const hit = findNote(tree.root, id);
  if (!hit || hit.node.type !== 'note' || hit.node.readOnly) return false;
  hit.node.text = text;
  setFormat(hit.node, format);
  hit.node.updated = Date.now();
  return true;
}

/** Adds `text` at the end of a note, on a new line. False when it is read-only. */
export function appendToNote(tree: NotesTree, id: string, text: string): boolean {
  const hit = findNote(tree.root, id);
  if (!hit || hit.node.type !== 'note') return false;
  const cur = hit.node.text;
  const glue = !cur || cur.endsWith('\n') ? '' : '\n';
  return setNoteText(tree, id, cur + glue + text.replace(/\r\n?/g, '\n'));
}

export function setNoteReadOnly(tree: NotesTree, id: string, readOnly: boolean): void {
  const hit = findNote(tree.root, id);
  if (hit?.node.type === 'note') hit.node.readOnly = readOnly || undefined;
}

export function setNoteKind(tree: NotesTree, id: string, kind: string | undefined): void {
  const hit = findNote(tree.root, id);
  if (hit?.node.type !== 'note') return;
  hit.node.kind = kind || undefined;
  hit.node.updated = Date.now();
}

export function removeNoteNode(tree: NotesTree, id: string): void {
  const hit = findNote(tree.root, id);
  if (!hit?.parent) return;
  hit.parent.children = hit.parent.children.filter((c) => c.id !== id);
}

function isInside(folder: NoteFolder, id: string): boolean {
  return folder.children.some((c) => c.id === id || (c.type === 'folder' && isInside(c, id)));
}

/** Moves a note or folder into another folder. A folder can't go into itself or a sealed folder. */
export function moveNoteNode(tree: NotesTree, id: string, folderId: string): void {
  const hit = findNote(tree.root, id);
  if (!hit?.parent || hit.parent.id === folderId) return;
  const target = requireOpenFolder(tree, folderId);
  if (id === folderId || (hit.node.type === 'folder' && isInside(hit.node, folderId))) throw new Error('A folder cannot go inside itself.');
  hit.parent.children = hit.parent.children.filter((c) => c.id !== id);
  target.children.push(hit.node);
  sortChildren(target);
}

/** The notes whose title or text has `query` (any case), with the folders that lead to them. */
export function filterNotes(root: NoteFolder, query: string): NoteFolder {
  const q = query.trim().toLowerCase();
  if (!q) return root;
  const walk = (f: NoteFolder): NoteFolder | null => {
    const kids: NoteNode[] = [];
    for (const c of f.children) {
      if (c.type === 'note') {
        if (c.title.toLowerCase().includes(q) || c.text.toLowerCase().includes(q)) kids.push(c);
      } else {
        const sub = c.name.toLowerCase().includes(q) ? c : walk(c);
        if (sub) kids.push(sub);
      }
    }
    return kids.length || f === root ? { ...f, children: kids } : null;
  };
  return walk(root) ?? { ...root, children: [] };
}

export function listNotes(folder: NoteFolder): Note[] {
  return folder.children.flatMap((c) => (c.type === 'note' ? [c] : listNotes(c)));
}

/** Folders that have a password and are unlocked now. */
export function openProtectedFolders(folder: NoteFolder): NoteFolder[] {
  return folder.children.flatMap((c) => (c.type === 'folder' ? [...(c.protected && !c.sealed ? [c] : []), ...openProtectedFolders(c)] : []));
}

/** For an export: the password of each folder to export unlocked, by folder id. Other folders stay locked. */
export type ExportChoices = Record<string, string>;

/** The ids that aren't inside another one of them, in tree order. Unknown ids are left out. */
export function topmostNotes(root: NoteFolder, ids: Iterable<string>): string[] {
  const wanted = new Set(ids);
  const walk = (f: NoteFolder): string[] => f.children.flatMap((c) => (wanted.has(c.id) ? [c.id] : c.type === 'folder' ? walk(c) : []));
  return walk(root);
}

/** A folder whose password protects something in an export. */
export interface ExportLock {
  folder: NoteFolder;
  /** The lock around it in the same export: while that one stays locked, so does this. */
  inside: string | null;
}

/** The folders with a password that an export of `ids` has to ask about, outer ones first. */
export function exportLocks(root: NoteFolder, ids: Iterable<string>): ExportLock[] {
  const out = new Map<string, ExportLock>();
  const add = (folder: NoteFolder, inside: string | null) => {
    const known = out.get(folder.id);
    if (!known) out.set(folder.id, { folder, inside });
    else if (inside === null) known.inside = null;
  };
  const within = (n: NoteNode, inside: string | null) => {
    if (n.type !== 'folder') return;
    if (n.protected) add(n, inside);
    for (const c of n.children) within(c, n.protected ? n.id : inside);
  };
  for (const id of topmostNotes(root, ids)) {
    const node = findNote(root, id)!.node;
    const guard = node.type === 'folder' && node.protected ? undefined
      : notePath(root, id).map((f) => findNote(root, f)!.node as NoteFolder).filter((f) => f.protected).pop();
    if (guard) add(guard, null);
    within(node, guard?.id ?? null);
  }
  return [...out.values()];
}

/** Splits "<extension>/<kind>". */
export function splitNoteKind(kind: string | undefined): { extension: string; kind: string } | null {
  const m = /^([a-z0-9][a-z0-9-]*)\/([A-Za-z0-9._-]+)$/.exec(kind ?? '');
  return m ? { extension: m[1], kind: m[2] } : null;
}

/** A note's longest text, in characters. */
export const MAX_NOTE_TEXT = 1024 * 1024;

/** Checks a notes tree read from disk or sent by the window; anything malformed is dropped. */
export function parseNotes(raw: unknown): NotesTree {
  const tree = emptyNotes();
  const r = raw as { version?: unknown; root?: unknown } | null;
  if (!r || r.version !== 1 || !r.root || typeof r.root !== 'object') return tree;
  const seen = new Set<string>();
  const id = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,80}$/.test(v) && !seen.has(v) ? (seen.add(v), v) : null);
  const folder = (f: Record<string, unknown>, isRoot: boolean): NoteFolder | null => {
    const fid = isRoot ? NOTES_ROOT_ID : id(f.id);
    if (!fid) return null;
    const out: NoteFolder = { type: 'folder', id: fid, name: isRoot ? 'Notes' : String(f.name ?? '').slice(0, 200) || 'Folder', children: [] };
    if (f.protected === true) out.protected = true;
    if (f.sealed === true) out.sealed = true;
    for (const c of Array.isArray(f.children) ? f.children : []) {
      const n = node(c);
      if (n) out.children.push(n);
    }
    return out;
  };
  const node = (c: unknown): NoteNode | null => {
    if (!c || typeof c !== 'object') return null;
    const o = c as Record<string, unknown>;
    if (o.type === 'folder') return folder(o, false);
    if (o.type !== 'note') return null;
    const nid = id(o.id);
    if (!nid) return null;
    const n: Note = { type: 'note', id: nid, title: String(o.title ?? '').slice(0, 200) || 'Untitled', text: String(o.text ?? '').slice(0, MAX_NOTE_TEXT), updated: Number(o.updated) || 0 };
    setFormat(n, parseFormat(o.format, n.text));
    if (o.readOnly === true) n.readOnly = true;
    if (typeof o.kind === 'string' && splitNoteKind(o.kind)) n.kind = o.kind;
    return n;
  };
  tree.root = folder(r.root as Record<string, unknown>, true) ?? tree.root;
  return tree;
}

/** The note's lines that an extension would send, without blank lines. */
export function noteLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
}

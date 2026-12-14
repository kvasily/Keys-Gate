// Pure helpers for the session manager tree. No Electron or Node imports so they are unit-testable
// and usable from both processes.
import type { FolderNode, SessionConfig, SessionTree, TreeNode } from './types';

export function emptyTree(): SessionTree {
  return { version: 1, root: { type: 'folder', id: 'root', name: 'Sessions', children: [] } };
}

export function findNode(
  folder: FolderNode,
  id: string,
): { node: TreeNode; parent: FolderNode | null } | null {
  if (folder.id === id) return { node: folder, parent: null };
  for (const child of folder.children) {
    if (child.id === id) return { node: child, parent: folder };
    if (child.type === 'folder') {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
  }
  return null;
}

function isDescendant(folder: FolderNode, id: string): boolean {
  return folder.children.some((c) => c.id === id || (c.type === 'folder' && isDescendant(c, id)));
}

function sortChildren(folder: FolderNode): void {
  folder.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    const an = a.type === 'folder' ? a.name : a.session.name;
    const bn = b.type === 'folder' ? b.name : b.session.name;
    return an.localeCompare(bn, undefined, { sensitivity: 'base', numeric: true });
  });
}

function requireFolder(tree: SessionTree, id: string): FolderNode {
  const hit = findNode(tree.root, id);
  if (!hit || hit.node.type !== 'folder') throw new Error(`Folder not found: ${id}`);
  return hit.node;
}

export function addFolder(tree: SessionTree, parentId: string, id: string, name: string): FolderNode {
  const parent = requireFolder(tree, parentId);
  const folder: FolderNode = { type: 'folder', id, name: name.trim() || 'New folder', children: [] };
  parent.children.push(folder);
  sortChildren(parent);
  return folder;
}

export function upsertSession(tree: SessionTree, parentId: string, session: SessionConfig): void {
  const existing = findNode(tree.root, session.id);
  if (existing && existing.node.type === 'session') {
    existing.node.session = session;
    if (existing.parent) sortChildren(existing.parent);
    return;
  }
  const parent = requireFolder(tree, parentId);
  parent.children.push({ type: 'session', id: session.id, session });
  sortChildren(parent);
}

export function renameNode(tree: SessionTree, id: string, name: string): void {
  const hit = findNode(tree.root, id);
  if (!hit) throw new Error(`Node not found: ${id}`);
  const clean = name.trim();
  if (!clean) return;
  if (hit.node.type === 'folder') hit.node.name = clean;
  else hit.node.session.name = clean;
  if (hit.parent) sortChildren(hit.parent);
}

export function removeNode(tree: SessionTree, id: string): void {
  if (id === tree.root.id) throw new Error('Cannot remove the root folder');
  const hit = findNode(tree.root, id);
  if (!hit || !hit.parent) throw new Error(`Node not found: ${id}`);
  hit.parent.children = hit.parent.children.filter((c) => c.id !== id);
}

export function moveNode(tree: SessionTree, id: string, targetFolderId: string): void {
  if (id === tree.root.id) throw new Error('Cannot move the root folder');
  const hit = findNode(tree.root, id);
  if (!hit || !hit.parent) throw new Error(`Node not found: ${id}`);
  if (id === targetFolderId || (hit.node.type === 'folder' && isDescendant(hit.node, targetFolderId))) {
    throw new Error('Cannot move a folder into itself');
  }
  const target = requireFolder(tree, targetFolderId);
  hit.parent.children = hit.parent.children.filter((c) => c.id !== id);
  target.children.push(hit.node);
  sortChildren(target);
}

export function listSessions(folder: FolderNode): SessionConfig[] {
  const out: SessionConfig[] = [];
  for (const c of folder.children) {
    if (c.type === 'session') out.push(c.session);
    else out.push(...listSessions(c));
  }
  return out;
}

/** Filters the tree to sessions whose name, host or username contain the query. */
export function filterTree(folder: FolderNode, query: string): FolderNode {
  const q = query.trim().toLowerCase();
  if (!q) return folder;
  const children: TreeNode[] = [];
  for (const c of folder.children) {
    if (c.type === 'session') {
      const s = c.session;
      if ([s.name, s.host, s.username, s.serial?.path ?? ''].some((v) => v.toLowerCase().includes(q))) children.push(c);
    } else {
      const sub = filterTree(c, q);
      if (sub.children.length || c.name.toLowerCase().includes(q)) children.push(sub);
    }
  }
  return { ...folder, children };
}

/** Validates and normalises a tree read from disk; throws on a malformed file. */
export function parseTree(raw: unknown): SessionTree {
  const t = raw as SessionTree;
  if (!t || t.version !== 1 || !t.root || t.root.type !== 'folder' || !Array.isArray(t.root.children)) {
    throw new Error('Unrecognised session file format');
  }
  return t;
}

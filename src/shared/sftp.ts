// Types and pure helpers for the SFTP file browser.

export type FileKind = 'file' | 'dir' | 'link' | 'other';

export interface FileEntry {
  name: string;
  kind: FileKind;
  size: number;
  mtime: number; // ms since epoch
  mode: number;
}

export interface Listing {
  path: string; // normalised absolute path
  entries: FileEntry[];
}

export type TransferDirection = 'upload' | 'download';
export type TransferState = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface TransferRequest {
  direction: TransferDirection;
  /** Source file or folder: a local path for uploads, a remote path for downloads. */
  source: string;
  /** Destination folder: remote for uploads, local for downloads. */
  targetDir: string;
}

export interface TransferProgress {
  id: string;
  connectionId: string;
  direction: TransferDirection;
  name: string;
  transferred: number;
  total: number;
  state: TransferState;
  error?: string;
}

/** Joins POSIX remote paths. */
export function joinRemote(dir: string, name: string): string {
  if (!dir || dir === '/') return `/${name}`;
  return `${dir.replace(/\/+$/, '')}/${name}`;
}

export function parentRemote(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const i = trimmed.lastIndexOf('/');
  return i <= 0 ? '/' : trimmed.slice(0, i);
}

/** Folders first, then by name, case-insensitive with numeric ordering. */
export function sortEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort((a, b) => {
    const ad = a.kind === 'dir' ? 0 : 1;
    const bd = b.kind === 'dir' ? 0 : 1;
    return ad - bd || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Unix permission string, e.g. drwxr-xr-x. */
/** ls-style permissions; empty when unknown (a negative mode, as some FTP servers give none). */
export function formatMode(mode: number, kind: FileKind): string {
  if (mode < 0) return '';
  const t = kind === 'dir' ? 'd' : kind === 'link' ? 'l' : '-';
  const bits = 'rwxrwxrwx';
  let out = t;
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : '-';
  return out;
}

/** Rejects names that would escape the current folder. */
export function isSafeName(name: string): boolean {
  return !!name && name !== '.' && name !== '..' && !/[\/\\\0]/.test(name);
}

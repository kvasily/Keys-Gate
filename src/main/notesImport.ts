// Reads exported notes back: a zip from notesExport.ts (also one unpacked, changed and zipped
// again), or one page of a locked folder or a formatted note. Files that aren't text are left out and counted.
// Electron-free, so testable.
import { MAX_NOTE_TEXT } from '../shared/notes';
import { readLockedNotesPage } from './lockedNotesPage';
import { readNotePage } from './notePage';
import type { ExportItem } from './notesStore';
import { readZip } from './zipReader';

export interface ImportedNotes {
  items: ExportItem[];
  /** Files that can't be notes. */
  skipped: number;
}

const MAX_DEPTH = 50;

/** Text files only: null for anything else. */
function asText(data: Buffer): string | null {
  if (data.length > MAX_NOTE_TEXT * 4 || data.includes(0)) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n?/g, '\n');
    return text.length <= MAX_NOTE_TEXT ? text : null;
  } catch {
    return null;
  }
}

function fileItem(name: string, data: Buffer, modified: number): ExportItem | null {
  if (/\.html?$/i.test(name)) {
    const page = readLockedNotesPage(data.toString('utf8'));
    if (page) return { type: 'locked', name: page.name || name.replace(/( \([^()]*\))?\.html?$/i, ''), id: page.id, box: page.box };
    const note = readNotePage(data.toString('utf8'));
    if (note) return { type: 'note', name: note.title || name.replace(/\.html?$/i, ''), text: note.text, ...(note.format && { format: note.format }), updated: modified };
  }
  const text = asText(data);
  return text === null ? null : { type: 'note', name: name.replace(/\.txt$/i, ''), text, updated: modified };
}

export function readNotesFile(fileName: string, data: Buffer): ImportedNotes {
  if (data.subarray(0, 2).toString('latin1') !== 'PK') {
    const item = fileItem(fileName, data, Date.now());
    if (!item) throw new Error('That file holds no notes that can be read.');
    return { items: [item], skipped: 0 };
  }
  const root: ExportItem[] = [];
  let skipped = 0;
  const folders = new Map<string, ExportItem[]>([['', root]]);
  const folderAt = (parts: string[]): ExportItem[] => {
    const key = parts.join('/');
    const known = folders.get(key);
    if (known) return known;
    const children: ExportItem[] = [];
    folderAt(parts.slice(0, -1)).push({ type: 'folder', name: parts[parts.length - 1], children });
    folders.set(key, children);
    return children;
  };
  for (const f of readZip(data)) {
    const parts = f.path.split('/').filter((p) => p && p !== '.');
    // What macOS and Windows add to a zip by themselves.
    if (!parts.length || parts[0] === '__MACOSX' || ['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(parts[parts.length - 1])) continue;
    if (parts.length > MAX_DEPTH || parts.includes('..')) { skipped++; continue; }
    if (f.path.endsWith('/')) { folderAt(parts); continue; }
    const item = fileItem(parts[parts.length - 1], f.data, f.modified);
    if (item) folderAt(parts.slice(0, -1)).push(item);
    else skipped++;
  }
  if (!root.length) throw new Error('That file holds no notes that can be read.');
  return { items: root, skipped };
}

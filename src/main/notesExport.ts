// Turns exported notes into the files of a zip: a text file for each note (a web page
// for one with formatting, notePage.ts), a folder for each folder, and for a folder that stays locked one web page that asks for its password
// (lockedNotesPage.ts). Electron-free, so testable.
import type { ExportItem } from './notesStore';
import { lockedNotesPage } from './lockedNotesPage';
import { notePage } from './notePage';
import { writeZip, type ZipEntry } from './zipWriter';

/** Titles that already end like a text file keep their ending ("site.yml"). */
const TEXT_FILE = /\.(txt|md|ya?ml|cfg|conf|ini|json|csv|log)$/i;
const MAX_NAME = 100;

/** A title or folder name as a file name that Windows, macOS and Linux all accept. */
export function safeFileName(name: string): string {
  const s = Array.from(name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')).slice(0, MAX_NAME).join('').trim().replace(/[. ]+$/, '');
  if (!s) return 'Untitled';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

/** `tr` translates the page's own words; the names and texts of notes are left as they are. */
export function notesZip(items: ExportItem[], tr: (text: string) => string, lang: string, now = Date.now()): Buffer {
  const entries: ZipEntry[] = [];
  const add = (list: ExportItem[], dir: string) => {
    const used = new Set<string>();
    // Two notes may have the same title, and most systems treat "a" and "A" as one file.
    const unique = (base: string, ext: string) => {
      let name = base + ext;
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})${ext}`;
      used.add(name.toLowerCase());
      return dir + name;
    };
    for (const item of list) {
      const base = safeFileName(item.name);
      if (item.type === 'folder') {
        const path = `${unique(base, '')}/`;
        entries.push({ path, data: Buffer.alloc(0), modified: now });
        add(item.children, path);
      } else if (item.type === 'note' && item.format) {
        entries.push({ path: unique(base, '.html'), data: Buffer.from(notePage({ title: item.name, text: item.text, format: item.format }, lang), 'utf8'), modified: item.updated || now });
      } else if (item.type === 'note') {
        const ext = TEXT_FILE.exec(base)?.[0] ?? '';
        entries.push({ path: unique(ext ? base.slice(0, -ext.length) : base, ext || '.txt'), data: Buffer.from(item.text, 'utf8'), modified: item.updated || now });
      } else {
        entries.push({ path: unique(`${base} (${tr('locked')})`, '.html'), data: Buffer.from(lockedNotesPage(item, tr, lang), 'utf8'), modified: now });
      }
    }
  };
  add(items, '');
  return writeZip(entries);
}

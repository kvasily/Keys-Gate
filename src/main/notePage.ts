// A note with formatting as one web page, for an export: it opens in any current browser and prints.
// The note itself is in the page too, so that importing it gives the same note back.
// Electron-free, so testable.
import { NOTE_LOOK, NOTE_PAGE_CSS, noteHtml, parseFormat, type NoteFormat } from '../shared/noteFormat';
import { MAX_NOTE_TEXT } from '../shared/notes';
import { escapeHtml } from './lockedNotesPage';

export interface PageNote {
  title: string;
  text: string;
  format?: NoteFormat;
}

const DATA_TAG = '<script type="application/json" id="keysgate-note">';

export function notePage(note: PageNote & { format: NoteFormat }, lang: string): string {
  const title = escapeHtml(note.title);
  const data = JSON.stringify({ title: note.title, text: note.text, format: note.format }).replace(/</g, '\\u003c'); // can't end the script element
  // The policy keeps the page from running, loading or sending anything.
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root { color-scheme: light dark; }
body { font: 15px/1.5 system-ui, sans-serif; max-width: 860px; margin: 40px auto; padding: 0 20px; }
.note-title { font-size: 13px; opacity: .7; overflow-wrap: anywhere; }${NOTE_PAGE_CSS}</style>
</head>
<body>
<div class="note-title">${title}</div>
<main class="rich">${noteHtml(note.text, note.format, NOTE_LOOK, false)}</main>
${DATA_TAG}${data}</script>
</body>
</html>
`;
}

/** The note in a page made here, or null for any other page. */
export function readNotePage(html: string): PageNote | null {
  const from = html.lastIndexOf(DATA_TAG);
  const to = from < 0 ? -1 : html.indexOf('</script>', from);
  if (to < 0) return null;
  try {
    const o = JSON.parse(html.slice(from + DATA_TAG.length, to)) as Record<string, unknown> | null;
    if (!o || typeof o.text !== 'string' || o.text.length > MAX_NOTE_TEXT) return null;
    const format = parseFormat(o.format, o.text);
    return { title: typeof o.title === 'string' ? o.title.slice(0, 200) : '', text: o.text, ...(format && { format }) };
  } catch {
    return null;
  }
}

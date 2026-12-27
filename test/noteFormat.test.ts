import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { lockedNotesPage } from '../src/main/lockedNotesPage';
import { notePage, readNotePage } from '../src/main/notePage';
import { notesZip } from '../src/main/notesExport';
import { readNotesFile } from '../src/main/notesImport';
import { NotesStore } from '../src/main/notesStore';
import { docPos, fromDoc, nearestColor, readHtml, sliceHtml, textPos, textSlice, toDoc } from '../src/renderer/noteDoc';
import { hasTranslation } from '../src/shared/i18n';
import { NOTE_COLORS, NOTE_LOOK, carryFormat, cleanLink, noteHtml, parseFormat, type NoteFormat } from '../src/shared/noteFormat';
import { NOTES_ROOT_ID, addNote, addNoteFolder, emptyNotes, findNote, parseNotes, setNoteContent, setNoteReadOnly, setNoteText, type Note } from '../src/shared/notes';
import { applyConfigPlan } from '../extensions/cisco-ios/src/notes';

const TEXT = 'Upgrade plan\nBack up the config first\ncopy run start\nreload\n\nDone';
const FORMAT: NoteFormat = {
  spans: [[13, 20, { b: true, color: 'red' }], [25, 31, { i: true, font: 'georgia', size: 18 }], [38, 52, { link: 'https://example.com/a?b=1&c=2' }]],
  lines: [[0, { t: 'h1', align: 'center' }], [2, { t: 'ol' }], [3, { t: 'ol', indent: 1 }], [5, { t: 'done' }]],
};
const note = (t: ReturnType<typeof emptyNotes>, id: string) => findNote(t.root, id)!.node as Note;

describe('the look of a note', () => {
  it('is checked against the text, and dropped when nothing is left', () => {
    expect(parseFormat(FORMAT, TEXT)).toEqual(FORMAT);
    expect(parseFormat({ spans: [[0, 5, { b: true }], [3, 99, { i: true, font: 'evil;}', size: 5000 }]], lines: [[9, { t: 'h1' }], [0, { t: 'script', indent: 99 }]] }, 'hello you'))
      .toEqual({ spans: [[0, 5, { b: true }], [5, 9, { i: true }]], lines: [[0, { indent: 6 }]] });
    for (const bad of [null, 'x', {}, { spans: 3, lines: [[0]] }, { spans: [[0, 2, { color: 'toString', link: 'javascript:alert(1)' }]] }]) expect(parseFormat(bad, 'text')).toBeUndefined();
  });

  it('takes web addresses only as links', () => {
    expect(cleanLink(' example.com/x ')).toBe('https://example.com/x');
    expect(cleanLink('HTTP://10.0.0.1:8080')).toBe('http://10.0.0.1:8080');
    for (const bad of ['', 'javascript:alert(1)', 'file:///etc/passwd', 'two words', 'word']) expect(cleanLink(bad)).toBeNull();
  });

  it('stays on what did not change when something else changes the text', () => {
    expect(carryFormat(TEXT, `${TEXT}\nmore`, FORMAT)).toEqual(FORMAT);
    const longer = carryFormat(TEXT, `! by R1\n${TEXT}`, FORMAT)!;
    expect(longer.lines.map((l) => l[0])).toEqual([1, 3, 4, 6]);
    expect(longer.spans[0].slice(0, 2)).toEqual([21, 28]);
    expect(carryFormat('one two three', 'one 2 three', { spans: [[0, 13, { b: true }]], lines: [] })!.spans).toEqual([[0, 11, { b: true }]]);
    expect(carryFormat('one two', 'other', { spans: [[4, 7, { b: true }]], lines: [] })).toBeUndefined();
  });

  it('is kept with the note, and a plain note has none', () => {
    const t = emptyNotes();
    addNote(t, NOTES_ROOT_ID, { id: 'a', title: 'A', text: TEXT });
    expect('format' in parseNotes(JSON.parse(JSON.stringify(t))).root.children[0]).toBe(false);
    expect(setNoteContent(t, 'a', TEXT, FORMAT)).toBe(true);
    expect(note(parseNotes(JSON.parse(JSON.stringify(t))), 'a').format).toEqual(FORMAT);
    setNoteReadOnly(t, 'a', true);
    expect(setNoteContent(t, 'a', 'gone', undefined)).toBe(false);
    setNoteReadOnly(t, 'a', false);
    setNoteText(t, 'a', 'something else');
    expect(note(t, 'a').format?.spans ?? []).toEqual([]);
  });

  it('never gets into what is sent to a device', () => {
    const text = 'interface Gi0/1\n description Uplink';
    const doc = toDoc(text, { spans: [[0, 9, { b: true, color: 'red' }]], lines: [[0, { t: 'ol' }], [1, { t: 'h1', indent: 2 }]] });
    expect(fromDoc(doc).text).toBe(text);
    expect(applyConfigPlan('exec', fromDoc(doc).text, false)).toMatchObject({ lines: ['configure terminal', 'interface Gi0/1', ' description Uplink', 'end'] });
  });
});

describe('the editor document', () => {
  it('gives the same text and look back', () => {
    expect(fromDoc(toDoc(TEXT, FORMAT))).toEqual({ text: TEXT, format: FORMAT });
    for (const text of ['', '\n', '  two  spaces\t\n\n', 'パスワード 🙂']) expect(fromDoc(toDoc(text))).toEqual({ text });
    // One look over several lines is kept line by line.
    expect(fromDoc(toDoc('ab\ncd', { spans: [[0, 5, { b: true }]], lines: [] })).format!.spans).toEqual([[0, 2, { b: true }], [3, 5, { b: true }]]);
  });

  it('knows where a place in the text is', () => {
    const doc = toDoc(TEXT, FORMAT);
    for (let i = 0; i <= TEXT.length; i++) expect(textPos(doc, docPos(doc, i))).toBe(i);
    expect(doc.textBetween(docPos(doc, 13), docPos(doc, 20))).toBe('Back up');
  });

  it('pastes plain text line by line, empty lines too', () => {
    expect(fromDoc(textSlice('a\r\n\r\n  b').content).text).toBe('a\n\n  b');
  });
});

const html = (s: string) => new DOMParser().parseFromString(`<body>${s}</body>`, 'text/xml') as unknown as Node;

describe('HTML', () => {
  it('is escaped, whatever the note or its look holds', () => {
    const out = noteHtml('<script>x</script>&"\n"q"', { spans: [[0, 8, { color: 'red;}<x>', font: '"><img>', size: '1;x', link: 'javascript:x' }], [8, 10, { link: 'https://a.b/"><img src=x>' }]], lines: [[1, { t: '"><b>', align: 'x;y', indent: 'z' }]] }, NOTE_LOOK, false);
    expect(out).toBe('<p>&lt;script&gt;<a href="https://a.b/&quot;&gt;&lt;img src=x&gt;" rel="noreferrer">x&lt;</a>/script&gt;&amp;&quot;</p><p>&quot;q&quot;</p>');
  });

  it('has real headings and nested lists', () => {
    expect(noteHtml('T\na\nb\nc\nd\ne', { lines: [[0, { t: 'h2' }], [1, { t: 'ol' }], [2, { t: 'ul', indent: 1 }], [3, { t: 'ol' }], [4, { t: 'todo' }]] }, NOTE_LOOK, false))
      .toBe('<h2>T</h2><ol><li>a</li><ul><li>b</li></ul><li>c</li></ol><ul><li style="list-style-type:none;">☐ d</li></ul><p>e</p>');
  });

  it('is read back from the clipboard', () => {
    // Attribute styles are read by the browser only (checked in the app), so this looks at the elements.
    const lines = readHtml(html('<h1>Title</h1><p>a <b>bold</b> <i>word</i></p><ul><li>one</li><li>two<ol><li>deep</li></ol></li></ul><p>x<br/>y</p><pre>  keep\n  this</pre>'), false);
    expect(lines.text).toBe('Title\na bold word\none\ntwo\ndeep\nx\ny\n  keep\n  this');
    expect(lines.format!.lines).toEqual([[0, { t: 'h1' }], [2, { t: 'ul' }], [3, { t: 'ul' }], [4, { t: 'ol', indent: 1 }], [7, { t: 'code' }], [8, { t: 'code' }]]);
    expect(lines.format!.spans.map(([a, b, s]) => [lines.text.slice(a, b), s])).toEqual([['bold', { b: true }], ['word', { i: true }]]);
    const { text, format } = { text: 'a\n\n  b\nbox\nend', format: { spans: [[7, 10, { u: true, s: true }]], lines: [[3, { t: 'done' }]] } as NoteFormat };
    expect(readHtml(html(sliceHtml(toDoc(text, format).content).replace(/<br>/g, '<br/>')), true)).toEqual({ text, format });
    expect(readHtml(html('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>'), false).text).toBe('a\tb\nc\td');
  });

  it('gives pasted colors the nearest color of notes', () => {
    for (const [name, c] of Object.entries(NOTE_COLORS)) expect(nearestColor(c.light, false)).toBe(name);
    expect(nearestColor('rgb(255, 0, 0)', false)).toBe('red');
    expect(nearestColor('#ffff00', true)).toBe('yellow');
    for (const plain of ['#000000', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)', 'windowtext', '']) expect(nearestColor(plain, false)).toBeUndefined();
  });
});

describe('exporting and importing formatted notes', () => {
  const store = () => {
    const t = emptyNotes();
    addNoteFolder(t, NOTES_ROOT_ID, 'f', 'Work');
    addNote(t, 'f', { id: 'n', title: 'Plan </script><b>', text: `${TEXT}</script>`, format: FORMAT });
    addNote(t, 'f', { id: 'p', title: 'Plain', text: 'plain' });
    const s = new NotesStore(null, 1 << 10);
    return { s, view: s.save(t) };
  };

  it('makes a page of a formatted note, and gets the same note back from it', () => {
    const { s, view } = store();
    const r = s.collect(view, ['f'], {});
    if (!r.ok) throw new Error(r.error);
    const read = readNotesFile('x.zip', notesZip(r.items, (x) => x, 'en'));
    expect(read.skipped).toBe(0);
    const [folder] = read.items;
    if (folder.type !== 'folder') throw new Error('no folder');
    expect(folder.children).toMatchObject([{ type: 'note', name: 'Plain', text: 'plain' }, { type: 'note', name: 'Plan </script><b>', text: `${TEXT}</script>`, format: FORMAT }]);
    const back = s.importItems(view, NOTES_ROOT_ID, read.items, []);
    if (!back.ok) throw new Error(back.error);
    const copy = back.tree.root.children.find((c) => c.type === 'folder' && c.id !== 'f');
    expect(copy?.type === 'folder' && copy.children.find((c) => c.type === 'note' && c.format)).toMatchObject({ format: FORMAT });
  });

  it('keeps the page free of scripts, and leaves other pages alone', () => {
    const page = notePage({ title: '<i>', text: 'a', format: { spans: [[0, 1, { b: true }]], lines: [] } }, 'en');
    expect(page).toContain("default-src 'none'; style-src 'unsafe-inline';");
    expect(page).toContain('<title>&lt;i&gt;</title>');
    expect(page.match(/<script/g)).toHaveLength(1);
    expect(readNotePage('<p>hello</p>')).toBeNull();
  });

  it('keeps the look in a locked folder, and its page draws it', () => {
    const { s, view } = store();
    const locked = s.protect(view, 'f', 'work-pw');
    const r = s.collect(locked, ['f'], {});
    if (!r.ok || r.items[0].type !== 'locked') throw new Error('not locked');
    const page = lockedNotesPage(r.items[0], (x) => x, 'en');
    expect(page).not.toContain('Upgrade');
    const js = /var noteLook = .*?(?=\nvar page = )/s.exec(page)![0];
    const draw = runInNewContext(`${js}; (t, f) => noteHtml(t, f, noteLook, false)`) as (t: string, f: NoteFormat) => string;
    expect(draw(TEXT, FORMAT)).toBe(noteHtml(TEXT, FORMAT, NOTE_LOOK, false));
    const reopened = s.lock(null);
    const open = s.unlock(reopened, 'f', 'work-pw');
    expect(open.ok && note(open.tree, 'n').format).toEqual(FORMAT);
  });
});

describe('the formatting buttons', () => {
  it('are translated', () => {
    const src = readFileSync('src/renderer/noteToolbar.ts', 'utf8');
    const words = [...src.matchAll(/keys\('([^']+)'/g), ...src.matchAll(/(?:Icon|icon\('\w+'\)|'S'), '([A-Z][^']+)'/g), ...src.matchAll(/\['\w*', '([^']+)'\]/g)].map((m) => m[1]);
    expect(words.length).toBeGreaterThan(15);
    for (const w of [...words, ...Object.values(NOTE_COLORS).map((c) => c.label), 'Sans serif', 'Serif', 'Monospace', 'Default font', 'Auto', 'Style of the line', 'Bulleted list', 'Numbered list', 'Checklist', 'Align left', 'Center', 'Align right', 'Text color', 'Highlight', 'Formatting', 'Web address',
      'Show or hide the formatting buttons', 'Only the text of the note is sent: no formatting, list numbers or bullets.', 'This note is too long for formatting. Split it into smaller notes first.', 'That is not a web address. Use one like https://example.com.']) expect(hasTranslation('ja', w), w).toBe(true);
  });
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { UNLOCK_JS, lockedNotesPage } from '../src/main/lockedNotesPage';
import { notesZip, safeFileName } from '../src/main/notesExport';
import { NotesStore, type ExportItem, type SealedBox } from '../src/main/notesStore';
import { readNotesFile } from '../src/main/notesImport';
import { readZip } from '../src/main/zipReader';
import { hasTranslation } from '../src/shared/i18n';
import { NOTES_ROOT_ID, addNote, addNoteFolder, emptyNotes, exportLocks, findNote, listNotes, removeNoteNode, setNoteReadOnly, topmostNotes, type NoteFolder, type NotesTree } from '../src/shared/notes';

const N = 1 << 10; // fast scrypt for tests
const same = (s: string) => s;

/** Opens a box with the code the exported page runs. */
const openInPage = runInNewContext(`${UNLOCK_JS}; openBox`, { crypto, atob, TextEncoder, TextDecoder }) as (box: SealedBox, password: string) => Promise<{ title?: string; text?: string; name?: string; lock?: SealedBox }[] | null>;

/** Work (password "work-pw") holds Plain, Router and Inner (password "inner-pw"), which holds Deep. */
function store(): { s: NotesStore; view: NotesTree } {
  const t = emptyNotes();
  addNote(t, NOTES_ROOT_ID, { id: 'n-top', title: 'Top', text: 'top text' });
  addNoteFolder(t, NOTES_ROOT_ID, 'f-work', 'Work');
  addNote(t, 'f-work', { id: 'n-router', title: 'Router', text: 'enable secret パスワード' });
  addNoteFolder(t, 'f-work', 'f-plain', 'Plain');
  addNote(t, 'f-plain', { id: 'n-plain', title: 'In plain', text: 'plain text' });
  addNoteFolder(t, 'f-work', 'f-inner', 'Inner');
  addNote(t, 'f-inner', { id: 'n-deep', title: 'Deep', text: 'deep text' });
  const s = new NotesStore(null, N);
  const view = s.protect(s.protect(t, 'f-inner', 'inner-pw'), 'f-work', 'work-pw');
  return { s, view };
}

const items = (r: ReturnType<NotesStore['collect']>): ExportItem[] => { if (!r.ok) throw new Error(r.error); return r.items; };

/** Reads a zip back from its central directory. */
function unzip(zip: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const [size, nameLength, local] = [zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt32LE(at + 42)];
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const from = local + 30 + nameLength;
    out[name] = name.endsWith('/') ? '' : inflateRawSync(zip.subarray(from, from + size)).toString('utf8');
    at += 46 + nameLength;
  }
  return out;
}

describe('choosing what to export', () => {
  it('drops items that are inside another selected folder', () => {
    const { view } = store();
    expect(topmostNotes(view.root, ['n-plain', 'f-work', 'n-top', 'gone'])).toEqual(['f-work', 'n-top']);
  });

  it('asks about the folders whose passwords protect the selection', () => {
    const { view } = store();
    const asked = (ids: string[]) => exportLocks(view.root, ids).map((l) => [l.folder.id, l.inside]);
    expect(asked(['n-top'])).toEqual([]);
    expect(asked(['f-work'])).toEqual([['f-work', null], ['f-inner', 'f-work']]);
    expect(asked(['n-plain'])).toEqual([['f-work', null]]);
    expect(asked(['f-inner'])).toEqual([['f-inner', null]]);
    expect(asked(['n-deep'])).toEqual([['f-inner', null]]);
  });
});

describe('collecting notes for an export', () => {
  it('keeps protected folders locked unless a password is given, even while they are unlocked', async () => {
    const { s, view } = store();
    const [work] = items(s.collect(view, ['f-work'], {}));
    if (work.type !== 'locked') throw new Error('not locked');
    expect(await openInPage(work.box, 'wrong')).toBeNull();
    const nodes = (await openInPage(work.box, 'work-pw'))!;
    expect(nodes.find((n) => n.title === 'Router')!.text).toBe('enable secret パスワード');
    // The folder inside has its own password and still asks for it.
    const inner = nodes.find((n) => n.name === 'Inner')!;
    expect(JSON.stringify(nodes)).not.toContain('deep text');
    expect((await openInPage(inner.lock!, 'inner-pw'))![0].text).toBe('deep text');
  });

  it('exports a locked folder without its password, still locked', async () => {
    const { s, view } = store();
    const locked = s.lock(view);
    const [work] = items(s.collect(locked, ['f-work'], {}));
    expect(work.type === 'locked' && (await openInPage(work.box, 'work-pw'))!.length).toBe(3);
  });

  it('exports unlocked with the right password and leaves the folder locked in the app', () => {
    const { s, view } = store();
    const locked = s.lock(view);
    const [work] = items(s.collect(locked, ['f-work'], { 'f-work': 'work-pw' }));
    expect(work).toMatchObject({ type: 'folder', name: 'Work', children: [{ type: 'locked', name: 'Inner' }, { type: 'folder', name: 'Plain' }, { type: 'note', name: 'Router' }] });
    expect(s.anyUnlocked).toBe(false);
  });

  it('refuses a wrong password, naming the folder', () => {
    const { s, view } = store();
    expect(s.collect(view, ['f-work'], { 'f-work': 'work-pw', 'f-inner': 'nope' })).toMatchObject({ ok: false, folderId: 'f-inner' });
  });

  it('locks a few notes of a protected folder with that folder’s password, and nothing else of it', async () => {
    const { s, view } = store();
    const list = items(s.collect(view, ['n-top', 'n-router', 'n-plain'], {}));
    expect(list.map((i) => [i.type, i.name])).toEqual([['note', 'Top'], ['locked', 'Work']]);
    const nodes = (await openInPage((list[1] as { box: SealedBox }).box, 'work-pw'))!;
    expect(nodes.map((n) => n.title).sort()).toEqual(['In plain', 'Router']);
  });

  it('opens boxes made with the app’s own scrypt cost', async () => {
    const s = new NotesStore(null);
    const t = emptyNotes();
    addNoteFolder(t, NOTES_ROOT_ID, 'f', 'F');
    addNote(t, 'f', { id: 'n', title: 'T', text: 'x' });
    const [f] = items(s.collect(s.protect(t, 'f', 'pâss'), ['f'], {}));
    expect(f.type === 'locked' && (await openInPage(f.box, 'pa\u0302ss'))![0].text).toBe('x');
  });
});

describe('the zip', () => {
  const note = (name: string, text = '') => ({ type: 'note' as const, name, text, updated: Date.UTC(2026, 5, 1) });

  it('makes file names that are safe everywhere and never leave the folder', () => {
    expect(safeFileName('Gi1/0/1: up?')).toBe('Gi1_0_1_ up_');
    expect(safeFileName('../../etc')).toBe('.._.._etc');
    expect(safeFileName('..')).toBe('Untitled');
    expect(safeFileName('CON')).toBe('_CON');
    expect(safeFileName('設定')).toBe('設定');
  });

  it('has a file for each note and keeps notes with the same title apart', () => {
    const files = unzip(notesZip([{ type: 'folder', name: 'Lab', children: [note('a', 'one'), note('A', 'two'), note('site.yml', '- hosts: all'), { type: 'folder', name: 'Empty', children: [] }] }, note('設定', 'テスト')], same, 'en'));
    expect(files).toEqual({ 'Lab/': '', 'Lab/a.txt': 'one', 'Lab/A (2).txt': 'two', 'Lab/site.yml': '- hosts: all', 'Lab/Empty/': '', '設定.txt': 'テスト' });
  });

  it.skipIf(process.platform === 'win32')('is accepted by another zip reader', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-zip-'));
    try {
      writeFileSync(join(dir, 'n.zip'), notesZip([{ type: 'folder', name: 'Lab', children: [note('設定', 'テスト')] }], same, 'en'));
      const code = 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; sys.stdout.buffer.write(z.read(z.namelist()[1]))';
      expect(execFileSync('python3', ['-c', code, join(dir, 'n.zip')]).toString('utf8')).toBe('テスト');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('puts a locked folder in as a page that shows only the folder’s name', () => {
    const { s, view } = store();
    const files = unzip(notesZip(items(s.collect(view, ['f-work'], {})), same, 'en'));
    expect(Object.keys(files)).toEqual(['Work (locked).html']);
    for (const secret of ['Router', 'enable secret', 'Plain', 'Inner', 'work-pw']) expect(files['Work (locked).html']).not.toContain(secret);
  });

  it('does not let a folder name become markup', () => {
    const box: SealedBox = { v: 1, salt: '</script>', N, iv: '', tag: '', data: '' };
    const page = lockedNotesPage({ name: '<img src=x onerror=alert(1)>', box }, same, 'en');
    expect(page).not.toContain('<img');
    expect(page.match(/<\/script>/g)).toHaveLength(2);
  });
});

describe('importing notes again', () => {
  const zipOf = (s: NotesStore, view: NotesTree, ids: string[], choices = {}) => readNotesFile('x.zip', notesZip(items(s.collect(view, ids, choices)), same, 'en'));
  const brought = (r: ReturnType<NotesStore['importItems']>) => { if (!r.ok) throw new Error(r.error); return r; };
  const texts = (t: NotesTree) => listNotes(t.root).map((n) => n.text).sort();
  const at = (t: NotesTree, name: string) => t.root.children.find((c) => c.type === 'folder' && c.name === name) as NoteFolder;

  it('brings a deleted locked folder back as it was, with its password, links and marks', () => {
    const { s, view } = store();
    setNoteReadOnly(view, 'n-router', true);
    const file = zipOf(s, view, ['f-work']);
    removeNoteNode(view, 'f-work');
    const r = brought(s.importItems(view, NOTES_ROOT_ID, file.items, ['work-pw']));
    expect(r.folders).toEqual(['f-work']);
    expect(findNote(r.tree.root, 'n-router')!.node).toMatchObject({ readOnly: true, text: 'enable secret パスワード' });
    expect(findNote(r.tree.root, 'f-inner')!.node).toMatchObject({ protected: true, sealed: true, children: [] });
    const locked = s.lock(r.tree);
    expect(s.unlock(locked, 'f-work', 'nope').ok).toBe(false);
    expect(s.unlock(locked, 'f-work', 'work-pw').ok).toBe(true);
    expect(s.unlock(s.view(), 'f-inner', 'inner-pw').ok).toBe(true);
    expect(texts(s.view())).toEqual(['deep text', 'enable secret パスワード', 'plain text', 'top text']);
  });

  it('refuses a wrong password and changes nothing', () => {
    const { s, view } = store();
    const file = zipOf(s, view, ['f-work']);
    expect(s.importItems(view, NOTES_ROOT_ID, file.items, ['nope'])).toMatchObject({ ok: false, index: 0 });
    expect(s.view()).toEqual(view);
  });

  it.each(['original first', 'copy first'])('loses nothing when the original is still there (%s)', (order) => {
    const { s, view } = store();
    const file = zipOf(s, view, ['f-work']);
    const start = s.lock(view);
    let t = brought(s.importItems(start, NOTES_ROOT_ID, file.items, ['work-pw'])).tree;
    expect(t.root.children.map((c) => (c.type === 'folder' ? c.name : c.title))).toEqual(['Work', 'Work (imported)', 'Top']);
    t = s.lock(t);
    const names = order === 'original first' ? ['Work', 'Work (imported)'] : ['Work (imported)', 'Work'];
    const open = (id: string, pw: string) => { const r = s.unlock(t, id, pw); if (!r.ok) throw new Error(r.error); t = r.tree; };
    for (const n of names) {
      open(at(t, n).id, 'work-pw');
      open(at(t, n).children.find((c) => c.type === 'folder' && c.name === 'Inner')!.id, 'inner-pw');
    }
    t = s.save(t);
    const all = ['deep text', 'deep text', 'enable secret パスワード', 'enable secret パスワード', 'plain text', 'plain text', 'top text'];
    expect(texts(t)).toEqual(all);
    const ids = listNotes(t.root).map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps both when a folder comes back beside the locked folder it was inside of', () => {
    const { s, view } = store();
    const file = zipOf(s, view, ['f-inner']);
    let t = s.lock(view);
    t = brought(s.importItems(t, NOTES_ROOT_ID, file.items, ['inner-pw'])).tree;
    const r = s.unlock(t, 'f-work', 'work-pw');
    if (!r.ok) throw new Error(r.error);
    const inner = at(r.tree, 'Work').children.find((c) => c.type === 'folder' && c.name === 'Inner')!;
    expect(inner.id).not.toBe('f-inner');
    expect(s.unlock(r.tree, inner.id, 'inner-pw').ok).toBe(true);
    expect(texts(s.view()).filter((x) => x === 'deep text')).toHaveLength(2);
  });

  it('reads an unlocked export into a protected folder, and leaves out folders without a password', () => {
    const { s, view } = store();
    const file = zipOf(s, view, ['f-work', 'n-top'], { 'f-work': 'work-pw' });
    const r = brought(s.importItems(view, 'f-inner', file.items, [null]));
    expect(r.folders).toEqual([null]);
    const inner = findNote(r.tree.root, 'f-inner')!.node as NoteFolder;
    expect(listNotes(inner).map((n) => n.title).sort()).toEqual(['Deep', 'In plain', 'Router', 'Top']);
  });

  it('reads one locked page by itself', () => {
    const { s, view } = store();
    const [page] = Object.values(unzip(notesZip(items(s.collect(view, ['n-router'], {})), same, 'en')));
    const file = readNotesFile('whatever.html', Buffer.from(page));
    expect(file.items).toMatchObject([{ type: 'locked', name: 'Work', id: 'f-work' }]);
  });

  it('refuses a locked page made to use up memory, and files that are no notes', () => {
    const box: SealedBox = { v: 1, salt: 'AA==', N: 1 << 30, iv: 'AA==', tag: 'AA==', data: 'AA==' };
    const zip = notesZip([{ type: 'locked', name: 'x', box }], same, 'en');
    expect(readNotesFile('x.zip', zip).items[0].type).toBe('note'); // only its text
    expect(() => readNotesFile('x.bin', Buffer.from([0, 1, 2, 255]))).toThrow();
  });

  it('checks a zip’s sizes and contents', () => {
    const zip = notesZip([{ type: 'note', name: 'big', text: 'a'.repeat(100_000), updated: 0 }], same, 'en');
    expect(readZip(zip)[0].data).toHaveLength(100_000);
    expect(() => readZip(zip, 1000)).toThrow('too large');
    expect(() => readZip(zip.subarray(0, 40))).toThrow();
    const lying = Buffer.from(zip);
    lying.writeUInt32LE(10, lying.readUInt32LE(lying.length - 6) + 24); // says 10 bytes
    expect(() => readZip(lying)).toThrow('damaged');
  });

  it.skipIf(process.platform === 'win32')('reads a zip made by another program, without its extra files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-zip-'));
    try {
      const code = 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("Lab/設定.txt","a\\r\\nb"); z.writestr("__MACOSX/Lab/x","y"); z.writestr("Lab/p.png",b"\\x89PNG\\x00"); z.writestr("../up.txt","n"); z.close()';
      execFileSync('python3', ['-c', code, join(dir, 'n.zip')]);
      expect(readNotesFile('n.zip', readFileSync(join(dir, 'n.zip')))).toMatchObject({ skipped: 2, items: [{ type: 'folder', name: 'Lab', children: [{ type: 'note', name: '設定', text: 'a\nb' }] }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('has Japanese for the export and the import', () => {
  const panel = readFileSync(new URL('../src/renderer/notesPanel.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/main/lockedNotesPage.ts', import.meta.url), 'utf8');
  const part = panel.slice(panel.indexOf('// ---------- export'), panel.indexOf('// ---------- the editor'));
  const texts = [...[...part.matchAll(/(?:tr\(|\}, )'([A-Z][^']+)'/g)], ...page.matchAll(/ tr\('([^']+)'\)/g)].map((m) => m[1]);
  for (const f of ['zipReader', 'notesImport', 'zipWriter']) texts.push(...[...readFileSync(new URL(`../src/main/${f}.ts`, import.meta.url), 'utf8').matchAll(/Error\('([^']+)'\)/g)].map((m) => m[1]));
  expect(texts.length).toBeGreaterThan(25);
  for (const t of [...texts, 'Export as Zip...', 'Export {n} Selected Items as Zip...', 'locked']) expect(hasTranslation('ja', t), t).toBe(true);
});

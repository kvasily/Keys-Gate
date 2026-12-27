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
import { hasTranslation } from '../src/shared/i18n';
import { NOTES_ROOT_ID, addNote, addNoteFolder, emptyNotes, exportLocks, topmostNotes, type NotesTree } from '../src/shared/notes';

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
    const page = lockedNotesPage('<img src=x onerror=alert(1)>', box, same, 'en');
    expect(page).not.toContain('<img');
    expect(page.match(/<\/script>/g)).toHaveLength(2);
  });
});

it('has Japanese for the export', () => {
  const panel = readFileSync(new URL('../src/renderer/notesPanel.ts', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/main/lockedNotesPage.ts', import.meta.url), 'utf8');
  const part = panel.slice(panel.indexOf('// ---------- export'), panel.indexOf('// ---------- the editor'));
  const texts = [...[...part.matchAll(/(?:tr\(|\}, )'([A-Z][^']+)'/g)], ...page.matchAll(/ tr\('([^']+)'\)/g)].map((m) => m[1]);
  expect(texts.length).toBeGreaterThan(15);
  for (const t of [...texts, 'Export as Zip...', 'Export {n} Selected Items as Zip...', 'locked']) expect(hasTranslation('ja', t), t).toBe(true);
});

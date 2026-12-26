import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NotesStore } from '../src/main/notesStore';
import {
  NOTES_ROOT_ID, addNote, addNoteFolder, appendToNote, emptyNotes, filterNotes, findNote, moveNoteNode, openProtectedFolders,
  parseNotes, removeNoteNode, setNoteKind, setNoteReadOnly, setNoteText, splitNoteKind, type NoteFolder, type NotesTree,
} from '../src/shared/notes';
import { findMatches, matchFrom } from '../src/shared/textSearch';
import { applyConfigPlan, commandsPlan, noteConfigLines, savePlan } from '../extensions/cisco-ios/src/notes';

const N = 1 << 10; // fast scrypt for tests

function sample(): NotesTree {
  const t = emptyNotes();
  addNoteFolder(t, NOTES_ROOT_ID, 'f-lab', 'Lab');
  addNoteFolder(t, 'f-lab', 'f-mine', 'Mine');
  addNote(t, NOTES_ROOT_ID, { id: 'n-top', title: 'Top', text: 'show version' });
  addNote(t, 'f-mine', { id: 'n-secret', title: 'Secret', text: 'enable secret 0 hunter2' });
  return t;
}

const folder = (t: NotesTree, id: string) => findNote(t.root, id)!.node as NoteFolder;

describe('notes tree', () => {
  it('keeps folders first and sorts by name', () => {
    const t = sample();
    expect(t.root.children.map((c) => c.id)).toEqual(['f-lab', 'n-top']);
  });

  it('refuses to change a read-only note, from editing or Copy to Notes', () => {
    const t = sample();
    expect(appendToNote(t, 'n-top', 'show ip int br')).toBe(true);
    expect((findNote(t.root, 'n-top')!.node as { text: string }).text).toBe('show version\nshow ip int br');
    setNoteReadOnly(t, 'n-top', true);
    expect(setNoteText(t, 'n-top', 'gone')).toBe(false);
    expect(appendToNote(t, 'n-top', 'more')).toBe(false);
    setNoteReadOnly(t, 'n-top', false);
    expect(setNoteText(t, 'n-top', 'back')).toBe(true);
  });

  it('moves notes, but not a folder into itself or into a locked folder', () => {
    const t = sample();
    moveNoteNode(t, 'n-top', 'f-mine');
    expect(findNote(t.root, 'n-top')!.parent!.id).toBe('f-mine');
    expect(() => moveNoteNode(t, 'f-lab', 'f-mine')).toThrow();
    folder(t, 'f-mine').sealed = true;
    expect(() => moveNoteNode(t, 'n-top', 'f-mine')).not.toThrow(); // already there: nothing to do
    addNote(t, NOTES_ROOT_ID, { id: 'n-x', title: 'x', text: '' });
    expect(() => moveNoteNode(t, 'n-x', 'f-mine')).toThrow(/Unlock/);
    removeNoteNode(t, 'n-x');
    expect(findNote(t.root, 'n-x')).toBeNull();
  });

  it('filters by title or text and keeps the folders on the way', () => {
    const t = sample();
    const f = filterNotes(t.root, 'HUNTER');
    expect(f.children.map((c) => c.id)).toEqual(['f-lab']);
    expect(filterNotes(t.root, 'nothing').children).toEqual([]);
  });

  it('checks kinds and drops malformed data', () => {
    expect(splitNoteKind('cisco-ios/config')).toEqual({ extension: 'cisco-ios', kind: 'config' });
    expect(splitNoteKind('bad kind')).toBeNull();
    const t = sample();
    setNoteKind(t, 'n-top', 'cisco-ios/commands');
    const raw = JSON.parse(JSON.stringify(t));
    raw.root.children.push({ type: 'note', id: 'n-top', title: 'dup' }, { type: 'weird' }, { type: 'note', id: '../x', title: 'bad id' });
    const back = parseNotes(raw);
    expect(back.root.children.map((c) => c.id)).toEqual(['f-lab', 'n-top']);
    expect((findNote(back.root, 'n-top')!.node as { kind?: string }).kind).toBe('cisco-ios/commands');
  });
});

describe('notes store with folder passwords', () => {
  let dir = '';
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });
  const store = () => { dir ||= mkdtempSync(join(tmpdir(), 'kg-notes-')); return new NotesStore(join(dir, 'notes.json'), N); };

  it('encrypts a locked folder on disk and hides it until unlocked', () => {
    const s = store();
    s.save(sample());
    const protectedView = s.protect(s.view(), 'f-mine', 'pass1234');
    expect(folder(protectedView, 'f-mine')).toMatchObject({ protected: true });
    expect(folder(protectedView, 'f-mine').children).toHaveLength(1); // still open
    const file = readFileSync(join(dir, 'notes.json'), 'utf8');
    expect(file).not.toContain('hunter2');
    expect(file).toContain('"lock"');

    // A new run of the app: the folder is sealed.
    const s2 = new NotesStore(join(dir, 'notes.json'), N);
    const v = s2.view();
    expect(folder(v, 'f-mine')).toMatchObject({ protected: true, sealed: true, children: [] });
    expect(JSON.stringify(v)).not.toContain('hunter2');
    // Others can still use the rest of the notes, and saving keeps the locked folder's contents.
    setNoteText(v, 'n-top', 'show clock');
    s2.save(v);
    const wrong = s2.unlock(s2.view(), 'f-mine', 'nope');
    expect(wrong.ok).toBe(false);
    const right = s2.unlock(s2.view(), 'f-mine', 'pass1234');
    expect(right.ok).toBe(true);
    if (!right.ok) return;
    expect((findNote(right.tree.root, 'n-secret')!.node as { text: string }).text).toContain('hunter2');
    expect((findNote(right.tree.root, 'n-top')!.node as { text: string }).text).toBe('show clock');
  });

  it('saves edits made while unlocked, and locks again', () => {
    const s = store();
    s.save(sample());
    let v = s.protect(s.view(), 'f-lab', 'outer-pw');
    setNoteText(v, 'n-secret', 'edited while open');
    v = s.save(v);
    expect(openProtectedFolders(v.root).map((f) => f.id)).toEqual(['f-lab']);
    v = s.lock(v);
    expect(folder(v, 'f-lab').sealed).toBe(true);
    expect(findNote(v.root, 'n-secret')).toBeNull();
    const r = s.unlock(v, 'f-lab', 'outer-pw');
    expect(r.ok && (findNote(r.tree.root, 'n-secret')!.node as { text: string }).text).toBe('edited while open');
  });

  it('keeps a locked folder inside a locked folder, each with its own password', () => {
    const s = store();
    s.save(sample());
    let v = s.protect(s.view(), 'f-mine', 'inner-pw');
    v = s.protect(v, 'f-lab', 'outer-pw');
    v = s.lock(v);
    const outer = s.unlock(v, 'f-lab', 'outer-pw');
    expect(outer.ok).toBe(true);
    if (!outer.ok) return;
    expect(folder(outer.tree, 'f-mine')).toMatchObject({ sealed: true });
    // Locking the outer folder forgets the inner key too.
    const inner = s.unlock(outer.tree, 'f-mine', 'inner-pw');
    expect(inner.ok).toBe(true);
    if (!inner.ok) return;
    v = s.lock(inner.tree, 'f-lab');
    const again = s.unlock(v, 'f-lab', 'outer-pw');
    expect(again.ok && folder(again.tree, 'f-mine').sealed).toBe(true);
  });

  it('takes a password off only with the password, and never by a window saying so', () => {
    const s = store();
    s.save(sample());
    let v = s.protect(s.view(), 'f-mine', 'pass1234');
    v = s.lock(v);
    // The window claims the folder has no password: the box is kept anyway.
    const tampered = structuredClone(v);
    delete folder(tampered, 'f-mine').protected;
    delete folder(tampered, 'f-mine').sealed;
    v = s.save(tampered);
    expect(folder(v, 'f-mine')).toMatchObject({ protected: true, sealed: true });
    expect(s.unprotect(v, 'f-mine', 'wrong').ok).toBe(false);
    const r = s.unprotect(v, 'f-mine', 'pass1234');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(dir, 'notes.json'), 'utf8')).toContain('hunter2');
  });

  it('slows down after several wrong passwords', () => {
    let now = 1000;
    dir = mkdtempSync(join(tmpdir(), 'kg-notes-'));
    const s = new NotesStore(join(dir, 'notes.json'), N, () => now);
    s.save(sample());
    const v = s.lock(s.protect(s.view(), 'f-mine', 'pass1234'));
    for (let i = 0; i < 5; i++) expect(s.unlock(v, 'f-mine', 'x').ok).toBe(false);
    const blocked = s.unlock(v, 'f-mine', 'pass1234');
    expect(blocked.ok === false && blocked.waitMs).toBeGreaterThan(0);
    now += 60_000;
    expect(s.unlock(v, 'f-mine', 'pass1234').ok).toBe(true);
  });
});

describe('Cisco IOS notes', () => {
  const note = '! comment\nconfigure terminal\nhostname R1\n\ninterface Gi0/1\n no shutdown\nend\n';

  it('drops comments, blank lines and its own configure terminal / end', () => {
    expect(noteConfigLines(note)).toEqual(['hostname R1', 'interface Gi0/1', ' no shutdown']);
  });

  it('enters configuration mode from where the device is, and saves when asked', () => {
    expect(applyConfigPlan('exec', note, false)).toEqual({ ok: true, lines: ['configure terminal', 'hostname R1', 'interface Gi0/1', ' no shutdown', 'end'] });
    const fromIf = applyConfigPlan('interface', note, true);
    expect(fromIf.ok && fromIf.lines).toEqual(['end', 'configure terminal', 'hostname R1', 'interface Gi0/1', ' no shutdown', 'end', 'copy running-config startup-config', '']);
    expect(applyConfigPlan('user', note, false).ok).toBe(false);
    expect(applyConfigPlan(undefined, note, false).ok).toBe(false);
    expect(applyConfigPlan('exec', '! only a comment', false).ok).toBe(false);
    expect(savePlan('global')).toEqual({ ok: true, lines: ['end', 'copy running-config startup-config', ''] });
  });

  it('runs commands as typed', () => {
    expect(commandsPlan('exec', '! check\nshow ip int br\n\nshow vlan')).toEqual({ ok: true, lines: ['show ip int br', 'show vlan'] });
  });
});

describe('search in a note', () => {
  it('finds every match, whatever the case, as plain text', () => {
    expect(findMatches('Vlan 10\nvlan 20', 'VLAN')).toEqual([{ start: 0, end: 4 }, { start: 8, end: 12 }]);
    expect(findMatches('10.0.0.1 10a0', '10.0')).toEqual([{ start: 0, end: 4 }]);
    expect(findMatches('a (b) [c] \\d {e}/$^', '\\d {e}/$^')).toEqual([{ start: 10, end: 19 }]);
    expect(findMatches('anything', '')).toEqual([]);
  });

  it('keeps positions right after letters whose lower case is longer', () => {
    expect(findMatches('İİ show', 'SHOW')).toEqual([{ start: 3, end: 7 }]);
  });

  it('starts at the cursor and goes round', () => {
    const m = findMatches('x..x..x', 'x');
    expect([matchFrom(m, 0), matchFrom(m, 1), matchFrom(m, 7), matchFrom([], 0)]).toEqual([0, 1, 0, -1]);
  });
});

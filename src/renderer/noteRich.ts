// The editor for a note with formatting, on ProseMirror (MIT). A plain note stays in a plain text
// box (notesPanel.ts) until its first formatting. It gives the text and the look apart
// (shared/noteFormat.ts). ProseMirror needs to be made in the page it is shown in, which can be the
// notes window: put `el` in the page first, then call start().
import { baseKeymap } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { DOMSerializer, type DOMParser, type Mark, type Node as PMNode } from 'prosemirror-model';
import { EditorState, Plugin, PluginKey, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
import { MAX_INDENT, type LineStyle, type LineType, type NoteFormat, type SpanStyle } from '../shared/noteFormat';
import { h } from './dom';
import { docPos, fromDoc, htmlSlice, noteSchema, sliceHtml, textPos, textSlice, toDoc, type MarkName } from './noteDoc';
import type { DrawnMatch, SearchText } from './noteSearch';
import type { TextMatch } from '../shared/textSearch';

/** What the cursor is in, for the toolbar. */
export interface FormatState {
  span: SpanStyle;
  line: LineStyle;
  canUndo: boolean;
  canRedo: boolean;
}

export interface NoteContent { text: string; format?: NoteFormat }

export interface RichNoteEvents {
  changed(content: NoteContent): void;
  /** The cursor or the text changed. */
  moved(): void;
  askLink(): void;
}

const LISTS: (LineType | null)[] = ['ul', 'ol', 'todo', 'done'];
const found = new PluginKey<DecorationSet>('found');

type LineAttrs = { t: LineType | null; align: LineStyle['align'] | null; indent: number };
const attrsOf = (n: PMNode) => n.attrs as LineAttrs;

function selectedLines(state: EditorState): { pos: number; attrs: LineAttrs }[] {
  const out: { pos: number; attrs: LineAttrs }[] = [];
  state.doc.nodesBetween(state.selection.from, state.selection.to, (n, pos) => { if (n.type.name === 'line') out.push({ pos, attrs: attrsOf(n) }); return false; });
  return out;
}

/** Changes the style of the selected lines. */
const setLines = (change: (a: LineAttrs) => Partial<LineAttrs>): Command => (state, dispatch) => {
  const tr = state.tr;
  for (const l of selectedLines(state)) tr.setNodeMarkup(l.pos, null, { ...l.attrs, ...change(l.attrs) });
  if (tr.docChanged) dispatch?.(tr.setStoredMarks(state.storedMarks));
  return true;
};

const enter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const at = attrsOf($from.parent);
  // Enter on an empty list line or quote ends it.
  if (empty && !$from.parent.content.size && (at.t || at.indent)) {
    return setLines(() => (at.indent && LISTS.includes(at.t) ? { indent: at.indent - 1 } : { t: null, indent: 0 }))(state, dispatch);
  }
  const marks = state.storedMarks ?? $from.marks();
  const tr = state.tr.deleteSelection();
  const heading = !!at.t?.startsWith('h');
  const atEnd = tr.selection.$from.parentOffset === tr.selection.$from.parent.content.size;
  const atStart = tr.selection.$from.parentOffset === 0;
  const next: LineAttrs = { ...at, t: heading && atEnd ? null : at.t === 'done' ? 'todo' : at.t };
  tr.split(tr.selection.from, 1, [{ type: noteSchema.nodes.line, attrs: next }]);
  // Enter before a heading makes room above it.
  if (heading && atStart && !atEnd) tr.setNodeMarkup($from.before(), null, { ...at, t: null });
  if (!(heading && atEnd)) tr.ensureMarks(marks.filter((m) => m.type.name !== 'link'));
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** Backspace at the start of a line takes its style off before it joins the line above. */
const backspace: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  const at = attrsOf($from.parent);
  if (!empty || $from.parentOffset || !(at.t || at.indent || at.align)) return false;
  return setLines(() => (at.indent ? { indent: at.indent - 1 } : at.t ? { t: null } : { align: null }))(state, dispatch);
};

const indentBy = (by: number) => setLines((a) => ({ indent: Math.max(0, Math.min(MAX_INDENT, a.indent + by)) }));

const tab: Command = (state, dispatch) => {
  const lines = selectedLines(state);
  if (lines.length > 1 || LISTS.includes(lines[0]?.attrs.t)) return indentBy(1)(state, dispatch);
  // As in a plain note: configs and playbooks are indented with spaces.
  dispatch?.(state.tr.insertText('  ').scrollIntoView());
  return true;
};

const tickLines = setLines((a) => (a.t === 'todo' ? { t: 'done' } : a.t === 'done' ? { t: 'todo' } : {}));

export class RichNote implements SearchText {
  readonly el = h('div', { class: 'ne-rich', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Note text', 'data-no-i18n': true, spellcheck: 'false', tabindex: 0 });
  /** The text and look as they were last given out. */
  content: NoteContent;
  private state: EditorState;
  private view: EditorView | null = null;
  private onText: () => void = () => {};

  /** `before` is the editor of the same note before it was redrawn: the place in it and Undo are kept. */
  constructor(content: NoteContent, private readonly readOnly: boolean, private readonly events: RichNoteEvents, before?: RichNote | null) {
    this.content = content;
    const same = before && before.content.text === content.text && JSON.stringify(before.content.format) === JSON.stringify(content.format);
    this.state = same ? before.state : this.fresh(content);
    if (before && !same) {
      const { start, end } = before.selection();
      this.state = this.state.apply(this.selectTr(start, end));
    }
  }

  private fresh(content: NoteContent): EditorState {
    return EditorState.create({
      doc: toDoc(content.text, content.format),
      plugins: [
        history(),
        new Plugin({
          key: found,
          state: {
            init: () => DecorationSet.empty,
            apply: (tr, old) => (tr.getMeta(found) as DecorationSet | undefined) ?? old.map(tr.mapping, tr.doc),
          },
          props: { decorations: (s) => found.getState(s) },
        }),
        keymap({
          'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo,
          Enter: enter, 'Shift-Enter': enter, Backspace: backspace,
          Tab: tab, 'Shift-Tab': indentBy(-1), 'Mod-Enter': tickLines,
          'Mod-b': (s, d) => this.toggleCommand('b')(s, d),
          'Mod-i': (s, d) => this.toggleCommand('i')(s, d),
          'Mod-u': (s, d) => this.toggleCommand('u')(s, d),
          'Mod-Alt-0': setLines(() => ({ t: null })),
          'Mod-Alt-1': setLines(() => ({ t: 'h1' })), 'Mod-Alt-2': setLines(() => ({ t: 'h2' })), 'Mod-Alt-3': setLines(() => ({ t: 'h3' })),
          'Mod-\\': (s, d) => { d?.(this.clearTr(s)); return true; },
        }),
        keymap(baseKeymap),
      ],
    });
  }

  /** Shows the editor; `el` must be in its page. */
  start(): void {
    this.view = new EditorView({ mount: this.el }, {
      state: this.state,
      editable: () => !this.readOnly,
      dispatchTransaction: (tr) => this.apply(tr),
      // Copies go out as ordinary HTML, and HTML from anywhere comes in as lines (noteDoc.ts).
      clipboardSerializer: {
        serializeFragment: (content: Parameters<typeof sliceHtml>[0], opts?: { document?: Document }) => {
          const doc = opts?.document ?? document;
          const out = doc.createDocumentFragment();
          const box = doc.implementation.createHTMLDocument('').body;
          box.innerHTML = sliceHtml(content);
          out.append(...box.childNodes);
          return out;
        },
      } as unknown as DOMSerializer,
      clipboardParser: {
        parseSlice: (dom: Node, opts?: { preserveWhitespace?: boolean | 'full' }) => htmlSlice(dom, !!opts?.preserveWhitespace),
      } as unknown as DOMParser,
      clipboardTextSerializer: (slice) => fromDoc(slice.content).text,
      clipboardTextParser: (text, $at) => textSlice(text, $at.marks().filter((m) => m.type.name !== 'link')),
      handleKeyDown: (_view, e) => {
        if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || this.readOnly) return false;
        e.preventDefault();
        this.events.askLink();
        return true;
      },
      handleDOMEvents: {
        click: (_view, e) => this.clicked(e),
        mousedown: (_view, e) => this.pressed(e),
      },
    });
  }

  destroy(): void {
    this.view?.destroy();
    this.view = null;
  }

  private apply(tr: Transaction): void {
    this.state = this.state.apply(tr);
    this.view?.updateState(this.state);
    if (tr.docChanged) {
      this.content = fromDoc(this.state.doc);
      this.events.changed(this.content);
      this.onText();
    }
    if (tr.docChanged || tr.selectionSet || tr.storedMarksSet) this.events.moved();
  }

  private run(cmd: Command): void {
    if (this.readOnly) return;
    cmd(this.state, (tr) => this.apply(tr));
  }

  /** A link opens with Ctrl+click, or with a click while the note is read-only. */
  private clicked(e: MouseEvent): boolean {
    const a = (e.target as Element).closest?.('a');
    if (!a) return false;
    e.preventDefault();
    const url = a.getAttribute('href') ?? '';
    if ((this.readOnly || e.ctrlKey || e.metaKey) && /^https?:\/\//.test(url)) window.open(url);
    return false;
  }

  /** The box of a checklist line is left of its text. */
  private pressed(e: MouseEvent): boolean {
    const line = (e.target as Element).closest?.<HTMLElement>('.nl-todo, .nl-done');
    if (!line || this.readOnly || !this.view || e.button !== 0) return false;
    const pad = parseFloat(line.ownerDocument.defaultView!.getComputedStyle(line).paddingLeft);
    if (e.clientX > line.getBoundingClientRect().left + pad) return false;
    e.preventDefault();
    const pos = this.view.posAtDOM(line, 0) - 1;
    const n = this.state.doc.nodeAt(pos);
    if (n) this.apply(this.state.tr.setNodeMarkup(pos, null, { ...n.attrs, t: attrsOf(n).t === 'done' ? 'todo' : 'done' }));
    return true;
  }

  // ---------- the toolbar ----------

  get format(): FormatState {
    const { selection: { $from, from, to, empty }, storedMarks, doc } = this.state;
    let marks: readonly Mark[] = storedMarks ?? $from.marks();
    if (!empty) {
      // What the whole selection has.
      let all: readonly Mark[] | null = null;
      doc.nodesBetween(from, to, (n) => { if (n.isText) all = all ? all.filter((m) => m.isInSet(n.marks)) : n.marks; });
      marks = all ?? marks;
    }
    const at = attrsOf($from.parent);
    return {
      span: Object.fromEntries(marks.map((m) => [m.type.name, 'v' in m.attrs ? m.attrs.v : true])),
      line: { ...(at.t && { t: at.t }), ...(at.align && { align: at.align }), ...(at.indent && { indent: at.indent }) },
      canUndo: undo(this.state), canRedo: redo(this.state),
    };
  }

  undo(): void { this.run(undo); }
  redo(): void { this.run(redo); }

  private toggleCommand(name: 'b' | 'i' | 'u' | 's' | 'code'): Command {
    return (state, dispatch) => { dispatch?.(this.markTr(state, name, this.format.span[name] ? null : true)); return true; };
  }

  toggle(name: 'b' | 'i' | 'u' | 's' | 'code'): void {
    this.run(this.toggleCommand(name));
  }

  /** Sets a mark on the selection, or for what is typed next. Null takes it off. */
  private markTr(state: EditorState, name: MarkName, value: true | string | number | null): Transaction {
    const type = noteSchema.marks[name];
    const { from, to, empty } = state.selection;
    const mark = value === null ? null : type.create(value === true ? null : { v: value });
    if (empty) return mark ? state.tr.addStoredMark(mark) : state.tr.removeStoredMark(type);
    return mark ? state.tr.addMark(from, to, mark) : state.tr.removeMark(from, to, type);
  }

  setMark(name: 'font' | 'size' | 'color' | 'bg', value: string | number | null): void {
    this.run((s, d) => { d?.(this.markTr(s, name, value)); return true; });
  }

  /** The type of the selected lines; the same list type again takes it off. */
  setType(t: LineType | null): void {
    const lines = selectedLines(this.state);
    const is = (a: LineAttrs) => a.t === t || (t === 'todo' && a.t === 'done');
    this.run(setLines(LISTS.includes(t) && lines.every((l) => is(l.attrs)) ? () => ({ t: null }) : (a) => (is(a) ? {} : { t })));
  }

  setAlign(align: LineStyle['align'] | null): void { this.run(setLines(() => ({ align }))); }
  indent(by: number): void { this.run(indentBy(by)); }

  private clearTr(state: EditorState): Transaction {
    const { from, to, empty } = state.selection;
    const tr = state.tr;
    for (const l of selectedLines(state)) tr.setNodeMarkup(l.pos, null, null);
    return empty ? tr.setStoredMarks([]) : tr.removeMark(from, to);
  }

  /** Back to plain text: the selection, or the line the cursor is in. */
  clear(): void {
    this.run((s, d) => { d?.(this.clearTr(s)); return true; });
  }

  /** The link at the cursor or the selection: its address and where it is. */
  linkAt(): { url: string; from: number; to: number } {
    const { from, to, empty, $from } = this.state.selection;
    const mark = noteSchema.marks.link;
    const line = $from.parent;
    let pos = $from.start();
    let hit: { url: string; from: number; to: number } | null = null;
    line.forEach((n) => {
      const m = mark.isInSet(n.marks);
      const end = pos + n.nodeSize;
      if (m && hit?.to === pos && hit.url === m.attrs.v) hit.to = end;
      else if (m && !(hit && hit.to >= from)) hit = { url: String(m.attrs.v), from: pos, to: end };
      pos = end;
    });
    const at = hit as { url: string; from: number; to: number } | null;
    if (at && at.from <= from && at.to >= to) return empty ? at : { url: at.url, from, to };
    return { url: '', from, to };
  }

  /** Puts a link on a piece of the note; with nothing selected the address is typed in. Null takes it off. */
  setLink(from: number, to: number, url: string | null): void {
    this.run((s, d) => {
      const type = noteSchema.marks.link;
      const tr = s.tr;
      if (url === null) tr.removeMark(from, to, type);
      else if (from === to) tr.insert(from, noteSchema.text(url, [type.create({ v: url })])).setSelection(TextSelection.create(tr.doc, from + url.length)).removeStoredMark(type);
      else tr.removeMark(from, to, type).addMark(from, to, type.create({ v: url }));
      d?.(tr.scrollIntoView());
      return true;
    });
  }

  // ---------- the search box ----------

  text(): string { return this.content.text; }

  selection(): { start: number; end: number } {
    const { from, to } = this.state.selection;
    return { start: textPos(this.state.doc, from), end: textPos(this.state.doc, to) };
  }

  private selectTr(start: number, end: number): Transaction {
    const { doc, tr } = this.state;
    const max = Math.max(1, doc.content.size - 1);
    return tr.setSelection(TextSelection.create(doc, Math.min(max, docPos(doc, start)), Math.min(max, docPos(doc, end))));
  }

  select(start: number, end: number): void {
    this.apply(this.selectTr(start, end));
  }

  onInput(fn: () => void): void { this.onText = fn; }

  focus(): void {
    if (this.readOnly) this.el.focus();
    else this.view?.focus();
  }

  draw(matches: DrawnMatch[]): void {
    const { doc } = this.state;
    if (!matches.length && found.getState(this.state) === DecorationSet.empty) return;
    const { text } = this.content;
    let at = 0;
    let line = 0;
    // Matches are in order and inside a line each, so the lines before them are counted once (see docPos).
    const marks = matches.map((m) => {
      for (let nl = text.indexOf('\n', at); nl >= 0 && nl < m.start; nl = text.indexOf('\n', at)) { line++; at = nl + 1; }
      return Decoration.inline(m.start + line + 1, m.end + line + 1, { class: m.current ? 'found current' : 'found' });
    });
    this.apply(this.state.tr.setMeta(found, DecorationSet.create(doc, marks)));
  }

  reveal(m: TextMatch): void {
    this.select(m.start, m.end);
    const hit = this.el.querySelector('.found.current')?.getBoundingClientRect();
    const box = this.el.getBoundingClientRect();
    if (hit && (hit.top < box.top || hit.bottom > box.bottom)) this.el.scrollTop += hit.top - box.top - box.height / 3;
  }
}

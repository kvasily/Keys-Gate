// The formatting buttons above an open note. They work on a plain note too: the first one used turns
// it into a formatted note (notesPanel.ts). Lists of colors are drawn in the page, not by the
// system, so that they stay hidden from screen sharing with the rest of the notes window.
import { NOTE_COLORS, NOTE_FONTS, type LineType } from '../shared/noteFormat';
import { h, icon } from './dom';
import { tr } from './localize';
import type { FormatState, RichNote } from './noteRich';

const SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36, 48];
const STYLES: [string, string][] = [['', 'Normal text'], ['h1', 'Heading 1'], ['h2', 'Heading 2'], ['h3', 'Heading 3'], ['quote', 'Quote'], ['code', 'Code block']];

const PLAIN: FormatState = { span: {}, line: {}, canUndo: false, canRedo: false };
const mac = navigator.platform.startsWith('Mac');
const keys = (label: string, combo: string) => `${tr(label)} (${mac ? combo.replace('Ctrl+Alt+', '⌥⌘').replace('Ctrl+', '⌘') : combo})`;

export class NoteToolbar {
  readonly el: HTMLElement;
  private readonly style: HTMLSelectElement;
  private readonly font: HTMLSelectElement;
  private readonly size: HTMLSelectElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly toggles: { btn: HTMLButtonElement; on: (s: FormatState) => boolean }[] = [];
  private readonly colors: { btn: HTMLButtonElement; kind: 'color' | 'bg' }[] = [];
  private closeList: (() => void) | null = null;

  /** `use` runs something on the note's editor and goes back to the text; `askLink` asks for an address. */
  constructor(private readonly use: (fn: (ed: RichNote) => void) => void, askLink: () => void) {
    const select = (label: string, cls: string, change: (v: string) => void, ...options: HTMLOptionElement[]) => {
      const s = h('select', { class: cls, title: label, 'aria-label': label }, ...options);
      s.addEventListener('change', () => change(s.value));
      return s;
    };
    this.style = select('Style of the line', 'nt-style', (v) => use((ed) => ed.setType((v || null) as LineType | null)), ...STYLES.map(([v, l]) => h('option', { value: v }, l)));
    this.font = select('Font', 'nt-font', (v) => use((ed) => ed.setMark('font', v || null)),
      h('option', { value: '' }, 'Default font'),
      ...Object.entries(NOTE_FONTS).map(([k, f]) => h('option', { value: k, style: `font-family: ${f.stack}` }, f.label)));
    this.size = select('Font size', 'nt-size', (v) => use((ed) => ed.setMark('size', Number(v) || null)),
      h('option', { value: '' }, 'Auto'), ...SIZES.map((n) => h('option', { value: n }, String(n))));

    this.undoBtn = this.button(icon('undo'), keys('Undo', 'Ctrl+Z'), () => use((ed) => ed.undo()));
    this.redoBtn = this.button(icon('redo'), keys('Redo', 'Ctrl+Y'), () => use((ed) => ed.redo()));
    const flag = (name: 'b' | 'i' | 'u' | 's' | 'code', face: Node | string, title: string) =>
      this.toggle(face, title, (s) => !!s.span[name], () => use((ed) => ed.toggle(name)), `nt-${name}`);
    const type = (t: LineType, face: string, title: string) =>
      this.toggle(icon(face), title, (s) => s.line.t === t || (t === 'todo' && s.line.t === 'done'), () => use((ed) => ed.setType(t)));
    const align = (a: 'center' | 'right' | null, face: string, title: string) =>
      this.toggle(icon(face), title, (s) => (s.line.align ?? null) === a, () => use((ed) => ed.setAlign(a)));
    const group = (...items: HTMLElement[]) => h('div', { class: 'nt-group' }, ...items);

    this.el = h('div', { class: 'ne-toolbar', role: 'toolbar', 'aria-label': 'Formatting' },
      group(this.undoBtn, this.redoBtn),
      group(this.style, this.font, this.size),
      group(flag('b', 'B', keys('Bold', 'Ctrl+B')), flag('i', 'I', keys('Italic', 'Ctrl+I')), flag('u', 'U', keys('Underline', 'Ctrl+U')), flag('s', 'S', 'Strikethrough'), flag('code', icon('code'), 'Code')),
      group(this.palette('color', h('span', { class: 'nt-a' }, 'A'), 'Text color'), this.palette('bg', icon('highlight'), 'Highlight')),
      group(type('ul', 'listBullet', 'Bulleted list'), type('ol', 'listNumber', 'Numbered list'), type('todo', 'listCheck', 'Checklist'),
        this.button(icon('indentLess'), 'Move left', () => use((ed) => ed.indent(-1))), this.button(icon('indentMore'), 'Move right', () => use((ed) => ed.indent(1)))),
      group(align(null, 'alignLeft', 'Align left'), align('center', 'alignCenter', 'Center'), align('right', 'alignRight', 'Align right')),
      group(this.toggle(icon('link'), keys('Link', 'Ctrl+K'), (s) => !!s.span.link, askLink),
        this.button(icon('clearFormat'), keys('Clear formatting', 'Ctrl+\\'), () => use((ed) => ed.clear()))));
    this.show(null);
  }

  private button(face: Node | string, title: string, run: () => void, cls = ''): HTMLButtonElement {
    const b = h('button', { type: 'button', class: `icon-btn ${cls}`, title, 'aria-label': title }, typeof face === 'string' ? h('span', { 'data-no-i18n': true }, face) : face);
    // Keeps the selection in the text.
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', run);
    return b;
  }

  private toggle(face: Node | string, title: string, on: (s: FormatState) => boolean, run: () => void, cls = ''): HTMLButtonElement {
    const btn = this.button(face, title, run, cls);
    this.toggles.push({ btn, on });
    return btn;
  }

  /** A button that opens a list of colors. */
  private palette(kind: 'color' | 'bg', face: Node, title: string): HTMLElement {
    const bar = h('span', { class: 'nt-bar' });
    const btn = this.button(face, title, () => (this.closeList ? this.closeList() : open()), 'nt-color');
    btn.append(bar);
    btn.setAttribute('aria-haspopup', 'true');
    btn.setAttribute('aria-expanded', 'false');
    const box = h('div', { class: 'nt-palette', hidden: true, role: 'group', 'aria-label': title });
    const wrap = h('div', { class: 'nt-pop' }, btn, box);
    const pick = (v: string | null) => { this.closeList?.(); this.use((ed) => ed.setMark(kind, v)); };
    box.append(
      ...Object.entries(NOTE_COLORS).map(([k, c]) => {
        const b = this.button(h('span', { class: 'nt-swatch', style: kind === 'color' ? `background: light-dark(${c.light}, ${c.dark})` : `background: ${c.mark}aa` }), c.label, () => pick(k));
        return b;
      }),
      h('button', { type: 'button', class: 'btn nt-none', onclick: () => pick(null) }, 'None'));
    const open = () => {
      const doc = wrap.ownerDocument;
      const away = (e: Event) => { if (!wrap.contains(e.target as Node)) this.closeList?.(); };
      const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); this.closeList?.(); btn.focus(); } };
      this.closeList = () => {
        box.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        doc.removeEventListener('mousedown', away, true);
        doc.removeEventListener('keydown', esc, true);
        this.closeList = null;
      };
      box.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      // Stays inside the note when the button is near its right edge.
      box.style.left = '0';
      const over = box.getBoundingClientRect().right - this.el.getBoundingClientRect().right;
      if (over > 0) box.style.left = `${-over}px`;
      doc.addEventListener('mousedown', away, true);
      doc.addEventListener('keydown', esc, true);
    };
    this.colors.push({ btn, kind });
    return wrap;
  }

  /** Shows what the cursor is in; null for a plain note. */
  show(ed: RichNote | null): void {
    const s = ed?.format ?? PLAIN;
    this.style.value = STYLES.some(([v]) => v === s.line.t) ? s.line.t! : '';
    this.font.value = s.span.font ?? '';
    const size = s.span.size;
    if (size && !SIZES.includes(size) && ![...this.size.options].some((o) => o.value === String(size))) this.size.append(h('option', { value: size }, String(size)));
    this.size.value = size ? String(size) : '';
    for (const { btn, on } of this.toggles) {
      const is = on(s);
      btn.classList.toggle('on', is);
      btn.setAttribute('aria-pressed', String(is));
    }
    for (const { btn, kind } of this.colors) {
      const c = NOTE_COLORS[s.span[kind] ?? ''];
      btn.style.setProperty('--picked', !c ? 'transparent' : kind === 'color' ? `light-dark(${c.light}, ${c.dark})` : c.mark);
    }
    this.undoBtn.disabled = !s.canUndo;
    this.redoBtn.disabled = !s.canRedo;
  }

  /** Closes an open list before the toolbar goes away. */
  dispose(): void {
    this.closeList?.();
  }
}

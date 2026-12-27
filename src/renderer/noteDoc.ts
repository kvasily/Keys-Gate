// A note as the formatting editor (ProseMirror) holds it, and back. Every line of the note's text is
// one block, so a position in the text and one in the document differ only by the line's number, and
// lists are lines with a style rather than nested blocks. No page needed, so testable.
import { Fragment, Mark, Node as PMNode, Schema, Slice, type DOMOutputSpec } from 'prosemirror-model';
import {
  NOTE_COLORS, NOTE_FONTS, NOTE_LOOK, cleanLink, noteHtml, parseFormat,
  type LineStyle, type LineType, type NoteFormat, type SpanStyle,
} from '../shared/noteFormat';

const flag = (tag: string) => ({ parseDOM: [{ tag }], toDOM: (): DOMOutputSpec => [tag, 0] });
const value = (css: (v: string) => string) => ({ attrs: { v: {} }, toDOM: (m: Mark): DOMOutputSpec => ['span', { style: css(String(m.attrs.v)) }, 0] });

export const noteSchema = new Schema({
  nodes: {
    doc: { content: 'line+' },
    line: {
      content: 'text*',
      whitespace: 'pre',
      attrs: { t: { default: null }, align: { default: null }, indent: { default: 0 } },
      parseDOM: [{ tag: 'div.nl' }],
      toDOM: (n): DOMOutputSpec => {
        const { t, align, indent } = n.attrs as { t: LineType | null; align: string | null; indent: number };
        const attrs: Record<string, string> = { class: `nl${t ? ` nl-${t}` : ''} nl-in${indent}` };
        if (align) attrs.style = `text-align: ${align}`;
        if (t && /^h\d/.test(t)) { attrs.role = 'heading'; attrs['aria-level'] = t[1]; }
        return ['div', attrs, 0];
      },
    },
    text: {},
  },
  marks: {
    link: { attrs: { v: {} }, inclusive: false, toDOM: (m): DOMOutputSpec => ['a', { href: String(m.attrs.v) }, 0] },
    // The app's own "&" comes first in the lists, as in all text of the app (see styles.css).
    font: value((v) => `font-family: var(${NOTE_FONTS[v]?.mono ? '--amp-mono' : '--amp-text'}), ${NOTE_FONTS[v]?.stack ?? 'inherit'}`),
    size: value((v) => `font-size: ${v}px`),
    color: value((v) => `color: light-dark(${NOTE_COLORS[v]?.light}, ${NOTE_COLORS[v]?.dark})`),
    bg: value((v) => `background-color: ${NOTE_COLORS[v]?.mark}55`),
    b: flag('b'), i: flag('i'), u: flag('u'), s: flag('s'),
    code: flag('code'),
  },
});

export type MarkName = keyof SpanStyle;
const VALUES = ['font', 'size', 'color', 'bg', 'link'] as const;
const FLAGS = ['b', 'i', 'u', 's', 'code'] as const;

function marksOf(st: SpanStyle): readonly Mark[] {
  const m = noteSchema.marks;
  return Mark.setFrom([
    ...FLAGS.filter((k) => st[k]).map((k) => m[k].create()),
    ...VALUES.filter((k) => st[k] !== undefined).map((k) => m[k].create({ v: st[k] })),
  ]);
}

function styleOf(marks: readonly Mark[]): SpanStyle {
  return Object.fromEntries(marks.map((m) => [m.type.name, 'v' in m.attrs ? m.attrs.v : true])) as SpanStyle;
}

export function toDoc(text: string, format?: NoteFormat): PMNode {
  const lineStyles = new Map(format?.lines);
  const spans = format?.spans ?? [];
  let at = 0;
  let next = 0;
  // A lone "\r" would be a line break to the editor; same length, so positions hold.
  const lines = text.replace(/\r/g, ' ').split('\n').map((line, n) => {
    const end = at + line.length;
    const parts: PMNode[] = [];
    const put = (from: number, to: number, marks?: readonly Mark[]) => { if (to > from) parts.push(noteSchema.text(line.slice(from - at, to - at), marks)); };
    let pos = at;
    while (next < spans.length && spans[next][1] <= at) next++;
    for (let k = next; k < spans.length && spans[k][0] < end; k++) {
      const from = Math.max(at, spans[k][0]);
      const to = Math.min(end, spans[k][1]);
      put(pos, from);
      put(from, to, marksOf(spans[k][2]));
      pos = to;
    }
    put(pos, end);
    at = end + 1;
    return noteSchema.node('line', lineStyles.get(n), Fragment.from(parts));
  });
  return noteSchema.node('doc', null, lines);
}

export function fromDoc(doc: PMNode | Fragment): { text: string; format?: NoteFormat } {
  const lines: string[] = [];
  const format: NoteFormat = { spans: [], lines: [] };
  let at = 0;
  let before: readonly Mark[] | null = null;
  doc.forEach((line, _pos, n) => {
    const { t, align, indent } = line.attrs as { t: LineType | null; align: LineStyle['align'] | null; indent: number };
    if (t || align || indent) format.lines.push([n, { ...(t && { t }), ...(align && { align }), ...(indent && { indent }) }]);
    let pos = at;
    line.forEach((part) => {
      const end = pos + part.nodeSize;
      const last = format.spans[format.spans.length - 1];
      if (part.marks.length) {
        if (last && last[1] === pos && before && Mark.sameSet(before, part.marks)) last[1] = end;
        else format.spans.push([pos, end, styleOf(part.marks)]);
      }
      before = part.marks;
      pos = end;
    });
    lines.push(line.textContent.replace(/\n/g, ' '));
    at = pos + 1;
  });
  const has = format.spans.length || format.lines.length;
  return { text: lines.join('\n'), ...(has && { format }) };
}

/** Where a position in the text is in the document. */
export function docPos(doc: PMNode, offset: number): number {
  let at = 0;
  for (let n = 0; n < doc.childCount; n++) {
    const size = doc.child(n).content.size;
    if (offset <= at + size) return offset + n + 1;
    at += size + 1;
  }
  return doc.content.size - 1;
}

/** Where a position in the document is in the text. */
export function textPos(doc: PMNode, pos: number): number {
  return Math.max(0, pos - doc.resolve(pos).index(0) - 1);
}

// ---------- the clipboard ----------

/** Copied lines as HTML that Word, mail programs and Key's Gate read back with their look. */
export function sliceHtml(content: Fragment): string {
  const { text, format } = fromDoc(content);
  return noteHtml(text, format ?? {}, NOTE_LOOK, true);
}

/** Pasted plain text: each line becomes a line, empty ones too. */
export function textSlice(text: string, marks: readonly Mark[] = []): Slice {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => noteSchema.node('line', null, l ? noteSchema.text(l, marks) : undefined));
  return Slice.maxOpen(Fragment.from(lines));
}

function hsl(css: string): { h: number; s: number; l: number } | null {
  let c = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?/.exec(css)?.slice(1).map(Number);
  const hex = /^#([\da-f]{6})$/i.exec(css)?.[1];
  if (hex) c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  if (!c || c[3] === 0) return null;
  const [r, g, b] = c.map((x) => x / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const l = max - d / 2;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: d ? d / (1 - Math.abs(2 * l - 1)) : 0, l };
}

/** The note color nearest to a color from elsewhere; undefined for black, white and the like. */
export function nearestColor(css: string, highlight: boolean): string | undefined {
  const c = hsl(css);
  if (!c) return undefined;
  if (highlight ? c.l < 0.35 || c.l > 0.93 : c.l < 0.15 || c.l > 0.85) return undefined;
  if (c.s < 0.25) return 'gray';
  let best: string | undefined;
  let least = 360;
  for (const [name, col] of Object.entries(NOTE_COLORS)) {
    if (name === 'gray') continue;
    const d = Math.abs(hsl(highlight ? col.mark : col.light)!.h - c.h);
    const off = Math.min(d, 360 - d);
    if (off < least) { least = off; best = name; }
  }
  return best;
}

function fontNamed(family: string): string | undefined {
  const names = family.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '').toLowerCase());
  const label = Object.entries(NOTE_FONTS).find(([, f]) => f.label.toLowerCase() === names[0]);
  if (label) return label[0];
  const first = (stack: string) => stack.split(',')[0].trim().replace(/'/g, '').toLowerCase();
  return Object.entries(NOTE_FONTS).find(([, f]) => first(f.stack) === names[0])?.[0];
}

const BLOCKS = /^(address|article|aside|blockquote|dd|div|dl|dt|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|tfoot|thead|tr|ul)$/;
const LEFT_OUT = /^(script|style|title|meta|link|head|noscript|template|svg|button|select|textarea|input|iframe|object)$/;

/** Pasted HTML as a note's text and look: what a note can't show (tables, pictures) comes as its text. */
export function readHtml(root: Node, keepSpaces: boolean): { text: string; format?: NoteFormat } {
  let text = '';
  const spans: NoteFormat['spans'] = [];
  const lines = new Map<number, LineStyle>();
  let line = 0;
  /** Nothing in the current line yet. */
  let fresh = true;
  /** A block ended: the next text or block starts a new line. */
  let due = false;

  const breakLine = () => { text += '\n'; line++; fresh = true; due = false; };
  const begin = () => { if (due) breakLine(); };
  const walk = (node: Node, st: SpanStyle, ls: LineStyle, depth: number, pre: boolean): void => {
    if (node.nodeType === 3) {
      let s = (node.nodeValue ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
      if (!pre) {
        s = s.replace(/[ \t\n\f]+/g, ' ');
        if ((fresh || due || /\s$/.test(text)) && s.startsWith(' ')) s = s.slice(1);
      }
      if (!s) return;
      begin();
      s.split('\n').forEach((part, k) => {
        if (k) breakLine();
        if (Object.keys(ls).length) lines.set(line, ls);
        if (!part) return;
        if (Object.keys(st).length) spans.push([text.length, text.length + part.length, st]);
        text += part;
        fresh = false;
      });
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
    const el = node as HTMLElement;
    const tag = (el.nodeName ?? '').toLowerCase();
    if (LEFT_OUT.test(tag)) return;
    if (tag === 'br') {
      begin();
      if (Object.keys(ls).length) lines.set(line, ls);
      // One that only holds an empty line open, or ends a block, adds no line of its own.
      if (!el.nextSibling && el.parentNode && BLOCKS.test(el.parentNode.nodeName.toLowerCase())) { fresh = false; return; }
      breakLine();
      return;
    }
    const css = el.style as CSSStyleDeclaration | undefined;
    const block = BLOCKS.test(tag);
    st = { ...st };
    if (css) {
      const w = css.fontWeight;
      if (w === 'bold' || Number(w) >= 600) st.b = true;
      else if (w === 'normal' || Number(w) > 0) delete st.b; // Google Docs wraps everything in a <b> of normal weight
      if (css.fontStyle === 'italic') st.i = true;
      const deco = `${css.textDecoration} ${css.textDecorationLine}`;
      if (deco.includes('underline') && tag !== 'a' && !st.link) st.u = true;
      if (deco.includes('line-through')) st.s = true;
      if (css.fontFamily) { const f = fontNamed(css.fontFamily); if (f) st.font = f; }
      const size = /^([\d.]+)(px|pt)$/.exec(css.fontSize);
      if (size && (keepSpaces || (!ls.t?.startsWith('h') && !/^h\d$/.test(tag)))) st.size = Math.round(Number(size[1]) * (size[2] === 'pt' ? 4 / 3 : 1));
      if (css.color && tag !== 'a' && !st.link) { const c = nearestColor(css.color, false); if (c) st.color = c; }
      if (!block && tag !== 'td' && tag !== 'th' && css.backgroundColor) { const c = nearestColor(css.backgroundColor, true); if (c) st.bg = c; }
      if (/^(pre|break-spaces)/.test(css.whiteSpace)) pre = true;
      if (block && (css.textAlign === 'center' || css.textAlign === 'right')) ls = { ...ls, align: css.textAlign };
      const margin = /^(\d+)px$/.exec(css.marginLeft);
      if (keepSpaces && block && margin) ls = { ...ls, indent: Number(margin[1]) / 24 };
    }
    if ((tag === 'b' || tag === 'strong' || tag === 'th') && !/^(normal|[1-5]00)$/.test(css?.fontWeight ?? '')) st.b = true;
    if (tag === 'i' || tag === 'em' || tag === 'cite') st.i = true;
    if (tag === 'u' || tag === 'ins') st.u = true;
    if (tag === 's' || tag === 'del' || tag === 'strike') st.s = true;
    if (tag === 'mark') st.bg ??= 'yellow';
    if ((tag === 'code' || tag === 'kbd' || tag === 'samp') && ls.t !== 'code') st.code = true;
    if (tag === 'a') { const l = cleanLink(el.getAttribute('href') ?? ''); if (l && /^https?:/i.test(el.getAttribute('href')!)) st.link = l; }
    if (/^h[1-6]$/.test(tag)) ls = { ...ls, t: `h${Math.min(3, Number(tag[1]))}` as LineType };
    if (tag === 'blockquote') ls = { ...ls, t: 'quote' };
    if (tag === 'pre') { ls = { ...ls, t: 'code' }; pre = true; }
    if (tag === 'ul' || tag === 'ol') { ls = { ...ls, t: tag }; if (depth) ls.indent = depth; depth++; }
    if (tag === 'li') {
      const mark = /^\s*([\u2610\u2611])/.exec(el.textContent ?? '')?.[1];
      if (mark) ls = { ...ls, t: mark === '\u2611' ? 'done' : 'todo' };
    }
    if (block) { if (!fresh) due = true; if (tag === 'hr') return; }
    const cell = tag === 'td' || tag === 'th';
    if (cell && el.previousSibling && !fresh && !due) { text += '\t'; }
    for (let c = el.firstChild; c; c = c.nextSibling) walk(c, st, ls, depth, pre);
    if (block && !fresh) due = true;
  };
  walk(root, {}, {}, 0, keepSpaces);

  // The box of a checklist line is its style here, not text.
  let at = 0;
  const cuts: number[] = [];
  text.split('\n').forEach((l, n) => { const t = lines.get(n)?.t; if ((t === 'todo' || t === 'done') && /^[\u2610\u2611] ?/.test(l)) cuts.push(at); at += l.length + 1; });
  for (const cut of cuts.reverse()) {
    const by = text[cut + 1] === ' ' ? 2 : 1;
    text = text.slice(0, cut) + text.slice(cut + by);
    for (const s of spans) { if (s[0] > cut) s[0] = Math.max(cut, s[0] - by); if (s[1] > cut) s[1] = Math.max(cut, s[1] - by); }
  }
  const format = parseFormat({ spans, lines: [...lines] }, text);
  return { text, ...(format && { format }) };
}

/** Pasted HTML as a piece of a document. */
export function htmlSlice(root: Node, keepSpaces: boolean): Slice {
  const { text, format } = readHtml(root, keepSpaces);
  return Slice.maxOpen(toDoc(text, format).content);
}

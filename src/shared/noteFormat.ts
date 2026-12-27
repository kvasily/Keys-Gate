// How a note looks: headings, lists, bold, fonts, colors. It is kept beside the note's text, never
// in it, so the text stays exactly what was typed: that is what extensions send to a device, what
// search looks through and what Copy Text gives. A note without any formatting has no NoteFormat.
// Pure, no DOM, Electron or Node imports, so usable from both processes and testable.

/** The look of a stretch of text. */
export interface SpanStyle {
  b?: true;
  i?: true;
  u?: true;
  s?: true;
  code?: true;
  /** A key of NOTE_FONTS. */
  font?: string;
  /** Pixels. */
  size?: number;
  /** Keys of NOTE_COLORS: text color and highlight. */
  color?: string;
  bg?: string;
  /** A web address. */
  link?: string;
}

export const LINE_TYPES = ['h1', 'h2', 'h3', 'quote', 'code', 'ul', 'ol', 'todo', 'done'] as const;
export type LineType = (typeof LINE_TYPES)[number];

/** The look of a whole line. */
export interface LineStyle {
  t?: LineType;
  align?: 'center' | 'right';
  /** Steps to the right, 1 to MAX_INDENT. */
  indent?: number;
}

export interface NoteFormat {
  /** [from, to, style]: positions in the text, in order, not overlapping. */
  spans: [number, number, SpanStyle][];
  /** [line number from 0, style], in order. */
  lines: [number, LineStyle][];
}

export const MAX_INDENT = 6;
export const MIN_SIZE = 8;
export const MAX_SIZE = 72;

/** Fonts for notes. Each list ends in one that every computer has. */
export const NOTE_FONTS: Record<string, { label: string; stack: string; mono?: true }> = {
  sans: { label: 'Sans serif', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  serif: { label: 'Serif', stack: "Cambria, 'Hoefler Text', 'DejaVu Serif', serif" },
  mono: { label: 'Monospace', stack: "Consolas, Menlo, 'DejaVu Sans Mono', monospace", mono: true },
  arial: { label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  calibri: { label: 'Calibri', stack: 'Calibri, Carlito, sans-serif' },
  comic: { label: 'Comic Sans MS', stack: "'Comic Sans MS', 'Comic Neue', cursive" },
  courier: { label: 'Courier New', stack: "'Courier New', Courier, monospace", mono: true },
  georgia: { label: 'Georgia', stack: 'Georgia, serif' },
  tahoma: { label: 'Tahoma', stack: 'Tahoma, Geneva, sans-serif' },
  times: { label: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  trebuchet: { label: 'Trebuchet MS', stack: "'Trebuchet MS', sans-serif" },
  verdana: { label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
};

/** Named rather than free colors, so that a note reads well on both a light and a dark background. */
export const NOTE_COLORS: Record<string, { label: string; light: string; dark: string; mark: string }> = {
  red: { label: 'Red', light: '#c0392b', dark: '#ff8a80', mark: '#ef4444' },
  orange: { label: 'Orange', light: '#b45309', dark: '#f5a35c', mark: '#f97316' },
  yellow: { label: 'Yellow', light: '#8a6d00', dark: '#e6c84f', mark: '#eab308' },
  green: { label: 'Green', light: '#2e7d32', dark: '#7ccf82', mark: '#22c55e' },
  teal: { label: 'Teal', light: '#0f766e', dark: '#4fc9bb', mark: '#14b8a6' },
  blue: { label: 'Blue', light: '#1d4ed8', dark: '#82aaff', mark: '#3b82f6' },
  purple: { label: 'Purple', light: '#7e22ce', dark: '#c79bff', mark: '#a855f7' },
  pink: { label: 'Pink', light: '#be185d', dark: '#ff8fc0', mark: '#ec4899' },
  gray: { label: 'Gray', light: '#6b7280', dark: '#9aa4b2', mark: '#94a3b8' },
};

/** The fonts and colors, in the form noteHtml takes them. */
export interface NoteLook {
  fonts: Record<string, string>;
  colors: Record<string, { light: string; dark: string; mark: string }>;
}

export const NOTE_LOOK: NoteLook = {
  fonts: Object.fromEntries(Object.entries(NOTE_FONTS).map(([k, f]) => [k, f.stack])),
  colors: Object.fromEntries(Object.entries(NOTE_COLORS).map(([k, { light, dark, mark }]) => [k, { light, dark, mark }])),
};

const own = (o: object, k: unknown): k is string => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

/** A web address as it is kept in a note, or null when it isn't one. "example.com" gets https://. */
export function cleanLink(url: string): string | null {
  const s = url.trim();
  if (!s || /\s/.test(s)) return null;
  const full = /^https?:\/\//i.test(s) ? s : /^[\w-]+(\.[\w-]+)+([:/?#]|$)|^localhost\b/i.test(s) ? `https://${s}` : null;
  if (!full || full.length > 2000) return null;
  try { new URL(full); return full.replace(/^https?/i, (m) => m.toLowerCase()); } catch { return null; }
}

function cleanSpan(raw: unknown): SpanStyle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: SpanStyle = {};
  for (const k of ['b', 'i', 'u', 's', 'code'] as const) if (r[k] === true) out[k] = true;
  if (own(NOTE_FONTS, r.font)) out.font = r.font;
  if (typeof r.size === 'number' && r.size >= MIN_SIZE && r.size <= MAX_SIZE) out.size = Math.round(r.size);
  if (own(NOTE_COLORS, r.color)) out.color = r.color;
  if (own(NOTE_COLORS, r.bg)) out.bg = r.bg;
  if (typeof r.link === 'string') { const l = cleanLink(r.link); if (l) out.link = l; }
  return Object.keys(out).length ? out : null;
}

function cleanLine(raw: unknown): LineStyle | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const out: LineStyle = {};
  if (LINE_TYPES.includes(r.t as LineType)) out.t = r.t as LineType;
  if (r.align === 'center' || r.align === 'right') out.align = r.align;
  if (typeof r.indent === 'number' && r.indent >= 1) out.indent = Math.min(MAX_INDENT, Math.floor(r.indent));
  return Object.keys(out).length ? out : null;
}

/** Checks a format read from disk, a file or the window against its text. Undefined when nothing is left. */
export function parseFormat(raw: unknown, text: string): NoteFormat | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { spans, lines } = raw as { spans?: unknown; lines?: unknown };
  const out: NoteFormat = { spans: [], lines: [] };
  let at = 0;
  for (const s of Array.isArray(spans) ? spans : []) {
    if (!Array.isArray(s) || !Number.isInteger(s[0]) || !Number.isInteger(s[1])) continue;
    const from = Math.max(at, s[0]);
    const to = Math.min(text.length, s[1]);
    const style = to > from ? cleanSpan(s[2]) : null;
    if (!style) continue;
    out.spans.push([from, to, style]);
    at = to;
  }
  const count = text.split('\n').length;
  let next = 0;
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!Array.isArray(l) || !Number.isInteger(l[0]) || l[0] < next || l[0] >= count) continue;
    const style = cleanLine(l[1]);
    if (!style) continue;
    out.lines.push([l[0], style]);
    next = l[0] + 1;
  }
  return out.spans.length || out.lines.length ? out : undefined;
}

/** The format after something other than the editor changed the text: what didn't change keeps its look. */
export function carryFormat(before: string, after: string, format: NoteFormat | undefined): NoteFormat | undefined {
  if (!format || before === after) return format;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < shorter - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const delta = after.length - before.length;
  const tailFrom = before.length - tail;
  const spans: NoteFormat['spans'] = [];
  for (const [from, to, style] of format.spans) {
    if (from < head && to > tailFrom) { spans.push([from, to + delta, style]); continue; }
    if (from < head) spans.push([from, Math.min(to, head), style]);
    if (to > tailFrom) spans.push([Math.max(from, tailFrom) + delta, to + delta, style]);
  }
  const a = before.split('\n');
  const b = after.split('\n');
  const few = Math.min(a.length, b.length);
  let top = 0;
  while (top < few && a[top] === b[top]) top++;
  let end = 0;
  while (end < few - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const lines = format.lines.flatMap(([n, style]): NoteFormat['lines'] => {
    if (n < top || a.length === b.length) return [[n, style]];
    return n >= a.length - end ? [[n + b.length - a.length, style]] : [];
  });
  return parseFormat({ spans, lines }, after);
}

/**
 * A formatted note as HTML, for exported pages and the clipboard. Everything from the note is
 * escaped or checked here, so the result is safe to put in a page whatever the format holds.
 * With `flat`, for other programs: plain colors and spacing in the elements themselves.
 *
 * The page of a locked folder runs this very function (its source is put in the page), so it must
 * not use anything from outside itself.
 */
export function noteHtml(text: string, format: { spans?: unknown; lines?: unknown }, look: NoteLook, flat: boolean): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const has = (o: object, k: unknown): k is string => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
  const pale = (hex: string) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.4 + 153).toString(16).padStart(2, '0')).join('');
  const styled = (s: string, st: SpanStyle): string => {
    let css = '';
    if (has(look.fonts, st.font)) css += `font-family:${look.fonts[st.font]};`;
    if (typeof st.size === 'number') css += `font-size:${st.size}px;`;
    if (has(look.colors, st.color)) { const c = look.colors[st.color]; css += flat ? `color:${c.light};` : `color:light-dark(${c.light},${c.dark});`; }
    if (has(look.colors, st.bg)) { const c = look.colors[st.bg]; css += `background-color:${flat ? pale(c.mark) : `${c.mark}55`};`; }
    let out = esc(s);
    if (st.code) out = `<code>${out}</code>`;
    if (st.s) out = `<s>${out}</s>`;
    if (st.u) out = `<u>${out}</u>`;
    if (st.i) out = `<i>${out}</i>`;
    if (st.b) out = `<b>${out}</b>`;
    if (css) out = `<span style="${esc(css)}">${out}</span>`;
    if (typeof st.link === 'string' && /^https?:\/\//i.test(st.link)) out = `<a href="${esc(st.link)}" rel="noreferrer">${out}</a>`;
    return out;
  };
  const spans = (Array.isArray(format.spans) ? format.spans : []) as [number, number, SpanStyle][];
  const lineStyles = new Map((Array.isArray(format.lines) ? format.lines : []) as [number, LineStyle][]);
  const tags: Record<string, string> = { h1: 'h1', h2: 'h2', h3: 'h3', quote: 'blockquote', code: 'pre' };
  const lists: string[] = [];
  let out = '';
  let at = 0;
  let next = 0;
  text.split('\n').forEach((line, n) => {
    const end = at + line.length;
    let html = '';
    let pos = at;
    while (next < spans.length && spans[next][1] <= at) next++;
    for (let k = next; k < spans.length && spans[k][0] < end; k++) {
      const from = Math.max(spans[k][0], pos);
      const to = Math.min(spans[k][1], end);
      if (to <= from) continue;
      html += esc(text.slice(pos, from)) + styled(text.slice(from, to), spans[k][2] || {});
      pos = to;
    }
    html += esc(text.slice(pos, end));
    at = end + 1;

    const st = lineStyles.get(n) || {};
    const indent = typeof st.indent === 'number' ? Math.max(0, Math.min(6, Math.floor(st.indent))) : 0;
    const check = st.t === 'todo' || st.t === 'done';
    const list = st.t === 'ol' ? 'ol' : st.t === 'ul' || check ? 'ul' : '';
    let css = st.align === 'center' || st.align === 'right' ? `text-align:${st.align};` : '';
    if (flat) css += 'white-space:pre-wrap;margin-top:0;margin-bottom:0;';
    while (lists.length > (list ? indent + 1 : 0)) out += `</${lists.pop()}>`;
    if (list) {
      if (lists.length === indent + 1 && lists[indent] !== list) out += `</${lists.pop()}>`;
      while (lists.length < indent + 1) { lists.push(list); out += `<${list}>`; }
      if (check) { css += 'list-style-type:none;'; html = `${st.t === 'done' ? '\u2611' : '\u2610'} ${html}`; }
    } else if (indent) css += `margin-left:${indent * 24}px;`;
    const tag = list ? 'li' : (has(tags, st.t) && tags[st.t]) || 'p';
    out += `<${tag}${st.t === 'done' ? ' class="done"' : ''}${css ? ` style="${css}"` : ''}>${html || '<br>'}</${tag}>`;
  });
  while (lists.length) out += `</${lists.pop()}>`;
  return out;
}

/** Looks for noteHtml's elements in an exported page, inside an element with class "rich". */
export const NOTE_PAGE_CSS = `
.rich { font: 14px/1.5 Consolas, Menlo, "DejaVu Sans Mono", monospace; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; margin-top: 10px; }
.rich p, .rich blockquote, .rich pre, .rich ul, .rich ol { margin: 0; }
.rich h1, .rich h2, .rich h3 { font-family: system-ui, sans-serif; line-height: 1.3; margin: 10px 0 4px; }
.rich h1 { font-size: 24px; } .rich h2 { font-size: 19px; } .rich h3 { font-size: 16px; }
.rich blockquote { border-left: 3px solid #8888; padding-left: 12px; opacity: .85; }
.rich pre { font: inherit; white-space: pre-wrap; background: #8882; padding: 0 10px; }
.rich code { font-family: Consolas, Menlo, "DejaVu Sans Mono", monospace; background: #8883; border-radius: 3px; padding: 0 3px; }
.rich ul, .rich ol { padding-left: 28px; }
.rich li.done { opacity: .65; }
.rich a { color: inherit; }
`;

// Tiny DOM helpers and the app's own line icons (drawn for this project).

type Attrs = Record<string, string | number | boolean | EventListener | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const PATHS: Record<string, string> = {
  connect: 'M4 12h9M10 8l4 4-4 4M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4',
  quick: 'M13 3L5 13h6l-1 8 8-10h-6l1-8z',
  plus: 'M12 5v14M5 12h14',
  folderPlus: 'M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM12 11v5M9.5 13.5h5',
  folder: 'M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
  session: 'M3 5h18v14H3zM6 9l3 3-3 3M11 15h5',
  shell: 'M4 17l6-5-6-5M12 19h8',
  chevron: 'M7 10l5 5 5-5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  reconnect: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  disconnect: 'M6 6l12 12M18 6L6 18',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  paste: 'M9 4h6v3H9zM7 5H5v15h14V5h-2',
  find: 'M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM16 16l5 5',
  sidebar: 'M3 4h18v16H3zM9 4v16',
  clone: 'M9 9h11v11H9zM5 15H4V4h11v1',
  key: 'M14 10a4 4 0 1 0-3.5 3.97L9 15.5V18H6.5v2.5H4V18l6.03-6.03A4 4 0 0 0 14 10zM16 8.5h.01',
  log: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7',
  tile: 'M4 4h7v16H4zM13 4h7v7h-7zM13 13h7v7h-7z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  unlock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.7-1.4',
  note: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  eyeOff: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM4 4l16 16',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-4',
  redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5',
  highlight: 'M14 4l6 6-8 8H8l-2-2v-4zM4 21h16',
  listBullet: 'M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01',
  listNumber: 'M10 6h11M10 12h11M10 18h11M4 4h1v5M3.5 14.5a1.2 1.2 0 1 1 2.2.8L3.5 19H6',
  listCheck: 'M12 7h9M12 17h9M3 7l2 2 4-4M3 17l2 2 4-4',
  indentMore: 'M4 5h16M11 10h9M11 14h9M4 19h16M4 9l3 3-3 3',
  indentLess: 'M4 5h16M11 10h9M11 14h9M4 19h16M7 9l-3 3 3 3',
  alignLeft: 'M4 6h16M4 10h10M4 14h16M4 18h10',
  alignCenter: 'M4 6h16M7 10h10M4 14h16M7 18h10',
  alignRight: 'M4 6h16M10 10h10M4 14h16M10 18h10',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  clearFormat: 'M7 5h12M13 5l-2 8M5 19h7M15 15l5 5M20 15l-5 5',
  format: 'M3 18l5-13 5 13M5 13.5h6M15 14.5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M21 11v7',
  noEdit: 'M4 20h4L19 9l-4-4L4 16zM3 3l18 18',
};

export function icon(name: keyof typeof PATHS | string, cls = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  if (cls) svg.setAttribute('class', cls);
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', PATHS[name] ?? '');
  svg.append(p);
  return svg;
}

export function uid(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

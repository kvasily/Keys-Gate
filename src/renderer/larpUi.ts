// LARP mode: a full-window "hacker movie" screen with made-up logs streaming past. Purely for
// show: it only draws text from shared/larp.ts and never touches a session or the network.
import { LARP_INTRO, LarpFeed } from '../shared/larp';
import { LARP_SCHEME_ID, schemeById } from '../shared/themes';
import { h } from './dom';

const MAX_LINES = 400;
let open: (() => void) | null = null;

export function startLarpMode(): void {
  if (open) return;
  const scheme = schemeById(LARP_SCHEME_ID);
  const feed = new LarpFeed();
  const screen = h('div', { class: 'larp-screen', 'data-no-i18n': true, 'aria-hidden': 'true' });
  const exit = h('button', { type: 'button', class: 'larp-exit' }, 'Exit');
  const overlay = h('div', { class: 'larp-overlay', tabindex: '-1', role: 'dialog', 'aria-label': 'LARP Mode',
    style: `background:${scheme.background};color:${scheme.foreground};font-family:${scheme.fontFamily}` },
    h('div', { class: 'larp-bar' },
      h('span', {}, 'LARP MODE'),
      h('span', { class: 'larp-note' }, 'Simulated output for fun. Nothing here is real. Press Esc to exit.'),
      exit),
    screen);

  const slow = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timer = 0;
  const tick = () => {
    const burst = slow ? 1 : 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < burst; i++) {
      const line = feed.next();
      screen.append(h('div', { class: `larp-line larp-${line.kind}` }, line.text));
    }
    while (screen.childElementCount > MAX_LINES) screen.firstElementChild!.remove();
    screen.scrollTop = screen.scrollHeight;
    timer = window.setTimeout(tick, slow ? 400 : 30 + Math.random() * 120);
  };

  // The scripted boot text is typed out first; after it the generated feed takes over for good.
  let introLine = 0, introChar = 0, current: HTMLElement | null = null;
  const intro = () => {
    if (introLine >= LARP_INTRO.length) { current = null; tick(); return; }
    const text = LARP_INTRO[introLine];
    if (!current) {
      current = h('div', { class: 'larp-line larp-intro' }, '');
      screen.append(current);
    }
    if (slow) introChar = text.length;
    else introChar = Math.min(text.length, introChar + 1 + Math.floor(Math.random() * 3));
    current.textContent = text.slice(0, introChar) || '\u00a0';
    screen.scrollTop = screen.scrollHeight;
    let wait = slow ? 300 : 12 + Math.random() * 25;
    if (introChar >= text.length) {
      introLine++; introChar = 0; current = null;
      wait = slow ? 300 : text.startsWith('>>>') ? 900 : 180 + Math.random() * 250;
    }
    timer = window.setTimeout(intro, wait);
  };

  const close = () => {
    window.clearTimeout(timer);
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    open = null;
  };
  // Keys stay here while the screen is up, so nothing is typed into a session by accident.
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
  exit.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  overlay.focus();
  open = close;
  intro();
}

export function stopLarpMode(): void {
  open?.();
}

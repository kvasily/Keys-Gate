// LARP mode: a full-window "hacker movie" screen with made-up logs streaming past. Purely for
// show: it only draws text from shared/larp.ts and never touches a session or the network.
import { LARP_INTRO, LARP_SPEEDS, LarpFeed, larpSpeed, larpTiming, type LarpSpeed } from '../shared/larp';
import { LARP_SCHEME_ID, schemeById } from '../shared/themes';
import { h } from './dom';

const MAX_LINES = 400;
let open: (() => void) | null = null;
let speed: LarpSpeed = 'normal';
let showSpeed: (() => void) | null = null;
let speedChanged: ((s: LarpSpeed) => void) | null = null;

const SPEED_LABEL: Record<LarpSpeed, string> = { slow: 'Slow', normal: 'Normal', fast: 'Fast' };

/** Change the speed, also while the screen is up. */
export function setLarpSpeed(next: LarpSpeed): void {
  speed = larpSpeed(next);
  showSpeed?.();
}

/**
 * Opens the screen at a speed. While it is up, 1, 2 and 3 pick slow, normal and fast;
 * onSpeed hears about it so the choice can be remembered.
 */
export function startLarpMode(initial: LarpSpeed = speed, onSpeed?: (s: LarpSpeed) => void): void {
  if (open) return;
  speed = larpSpeed(initial);
  speedChanged = onSpeed ?? null;
  const scheme = schemeById(LARP_SCHEME_ID);
  const feed = new LarpFeed();
  const screen = h('div', { class: 'larp-screen', 'data-no-i18n': true, 'aria-hidden': 'true' });
  const speedButtons = LARP_SPEEDS.map((sp, i) => {
    const b = h('button', { type: 'button', class: 'larp-speed-btn', title: `${i + 1}` }, SPEED_LABEL[sp]);
    b.addEventListener('click', () => pick(sp));
    return b;
  });
  const speedBox = h('span', { class: 'larp-speed', role: 'group', 'aria-label': 'Speed' }, h('span', {}, 'Speed'), ...speedButtons);
  showSpeed = () => LARP_SPEEDS.forEach((sp, i) => {
    speedButtons[i].classList.toggle('active', sp === speed);
    speedButtons[i].setAttribute('aria-pressed', String(sp === speed));
  });
  showSpeed();
  const pick = (sp: LarpSpeed) => {
    if (sp === speed) return;
    setLarpSpeed(sp);
    speedChanged?.(sp);
  };
  const exit = h('button', { type: 'button', class: 'larp-exit' }, 'Exit');
  const overlay = h('div', { class: 'larp-overlay', tabindex: '-1', role: 'dialog', 'aria-label': 'LARP Mode',
    style: `background:${scheme.background};color:${scheme.foreground};font-family:${scheme.fontFamily}` },
    h('div', { class: 'larp-bar' },
      h('span', {}, 'LARP MODE'),
      h('span', { class: 'larp-note' }, 'Simulated output for fun. Nothing here is real. Press Esc to exit.'),
      speedBox,
      exit),
    screen);

  // Reduced motion always gets the slow pace.
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const timing = () => larpTiming(reduced ? 'slow' : speed);
  let timer = 0;
  const tick = () => {
    const t = timing();
    const burst = 1 + Math.floor(Math.random() * t.burst);
    for (let i = 0; i < burst; i++) {
      const line = feed.next();
      screen.append(h('div', { class: `larp-line larp-${line.kind}` }, line.text));
    }
    while (screen.childElementCount > MAX_LINES) screen.firstElementChild!.remove();
    screen.scrollTop = screen.scrollHeight;
    timer = window.setTimeout(tick, t.lineDelay + Math.random() * t.lineJitter);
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
    const t = timing();
    if (reduced) introChar = text.length;
    else introChar = Math.min(text.length, introChar + 1 + Math.floor(Math.random() * 3));
    current.textContent = text.slice(0, introChar) || '\u00a0';
    screen.scrollTop = screen.scrollHeight;
    let wait = reduced ? 300 : t.charDelay + Math.random() * t.charJitter;
    if (introChar >= text.length) {
      introLine++; introChar = 0; current = null;
      const pause = t.charDelay * 12;
      wait = reduced ? 300 : text.startsWith('>>>') ? pause * 6 : pause + Math.random() * pause * 1.5;
    }
    timer = window.setTimeout(intro, wait);
  };

  const close = () => {
    window.clearTimeout(timer);
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    open = null;
    showSpeed = null;
    speedChanged = null;
  };
  // Keys stay here while the screen is up, so nothing is typed into a session by accident.
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    const n = ['1', '2', '3'].indexOf(e.key);
    if (n >= 0 && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); pick(LARP_SPEEDS[n]); }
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

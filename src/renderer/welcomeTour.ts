// The welcome tour: a few cards that point at parts of the window and say what they are for. It
// starts by itself the first time the app runs, and again from Help > Welcome Tour. Every card has
// Back, Next and Skip Tour; cards that ask the user to try something also have Skip Step, and move
// on by themselves once it is done. The tour does not block the window: everything stays clickable.
import { h } from './dom';

/** True when this window's storage was empty before anything ran: a brand-new user. */
const FIRST_RUN = (() => { try { return localStorage.length === 0; } catch { return false; } })();
const DONE_KEY = 'welcome-tour-done';

/** True the first time the app runs on this computer (nothing stored yet). */
export function isFirstRun(): boolean { return FIRST_RUN; }

export interface TourStep {
  title: string;
  text: string;
  /** CSS selector of the part to point at; the card is centered when it is missing or hidden. */
  target?: string;
  /** Asks the user to try something; the tour moves on when `done()` turns true. */
  tryIt?: { text: string; done: () => boolean };
}

export const TOUR_STEPS: TourStep[] = [
  {
    title: 'Welcome to Key’s Gate',
    text: 'Key’s Gate connects you to servers, routers and switches over SSH, Telnet, serial and more, and opens shells on this computer. This short tour shows the main parts of the window. Use Next and Back to move through it, or Skip Tour to close it; Help > Welcome Tour brings it back.',
  },
  {
    title: 'The toolbar',
    target: '#toolbar',
    text: 'The commands you use most. Point at any button to see what it does and its keyboard shortcut. You can choose which buttons show in Tools > Customize Menus and Toolbar.',
  },
  {
    title: 'Quick Connect',
    target: '#toolbar .tb-btn[data-tour="quick"]',
    text: 'Connects to a host without saving it first: type user@host, pick the protocol and go. Tick Save session if you want to keep it. The box next to the Local button does the same: type user@host or a saved session’s name and press Enter.',
  },
  {
    title: 'Saved sessions',
    target: '#session-manager',
    text: 'Your saved connections, in folders. Use + to add one, double-click to connect, right-click for more. The button at the left of the toolbar (Alt+M) shows or hides this list.',
  },
  {
    title: 'Shells on this computer',
    target: '#toolbar .tb-btn[data-tour="local"]',
    text: 'Local opens a shell on this computer in a tab. The arrow next to it lists every shell found, such as PowerShell, Git Bash and WSL, and chooses which one Local opens.',
    tryIt: { text: 'Try it: click Local now. The tour goes on once the tab is open.', done: () => !!document.querySelector('#tabbar .tab') },
  },
  {
    title: 'Tabs and the terminal',
    target: '#workspace',
    text: 'Each connection opens in a tab. Right-click a tab or the terminal for more, drag tabs to reorder them, and use Layout to see several at once. Select text to copy it; right-click or Ctrl+Shift+V pastes.',
  },
  {
    title: 'Working with a connection',
    target: '#toolbar .tb-btn[data-tour="reconnect"]',
    text: 'Reconnect, Disconnect and Clone act on the tab in front. SFTP opens a file browser for an SSH session, Log saves everything the session shows to a file, and Keys manages your SSH keys.',
  },
  {
    title: 'Highlight words',
    target: '#quick-highlight',
    text: 'Type a word here to color it everywhere it appears in the terminal, such as error or down. Tools > Keyword Highlighting keeps a list for good.',
  },
  {
    title: 'Button bar',
    target: '#buttonbar',
    text: 'Buttons that send text you use often, such as a command, to the session in front. Add one with the + button here.',
  },
  {
    title: 'Status bar',
    target: '#statusbar',
    text: 'Shows the state of the tab in front: protocol, terminal type, encryption, cursor position, size and how long it has been connected.',
  },
  {
    title: 'Menus and help',
    text: 'The menus hold everything else: File for sessions, import and export; Transfer for sending and receiving files; Tools for the key manager, password vault, scripts, settings and extensions (add-ons such as Cisco IOS and Linux help, which show in a panel beside the terminal). Help > Search Help (Ctrl+Shift+/) finds any command or option by a word.',
  },
  {
    title: 'You’re all set',
    text: 'That’s the tour. Start with Quick Connect or Local, and point at anything you are not sure about: most buttons and options explain themselves. Help > Welcome Tour shows this tour again.',
  },
];

let open: { close: () => void } | null = null;

/** Whether to start the tour by itself: a new user who has not seen it. */
export function shouldOfferTour(): boolean {
  try {
    if (localStorage.getItem(DONE_KEY)) return false;
    if (!FIRST_RUN) { localStorage.setItem(DONE_KEY, 'existing'); return false; }
  } catch { return false; }
  return true;
}

function visible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.hidden || el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
}

export function startWelcomeTour(steps: TourStep[] = TOUR_STEPS): void {
  open?.close();
  let index = 0;
  const spot = h('div', { class: 'tour-spot' });
  const shade = h('div', { class: 'tour-shade' });
  const card = h('div', { class: 'tour-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'tour-title' });
  const root = h('div', { class: 'tour-root' }, shade, spot, card);
  document.body.append(root);

  const finish = (how: 'done' | 'skipped') => {
    try { localStorage.setItem(DONE_KEY, how); } catch { /* still closes */ }
    close();
  };
  const go = (i: number) => { index = Math.max(0, Math.min(steps.length - 1, i)); render(); };

  function place(): void {
    const step = steps[index];
    const target = step.target ? document.querySelector(step.target) : null;
    const show = visible(target);
    root.classList.toggle('tour-centered', !show);
    if (!show) { spot.hidden = true; shade.hidden = false; card.style.left = card.style.top = ''; return; }
    spot.hidden = false;
    shade.hidden = true;
    const r = target.getBoundingClientRect();
    const pad = 4;
    Object.assign(spot.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    // The card goes below the part, or above it when there is no room, or beside a tall part.
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.min(Math.max(8, r.left), vw - cw - 8);
    let top = r.bottom + 12;
    if (top + ch > vh - 8) top = r.top - ch - 12;
    if (top < 8) {
      top = Math.min(Math.max(8, r.top), vh - ch - 8);
      left = r.right + 12 + cw < vw ? r.right + 12 : Math.max(8, r.left - cw - 12);
    }
    Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
  }

  function render(): void {
    const step = steps[index];
    const last = index === steps.length - 1;
    const trying = step.tryIt && !step.tryIt.done();
    const back = index === 0 ? null : h('button', { type: 'button', class: 'btn', onclick: () => go(index - 1) }, 'Back');
    const next = h('button', { type: 'button', class: 'btn primary', onclick: () => (last ? finish('done') : go(index + 1)) }, last ? 'Finish' : index === 0 ? 'Start Tour' : 'Next');
    const skipStep = trying ? h('button', { type: 'button', class: 'btn', title: 'Go on without doing this step', onclick: () => go(index + 1) }, 'Skip Step') : null;
    card.replaceChildren(...([
      h('div', { class: 'tour-head' },
        h('span', { class: 'tour-count muted small', 'data-no-i18n': true }, `${index + 1} / ${steps.length}`),
        h('button', { type: 'button', class: 'icon-btn', title: 'Skip Tour', 'aria-label': 'Skip Tour', onclick: () => finish('skipped') }, '×')),
      h('h2', { id: 'tour-title', class: 'tour-title' }, step.title),
      h('p', { class: 'tour-text' }, step.text),
      trying ? h('p', { class: 'tour-try' }, step.tryIt!.text) : null,
      h('div', { class: 'tour-dots', 'aria-hidden': 'true' }, ...steps.map((_, i) => h('span', { class: `tour-dot${i === index ? ' on' : ''}${i < index ? ' seen' : ''}` }))),
      h('div', { class: 'tour-foot' },
        last ? h('span', {}) : h('button', { type: 'button', class: 'btn tour-skip', onclick: () => finish('skipped') }, 'Skip Tour'),
        h('span', { class: 'tour-nav' }, back, skipStep, trying ? null : next)),
    ] as (HTMLElement | null)[]).filter((x): x is HTMLElement => !!x));
    place();
    requestAnimationFrame(place);
    (trying ? skipStep : next)?.focus({ preventScroll: true });
  }

  // Follow the window as it changes: a resize, a pane opening, a try-it step being done.
  const tick = window.setInterval(() => {
    const step = steps[index];
    if (step.tryIt?.done() && card.querySelector('.tour-try')) { go(index + 1); return; }
    place();
  }, 300);
  const onResize = () => place();
  const onKey = (e: KeyboardEvent) => {
    if (!card.contains(document.activeElement)) return; // keys typed in the terminal stay there
    if (e.key === 'Escape') { e.preventDefault(); finish('skipped'); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (index < steps.length - 1) go(index + 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); go(index - 1); }
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKey, true);

  function close(): void {
    window.clearInterval(tick);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKey, true);
    root.remove();
    open = null;
  }
  open = { close };
  render();
}

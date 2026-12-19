// Two questions about how the window looks:
// - the first time the app runs, light or dark (before the extension offer and the welcome tour);
// - when the Linux extension is installed, whether to switch the terminal to the "new to Linux"
//   look (the Terminal Guide scheme, which follows light or dark mode and has a color key).
// Each is asked once; Tools > Appearance changes both later.
import { forMode, GUIDE_SCHEME_ID, legendColor, schemeById, type ColorScheme } from '../shared/themes';
import { modal } from './dialogs';
import { h } from './dom';

const LOOK_KEY = 'look-choice-done';
const LINUX_KEY = 'linux-look-offered';

/** Whether to ask light or dark: a brand-new user who has not been asked yet. */
export function shouldAskLook(firstRun: boolean): boolean {
  try {
    if (localStorage.getItem(LOOK_KEY)) return false;
    if (!firstRun) { localStorage.setItem(LOOK_KEY, 'existing'); return false; }
  } catch { return false; }
  return true;
}

/** Whether to offer the new-to-Linux look: not offered before, and not already in use. */
export function shouldOfferLinuxLook(currentScheme: string): boolean {
  try {
    if (localStorage.getItem(LINUX_KEY)) return false;
  } catch { return false; }
  return currentScheme !== GUIDE_SCHEME_ID;
}

/** A small picture of the window in a mode, drawn with plain elements. */
function miniWindow(mode: 'dark' | 'light', s: ColorScheme): HTMLElement {
  const line = (...parts: [string, string][]) => h('div', {}, ...parts.map(([c, t]) => h('span', { style: `color:${c}` }, t)));
  return h('div', { class: `look-mini look-${mode}`, 'aria-hidden': 'true', 'data-no-i18n': true },
    h('div', { class: 'look-bar' }, h('span'), h('span'), h('span')),
    h('div', { class: 'look-main' },
      h('div', { class: 'look-side' }, h('span'), h('span'), h('span')),
      h('div', { class: 'look-term', style: `background:${s.background};color:${s.foreground}` },
        line([s.ansi[10], 'you@server'], [s.foreground, ':'], [s.ansi[12], '~'], [s.foreground, '$ ls']),
        line([s.ansi[12], 'docs  '], [s.ansi[10], 'run.sh  '], [s.ansi[14], 'link']),
        line([s.ansi[10], 'you@server'], [s.foreground, ':'], [s.ansi[12], '~'], [s.foreground, '$ '], [s.cursor, '█']))));
}

/** First run: asks for a light or dark window. Resolves 'dark' when closed without a choice. */
export function chooseLookDialog(): Promise<'dark' | 'light'> {
  try { localStorage.setItem(LOOK_KEY, 'shown'); } catch { /* asked again next time */ }
  return modal<'dark' | 'light'>((done) => {
    const card = (mode: 'dark' | 'light', title: string, scheme: string) =>
      h('button', { type: 'button', class: `look-card look-card-${mode}`, onclick: () => done(mode), ...(mode === 'dark' ? { autofocus: true } : {}) },
        miniWindow(mode, schemeById(scheme)),
        h('strong', {}, title));
    return [
      h('div', { class: 'dlg-title' }, 'Welcome to Key’s Gate'),
      h('div', { class: 'dlg-body look-choice' },
        h('p', {}, 'How would you like the app to look?'),
        h('div', { class: 'look-cards' }, card('dark', 'Dark', 'slate'), card('light', 'Light', 'paper')),
        h('p', { class: 'muted small' }, 'You can change this, the terminal colors and the brightness any time in Tools > Appearance.')),
    ];
  }, 'dark');
}

/** After the Linux extension is installed: offers the new-to-Linux look. True when the user takes it. */
export function linuxLookDialog(appLight: boolean): Promise<boolean> {
  try { localStorage.setItem(LINUX_KEY, 'shown'); } catch { /* offered again next time */ }
  const s = forMode(schemeById(GUIDE_SCHEME_ID), appLight);
  return modal<boolean>((done) => [
    h('div', { class: 'dlg-title' }, 'Try the New to Linux Look?'),
    h('div', { class: 'dlg-body look-choice' },
      h('p', {}, 'The Linux extension is installed. Key’s Gate also has a terminal look made for people new to Linux: each part of the prompt and of file lists gets its own clear color, and a color key under the terminal says what each color means.'),
      miniWindow(appLight ? 'light' : 'dark', s),
      h('div', { class: 'look-legend' }, ...(s.legend ?? []).slice(0, 5).map((e) =>
        h('span', { class: 'ck-item' }, h('span', { class: 'ck-swatch', style: `background:${legendColor(s, e)}` }), e.label))),
      h('p', { class: 'muted small' }, appLight
        ? 'It has a light and a dark version and follows the app. You are in light mode, so you get the light one.'
        : 'It has a light and a dark version and follows the app. You are in dark mode, so you get the dark one.'),
      h('p', { class: 'muted small' }, 'You can switch back any time in Tools > Appearance.')),
    h('div', { class: 'dlg-foot' },
      h('button', { class: 'btn', onclick: () => done(false) }, 'No, Thanks'),
      h('button', { class: 'btn primary', autofocus: true, onclick: () => done(true) }, 'Use the New to Linux Look')),
  ], false);
}

// The two update questions shown in the window: "a new version is available" (No at the bottom
// left, Yes at the bottom right, current → new version underneath), and the first-start choice to
// check for updates automatically (on unless the user turns it off).
import { modal } from './dialogs';
import { h } from './dom';

/** Asks whether to upgrade; true for Yes. Escape and closing the dialog mean No. */
export function updateOfferDialog(offer: { current: string; next: string }): Promise<boolean> {
  return modal<boolean>((done) => [
    h('div', { class: 'dlg-body update-offer' },
      h('p', { class: 'update-offer-question' }, 'There is a new version available, do you want to upgrade?'),
      h('p', { class: 'update-offer-versions', 'data-no-i18n': true },
        h('span', { class: 'muted' }, offer.current), ' → ', h('strong', {}, offer.next))),
    h('div', { class: 'dlg-foot' },
      h('button', { class: 'btn left', onclick: () => done(false) }, 'No'),
      h('button', { class: 'btn primary', autofocus: true, onclick: () => done(true) }, 'Yes')),
  ], false);
}

/**
 * The first start, when no installer asked: check for updates automatically? The switch starts
 * on. Resolves to the choice; closing the dialog keeps it on.
 */
export function firstRunUpdatesDialog(): Promise<boolean> {
  return modal<boolean>((done) => {
    const box = h('input', { type: 'checkbox', class: 'switch', checked: true });
    return [
      h('div', { class: 'dlg-title' }, 'Updates'),
      h('div', { class: 'dlg-body' },
        h('label', { class: 'update-first-run' }, box, h('span', {}, 'Check for updates automatically when the app starts')),
        h('p', { class: 'muted small' }, 'Nothing is downloaded without asking. Without an internet connection the check is skipped quietly. You can change this later in Tools > Terminal Options.')),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn primary', autofocus: true, onclick: () => done(box.checked) }, 'Continue')),
    ];
  }, true);
}

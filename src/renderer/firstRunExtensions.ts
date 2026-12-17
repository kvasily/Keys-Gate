// The first time the app runs, it offers the optional extensions attached to the latest release.
// Every one starts switched off: nothing is installed unless the user turns it on and confirms.
// Tools > Extensions installs them later too, so Not Now loses nothing.
import type { InstalledExtension, StagedExtension } from '../shared/extensions';
import { modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

const OFFER_KEY = 'extension-offer-done';

/** Whether to show the offer: a brand-new user who has not seen it yet. */
export function shouldOfferExtensions(firstRun: boolean): boolean {
  try {
    if (localStorage.getItem(OFFER_KEY)) return false;
    if (!firstRun) { localStorage.setItem(OFFER_KEY, 'existing'); return false; }
  } catch { return false; }
  return true;
}

/** The extensions worth offering: valid files that are not installed already. */
export function offerable(items: StagedExtension[]): StagedExtension[] {
  return items.filter((s) => s.token && s.manifest && !s.installed);
}

export function firstRunExtensionsDialog(onLoad: (ext: InstalledExtension) => void): Promise<void> {
  const api = window.kg;
  try { localStorage.setItem(OFFER_KEY, 'shown'); } catch { /* offered again next time */ }
  let items: StagedExtension[] = [];
  let finished = false;
  return modal<void>((done) => {
    const close = () => {
      if (!finished) for (const s of items) if (s.token) void api.discardExtension(s.token);
      done();
    };
    const list = h('div', { class: 'ext-list ext-offer-list' }, h('p', { class: 'muted' }, 'Looking for extensions…'));
    const note = h('p', { class: 'muted small ext-offer-note' });
    const installBtn = h('button', { class: 'btn primary', disabled: true }, 'Install Selected');
    const laterBtn = h('button', { class: 'btn', onclick: close }, 'Not Now');
    const boxes: { s: StagedExtension; box: HTMLInputElement }[] = [];
    const sync = () => { installBtn.disabled = !boxes.some((b) => b.box.checked); };

    void api.extensionCatalog().then((r) => {
      if (!r.ok) {
        list.replaceChildren(h('p', { class: 'error' }, tr(r.error), r.detail ? h('span', { 'data-no-i18n': true }, ` (${r.detail})`) : null));
        installBtn.hidden = true;
        laterBtn.textContent = tr('Close');
        note.textContent = tr('You can add extensions later from Tools > Extensions.');
        return;
      }
      items = r.items;
      const offer = offerable(items);
      if (!offer.length) {
        list.replaceChildren(h('p', { class: 'muted' }, 'No extensions are available right now.'));
        installBtn.hidden = true;
        laterBtn.textContent = tr('Close');
        note.textContent = tr('You can add extensions later from Tools > Extensions.');
        return;
      }
      list.replaceChildren(...offer.map((s) => {
        const box = h('input', { type: 'checkbox', class: 'switch' });
        box.checked = false;
        box.setAttribute('aria-label', s.manifest!.name);
        box.addEventListener('change', sync);
        boxes.push({ s, box });
        return h('label', { class: 'ext-row ext-offer-row' }, box,
          h('span', { class: 'ext-offer-text' },
            h('span', {}, h('span', { class: 'ext-name', 'data-no-i18n': true }, s.manifest!.name), ' ',
              h('span', { class: 'muted small', 'data-no-i18n': true }, s.manifest!.version)),
            s.manifest!.description ? h('span', { class: 'muted small', 'data-no-i18n': true }, s.manifest!.description) : null));
      }));
      note.textContent = tr('All are off. Turn on the ones you want; you can add or remove extensions later from Tools > Extensions.');
      sync();
    });

    installBtn.addEventListener('click', async () => {
      const picked = boxes.filter((b) => b.box.checked);
      if (!picked.length) return;
      installBtn.disabled = true;
      laterBtn.disabled = true;
      boxes.forEach((b) => { b.box.disabled = true; });
      note.textContent = tr('Installing…');
      const failed: string[] = [];
      for (const { s } of picked) {
        const r = await api.installExtension(s.token!);
        if (!r.ok) { failed.push(`${s.manifest!.name}: ${r.error}`); continue; }
        if (r.load) {
          const { extensions } = await api.listExtensions();
          const info = extensions.find((x) => x.manifest.id === r.manifest.id);
          if (info) onLoad(info);
        }
      }
      for (const b of boxes) if (!b.box.checked && b.s.token) void api.discardExtension(b.s.token);
      finished = true;
      if (!failed.length) { done(); return; }
      note.textContent = `${tr('Some extensions could not be installed:')} ${failed.join('; ')}`;
      laterBtn.textContent = tr('Close');
      laterBtn.disabled = false;
    });

    return [
      h('div', { class: 'dlg-title' }, 'Add Extensions?'),
      h('div', { class: 'dlg-body ext-offer' },
        h('p', {}, 'Key’s Gate can add optional extensions, such as help for router and switch commands. Choose any you want to install now.'),
        list,
        note),
      h('div', { class: 'dlg-foot' }, laterBtn, installBtn),
    ];
  }, undefined);
}

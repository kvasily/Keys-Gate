// Tools > Extensions: what is installed, install from a .kgext file, and remove.
import type { InstalledExtension } from '../shared/extensions';
import { alertDialog, confirmDialog, modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

/** Where extension files are published for download. */
export const EXTENSIONS_URL = 'https://github.com/kvasily/Keys-Gate/releases';

export function extensionsDialog(onLoad: (ext: InstalledExtension) => void): Promise<void> {
  const api = window.kg;
  return modal<void>((done) => {
    const list = h('div', { class: 'ext-list' });
    const note = h('p', { class: 'muted small' });
    const installBtn = h('button', { class: 'btn' }, 'Install from File...');

    const render = async () => {
      const { extensions, blocked } = await api.listExtensions();
      installBtn.disabled = blocked;
      note.textContent = blocked ? tr('Extensions are turned off by your administrator.') : '';
      if (!extensions.length) {
        list.replaceChildren(h('p', { class: 'muted' }, 'No extensions installed. Download one from the releases page, then choose Install from File.'));
        return;
      }
      list.replaceChildren(...extensions.map((x) => {
        const m = x.manifest;
        const status = blocked ? 'Turned off by your administrator' : x.enabled ? 'Running' : 'Restart the app to start this version';
        const remove = h('button', { class: 'btn danger' }, 'Remove');
        remove.addEventListener('click', async () => {
          if (!(await confirmDialog('Remove Extension', `${tr('Remove')} "${m.name}"? ${tr('Its menu commands go away now; the rest stops when you restart the app.')}`, 'Remove', true))) return;
          await api.removeExtension(m.id);
          void render();
        });
        return h('div', { class: 'ext-row' },
          h('div', {},
            h('div', { class: 'ext-name' }, h('span', { 'data-no-i18n': true }, m.name), ' ', h('span', { class: 'muted small', 'data-no-i18n': true }, m.version)),
            h('div', { class: 'small' }, m.description ? tr(m.description) : ''),
            h('div', { class: 'muted small' }, status)),
          remove);
      }));
    };

    installBtn.addEventListener('click', async () => {
      const picked = await api.pickExtension();
      if (!picked) return;
      if ('error' in picked) return void alertDialog('Install Extension', picked.error);
      const m = picked.manifest;
      const what = picked.replaces ? `${tr('Update')} "${m.name}" ${picked.replaces} → ${m.version}?` : `${tr('Install')} "${m.name}" ${m.version}?`;
      const by = m.author ? `\n${tr('From')}: ${m.author}` : '';
      const ok = await confirmDialog('Install Extension',
        `${what}${by}\n\n${m.description ? tr(m.description) : ''}\n\n${tr('An extension runs inside the app with the same access as the app, including your open sessions. Only install extensions from a source you trust.')}`,
        picked.replaces ? 'Update' : 'Install');
      if (!ok) return;
      const r = await api.installExtension(picked.token);
      if (!r.ok) return void alertDialog('Install Extension', r.error);
      if (r.load) {
        const { extensions } = await api.listExtensions();
        const info = extensions.find((x) => x.manifest.id === r.manifest.id);
        if (info) onLoad(info);
      }
      void render();
    });

    void render();
    return [
      h('div', { class: 'dlg-title' }, 'Extensions'),
      h('div', { class: 'dlg-body ext-dialog' },
        h('p', {}, 'Extensions add optional features, such as help for configuring network equipment. They are not part of the app: download a .kgext file and install it here.'),
        list, note),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => window.open(EXTENSIONS_URL) }, 'Get Extensions'),
        installBtn,
        h('button', { class: 'btn primary', onclick: () => done() }, 'Close')),
    ];
  }, undefined);
}

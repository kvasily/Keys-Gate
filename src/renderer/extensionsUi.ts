// Tools > Extensions: what is installed, files waiting to be installed, and remove.
// Everything happens inside this one dialog: dialogs are shown one at a time, so a
// confirmation opened from here would only appear after this dialog closed.
import { EXTENSION_FILE_EXT, mergeStaged, type ExtensionUpdateOffer, type InstalledExtension, type StagedExtension } from '../shared/extensions';
import { modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

/** Where extension files are published for download. */
export const EXTENSIONS_URL = 'https://github.com/kvasily/Keys-Gate/releases';

export function extensionsDialog(onLoad: (ext: InstalledExtension) => void): Promise<void> {
  const api = window.kg;
  let staged: StagedExtension[] = [];
  let blocked = false;
  let busy = false;
  // Extensions attached to the latest release, downloaded when the dialog opens.
  let available: StagedExtension[] | null = null;
  let availableError = '';
  let installedVersions = new Map<string, string>();
  return modal<void>((done) => {
    const list = h('div', { class: 'ext-list' });
    const availableList = h('div', { class: 'ext-list ext-available' }, h('p', { class: 'muted small' }, 'Looking for extensions…'));
    const waiting = h('div', { class: 'ext-list' });
    const waitingBox = h('div', { class: 'ext-waiting' });
    const note = h('p', { class: 'muted small' });
    const status = h('p', { class: 'small ext-status', role: 'status' });
    const addBtn = h('button', { class: 'btn' }, 'Install from File...');
    const installBtn = h('button', { class: 'btn primary' }, 'Install');
    const body = h('div', { class: 'dlg-body ext-dialog' });

    const say = (text: string, error = false) => {
      status.textContent = text;
      status.classList.toggle('error', error);
    };

    const renderInstalled = async () => {
      const r = await api.listExtensions();
      blocked = r.blocked;
      installedVersions = new Map(r.extensions.map((x) => [x.manifest.id, x.manifest.version]));
      addBtn.disabled = blocked;
      note.textContent = blocked ? tr('Extensions are turned off by your administrator.') : '';
      if (!r.extensions.length) {
        list.replaceChildren(h('p', { class: 'muted' }, 'No extensions installed. Install one from the Available list below, or from a .kgext file.'));
        return;
      }
      list.replaceChildren(...r.extensions.map((x) => {
        const m = x.manifest;
        const state = blocked ? 'Turned off by your administrator' : x.enabled ? 'Running' : 'Restart the app to start this version';
        const actions = h('div', { class: 'ext-actions' });
        const removeBtn = h('button', { class: 'btn danger' }, 'Remove');
        // Removing asks again in the row itself, not in a second dialog.
        removeBtn.addEventListener('click', () => {
          const cancel = h('button', { class: 'btn' }, 'Cancel');
          const confirm = h('button', { class: 'btn danger' }, 'Remove');
          cancel.addEventListener('click', () => actions.replaceChildren(removeBtn));
          confirm.addEventListener('click', async () => {
            await api.removeExtension(m.id);
            say(`${tr('Removed')} "${m.name}". ${tr('Its menu commands go away now; the rest stops when you restart the app.')}`);
            void renderInstalled();
          });
          actions.replaceChildren(h('span', { class: 'small' }, 'Remove this extension?'), cancel, confirm);
          confirm.focus();
        });
        actions.append(removeBtn);
        return h('div', { class: 'ext-row' },
          h('div', {},
            h('div', { class: 'ext-name' }, h('span', { 'data-no-i18n': true }, m.name), ' ', h('span', { class: 'muted small', 'data-no-i18n': true }, m.version)),
            h('div', { class: 'small' }, m.description ? tr(m.description) : ''),
            h('div', { class: 'muted small' }, state)),
          actions);
      }));
    };

    const renderWaiting = () => {
      const ready = staged.filter((s) => s.token).length;
      installBtn.textContent = ready > 1 ? `${tr('Install')} (${ready})` : tr('Install');
      installBtn.disabled = !ready || blocked || busy;
      installBtn.hidden = !staged.length;
      waitingBox.hidden = !staged.length;
      waiting.replaceChildren(...staged.map((s) => {
        const remove = h('button', { class: 'btn', title: tr('Take this file off the list. Nothing is installed or deleted.') }, 'Remove');
        remove.addEventListener('click', () => {
          staged = staged.filter((x) => x !== s);
          if (s.token) void api.discardExtension(s.token);
          renderWaiting();
        });
        const m = s.manifest;
        if (!m) {
          return h('div', { class: 'ext-row ext-bad' },
            h('div', {},
              h('div', { class: 'ext-name', 'data-no-i18n': true }, s.file),
              h('div', { class: 'small error' }, tr(s.error ?? 'This is not an extension file.'))),
            remove);
        }
        const what = !s.installed ? tr('New')
          : s.installed === m.version ? `${tr('Already installed')}: ${tr('installs again')}`
          : `${tr('Update')} ${s.installed} → ${m.version}`;
        return h('div', { class: 'ext-row' },
          h('div', {},
            h('div', { class: 'ext-name' }, h('span', { 'data-no-i18n': true }, m.name), ' ', h('span', { class: 'muted small', 'data-no-i18n': true }, m.version)),
            h('div', { class: 'small' }, m.description ? tr(m.description) : ''),
            h('div', { class: 'muted small' },
              h('span', { 'data-no-i18n': true }, s.file), ' · ', what,
              m.author ? h('span', {}, ` · ${tr('From')}: `, h('span', { 'data-no-i18n': true }, m.author)) : '')),
          remove);
      }));
    };

    const renderAvailable = () => {
      if (blocked) { availableList.replaceChildren(h('p', { class: 'muted small' }, 'Turned off by your administrator')); return; }
      if (available === null) {
        if (availableError) availableList.replaceChildren(h('p', { class: 'small error' }, tr(availableError)));
        return;
      }
      // Every extension of the latest release is listed; the ones already installed say so.
      const shown = available.filter((s) => s.token && s.manifest);
      if (!shown.length) {
        availableList.replaceChildren(h('p', { class: 'muted small' }, 'No extensions are available right now.'));
        return;
      }
      availableList.replaceChildren(...shown.map((s) => {
        const m = s.manifest!;
        const have = installedVersions.get(m.id);
        const current = have === m.version;
        const get = h('button', { class: current ? 'btn' : 'btn primary' }, current ? 'Installed' : have ? 'Update' : 'Install');
        get.disabled = busy || current;
        get.addEventListener('click', async () => {
          busy = true;
          get.disabled = true;
          say(tr('Installing…'));
          const r = await api.installExtension(s.token!);
          busy = false;
          if (!r.ok) { say(`${m.name}: ${r.error}`, true); get.disabled = false; return; }
          if (r.load) {
            const { extensions } = await api.listExtensions();
            const info = extensions.find((x) => x.manifest.id === r.manifest.id);
            if (info) onLoad(info);
          }
          say(`${tr('Installed')}: ${m.name}`);
          await renderInstalled();
          renderAvailable();
          renderWaiting();
        });
        return h('div', { class: 'ext-row' },
          h('div', {},
            h('div', { class: 'ext-name' }, h('span', { 'data-no-i18n': true }, m.name), ' ', h('span', { class: 'muted small', 'data-no-i18n': true }, m.version)),
            h('div', { class: 'small' }, m.description ? tr(m.description) : ''),
            have && !current ? h('div', { class: 'muted small' }, `${tr('Update')} ${have} → ${m.version}`) : null),
          get);
      }));
    };

    const add = (files: StagedExtension[]) => {
      if (!files.length) return;
      const merged = mergeStaged(staged, files);
      for (const t of merged.dropped) void api.discardExtension(t);
      staged = merged.list;
      say('');
      renderWaiting();
    };

    addBtn.addEventListener('click', async () => add(await api.pickExtension()));

    // Files can also be dropped anywhere on the dialog.
    body.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files') || blocked) return;
      e.preventDefault();
      body.classList.add('drop');
    });
    body.addEventListener('dragleave', (e) => { if (e.target === body) body.classList.remove('drop'); });
    body.addEventListener('drop', async (e) => {
      e.preventDefault();
      body.classList.remove('drop');
      const files = [...(e.dataTransfer?.files ?? [])];
      const out: StagedExtension[] = [];
      for (const f of files) {
        if (!f.name.toLowerCase().endsWith(`.${EXTENSION_FILE_EXT}`)) out.push({ file: f.name, error: 'This is not an extension file.' });
        else out.push(await api.stageExtension(f.name, await f.text()));
      }
      add(out);
    });

    installBtn.addEventListener('click', async () => {
      busy = true;
      renderWaiting();
      const installed: string[] = [];
      const failed: StagedExtension[] = [];
      for (const s of staged) {
        if (!s.token) { failed.push(s); continue; }
        const r = await api.installExtension(s.token);
        if (!r.ok) { failed.push({ file: s.file, error: r.error }); continue; }
        installed.push(r.manifest.name);
        if (r.load) {
          const { extensions } = await api.listExtensions();
          const info = extensions.find((x) => x.manifest.id === r.manifest.id);
          if (info) onLoad(info);
        }
      }
      staged = failed;
      busy = false;
      renderWaiting();
      await renderInstalled();
      if (installed.length) say(`${tr('Installed')}: ${installed.join(', ')}`);
      else if (failed.length) say(tr('Nothing was installed.'), true);
    });

    waitingBox.append(
      h('div', { class: 'help-heading' }, 'Ready to install'),
      waiting,
      h('p', { class: 'muted small' }, 'An extension runs inside the app with the same access as the app, including your open sessions. Only install extensions from a source you trust.'));

    body.append(
      h('p', {}, 'Extensions add optional features, such as help for configuring network equipment. They are not part of the app: install them from the Available list, or from a .kgext file.'),
      h('div', { class: 'help-heading' }, 'Installed'),
      list, note,
      h('div', { class: 'help-heading' }, 'Available'),
      availableList,
      waitingBox,
      h('p', { class: 'muted small' }, 'You can also drop .kgext files on this window.'),
      status);

    void renderInstalled().then(() => {
      renderWaiting();
      if (blocked) { renderAvailable(); return; }
      void api.extensionCatalog().then((r) => {
        if (closed) { if (r.ok) for (const s of r.items) if (s.token) void api.discardExtension(s.token); return; }
        if (r.ok) available = r.items;
        else availableError = r.error;
        renderAvailable();
      });
    });
    renderWaiting();
    let closed = false;
    const close = () => {
      closed = true;
      for (const s of staged) if (s.token) void api.discardExtension(s.token);
      for (const s of available ?? []) if (s.token) void api.discardExtension(s.token);
      done();
    };
    return [
      h('div', { class: 'dlg-title' }, 'Extensions'),
      body,
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => window.open(EXTENSIONS_URL) }, 'Open Releases Page'),
        addBtn,
        installBtn,
        h('button', { class: 'btn', onclick: close }, 'Close')),
    ];
  }, undefined);
}

/**
 * Check for Updates found newer versions of installed extensions: asks whether to update them,
 * all of them or only the ones ticked. Resolves to the ids to update (none for No).
 */
export function extensionUpdatesDialog(offer: ExtensionUpdateOffer, onStopAsking?: () => void): Promise<string[]> {
  // Ticked: no more questions at start-up (Tools > Terminal Options > Updates turns them back on).
  const stop = h('input', { type: 'checkbox' });
  return modal<string[]>((done) => {
    const boxes = offer.updates.map((u) => {
      const box = h('input', { type: 'checkbox', checked: true });
      box.dataset.id = u.id;
      return { u, box };
    });
    const all = h('input', { type: 'checkbox', checked: true });
    const yes = h('button', { class: 'btn primary' }, 'Yes, Update');
    const sync = () => {
      const n = boxes.filter((b) => b.box.checked).length;
      all.checked = n === boxes.length;
      all.indeterminate = n > 0 && n < boxes.length;
      yes.disabled = n === 0;
    };
    all.addEventListener('change', () => { boxes.forEach((b) => { b.box.checked = all.checked; }); sync(); });
    boxes.forEach((b) => b.box.addEventListener('change', sync));
    yes.addEventListener('click', () => done(boxes.filter((b) => b.box.checked).map((b) => b.u.id)));
    sync();
    return [
      h('div', { class: 'dlg-title' }, 'Extension Updates'),
      h('div', { class: 'dlg-body ext-updates' },
        h('p', { class: 'ext-warn' },
          offer.appOffered ? 'Warning: one or more of your extensions are out of date. Update them as well?' : 'Warning: one or more of your extensions are out of date. Update them?'),
        boxes.length > 1 ? h('label', { class: 'inline ext-update-all' }, all, ' Select all') : null,
        h('div', { class: 'ext-list' }, ...boxes.map(({ u, box }) => h('label', { class: 'ext-row ext-update-row' },
          h('span', { class: 'inline' }, box, ' ', h('span', { class: 'ext-name', 'data-no-i18n': true }, u.name)),
          h('span', { class: 'muted small', 'data-no-i18n': true }, `${u.installed} → ${u.available}`)))),
        offer.needApp.length
          ? h('p', { class: 'muted small' }, `${tr('These need the new version of the app and are offered after it is installed:')} `, h('span', { 'data-no-i18n': true }, offer.needApp.join(', ')))
          : null,
        h('p', { class: 'muted small' }, 'Updated extensions start the next time the app starts.'),
        offer.automatic && onStopAsking
          ? h('label', { class: 'inline ext-stop-asking' }, stop, ' Don\'t ask about extension updates when the app starts')
          : null),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn', onclick: () => done([]) }, 'No'), yes),
    ];
  }, []).then((ids) => {
    if (stop.checked) onStopAsking?.();
    return ids;
  });
}

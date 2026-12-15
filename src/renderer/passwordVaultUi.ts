// Tools > Password Vault: a password database in a .kdbx file. One dialog whose body switches
// between views (start, unlock, new vault, browse, edit entry, generator, options), since only
// one dialog can be open at a time.
import {
  DEFAULT_GENERATOR, generatePassword, generatorBits, groupTree, passwordStrength, searchEntries, sortEntries,
  type GeneratorOptions, type PasswordVaultSettings, type PasswordVaultStatus, type VaultEntry, type VaultEntryInput, type VaultSnapshot,
} from '../shared/passwordVault';
import type { SessionConfig } from '../shared/types';
import { linkLabels, modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

const api = window.kg;

/** Generator choices are remembered while the app runs. */
let genOptions: GeneratorOptions = { ...DEFAULT_GENERATOR };

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function pw(autofocus = false): HTMLInputElement {
  return h('input', { type: 'password', autofocus, spellcheck: 'false', autocomplete: 'off' });
}

/** A user-data span: never translated. */
function data(text: string, cls = ''): HTMLSpanElement {
  return h('span', { class: cls, 'data-no-i18n': true }, text);
}

function strengthMeter(input: HTMLInputElement): HTMLElement {
  const bar = h('span', { class: 'pv-meter-bar' });
  const label = h('span', { class: 'muted small' });
  const update = () => {
    const s = passwordStrength(input.value);
    bar.style.width = `${Math.min(100, (s.bits / 128) * 100)}%`;
    bar.dataset.level = input.value ? s.label : '';
    label.textContent = input.value ? tr({ weak: 'Weak', fair: 'Fair', good: 'Good', strong: 'Strong' }[s.label]) : '';
  };
  input.addEventListener('input', update);
  update();
  return h('div', { class: 'pv-meter' }, h('span', { class: 'pv-meter-track' }, bar), label);
}

/** A key file picker: none, an existing file, or a new random one. */
function keyFileField(initial: string | null, allowCreate: boolean, onError: (m: string) => void): { el: HTMLElement; value: () => string | null } {
  let path = initial;
  const shown = h('span', { class: 'pv-keyfile' });
  const render = () => { shown.replaceChildren(path ? data(baseName(path)) : h('span', { class: 'muted' }, 'None')); shown.title = path ?? ''; clear.hidden = !path; };
  const pick = (mode: 'open' | 'create') => async () => {
    const r = await api.pwVaultChooseKeyFile(mode);
    if (!r.ok) return onError(r.error);
    if (r.value) { path = r.value; render(); }
  };
  const clear = h('button', { type: 'button', class: 'btn', onclick: () => { path = null; render(); } }, 'Remove');
  const el = h('div', { class: 'inline' }, shown,
    h('button', { type: 'button', class: 'btn', onclick: pick('open') }, 'Choose...'),
    allowCreate ? h('button', { type: 'button', class: 'btn', onclick: pick('create') }, 'Make New...') : null,
    clear);
  render();
  return { el, value: () => path };
}

export async function passwordVaultDialog(): Promise<void> {
  const settings = await api.loadSettings();
  let opts: PasswordVaultSettings = settings.passwordVault;
  let snap: VaultSnapshot | null = await api.pwVaultSnapshot();
  let groupId: string | null = null;
  let query = '';
  let note = '';
  let noteTimer: ReturnType<typeof setTimeout> | undefined;

  await modal<void>((done) => {
    const title = h('div', { class: 'dlg-title' });
    const body = h('div', { class: 'dlg-body pv-body' });
    // The body is rebuilt for each view; tie each view's labels to their fields.
    new MutationObserver(() => linkLabels(body)).observe(body, { childList: true });
    const foot = h('div', { class: 'dlg-foot' });
    const err = h('div', { class: 'field-error' });
    const fail = (m: string) => { err.textContent = m; };
    const setTitle = (...parts: (string | Node)[]) => title.replaceChildren(...parts);

    // If the vault locks while the dialog is open (idle timer, computer locked), go back to unlock.
    onVaultChange = (st) => { if (!st.open && snap) { snap = null; void start(); } };

    const close = () => { clearTimeout(noteTimer); onVaultChange = null; done(); };

    const start = async (): Promise<void> => {
      err.textContent = '';
      if (snap) return browse();
      const st = await api.pwVaultStatus();
      if (st.path) return unlock(st.path, st.keyFile);
      setTitle('Password Vault');
      body.replaceChildren(
        h('p', {}, 'Keep passwords for your servers and anything else in an encrypted vault file. Sessions can log in with an entry from it.'),
        h('p', { class: 'muted' }, 'Vault files use the standard .kdbx format, so other password managers that read .kdbx files can open them too, on your computer or your phone.'),
        h('div', { class: 'inline' },
          h('button', { class: 'btn primary', onclick: () => void create() }, 'New Vault...'),
          h('button', { class: 'btn', onclick: () => void openOther() }, 'Open Vault...')),
        err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: close }, 'Close'));
    };

    const openOther = async () => {
      const path = await api.pwVaultChooseFile('open');
      if (path) unlock(path, null);
    };

    const unlock = (path: string, keyFile: string | null) => {
      setTitle('Unlock Password Vault');
      err.textContent = '';
      const pass = pw(true);
      const key = keyFileField(keyFile, false, fail);
      const busy = h('span', { class: 'muted small' });
      const submit = async () => {
        busy.textContent = tr('Unlocking...');
        err.textContent = '';
        const r = await api.pwVaultOpen(path, pass.value, key.value());
        busy.textContent = '';
        if (!r.ok) { fail(r.error); pass.select(); return; }
        snap = r.value;
        groupId = null;
        browse();
      };
      body.replaceChildren(
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } },
          h('label', {}, 'Vault file'), h('span', { title: path }, data(baseName(path))),
          h('label', {}, 'Master password'), pass,
          h('label', {}, 'Key file'), key.el,
          h('button', { type: 'submit', hidden: true })),
        err, busy);
      foot.replaceChildren(
        h('button', { class: 'btn left', onclick: () => void openOther() }, 'Open Another...'),
        h('button', { class: 'btn', onclick: () => void create() }, 'New Vault...'),
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void submit() }, 'Unlock'));
      pass.focus();
    };

    const create = async () => {
      const path = await api.pwVaultChooseFile('create');
      if (!path) return;
      setTitle('New Password Vault');
      err.textContent = '';
      const pass = pw(true);
      const again = pw();
      const key = keyFileField(null, true, fail);
      const submit = async () => {
        if (!pass.value && !key.value()) return fail(tr('Use a master password, a key file, or both.'));
        if (pass.value !== again.value) return fail(tr('The two passwords are different.'));
        if (pass.value && pass.value.length < 8 && !key.value()) return fail(tr('Use at least 8 characters.'));
        const r = await api.pwVaultCreate(path, pass.value, key.value());
        if (!r.ok) return fail(r.error);
        snap = r.value;
        groupId = null;
        browse();
      };
      body.replaceChildren(
        h('p', {}, 'The master password is the only way into the vault. It cannot be recovered if you forget it, so pick one you will remember, or write it down somewhere safe.'),
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } },
          h('label', {}, 'Vault file'), h('span', { title: path }, data(baseName(path))),
          h('label', {}, 'Master password'), pass,
          h('span', {}), strengthMeter(pass),
          h('label', {}, 'Repeat password'), again,
          h('label', {}, 'Key file'), key.el,
          h('span', {}), h('span', { class: 'muted small' }, 'Optional. A key file is needed together with the password; keep a copy of it apart from the vault.'),
          h('button', { type: 'submit', hidden: true })),
        err);
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void start() }, 'Back'),
        h('button', { class: 'btn primary', onclick: () => void submit() }, 'Create Vault'));
      pass.focus();
    };

    const flash = (message: string) => {
      note = message;
      clearTimeout(noteTimer);
      noteTimer = setTimeout(() => { note = ''; const n = body.querySelector('.pv-note'); if (n) n.textContent = ''; }, 6000);
      const n = body.querySelector('.pv-note');
      if (n) n.textContent = message;
    };

    const copy = async (e: VaultEntry, field: string) => {
      const r = await api.pwVaultCopy(e.id, field);
      if (!r.ok) return fail(r.error);
      flash(r.value ? tr('Copied. The clipboard clears in {n} seconds.').replace('{n}', String(r.value)) : tr('Copied.'));
    };

    const browse = (): void => {
      if (!snap) { void start(); return; }
      const s = snap;
      err.textContent = '';
      setTitle(tr('Password Vault'), ' — ', data(s.name || baseName(s.path)));
      if (groupId && !s.groups.some((g) => g.id === groupId)) groupId = null;
      const inBin = !!groupId && groupId === s.recycleBinId;

      const groupsEl = h('div', { class: 'pv-groups', role: 'listbox', 'aria-label': 'Groups' });
      groupsEl.append(h('button', { class: `pv-group${groupId === null ? ' active' : ''}`, onclick: () => { groupId = null; browse(); } }, 'All entries'));
      for (const { group, depth } of groupTree(s.groups)) {
        if (group.parentId === null) continue; // the top group is "All entries"' home; its entries show under it
        groupsEl.append(h('button', {
          class: `pv-group${group.id === groupId ? ' active' : ''}${group.isRecycleBin ? ' bin' : ''}`,
          style: `padding-left:${8 + (depth - 1) * 14}px`,
          onclick: () => { groupId = group.id; browse(); },
        }, group.isRecycleBin ? h('span', {}, 'Recycle Bin') : data(group.name || '(unnamed)')));
      }

      const search = h('input', { type: 'search', class: 'pv-search', placeholder: 'Search title, username, URL, notes', value: query, spellcheck: 'false' });
      const list = h('div', { class: 'pv-entries' });
      const renderList = () => {
        const inScope = groupId === null
          ? s.entries
          : s.entries.filter((e) => e.groupId === groupId || (query && isUnder(s, e.groupId, groupId!)));
        const found = sortEntries(searchEntries(inScope, query, inBin));
        list.replaceChildren(...(found.length ? found.map((e) => entryRow(e)) : [h('p', { class: 'muted' }, query ? 'Nothing matches.' : 'No entries here yet.')]));
      };
      search.addEventListener('input', () => { query = search.value; renderList(); });

      const entryRow = (e: VaultEntry) => h('div', { class: 'pv-entry', ondblclick: () => void editEntry(e) },
        h('div', { class: 'pv-entry-main' },
          h('div', {}, h('strong', {}, data(e.title || tr('(no title)'))), ' ', data(e.username, 'muted')),
          h('div', { class: 'muted small' }, data([e.groupPath, e.url].filter(Boolean).join(' · ')))),
        h('div', { class: 'pv-entry-actions' },
          e.username ? h('button', { class: 'btn', title: 'Copy username', onclick: () => void copy(e, 'username') }, 'User') : null,
          e.hasPassword ? h('button', { class: 'btn', title: 'Copy password', onclick: () => void copy(e, 'password') }, 'Password') : null,
          h('button', { class: 'btn', onclick: () => void editEntry(e) }, 'Edit')));

      const selected = s.groups.find((g) => g.id === groupId);
      const groupActions = h('div', { class: 'pv-group-actions' },
        h('button', { class: 'btn', title: 'New group', onclick: () => newGroup() }, '+ Group'),
        selected && !selected.isRecycleBin ? h('button', { class: 'btn', onclick: () => renameGroup(selected.id, selected.name) }, 'Rename') : null,
        selected && !selected.isRecycleBin ? h('button', { class: 'btn', onclick: () => void deleteGroup(selected.id, selected.name) }, 'Delete') : null,
        inBin ? h('button', { class: 'btn danger', onclick: () => void emptyBin() }, 'Empty') : null);

      body.replaceChildren(
        h('div', { class: 'pv-toolbar' }, search,
          h('button', { class: 'btn primary', disabled: inBin, onclick: () => void editEntry(null) }, 'New Entry'),
          h('button', { class: 'btn', onclick: () => generatorView(null) }, 'Generator')),
        h('div', { class: 'pv-main' }, h('div', { class: 'pv-side' }, groupsEl, groupActions), list),
        h('div', { class: 'pv-note muted small', role: 'status' }, note),
        err);
      renderList();
      foot.replaceChildren(
        h('button', { class: 'btn left', onclick: () => optionsView() }, 'Options...'),
        h('button', { class: 'btn', onclick: async () => { await api.pwVaultLock(); snap = null; void start(); } }, 'Lock'),
        h('button', { class: 'btn primary', onclick: close }, 'Close'));
      search.focus();
    };

    const apply = (r: { ok: true; value: VaultSnapshot } | { ok: false; error: string }) => {
      if (!r.ok) { fail(r.error); return false; }
      snap = r.value;
      browse();
      return true;
    };

    const nameForm = (heading: string, initial: string, okLabel: string, save: (name: string) => Promise<unknown>) => {
      setTitle(heading);
      const name = h('input', { type: 'text', value: initial, spellcheck: 'false', autofocus: true });
      const submit = () => { if (name.value.trim()) void save(name.value.trim()); };
      body.replaceChildren(h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
        h('label', {}, 'Name'), name, h('button', { type: 'submit', hidden: true })), err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => browse() }, 'Cancel'), h('button', { class: 'btn primary', onclick: submit }, okLabel));
      name.focus();
      name.select();
    };

    const newGroup = () => {
      const parent = groupId && groupId !== snap!.recycleBinId ? groupId : snap!.rootId;
      nameForm(tr('New Group'), '', tr('Add'), async (n) => { if (apply(await api.pwVaultAddGroup(parent, n))) browse(); });
    };
    const renameGroup = (id: string, current: string) => nameForm(tr('Rename Group'), current, tr('Save'), async (n) => apply(await api.pwVaultRenameGroup(id, n)));
    const deleteGroup = async (id: string, name: string) => {
      setTitle('Delete Group');
      const permanent = !snap!.recycleBinId || isUnder(snap!, id, snap!.recycleBinId);
      body.replaceChildren(h('p', {}, permanent ? 'Delete this group and everything in it for good?' : 'Move this group and everything in it to the recycle bin?'), h('p', {}, data(name)), err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => browse() }, 'Cancel'),
        h('button', { class: 'btn danger', onclick: async () => { groupId = null; apply(await api.pwVaultDeleteGroup(id)); } }, 'Delete'));
    };
    const emptyBin = async () => {
      setTitle('Empty Recycle Bin');
      body.replaceChildren(h('p', {}, 'Delete everything in the recycle bin for good? This cannot be undone.'), err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => browse() }, 'Cancel'),
        h('button', { class: 'btn danger', onclick: async () => apply(await api.pwVaultEmptyBin()) }, 'Empty Recycle Bin'));
    };

    /** The entry editor. A password typed or generated here stays in this form until Save. */
    const editEntry = async (existing: VaultEntry | null, draft?: Partial<VaultEntryInput> & { groupId?: string }) => {
      const s = snap!;
      err.textContent = '';
      setTitle(existing ? tr('Edit Entry') : tr('New Entry'));
      let current = draft?.password;
      if (current === undefined && existing?.hasPassword) {
        const r = await api.pwVaultReveal(existing.id);
        if (!r.ok) return fail(r.error);
        current = r.value;
      }
      const titleIn = h('input', { type: 'text', value: draft?.title ?? existing?.title ?? '', spellcheck: 'false', autofocus: true });
      const userIn = h('input', { type: 'text', value: draft?.username ?? existing?.username ?? '', spellcheck: 'false' });
      const passIn = h('input', { type: 'password', value: current ?? '', spellcheck: 'false', autocomplete: 'off' });
      const show = h('button', { type: 'button', class: 'btn', onclick: () => { passIn.type = passIn.type === 'password' ? 'text' : 'password'; show.textContent = tr(passIn.type === 'password' ? 'Show' : 'Hide'); } }, 'Show');
      const urlIn = h('input', { type: 'text', value: draft?.url ?? existing?.url ?? '', spellcheck: 'false', placeholder: 'e.g. ssh://host or https://site' });
      const notesIn = h('textarea', { rows: 4, spellcheck: 'false' });
      notesIn.value = draft?.notes ?? existing?.notes ?? '';
      const tagsIn = h('input', { type: 'text', value: (draft?.tags ?? existing?.tags ?? []).join(', '), spellcheck: 'false', placeholder: 'Comma separated' });
      const groupSel = h('select');
      const targetGroup = draft?.groupId ?? existing?.groupId ?? (groupId && groupId !== s.recycleBinId ? groupId : s.rootId);
      for (const { group, depth } of groupTree(s.groups)) {
        if (group.isRecycleBin && group.id !== existing?.groupId) continue;
        const label = group.parentId === null ? tr('(top level)') : group.isRecycleBin ? tr('Recycle Bin') : group.name;
        groupSel.append(h('option', { value: group.id, selected: group.id === targetGroup, 'data-no-i18n': group.parentId !== null && !group.isRecycleBin }, `${'  '.repeat(depth)}${label}`));
      }
      const input = (): VaultEntryInput & { groupId: string } => ({
        title: titleIn.value.trim(), username: userIn.value, password: passIn.value, url: urlIn.value.trim(), notes: notesIn.value,
        tags: tagsIn.value.split(',').map((t) => t.trim()).filter(Boolean), groupId: groupSel.value,
      });
      const extras = existing?.custom.length
        ? [h('label', {}, 'Other fields'), h('div', { class: 'pv-extras' }, ...existing.custom.map((c) => h('div', { class: 'inline' },
            data(c.name, 'pv-extra-name'), c.protected ? h('span', { class: 'muted' }, '••••••') : data(c.value ?? '', 'muted'),
            h('button', { type: 'button', class: 'btn', onclick: () => void copy(existing, c.name) }, 'Copy'))))]
        : [];
      const save = async () => {
        const v = input();
        if (!v.title && !v.username && !v.url) return fail(tr('Give the entry a title.'));
        const { groupId: target, ...fields } = v;
        if (existing) {
          const r = await api.pwVaultUpdateEntry(existing.id, fields);
          if (!r.ok) return fail(r.error);
          snap = r.value;
          if (target !== existing.groupId && !apply(await api.pwVaultMoveEntry(existing.id, target))) return;
        } else {
          const r = await api.pwVaultAddEntry(target, fields);
          if (!r.ok) return fail(r.error);
          snap = r.value.snapshot;
        }
        browse();
      };
      const remove = async () => {
        if (!existing) return;
        apply(await api.pwVaultDeleteEntry(existing.id));
      };
      body.replaceChildren(
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void save(); } },
          h('label', {}, 'Title'), titleIn,
          h('label', {}, 'Username'), userIn,
          h('label', {}, 'Password'), h('div', { class: 'inline' }, passIn, show,
            h('button', { type: 'button', class: 'btn', onclick: () => generatorView((p) => void editEntry(existing, { ...input(), password: p }), () => void editEntry(existing, input())) }, 'Generate...')),
          h('span', {}), strengthMeter(passIn),
          h('label', {}, 'URL'), urlIn,
          h('label', {}, 'Group'), groupSel,
          h('label', {}, 'Tags'), tagsIn,
          h('label', {}, 'Notes'), notesIn,
          ...extras,
          h('button', { type: 'submit', hidden: true })),
        err);
      foot.replaceChildren(
        ...(existing ? [h('button', { class: 'btn danger left', onclick: () => void remove() }, existing.inRecycleBin ? 'Delete for Good' : 'Delete')] : []),
        h('button', { class: 'btn', onclick: () => browse() }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void save() }, 'Save'));
      titleIn.focus();
    };

    /** The password generator. With `use`, the result goes back to the entry editor. */
    const generatorView = (use: ((p: string) => void) | null, back?: () => void) => {
      setTitle('Password Generator');
      err.textContent = '';
      const out = h('input', { type: 'text', class: 'pv-generated', readonly: true, spellcheck: 'false' });
      const len = h('input', { type: 'number', min: 4, max: 128, value: genOptions.length });
      const box = (key: 'upper' | 'lower' | 'digits' | 'symbols' | 'avoidAmbiguous', label: string) => {
        const c = h('input', { type: 'checkbox', checked: genOptions[key] });
        c.onchange = () => { genOptions = { ...genOptions, [key]: c.checked }; roll(); };
        return h('label', { class: 'inline' }, c, h('span', {}, label));
      };
      const exclude = h('input', { type: 'text', value: genOptions.exclude ?? '', spellcheck: 'false', placeholder: 'Characters to leave out' });
      const bits = h('span', { class: 'muted small' });
      const roll = () => {
        genOptions = { ...genOptions, length: Math.max(4, Math.min(128, Number(len.value) || 20)), exclude: exclude.value };
        try {
          out.value = generatePassword(genOptions);
          bits.textContent = tr('About {n} bits of randomness').replace('{n}', String(generatorBits(genOptions)));
          err.textContent = '';
        } catch (e) { out.value = ''; fail(tr((e as Error).message)); }
      };
      len.oninput = roll;
      exclude.oninput = roll;
      body.replaceChildren(
        h('div', { class: 'inline' }, out, h('button', { type: 'button', class: 'btn', onclick: roll }, 'New')),
        bits,
        h('div', { class: 'form-grid', style: 'margin-top:12px' },
          h('label', {}, 'Length'), len,
          h('label', {}, 'Characters'), h('div', { class: 'pv-checks' },
            box('upper', 'A-Z'), box('lower', 'a-z'), box('digits', '0-9'), box('symbols', '!#$%...')),
          h('span', {}), box('avoidAmbiguous', 'Avoid look-alikes (0 O 1 l I)'),
          h('label', {}, 'Leave out'), exclude),
        err);
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => (back ? back() : browse()) }, use ? 'Cancel' : 'Back'),
        use
          ? h('button', { class: 'btn primary', onclick: () => out.value && use(out.value) }, 'Use Password')
          : h('button', { class: 'btn primary', onclick: async () => {
              if (!out.value) return;
              const secs = await api.pwVaultCopyText(out.value);
              flash(secs ? tr('Copied. The clipboard clears in {n} seconds.').replace('{n}', String(secs)) : tr('Copied.'));
              browse();
            } }, 'Copy'));
      roll();
    };

    const optionsView = () => {
      setTitle('Password Vault Options');
      err.textContent = '';
      const lockMins = h('input', { type: 'number', min: 0, max: 1440, value: opts.autoLockMinutes });
      const clipSecs = h('input', { type: 'number', min: 0, max: 3600, value: opts.clipboardSeconds });
      const onSleep = h('input', { type: 'checkbox', checked: opts.lockOnSleep });
      const save = async () => {
        const all = await api.loadSettings();
        opts = { ...all.passwordVault, autoLockMinutes: Math.max(0, Number(lockMins.value) || 0), clipboardSeconds: Math.max(0, Number(clipSecs.value) || 0), lockOnSleep: onSleep.checked };
        await api.saveSettings({ ...all, passwordVault: opts });
        browse();
      };
      body.replaceChildren(
        h('div', { class: 'form-grid' },
          h('label', {}, 'Lock after idle'), h('div', { class: 'inline' }, lockMins, h('span', { class: 'muted' }, 'minutes (0: never)')),
          h('label', {}, 'Clear clipboard'), h('div', { class: 'inline' }, clipSecs, h('span', { class: 'muted' }, 'seconds after copying a password (0: never)')),
          h('span', {}), h('label', { class: 'inline' }, onSleep, h('span', {}, 'Lock when the computer locks or sleeps'))),
        h('p', { class: 'muted', style: 'margin-top:12px' }, 'Vault file: ', data(snap?.path ?? '')),
        h('div', { class: 'inline' },
          h('button', { class: 'btn', onclick: () => changeKey() }, 'Change Master Key...'),
          h('button', { class: 'btn', onclick: async () => { await api.pwVaultForget(); snap = null; void start(); } }, 'Close Vault File')),
        err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => browse() }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => void save() }, 'Save'));
    };

    const changeKey = async () => {
      setTitle('Change Master Key');
      err.textContent = '';
      const st = await api.pwVaultStatus();
      const pass = pw(true);
      const again = pw();
      const key = keyFileField(st.keyFile, true, fail);
      const submit = async () => {
        if (!pass.value && !key.value()) return fail(tr('Use a master password, a key file, or both.'));
        if (pass.value !== again.value) return fail(tr('The two passwords are different.'));
        const r = await api.pwVaultChangeKey(pass.value, key.value());
        if (!r.ok) return fail(r.error);
        flash(tr('The master key was changed.'));
        browse();
      };
      body.replaceChildren(
        h('p', {}, 'From now on the vault opens with the new password and key file. Other devices that sync this file need the new key too.'),
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } },
          h('label', {}, 'New password'), pass,
          h('span', {}), strengthMeter(pass),
          h('label', {}, 'Repeat password'), again,
          h('label', {}, 'Key file'), key.el,
          h('button', { type: 'submit', hidden: true })),
        err);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => optionsView() }, 'Cancel'), h('button', { class: 'btn primary', onclick: () => void submit() }, 'Change'));
    };

    void start();
    return [title, body, foot];
  }, undefined);
}

/** Is group `id` inside group `ancestor` (or the same)? */
function isUnder(s: VaultSnapshot, id: string, ancestor: string): boolean {
  const byId = new Map(s.groups.map((g) => [g.id, g]));
  for (let g = byId.get(id); g; g = g.parentId ? byId.get(g.parentId) : undefined) if (g.id === ancestor) return true;
  return false;
}

let skippedUnlock = false;

/**
 * Before connecting a session that logs in with a vault entry, offers to unlock the vault.
 * Asks once per run; after Cancel the session asks for its password as usual.
 */
export async function unlockVaultForSession(session: SessionConfig): Promise<void> {
  if (!session.vaultEntryId || skippedUnlock) return;
  const st = await api.pwVaultStatus();
  if (st.open || !st.path) return;
  const path = st.path;
  const ok = await modal<boolean>((done) => {
    const err = h('div', { class: 'field-error' });
    const pass = pw(true);
    const key = keyFileField(st.keyFile, false, (m) => { err.textContent = m; });
    const submit = async () => {
      err.textContent = tr('Unlocking...');
      const r = await api.pwVaultOpen(path, pass.value, key.value());
      if (r.ok) done(true);
      else { err.textContent = r.error; pass.select(); }
    };
    return [
      h('div', { class: 'dlg-title' }, 'Unlock Password Vault'),
      h('div', { class: 'dlg-body' },
        h('p', {}, 'This session logs in with an entry from your password vault.'),
        h('p', { class: 'muted' }, data(session.vaultEntryTitle || session.name || session.host)),
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } },
          h('label', {}, 'Vault file'), h('span', { title: path }, data(baseName(path))),
          h('label', {}, 'Master password'), pass,
          h('label', {}, 'Key file'), key.el,
          h('button', { type: 'submit', hidden: true })),
        err),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(false) }, 'Skip'),
        h('button', { class: 'btn primary', onclick: () => void submit() }, 'Unlock')),
    ];
  }, false);
  if (!ok) skippedUnlock = true;
}

let onVaultChange: ((st: PasswordVaultStatus) => void) | null = null;

api.onPwVaultChanged((st) => {
  if (st.open) skippedUnlock = false; // once unlocked, a later lock may ask again before connecting
  onVaultChange?.(st);
});

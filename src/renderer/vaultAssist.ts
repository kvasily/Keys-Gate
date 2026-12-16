// Password vault help for any password or passphrase field: "Generate" makes a strong value,
// saves it in the vault and fills the field; "Save to Vault" keeps the value typed in the field,
// labeled with where it is used; "From Vault" fills it from an entry. Everything
// happens in a small panel under the field, because a second dialog can't open on top of the
// one the field is in. If the vault is locked, the panel unlocks it; if there is none, it makes one.
import { DEFAULT_GENERATOR, generatePassword, searchEntries, sortEntries, type VaultEntry } from '../shared/passwordVault';
import { h } from './dom';
import { tr } from './localize';

const api = window.kg;

export interface VaultAssistOptions {
  /** 'new': a secret being chosen (offers Generate and From Vault). 'existing': one being asked for (From Vault only). */
  kind: 'new' | 'existing';
  /** Title for an entry saved from here, such as "SSH key id_ed25519". */
  title: () => string;
  /** Username to keep with a saved entry. */
  username?: () => string;
  /** Address to keep with a saved entry, such as "ssh://10.0.0.5:22". */
  url?: () => string;
  /** Where the secret is used, in words, kept in the entry's notes ("SSH login to admin@10.0.0.5"). */
  source?: () => string;
  /** What the secret unlocks ("ssh-key:/path", "pgp:FINGERPRINT"); for 'existing', the linked entry fills the field by itself. */
  link?: () => string | undefined;
  /** Other fields that take the same value (the "confirm" box). */
  also?: HTMLInputElement[];
  /** Filled with the entry's username when an entry is picked. */
  usernameField?: HTMLInputElement;
  /** Called when an entry is picked or saved, instead of only filling the field. */
  onEntry?: (entry: { id: string; title: string; username: string }) => void;
}

export interface VaultAssist {
  /** The field with its buttons and panel; put it where the field went. */
  el: HTMLElement;
  /** The vault entry the value came from or was saved to, if any. */
  entryId(): string | undefined;
  /** Tries the linked entry again (after the link changed, or the field was cleared). */
  refresh(): void;
}

let generatorLength = DEFAULT_GENERATOR.length;

export function vaultAssist(input: HTMLInputElement, o: VaultAssistOptions): VaultAssist {
  let entryId: string | undefined;
  const panel = h('div', { class: 'va-panel', hidden: true });
  const note = h('span', { class: 'muted small va-note', role: 'status' });
  const set = (value: string, id?: string) => {
    input.value = value;
    for (const a of o.also ?? []) a.value = value;
    for (const f of [input, ...(o.also ?? [])]) f.dispatchEvent(new Event('input', { bubbles: true }));
    entryId = id;
  };
  const say = (text: string, title?: string) => {
    note.replaceChildren(h('span', {}, text));
    if (title) note.append(' ', h('span', { 'data-no-i18n': true }, title));
  };
  // Typing over the value breaks the tie to the entry.
  input.addEventListener('input', (e) => { if (e.isTrusted) { entryId = undefined; note.textContent = ''; } });

  const close = () => { panel.hidden = true; panel.replaceChildren(); };
  const err = () => h('div', { class: 'field-error' });

  /** Makes sure the vault is open, unlocking or creating it inside the panel, then runs `next`. */
  const withVault = async (next: () => void) => {
    const st = await api.pwVaultStatus();
    if (st.open) return next();
    panel.hidden = false;
    const e = err();
    if (st.path) {
      const pass = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Vault master password' });
      const go = async () => {
        e.textContent = tr('Unlocking...');
        const r = await api.pwVaultOpen(st.path!, pass.value, st.keyFile);
        if (!r.ok) { e.textContent = r.error; pass.select(); return; }
        next();
      };
      pass.addEventListener('keydown', (k) => { if (k.key === 'Enter') { k.preventDefault(); void go(); } });
      panel.replaceChildren(
        h('div', { class: 'va-head' }, h('span', {}, 'Unlock the password vault'), ' ', h('span', { class: 'muted', 'data-no-i18n': true }, st.path.split(/[\\/]/).pop() ?? '')),
        h('div', { class: 'inline' }, pass,
          h('button', { type: 'button', class: 'btn primary', onclick: () => void go() }, 'Unlock'),
          h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel')),
        ...(st.keyFile ? [h('div', { class: 'muted small' }, 'Uses the key file chosen last time.')] : []),
        e);
      pass.focus();
      return;
    }
    // No vault yet: offer to make one.
    const pass = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'Vault master password', placeholder: 'Master password' });
    const again = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', 'aria-label': 'Repeat master password', placeholder: 'Repeat' });
    const make = async () => {
      if (pass.value.length < 8) { e.textContent = tr('Use at least 8 characters.'); return; }
      if (pass.value !== again.value) { e.textContent = tr('The two passwords are different.'); return; }
      const path = await api.pwVaultChooseFile('create');
      if (!path) return;
      const r = await api.pwVaultCreate(path, pass.value, null);
      if (!r.ok) { e.textContent = r.error; return; }
      next();
    };
    panel.replaceChildren(
      h('div', { class: 'va-head' }, 'You have no password vault yet. Make one to keep this and other secrets in.'),
      h('div', { class: 'inline' }, pass, again,
        h('button', { type: 'button', class: 'btn primary', onclick: () => void make() }, 'Create Vault...'),
        h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel')),
      h('div', { class: 'muted small' }, 'The vault master password cannot be recovered if you forget it.'),
      e);
    pass.focus();
  };

  const generate = () => withVault(() => {
    panel.hidden = false;
    const out = h('input', { type: 'text', readonly: true, class: 'va-generated', spellcheck: 'false', 'aria-label': 'Generated password' });
    const len = h('input', { type: 'number', min: 8, max: 128, value: generatorLength, 'aria-label': 'Length' });
    const title = h('input', { type: 'text', value: o.title(), spellcheck: 'false', 'aria-label': 'Entry title' });
    const e = err();
    const roll = () => {
      generatorLength = Math.max(8, Math.min(128, Number(len.value) || DEFAULT_GENERATOR.length));
      out.value = generatePassword({ ...DEFAULT_GENERATOR, length: generatorLength });
    };
    len.oninput = roll;
    const save = async () => {
      const link = o.link?.();
      const r = await api.pwVaultSaveSecret({ title: title.value.trim() || o.title(), username: o.username?.() ?? '', url: o.url?.() ?? '', notes: notesFor(), password: out.value }, link);
      if (!r.ok) { e.textContent = r.error; return; }
      set(out.value, r.value);
      o.onEntry?.({ id: r.value, title: title.value.trim(), username: o.username?.() ?? '' });
      close();
      say('Generated and saved in the vault as', title.value.trim());
    };
    panel.replaceChildren(
      h('div', { class: 'va-head' }, 'Generate a password and save it in the vault'),
      h('div', { class: 'inline' }, out, h('button', { type: 'button', class: 'btn', onclick: roll }, 'New'), h('span', { class: 'muted' }, 'Length'), len),
      h('div', { class: 'inline' }, h('span', { class: 'muted' }, 'Save as'), title),
      h('div', { class: 'inline va-actions' },
        h('button', { type: 'button', class: 'btn primary', onclick: () => void save() }, 'Save to Vault and Use'),
        h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel')),
      e);
    roll();
  });

  const notesFor = () => {
    const where = o.source?.();
    return where ? `${tr('Saved from Key’s Gate:')} ${where}` : tr('Saved from Key’s Gate.');
  };

  // Keeps what was typed in the field, with a title and username taken from where the field is.
  const saveTyped = () => {
    if (!input.value) { say('Type the password first, then save it.'); input.focus(); return; }
    return withVault(() => {
      panel.hidden = false;
      const title = h('input', { type: 'text', value: o.title(), spellcheck: 'false', 'aria-label': 'Entry title' });
      const user = h('input', { type: 'text', value: o.usernameField?.value.trim() || o.username?.() || '', spellcheck: 'false', 'aria-label': 'Entry username', placeholder: 'Username' });
      const e = err();
      const where = o.source?.();
      const save = async () => {
        if (!input.value) { e.textContent = tr('Type the password first, then save it.'); return; }
        const t = title.value.trim() || o.title();
        const username = user.value.trim();
        const r = await api.pwVaultSaveSecret({ title: t, username, url: o.url?.() ?? '', notes: notesFor(), password: input.value }, o.link?.());
        if (!r.ok) { e.textContent = r.error; return; }
        entryId = r.value;
        o.onEntry?.({ id: r.value, title: t, username });
        close();
        say('Saved in the vault as', t);
      };
      const enter = (k: KeyboardEvent) => { if (k.key === 'Enter') { k.preventDefault(); void save(); } };
      title.addEventListener('keydown', enter);
      user.addEventListener('keydown', enter);
      panel.replaceChildren(
        h('div', { class: 'va-head' }, 'Save this password in the vault'),
        ...(where ? [h('div', { class: 'muted small' }, h('span', {}, 'Used for:'), ' ', h('span', { 'data-no-i18n': true }, where))] : []),
        h('div', { class: 'inline' }, h('span', { class: 'muted' }, 'Save as'), title),
        h('div', { class: 'inline' }, h('span', { class: 'muted' }, 'Username'), user),
        h('div', { class: 'inline va-actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => void save() }, 'Save to Vault'),
          h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel')),
        e);
      title.focus();
      title.select();
    });
  };

  const pick = () => withVault(async () => {
    panel.hidden = false;
    const snap = await api.pwVaultSnapshot();
    const entries = (snap?.entries ?? []).filter((x) => x.hasPassword && !x.inRecycleBin);
    const q = h('input', { type: 'search', spellcheck: 'false', placeholder: 'Search the vault', 'aria-label': 'Search the vault' });
    const list = h('div', { class: 'va-list' });
    const e = err();
    const choose = async (x: VaultEntry) => {
      const r = await api.pwVaultReveal(x.id);
      if (!r.ok) { e.textContent = r.error; return; }
      set(r.value, x.id);
      if (o.usernameField && x.username) { o.usernameField.value = x.username; o.usernameField.dispatchEvent(new Event('input', { bubbles: true })); }
      const link = o.link?.();
      if (link) void api.pwVaultLink(x.id, link); // remember it, so next time it fills by itself
      o.onEntry?.({ id: x.id, title: x.title, username: x.username });
      close();
      say('Filled from the vault:', x.title);
    };
    const render = () => {
      const found = sortEntries(searchEntries(entries, q.value)).slice(0, 50);
      list.replaceChildren(...(found.length
        ? found.map((x) => h('button', { type: 'button', class: 'va-item', onclick: () => void choose(x) },
            h('strong', { 'data-no-i18n': true }, x.title || '—'), ' ',
            h('span', { class: 'muted', 'data-no-i18n': true }, [x.username, x.groupPath].filter(Boolean).join(' · '))))
        : [h('div', { class: 'muted' }, entries.length ? 'Nothing matches.' : 'The vault has no passwords yet.')]));
    };
    q.addEventListener('input', render);
    q.addEventListener('keydown', (k) => { if (k.key === 'Enter') { k.preventDefault(); (list.querySelector('.va-item') as HTMLButtonElement | null)?.click(); } });
    panel.replaceChildren(
      h('div', { class: 'va-head' }, 'Fill from the password vault'),
      h('div', { class: 'inline' }, q, h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel')),
      list, e);
    render();
    q.focus();
  });

  const buttons = h('span', { class: 'va-buttons' },
    o.kind === 'new' ? h('button', { type: 'button', class: 'btn', title: 'Generate a strong password and save it in the password vault', onclick: () => void generate() }, 'Generate & Save') : null,
    h('button', { type: 'button', class: 'btn', title: 'Save the password typed here in the password vault, labeled with where it is used', onclick: () => void saveTyped() }, 'Save to Vault'),
    h('button', { type: 'button', class: 'btn', title: 'Fill from the password vault', onclick: () => void pick() }, 'From Vault'));
  const el = h('div', { class: 'va-wrap' }, h('div', { class: 'inline va-row' }, input, buttons), panel, note);

  // An unlock prompt fills itself from the entry linked to this key, when the vault is open.
  if (o.kind === 'existing' && o.link) void autoFill();
  async function autoFill() {
    const link = o.link?.();
    if (!link || input.value) return;
    const hit = await api.pwVaultFindLinked(link);
    if (!hit || input.value) return;
    set(hit.password, hit.id);
    if (o.usernameField && hit.username && !o.usernameField.value) o.usernameField.value = hit.username;
    say('Filled from the vault:', hit.title);
  }

  return { el, entryId: () => entryId, refresh: () => void autoFill() };
}

// Saved logins: usernames with an optional password and key that many sessions can share.
import { loginUsage, type SavedLogin } from '../shared/logins';
import type { SessionConfig } from '../shared/types';
import { modal } from './dialogs';
import { h, uid } from './dom';
import { vaultAssist } from './vaultAssist';

export function savedLoginsDialog(sessions: SessionConfig[]): Promise<void> {
  const api = window.kg;
  return modal<void>((done) => {
    const title = h('div', { class: 'dlg-title' }, 'Saved Logins');
    const body = h('div', { class: 'dlg-body' });
    const foot = h('div', { class: 'dlg-foot' });
    let logins: SavedLogin[] = [];
    const usage = loginUsage(sessions);

    const save = async () => { await api.saveLogins(logins); };

    const showList = async () => {
      title.textContent = 'Saved Logins';
      logins = await api.loadLogins();
      body.replaceChildren(
        h('p', { class: 'muted' }, 'A saved login holds a username and, if you like, a password and a private key. Pick it in a session\'s Authentication page, and every session using it updates when you change it here.'),
        logins.length
          ? h('div', { class: 'key-list' }, ...logins.map((l) => h('div', { class: 'key-row' },
              h('div', { class: 'key-main' },
                h('div', {}, h('strong', {}, l.name), ' ', h('span', { class: 'muted' }, l.username || '(no username)'),
                  l.encryptedPassword ? h('span', { class: 'badge' }, 'password') : null,
                  l.privateKeyPath ? h('span', { class: 'badge' }, 'key') : null),
                h('div', { class: 'muted small' }, `${usage.get(l.id) ?? 0} session${usage.get(l.id) === 1 ? '' : 's'}${l.privateKeyPath ? ' · ' + l.privateKeyPath : ''}`)),
              h('div', { class: 'key-actions' },
                h('button', { class: 'btn', onclick: () => edit(l) }, 'Edit'),
                h('button', { class: 'btn', onclick: () => remove(l) }, 'Delete')))))
          : h('p', {}, 'No saved logins yet.'),
      );
      foot.replaceChildren(
        h('button', { class: 'btn left', onclick: () => edit(null) }, 'Add...'),
        h('button', { class: 'btn primary', onclick: () => done() }, 'Close'));
    };

    const remove = (l: SavedLogin) => {
      title.textContent = 'Delete Saved Login';
      const n = usage.get(l.id) ?? 0;
      body.replaceChildren(h('p', {}, n
        ? `${n} session${n === 1 ? ' uses' : 's use'} "${l.name}". They will fall back to their own username and ask for a password.`
        : `Delete "${l.name}"?`));
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void showList() }, 'Cancel'),
        h('button', { class: 'btn danger', onclick: async () => { logins = logins.filter((x) => x.id !== l.id); await save(); await showList(); } }, 'Delete'));
    };

    const edit = (existing: SavedLogin | null) => {
      title.textContent = existing ? `Edit Login: ${existing.name}` : 'New Saved Login';
      const l: SavedLogin = existing ? { ...existing } : { id: uid('login'), name: '', username: '' };
      const name = h('input', { type: 'text', value: l.name, spellcheck: 'false', placeholder: 'e.g. Lab admin' });
      const user = h('input', { type: 'text', value: l.username, spellcheck: 'false' });
      const pass = h('input', { type: 'password', autocomplete: 'off', placeholder: l.encryptedPassword ? '(saved, type to replace)' : 'Optional' });
      const clear = h('input', { type: 'checkbox' });
      const passVa = vaultAssist(pass, { kind: 'new', usernameField: user, username: () => user.value.trim(), title: () => name.value.trim() || 'Saved login' });
      const key = h('input', { type: 'text', value: l.privateKeyPath ?? '', spellcheck: 'false', placeholder: 'Optional' });
      const err = h('div', { class: 'field-error' });
      body.replaceChildren(h('div', { class: 'form-grid' },
        h('label', {}, 'Name'), name,
        h('label', {}, 'Username'), user,
        h('label', {}, 'Password'), passVa.el,
        l.encryptedPassword ? h('span', {}) : null, l.encryptedPassword ? h('div', { class: 'inline' }, clear, h('span', {}, 'Forget the saved password')) : null,
        h('label', {}, 'Private key'), h('div', { class: 'inline' }, key, h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await api.chooseKeyFile(); if (p) key.value = p; } }, 'Browse...')),
        h('span', {}), h('span', { class: 'muted small' }, 'The password is encrypted with your OS keychain.')), err);
      const ok = async () => {
        if (!name.value.trim()) { err.textContent = 'Give the login a name.'; return; }
        l.name = name.value.trim();
        l.username = user.value.trim();
        l.privateKeyPath = key.value.trim() || undefined;
        if (clear.checked) l.encryptedPassword = undefined;
        if (pass.value) {
          const enc = await api.encryptSecret(pass.value);
          if (!enc) { err.textContent = 'This system has no keychain available, so the password cannot be saved securely.'; return; }
          l.encryptedPassword = enc;
        }
        logins = existing ? logins.map((x) => (x.id === l.id ? l : x)) : [...logins, l];
        await save();
        await showList();
      };
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void showList() }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void ok() }, 'Save'));
      name.focus();
    };

    void showList();
    return [title, body, foot];
  }, undefined);
}

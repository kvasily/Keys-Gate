// Master password: the unlock prompt at start-up and the set / change / remove dialog.
import { alertDialog, modal } from './dialogs';
import { h } from './dom';
import { unlockVaultForSession } from './passwordVaultUi';
import { vaultAssist } from './vaultAssist';
import { APP_MASTER_LINK } from '../shared/passwordVault';

const api = window.kg;

function passwordField(autofocus = false): HTMLInputElement {
  return h('input', { type: 'password', autofocus, spellcheck: 'false', autocomplete: 'off' });
}

let inflight: Promise<boolean> | null = null;

/** Asks for the master password until it is right or the user skips. Resolves true when unlocked. */
export function unlockPrompt(reason?: string): Promise<boolean> {
  // One prompt at a time: start-up and a restored tab must not both ask.
  inflight ??= askUnlock(reason).finally(() => { inflight = null; });
  return inflight;
}

async function askUnlock(reason = 'Saved passwords are protected by a master password.'): Promise<boolean> {
  const status = await api.vaultStatus();
  if (!status.locked) return true;
  let error = '';
  for (;;) {
    const pass = await modal<string | null>((done) => {
      const input = passwordField(true);
      const inputVa = vaultAssist(input, { kind: 'existing', title: () => 'Key’s Gate master password', link: () => APP_MASTER_LINK });
      const submit = () => done(input.value);
      return [
        h('div', { class: 'dlg-title' }, 'Unlock Saved Passwords'),
        h('div', { class: 'dlg-body' },
          h('p', {}, reason),
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
            h('label', {}, 'Master password'), inputVa.el, h('button', { type: 'submit', hidden: true })),
          error ? h('p', { class: 'field-error' }, error) : null,
          h('p', { class: 'muted' }, 'You can skip this; sessions will then ask for their passwords.')),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Skip'),
          h('button', { class: 'btn primary', onclick: submit }, 'Unlock')),
      ];
    }, null);
    if (pass === null) return false;
    if (await api.unlockVault(pass)) return true;
    error = 'That master password is not right.';
  }
}

/** Tools > Master Password: set one, change it, or remove it. */
export async function masterPasswordDialog(): Promise<void> {
  const status = await api.vaultStatus();
  const result = await modal<{ current: string | null; next: string | null } | null>((done) => {
    const current = passwordField(status.hasMaster);
    const next = passwordField(!status.hasMaster);
    const again = passwordField();
    const currentVa = vaultAssist(current, { kind: 'existing', title: () => 'Key’s Gate master password', link: () => APP_MASTER_LINK });
    const nextVa = vaultAssist(next, { kind: 'new', also: [again], title: () => 'Key’s Gate master password', link: () => APP_MASTER_LINK });
    const err = h('p', { class: 'field-error' });
    const fail = (msg: string) => { err.textContent = msg; };
    const save = () => {
      if (next.value.length < 8) return fail('Use at least 8 characters.');
      if (next.value !== again.value) return fail('The two new passwords are different.');
      done({ current: status.hasMaster ? current.value : null, next: next.value });
    };
    const remove = () => done({ current: current.value, next: null });
    return [
      h('div', { class: 'dlg-title' }, status.hasMaster ? 'Change Master Password' : 'Set a Master Password'),
      h('div', { class: 'dlg-body' },
        h('p', {}, status.hasMaster
          ? 'Saved passwords are encrypted with your master password. Change it here, or remove it to go back to the system keychain.'
          : 'A master password encrypts saved passwords with a key only you know, instead of the system keychain. You will be asked for it each time the app starts.'),
        h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); save(); } },
          status.hasMaster ? h('label', {}, 'Current password') : null, status.hasMaster ? currentVa.el : null,
          h('label', {}, 'New password'), nextVa.el,
          h('label', {}, 'Repeat new password'), again,
          h('button', { type: 'submit', hidden: true })),
        !status.keychain && !status.hasMaster ? h('p', { class: 'muted' }, 'This computer has no system keychain, so a master password is the only way to save passwords here.') : null,
        err),
      h('div', { class: 'dlg-foot' },
        status.hasMaster && status.keychain ? h('button', { class: 'btn danger', style: 'margin-right:auto', onclick: remove }, 'Remove Master Password') : null,
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: save }, 'Save')),
    ];
  }, null);
  if (!result) return;
  const r = await api.setMasterPassword(result.current, result.next);
  if (!r.ok) return alertDialog('Master Password', r.error);
  const lost = r.value.dropped ? ` ${r.value.dropped} saved password(s) could not be read and were removed; enter them again when asked.` : '';
  await alertDialog('Master Password', (result.next ? 'Master password saved.' : 'Master password removed. Saved passwords now use the system keychain.') + lost);
}

/** Tools > Lock Saved Passwords. */
export async function lockVault(): Promise<void> {
  const status = await api.vaultStatus();
  if (!status.hasMaster) return alertDialog('Lock Saved Passwords', 'Set a master password first (Tools > Master Password).');
  await api.lockVault();
  resetUnlockSkip();
  await alertDialog('Lock Saved Passwords', 'Saved passwords are locked. You will be asked for the master password the next time one is needed.');
}

let skipped = false;

/**
 * Before connecting a session that uses a saved secret, offers to unlock the master password.
 * Asks once; after Skip the session goes on and asks for its password as usual.
 */
export async function unlockForSession(session: import('../shared/types').SessionConfig): Promise<void> {
  await unlockVaultForSession(session);
  const usesSecret = !!session.encryptedPassword || !!session.loginId || !!session.logonActions?.some((a) => a.encryptedSend);
  if (!usesSecret || skipped) return;
  if (!(await api.vaultStatus()).locked) return;
  if (!(await unlockPrompt(`"${session.name || session.host}" uses a saved password. Enter the master password to use it.`))) skipped = true;
}

/** Sets whether the user skipped unlocking; after locking on purpose, asking again is fine. */
export function resetUnlockSkip(skip = false): void {
  skipped = skip;
}

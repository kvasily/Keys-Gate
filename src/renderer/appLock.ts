// Locking the whole app: a cover over the window that only the lock password (or the master
// password, when one is set) removes. Open sessions stay connected underneath. Also the
// Tools > App Lock dialog and the offer to set a password the first time the app runs.
import { AUTO_LOCK_CHOICES, checkAppLockForm, type AppLockOptions } from '../shared/productivity';
import { modal, setDialogGate } from './dialogs';
import { h, icon } from './dom';
import { tr } from './localize';

const api = window.kg;

/** Remembers "ask at start" outside the settings file, so the cover is up before settings load. */
const START_KEY = 'app-lock-on-start';
const OFFER_KEY = 'app-lock-offer-done';

/** Where the App Lock options are kept (the app settings). */
export interface AppLockStore {
  readonly appLockOptions: AppLockOptions;
  saveAppLockOptions(o: AppLockOptions): Promise<void>;
}

let cover: HTMLDialogElement | null = null;
let waiters: (() => void)[] = [];

export function isAppLocked(): boolean {
  return !!cover;
}

/** Resolves once the app is unlocked (at once when it isn't locked). */
export function whenUnlocked(): Promise<void> {
  return cover ? new Promise((r) => waiters.push(r)) : Promise.resolve();
}

setDialogGate(whenUnlocked);

// While locked, keys go only to the password field: no app shortcut reaches anything else.
window.addEventListener('keydown', (e) => { if (cover) e.stopImmediatePropagation(); }, { capture: true });

function rememberStart(on: boolean): void {
  try { localStorage.setItem(START_KEY, on ? '1' : ''); } catch { /* the cover just comes up a moment later */ }
}

const lockWatchers: (() => void)[] = [];

/** Calls `fn` each time the app locks (for example to lock notes folders too). */
export function onAppLock(fn: () => void): void {
  lockWatchers.push(fn);
}

function showCover(): void {
  if (cover) return;
  for (const fn of lockWatchers) { try { fn(); } catch { /* locking must go ahead */ } }
  (document.activeElement as HTMLElement | null)?.blur?.();
  const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Password' });
  const label = h('label', {}, 'Password');
  const err = h('div', { class: 'field-error', role: 'alert' });
  const button = h('button', { class: 'btn primary', type: 'submit' }, 'Unlock');
  let busy = false;
  void api.lockStatus().then((st) => { label.textContent = tr(st.usesMaster ? 'Master password' : 'Lock password'); });
  const submit = async () => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    try {
      const pw = input.value;
      const r = await api.verifyLock(pw);
      if (!r.ok) {
        err.textContent = r.waitMs
          ? tr('Too many wrong tries. Wait {n} seconds.').replace('{n}', String(Math.ceil(r.waitMs / 1000)))
          : tr('That password is not right.');
        input.select();
        return;
      }
      // The master password also unlocks saved passwords, so they don't ask a second time.
      if ((await api.lockStatus()).usesMaster && (await api.vaultStatus()).locked) await api.unlockVault(pw);
      removeCover();
    } finally {
      busy = false;
      button.disabled = false;
    }
  };
  const d = h('dialog', { class: 'app-lock' },
    h('div', { class: 'lock-box app-lock-box' },
      icon('lock'),
      h('div', { class: 'lock-title' }, 'Key’s Gate is locked'),
      h('div', { class: 'muted small' }, 'Open sessions stay connected.'),
      h('form', { class: 'app-lock-form', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } }, label, input, button),
      err)) as HTMLDialogElement;
  d.oncancel = (e) => e.preventDefault(); // Escape does not unlock
  document.body.append(d);
  d.showModal();
  input.focus();
  cover = d;
}

function removeCover(): void {
  cover?.close();
  cover?.remove();
  cover = null;
  const w = waiters;
  waiters = [];
  w.forEach((r) => r());
}

/** At start-up, before anything else is shown: puts the cover up if the last run asked for it. */
export function coverEarly(): void {
  try { if (localStorage.getItem(START_KEY) === '1') showCover(); } catch { /* checked again once settings load */ }
}

/** At start-up, once settings are loaded: locks if the user asked for that, and waits for the unlock. */
export async function lockAtStart(store: AppLockStore): Promise<void> {
  const on = store.appLockOptions.onStart;
  rememberStart(on);
  const st = await api.lockStatus();
  if (!on || !st.hasPassword) {
    if (cover) removeCover(); // the setting changed since last time, or the password was removed
    return;
  }
  showCover();
  await whenUnlocked();
}

/**
 * Locks the app. Without a password yet, asks for one first (Tools > App Lock); an automatic
 * lock (idle, sleep) does nothing then, as there is nothing to unlock with.
 */
export async function lockApp(store: AppLockStore, opts: { auto?: boolean } = {}): Promise<void> {
  if (cover) return;
  if (!(await api.lockStatus()).hasPassword) {
    if (opts.auto) return;
    await appLockDialog(store, { reason: 'Choose a password to lock Key’s Gate with.' });
    if (!(await api.lockStatus()).hasPassword) return;
  }
  showCover();
}

let lastUse = Date.now();

/** Counts keyboard and mouse use in `w` as using the app. */
export function trackActivity(w: Window): void {
  const touch = () => { lastUse = Date.now(); };
  for (const ev of ['keydown', 'mousedown', 'wheel', 'mousemove']) w.addEventListener(ev, touch, { capture: true, passive: true });
}

/** Locks after `minutes` without keyboard or mouse use. */
export function watchIdleApp(minutes: () => number, lock: () => void): void {
  trackActivity(window);
  setInterval(() => {
    const m = minutes();
    if (m > 0 && !cover && Date.now() - lastUse > m * 60000) { lastUse = Date.now(); lock(); }
  }, 15000);
}

function passwordField(autofocus = false): HTMLInputElement {
  return h('input', { type: 'password', autofocus, autocomplete: 'off', spellcheck: 'false' });
}

const inline = (field: HTMLElement, note: string) => h('div', { class: 'inline' }, field, h('span', {}, note));

/** Tools > App Lock: set, change or remove the lock password, and when to lock. */
export async function appLockDialog(store: AppLockStore, opts: { reason?: string } = {}): Promise<void> {
  let options = { ...store.appLockOptions };
  let error = '';
  for (;;) {
    const st = await api.lockStatus();
    const own = st.hasPassword && !st.usesMaster; // a lock password of its own, that can be changed here
    const r = await modal<{ kind: 'save' | 'remove'; current: string; next: string; options: AppLockOptions } | null>((done) => {
      const current = passwordField(own);
      const next = passwordField(!st.hasPassword);
      const again = passwordField();
      const onStart = h('input', { type: 'checkbox', checked: options.onStart });
      const onSleep = h('input', { type: 'checkbox', checked: options.onSleep });
      const auto = h('select', {}, ...AUTO_LOCK_CHOICES.map(([m, l]) => h('option', { value: String(m), selected: m === options.autoLockMinutes }, l)));
      const err = h('div', { class: 'field-error' }, error);
      const read = (): AppLockOptions => ({ onStart: onStart.checked, onSleep: onSleep.checked, autoLockMinutes: Number(auto.value) });
      const save = () => {
        const o = read();
        const problem = checkAppLockForm({ hasPassword: st.hasPassword, next: next.value, again: again.value, options: o });
        if (problem) { err.textContent = tr(problem); return; }
        done({ kind: 'save', current: current.value, next: next.value, options: o });
      };
      const remove = () => {
        if (!current.value) { err.textContent = tr('Enter the current password to remove it.'); current.focus(); return; }
        done({ kind: 'remove', current: current.value, next: '', options: read() });
      };
      return [
        h('div', { class: 'dlg-title' }, 'App Lock'),
        h('div', { class: 'dlg-body' },
          opts.reason ? h('p', {}, opts.reason) : null,
          h('p', {}, 'Locking hides Key’s Gate behind a password until it is entered again. Open sessions stay connected while it is locked.'),
          st.usesMaster ? h('p', { class: 'muted' }, 'Key’s Gate unlocks with your master password (Tools > Master Password).') : null,
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); save(); } },
            own ? h('label', {}, 'Current password') : null, own ? current : null,
            !st.usesMaster ? h('label', {}, own ? 'New password' : 'Lock password') : null, !st.usesMaster ? next : null,
            !st.usesMaster ? h('label', {}, 'Repeat password') : null, !st.usesMaster ? again : null,
            own ? h('span', {}) : null, own ? h('span', { class: 'muted small' }, 'Leave the new password empty to keep the current one.') : null,
            h('label', {}, 'Startup'), inline(onStart, 'Ask for the password when Key’s Gate starts'),
            h('label', {}, 'Computer'), inline(onSleep, 'Lock when the computer locks or sleeps'),
            h('label', {}, 'Auto lock'), auto,
            h('span', {}), h('span', { class: 'muted small' }, 'Locks Key’s Gate after that long without keyboard or mouse use.'),
            h('button', { type: 'submit', hidden: true })),
          err),
        h('div', { class: 'dlg-foot' },
          own ? h('button', { class: 'btn danger', style: 'margin-right:auto', onclick: remove }, 'Remove Password') : null,
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: save }, 'Save')),
      ];
    }, null);
    if (!r) return;
    options = r.options;
    if (r.kind === 'remove') {
      const res = await api.changeLockPassword(r.current, null);
      if (!res.ok) { error = res.error; continue; }
      // Nothing left to unlock with, so nothing should lock.
      options = { onStart: false, onSleep: false, autoLockMinutes: 0 };
    } else if (r.next) {
      const res = own ? await api.changeLockPassword(r.current, r.next) : await api.setLockPassword(r.next);
      if (!res.ok) { error = res.error; continue; }
    }
    await store.saveAppLockOptions(options);
    rememberStart(options.onStart);
    return;
  }
}

/** Whether to offer a lock password: a brand-new user who has not seen the offer yet. */
export function shouldOfferAppLock(firstRun: boolean): boolean {
  try {
    if (localStorage.getItem(OFFER_KEY)) return false;
    if (!firstRun) { localStorage.setItem(OFFER_KEY, 'existing'); return false; }
  } catch { return false; }
  return true;
}

/** First run: offers to protect the app with a password. Not Now loses nothing (Tools > App Lock). */
export async function firstRunAppLockDialog(store: AppLockStore): Promise<void> {
  try { localStorage.setItem(OFFER_KEY, 'shown'); } catch { /* offered again next time */ }
  if ((await api.lockStatus()).hasPassword) return;
  let error = '';
  for (;;) {
    const r = await modal<{ pw: string; onStart: boolean } | null>((done) => {
      const pw = passwordField(true);
      const again = passwordField();
      const onStart = h('input', { type: 'checkbox', checked: true });
      const err = h('div', { class: 'field-error' }, error);
      const ok = () => {
        const problem = pw.value ? checkAppLockForm({ hasPassword: false, next: pw.value, again: again.value, options: { onStart: onStart.checked, onSleep: false, autoLockMinutes: 0 } }) : 'Enter a password, or choose Not Now.';
        if (problem) { err.textContent = tr(problem); return; }
        done({ pw: pw.value, onStart: onStart.checked });
      };
      return [
        h('div', { class: 'dlg-title' }, 'Protect Key’s Gate with a Password?'),
        h('div', { class: 'dlg-body' },
          h('p', {}, 'With a password you can lock Key’s Gate when you step away, and have it ask for the password each time it starts. Open sessions stay connected while it is locked.'),
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            h('label', {}, 'Lock password'), pw,
            h('label', {}, 'Repeat password'), again,
            h('label', {}, 'Startup'), inline(onStart, 'Ask for the password when Key’s Gate starts'),
            h('button', { type: 'submit', hidden: true })),
          err,
          h('p', { class: 'muted small' }, 'You can set this up or change it later in Tools > App Lock.')),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Not Now'),
          h('button', { class: 'btn primary', onclick: ok }, 'Set Password')),
      ];
    }, null);
    if (!r) return;
    const res = await api.setLockPassword(r.pw);
    if (!res.ok) { error = res.error; continue; }
    await store.saveAppLockOptions({ ...store.appLockOptions, onStart: r.onStart });
    rememberStart(r.onStart);
    return;
  }
}

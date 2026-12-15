// Locking tabs: the screen is covered and input is blocked while the sessions stay connected.
// Unlocking takes the master password, or a lock password chosen the first time.
import { alertDialog, modal } from './dialogs';
import { h, icon } from './dom';
import { vaultAssist } from './vaultAssist';
import { APP_MASTER_LINK, APP_TAB_LOCK_LINK } from '../shared/passwordVault';

const api = window.kg;

export interface LockableTab {
  locked: boolean;
  readonly host: HTMLElement;
  readonly tabEl: HTMLElement;
}

const overlays = new WeakMap<LockableTab, HTMLElement>();

/** Makes sure there is a password to unlock with. false: the user cancelled. */
async function ensurePassword(): Promise<boolean> {
  const st = await api.lockStatus();
  if (st.hasPassword) return true;
  for (let error = ''; ;) {
    const pw = await modal<string | null>((done) => {
      const a = h('input', { type: 'password', autofocus: true, autocomplete: 'off' });
      const b = h('input', { type: 'password', autocomplete: 'off' });
      const aVa = vaultAssist(a, { kind: 'new', also: [b], title: () => 'Key’s Gate tab lock password', link: () => APP_TAB_LOCK_LINK });
      const ok = () => done(a.value === b.value ? a.value : '\u0000');
      return [
        h('div', { class: 'dlg-title' }, 'Choose a Lock Password'),
        h('div', { class: 'dlg-body' },
          h('p', {}, 'Locked tabs stay connected but hide their contents until this password is entered. (With a master password set, that unlocks them instead.)'),
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            h('label', {}, 'Password'), aVa.el, h('label', {}, 'Repeat'), b, h('button', { type: 'submit', hidden: true })),
          error ? h('div', { class: 'field-error' }, error) : null),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'Lock')),
      ];
    }, null);
    if (pw === null) return false;
    if (pw === '\u0000') { error = 'The two passwords are different.'; continue; }
    const r = await api.setLockPassword(pw);
    if (r.ok) return true;
    error = r.error;
  }
}

export class TabLocker {
  private unlocking: Promise<boolean> | null = null;

  constructor(private readonly allTabs: () => LockableTab[], private readonly onChange: () => void) {}

  get anyLocked(): boolean {
    return this.allTabs().some((t) => t.locked);
  }

  /** Locks the given tabs (all of them when none are given). */
  async lock(tabs?: LockableTab[], opts: { askForPassword?: boolean } = {}): Promise<void> {
    const targets = (tabs ?? this.allTabs()).filter((t) => !t.locked);
    if (!targets.length) return;
    if (opts.askForPassword === false) {
      if (!(await api.lockStatus()).hasPassword) return; // auto-lock without a password set: nothing to unlock with
    } else if (!(await ensurePassword())) return;
    (document.activeElement as HTMLElement | null)?.blur();
    for (const t of targets) {
      t.locked = true;
      t.tabEl.classList.add('locked');
      t.tabEl.insertBefore(icon('lock', 'tab-lock'), t.tabEl.children[1] ?? null);
      const overlay = h('div', { class: 'lock-overlay' },
        h('div', { class: 'lock-box' },
          icon('lock'),
          h('div', { class: 'lock-title' }, 'Locked'),
          h('div', { class: 'muted small' }, 'The session is still connected.'),
          h('button', { class: 'btn primary', onclick: () => void this.unlock() }, 'Unlock...')));
      overlays.set(t, overlay);
      t.host.append(overlay);
    }
    this.onChange();
  }

  /** Asks for the password and unlocks every locked tab. */
  unlock(): Promise<boolean> {
    this.unlocking ??= this.askUnlock().finally(() => { this.unlocking = null; });
    return this.unlocking;
  }

  private async askUnlock(): Promise<boolean> {
    const st = await api.lockStatus();
    let error = '';
    for (;;) {
      const pw = await modal<string | null>((done) => {
        const input = h('input', { type: 'password', autofocus: true, autocomplete: 'off' });
        const inputVa = vaultAssist(input, { kind: 'existing', title: () => 'Key’s Gate tab lock password', link: () => (st.usesMaster ? APP_MASTER_LINK : APP_TAB_LOCK_LINK) });
        return [
          h('div', { class: 'dlg-title' }, 'Unlock Tabs'),
          h('div', { class: 'dlg-body' },
            h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); done(input.value); } },
              h('label', {}, st.usesMaster ? 'Master password' : 'Lock password'), inputVa.el, h('button', { type: 'submit', hidden: true })),
            error ? h('div', { class: 'field-error' }, error) : null),
          h('div', { class: 'dlg-foot' },
            h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
            h('button', { class: 'btn primary', onclick: () => done(input.value) }, 'Unlock')),
        ];
      }, null);
      if (pw === null) return false;
      const r = await api.verifyLock(pw);
      if (r.ok) break;
      error = r.waitMs ? `Too many wrong tries. Wait ${Math.ceil(r.waitMs / 1000)} seconds.` : 'That password is not right.';
    }
    for (const t of this.allTabs()) {
      if (!t.locked) continue;
      t.locked = false;
      t.tabEl.classList.remove('locked');
      t.tabEl.querySelector('.tab-lock')?.remove();
      overlays.get(t)?.remove();
      overlays.delete(t);
    }
    this.onChange();
    return true;
  }
}

/** Locks every tab after `minutes` without keyboard or mouse use. */
export function watchIdle(minutes: () => number, lock: () => void): void {
  let last = Date.now();
  const touch = () => { last = Date.now(); };
  for (const ev of ['keydown', 'mousedown', 'wheel', 'mousemove']) window.addEventListener(ev, touch, { capture: true, passive: true });
  setInterval(() => {
    const m = minutes();
    if (m > 0 && Date.now() - last > m * 60000) { touch(); lock(); }
  }, 15000);
}

export async function explainNoTabs(): Promise<void> {
  await alertDialog('Lock', 'There are no tabs to lock.');
}

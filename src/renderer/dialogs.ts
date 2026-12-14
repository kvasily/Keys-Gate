// Modal dialogs: all built on one <dialog> element, one at a time, queued.
import type { HostKeyDecision } from '../main/sshConnection';
import type { AuthMethod, CredentialPrompt, HostKeyPrompt, SessionConfig } from '../shared/types';
import { newSession } from '../shared/types';
import { h } from './dom';

const dlg = () => document.getElementById('dialog') as HTMLDialogElement;
let queue: Promise<unknown> = Promise.resolve();

/** Shows a dialog; `build` wires up the content and calls `done` with the result. */
function modal<T>(build: (done: (v: T) => void) => HTMLElement[], cancelValue: T): Promise<T> {
  const run = () =>
    new Promise<T>((resolve) => {
      const d = dlg();
      let settled = false;
      const done = (v: T) => {
        if (settled) return;
        settled = true;
        d.close();
        d.replaceChildren();
        resolve(v);
      };
      d.replaceChildren(...build(done));
      d.oncancel = (e) => {
        e.preventDefault();
        done(cancelValue);
      };
      d.showModal();
      (d.querySelector('[autofocus]') as HTMLElement | null)?.focus();
    });
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

export function alertDialog(title: string, message: string): Promise<void> {
  return modal<void>((done) => [
    h('div', { class: 'dlg-title' }, title),
    h('div', { class: 'dlg-body' }, h('p', {}, message)),
    h('div', { class: 'dlg-foot' }, h('button', { class: 'btn primary', autofocus: true, onclick: () => done() }, 'OK')),
  ], undefined);
}

export function confirmDialog(title: string, message: string, okLabel = 'OK', danger = false): Promise<boolean> {
  return modal<boolean>((done) => [
    h('div', { class: 'dlg-title' }, title),
    h('div', { class: 'dlg-body' }, h('p', {}, message)),
    h('div', { class: 'dlg-foot' },
      h('button', { class: 'btn', onclick: () => done(false) }, 'Cancel'),
      h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, autofocus: true, onclick: () => done(true) }, okLabel)),
  ], false);
}

export function textDialog(title: string, label: string, value: string): Promise<string | null> {
  return modal<string | null>((done) => {
    const input = h('input', { type: 'text', value, autofocus: true, spellcheck: 'false' });
    const form = h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); done(input.value); } },
      h('label', {}, label), input);
    return [
      h('div', { class: 'dlg-title' }, title),
      h('div', { class: 'dlg-body' }, form),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => done(input.value) }, 'OK')),
    ];
  }, null);
}

export function hostKeyDialog(p: HostKeyPrompt): Promise<HostKeyDecision> {
  const target = p.port === 22 ? p.host : `${p.host}:${p.port}`;
  return modal<HostKeyDecision>((done) => [
    h('div', { class: 'dlg-title' }, p.previousFingerprint ? 'Host key has CHANGED' : 'New host key'),
    h('div', { class: 'dlg-body' },
      p.previousFingerprint
        ? h('p', { class: 'warn-box' },
            `The key presented by ${target} does not match the one saved earlier. This can mean someone is intercepting the connection, or that the server was reinstalled. Only continue if you know why it changed.`)
        : h('p', {}, `This is the first connection to ${target}. Check that the fingerprint matches the server before trusting it.`),
      p.previousFingerprint ? h('p', {}, 'Saved fingerprint:') : null,
      p.previousFingerprint ? h('p', { class: 'fp' }, p.previousFingerprint) : null,
      h('p', {}, `Presented ${p.keyType} key fingerprint:`),
      h('p', { class: 'fp' }, p.fingerprint)),
    h('div', { class: 'dlg-foot' },
      h('button', { class: 'btn left', onclick: () => done('reject'), autofocus: !!p.previousFingerprint }, 'Disconnect'),
      h('button', { class: 'btn', onclick: () => done('accept-once') }, 'Accept Once'),
      h('button', { class: `btn ${p.previousFingerprint ? 'danger' : 'primary'}`, autofocus: !p.previousFingerprint, onclick: () => done('accept-save') },
        p.previousFingerprint ? 'Replace and Save' : 'Accept and Save')),
  ], 'reject');
}

export function credentialDialog(p: CredentialPrompt): Promise<string[] | null> {
  return modal<string[] | null>((done) => {
    const inputs = p.prompts.map((q, i) =>
      h('input', { type: q.echo ? 'text' : 'password', autofocus: i === 0, spellcheck: 'false', autocomplete: 'off' }));
    const submit = () => done(inputs.map((i) => i.value));
    const form = h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
      ...p.prompts.flatMap((q, i) => [h('label', {}, q.prompt.replace(/:\s*$/, '')), inputs[i]]),
      h('button', { type: 'submit', hidden: true }));
    return [
      h('div', { class: 'dlg-title' }, p.title),
      h('div', { class: 'dlg-body' }, p.instructions ? h('p', {}, p.instructions) : null, form),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: submit }, 'OK')),
    ];
  }, null);
}

const AUTH_LABELS: Record<AuthMethod, string> = {
  publickey: 'Public key',
  'keyboard-interactive': 'Keyboard interactive',
  password: 'Password',
  agent: 'SSH agent',
};
const TERM_TYPES = ['xterm-256color', 'xterm', 'vt100', 'vt102', 'vt220', 'ansi', 'linux', 'screen-256color'];

export interface SessionDialogResult {
  session: SessionConfig;
  connect: boolean;
  save: boolean;
}

/**
 * Session properties. mode 'quick' offers Connect with an optional Save; mode 'edit' saves only;
 * mode 'new' saves, with an extra Save and Connect.
 */
export function sessionDialog(
  initial: SessionConfig,
  mode: 'quick' | 'edit' | 'new',
  encrypt: (plain: string) => Promise<string | null>,
  chooseKey: () => Promise<string | null>,
): Promise<SessionDialogResult | null> {
  return modal<SessionDialogResult | null>((done) => {
    const s: SessionConfig = structuredClone(initial);
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | number | boolean | undefined> = {}) =>
      h(tag, attrs as Record<string, string>);

    const name = el('input', { type: 'text', value: s.name, spellcheck: 'false' });
    const host = el('input', { type: 'text', value: s.host, spellcheck: 'false', autofocus: true, placeholder: 'hostname or IP' });
    const port = el('input', { type: 'number', value: s.port, min: 1, max: 65535 });
    const user = el('input', { type: 'text', value: s.username, spellcheck: 'false' });
    const description = el('textarea', { rows: 2 });
    description.value = s.description ?? '';

    // Authentication: ordered, toggleable list.
    const order: AuthMethod[] = [...s.authMethods, ...(Object.keys(AUTH_LABELS) as AuthMethod[]).filter((m) => !s.authMethods.includes(m))];
    const enabled = new Set(s.authMethods);
    const authList = h('div', { class: 'auth-list' });
    const renderAuth = () => {
      authList.replaceChildren(...order.map((m, i) => {
        const cb = el('input', { type: 'checkbox', checked: enabled.has(m) });
        cb.onchange = () => (cb.checked ? enabled.add(m) : enabled.delete(m));
        const move = (d: number) => () => {
          const j = i + d;
          if (j < 0 || j >= order.length) return;
          [order[i], order[j]] = [order[j], order[i]];
          renderAuth();
        };
        return h('div', { class: 'auth-item' }, cb, h('span', { class: 'grow' }, AUTH_LABELS[m]),
          h('button', { type: 'button', title: 'Move up', onclick: move(-1) }, '▲'),
          h('button', { type: 'button', title: 'Move down', onclick: move(1) }, '▼'));
      }));
    };
    renderAuth();
    const keyPath = el('input', { type: 'text', value: s.privateKeyPath ?? '', spellcheck: 'false', placeholder: '~/.ssh/id_ed25519' });
    const browse = h('button', { type: 'button', class: 'btn', onclick: async () => {
      const p = await chooseKey();
      if (p) keyPath.value = p;
    } }, 'Browse...');
    const savePw = el('input', { type: 'checkbox', checked: !!s.encryptedPassword });
    const password = el('input', { type: 'password', autocomplete: 'off', placeholder: s.encryptedPassword ? '(saved, type to replace)' : '' });

    const termType = el('select');
    for (const t of new Set([s.terminal.terminalType, ...TERM_TYPES])) termType.append(h('option', { value: t, selected: t === s.terminal.terminalType }, t));
    const fontFamily = el('input', { type: 'text', value: s.terminal.fontFamily });
    const fontSize = el('input', { type: 'number', value: s.terminal.fontSize, min: 6, max: 48 });
    const scrollback = el('input', { type: 'number', value: s.terminal.scrollback, min: 0, max: 1000000, step: 1000 });
    const keepAlive = el('input', { type: 'number', value: s.keepAliveSeconds, min: 0, max: 3600 });
    const saveQuick = el('input', { type: 'checkbox', checked: false });

    const pages: Record<string, HTMLElement> = {
      Connection: h('div', { class: 'form-grid' },
        h('label', {}, 'Protocol'), h('span', {}, 'SSH2'),
        h('label', {}, 'Hostname'), host,
        h('label', {}, 'Port'), port,
        h('label', {}, 'Username'), user,
        mode !== 'quick' ? h('label', {}, 'Session name') : null, mode !== 'quick' ? name : null,
        mode !== 'quick' ? h('label', {}, 'Description') : null, mode !== 'quick' ? description : null,
        mode === 'quick' ? h('label', {}, 'Save session') : null,
        mode === 'quick' ? h('div', { class: 'inline' }, saveQuick, h('span', {}, 'Add to the session manager')) : null),
      Authentication: h('div', { class: 'form-grid' },
        h('label', {}, 'Methods'), authList,
        h('label', {}, 'Private key'), h('div', { class: 'inline' }, keyPath, browse),
        h('label', {}, 'Save password'), h('div', { class: 'inline' }, savePw, h('span', {}, 'Encrypted with your OS keychain')),
        h('label', {}, 'Password'), password),
      Terminal: h('div', { class: 'form-grid' },
        h('label', {}, 'Terminal type'), termType,
        h('label', {}, 'Font'), fontFamily,
        h('label', {}, 'Font size'), fontSize,
        h('label', {}, 'Scrollback lines'), scrollback),
      Advanced: h('div', { class: 'form-grid' },
        h('label', {}, 'Keepalive (sec)'), keepAlive,
        h('span', { class: 'full', style: 'color: var(--muted)' }, '0 turns keepalive off.')),
    };
    const body = h('div', { class: 'dlg-body' });
    const tabs = h('div', { class: 'dlg-tabs' });
    const show = (key: string) => {
      body.replaceChildren(pages[key], error);
      for (const b of tabs.children) b.classList.toggle('active', b.textContent === key);
    };
    for (const key of Object.keys(pages)) tabs.append(h('button', { type: 'button', onclick: () => show(key) }, key));
    const error = h('div', { class: 'field-error' });

    const collect = async (): Promise<SessionConfig | null> => {
      const hostname = host.value.trim();
      const p = Number(port.value);
      if (!hostname) { show('Connection'); error.textContent = 'Enter a hostname.'; return null; }
      if (!Number.isInteger(p) || p < 1 || p > 65535) { show('Connection'); error.textContent = 'Port must be 1 to 65535.'; return null; }
      const methods = order.filter((m) => enabled.has(m));
      if (!methods.length) { show('Authentication'); error.textContent = 'Enable at least one authentication method.'; return null; }
      let encryptedPassword = savePw.checked ? s.encryptedPassword : undefined;
      if (savePw.checked && password.value) {
        encryptedPassword = (await encrypt(password.value)) ?? undefined;
        if (!encryptedPassword) { error.textContent = 'This system has no keychain available, so the password cannot be saved securely.'; return null; }
      }
      return newSession({
        ...s,
        name: name.value.trim() || (user.value.trim() ? `${user.value.trim()}@${hostname}` : hostname),
        host: hostname,
        port: p,
        username: user.value.trim(),
        description: description.value.trim() || undefined,
        authMethods: methods,
        privateKeyPath: keyPath.value.trim() || undefined,
        encryptedPassword,
        keepAliveSeconds: Math.max(0, Number(keepAlive.value) || 0),
        terminal: {
          ...s.terminal,
          terminalType: termType.value,
          fontFamily: fontFamily.value.trim() || s.terminal.fontFamily,
          fontSize: Math.min(48, Math.max(6, Number(fontSize.value) || 14)),
          scrollback: Math.max(0, Number(scrollback.value) || 0),
        },
      });
    };
    const finish = (connect: boolean, save: boolean) => async () => {
      const result = await collect();
      if (result) done({ session: result, connect, save: save || (mode === 'quick' && saveQuick.checked) });
    };
    body.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
        e.preventDefault();
        void finish(mode !== 'edit', mode !== 'quick')();
      }
    });
    show('Connection');
    const title = mode === 'quick' ? 'Quick Connect' : mode === 'new' ? 'New Session' : `Session Properties: ${s.name}`;
    return [
      h('div', { class: 'dlg-title' }, title),
      tabs,
      body,
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        mode === 'new' ? h('button', { class: 'btn', onclick: finish(false, true) }, 'Save') : null,
        mode === 'quick'
          ? h('button', { class: 'btn primary', onclick: finish(true, false) }, 'Connect')
          : mode === 'new'
            ? h('button', { class: 'btn primary', onclick: finish(true, true) }, 'Save and Connect')
            : h('button', { class: 'btn primary', onclick: finish(false, true) }, 'OK')),
    ];
  }, null);
}

export { newSession };

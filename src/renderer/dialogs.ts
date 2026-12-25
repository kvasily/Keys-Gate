// Modal dialogs: all built on one <dialog> element, one at a time, queued.
import type { AuthMethod, CredentialPrompt, ForwardType, HostKeyDecision, HostKeyPrompt, PortForward, Protocol, ProxyConfig, ProxyType, SerialOptions, SessionConfig, ShellInfo } from '../shared/types';
import { MODELS } from '../shared/tn3270';
import type { BaudSearch } from '../shared/baudDetect';
import { DEFAULT_MODEM, dialString } from '../shared/modem';
import { EMULATION_TERMS } from '../shared/emulation';
import { validateForward } from '../shared/forwarding';
import { DEFAULT_LOG, type LogOptions } from '../shared/productivity';
import { ENCODINGS } from '../shared/encodings';
import { spacingValue } from '../shared/terminalPrefs';
import { indFileCommand, validateHostFile, type IndFileDirection, type IndFileHost, type IndFileOptions } from '../shared/indFile';
import { allSchemes, isBuiltinScheme } from '../shared/themes';
import { COMMON_BAUD_RATES, DEFAULT_PORTS, DEFAULT_RECONNECT, DEFAULT_SERIAL, PROTOCOL_LABELS, PROXY_DEFAULT_PORTS, hasHostPort, isNetworkProtocol, newSession } from '../shared/types';
import { h, uid } from './dom';
import { algorithmEditor } from './sshAlgoUi';
import { vaultAssist } from './vaultAssist';
import { tr } from './localize';
import { applyOptionHelp } from './optionHelp';
import { MAX_PASTE_DELAY, clampDelay, pasteStats } from '../shared/pasteSend';
import { loginLink, sshKeyLink, usernamePatch, type VaultEntryPatch } from '../shared/passwordVault';

const dlg = () => document.getElementById('dialog') as HTMLDialogElement;
let queue: Promise<unknown> = Promise.resolve();

/** True while a dialog is on screen. A second dialog would wait until it closes. */
export function dialogOpen(): boolean {
  return !!openDialog();
}

/** The dialog on screen, in the main or the notes window. */
export function openDialog(): HTMLDialogElement | null {
  return [dlg(), ...privateHosts].find((d) => d?.open) ?? null;
}

/** Dialogs of the notes window, while something it started may ask for one. */
const privateHosts: HTMLDialogElement[] = [];

/**
 * Runs `fn` with every dialog asked for meanwhile shown in `host`, the notes window's own dialog:
 * it may hold text of a note, which must not appear in the main window.
 */
export async function withDialogsIn<T>(host: HTMLDialogElement, fn: () => Promise<T>): Promise<T> {
  privateHosts.push(host);
  try { return await fn(); } finally { privateHosts.splice(privateHosts.lastIndexOf(host), 1); }
}

let gate: () => Promise<void> = () => Promise.resolve();

/** Dialogs wait for this before showing (the app lock holds them until it is unlocked). */
export function setDialogGate(fn: () => Promise<void>): void {
  gate = fn;
}

/** Shows a dialog; `build` wires up the content and calls `done` with the result. */
export function modal<T>(build: (done: (v: T) => void) => HTMLElement[], cancelValue: T): Promise<T> {
  const host = privateHosts[privateHosts.length - 1];
  const run = () => gate().then(() =>
    new Promise<T>((resolve) => {
      const d = host ?? dlg();
      // The notes window closed while this waited: its text must not show anywhere else.
      if (!d.ownerDocument.defaultView || !d.isConnected) { resolve(cancelValue); return; }
      let settled = false;
      const done = (v: T) => {
        if (settled) return;
        settled = true;
        d.close();
        d.replaceChildren();
        resolve(v);
      };
      d.replaceChildren(...build(done));
      linkLabels(d);
      applyOptionHelp(d);
      d.oncancel = (e) => {
        e.preventDefault();
        done(cancelValue);
      };
      d.showModal();
      (d.querySelector('[autofocus]') as HTMLElement | null)?.focus();
    }));
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

const CONTROL = 'input:not([type=hidden]), select, textarea';

/**
 * Dialogs lay out a <label> followed by its field. Ties each such label to the field it stands
 * before, so screen readers announce the field's name and clicking the label focuses it.
 */
export function linkLabels(root: ParentNode): void {
  for (const label of Array.from(root.querySelectorAll('label'))) {
    if (label.htmlFor || label.querySelector(CONTROL)) continue;
    const next = label.nextElementSibling;
    if (!next) continue;
    // A group of fields goes to the one field without a name of its own (the others carry aria-label).
    const unnamed = next.matches(CONTROL) ? [next] : Array.from(next.querySelectorAll(CONTROL)).filter((c) => !c.hasAttribute('aria-label'));
    const control = unnamed.length === 1 ? unnamed[0] : null;
    if (!control || control.closest('label')) continue;
    if (!control.id) control.id = uid('field');
    label.htmlFor = control.id;
  }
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

/** Asks the user to pick one of several options. Resolves with its value, or null. */
export function chooseDialog(title: string, label: string, options: { value: string; label: string }[], okLabel = 'OK'): Promise<string | null> {
  return modal<string | null>((done) => {
    const sel = h('select', {}, ...options.map((o) => h('option', { value: o.value }, o.label)));
    return [
      h('div', { class: 'dlg-title' }, title),
      h('div', { class: 'dlg-body' }, h('p', {}, label), sel),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => done(sel.value) }, okLabel)),
    ];
  }, null);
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
    h('div', { class: 'dlg-title' }, p.previousFingerprint ? (p.certificate ? 'Certificate has CHANGED' : 'Host key has CHANGED') : p.certificate ? 'Untrusted certificate' : 'New host key'),
    h('div', { class: 'dlg-body' },
      p.previousFingerprint
        ? h('p', { class: 'warn-box' },
            `The key presented by ${target} does not match the one saved earlier. This can mean someone is intercepting the connection, or that the server was reinstalled. Only continue if you know why it changed.`)
        : p.certificate
          ? h('p', {}, `The TLS certificate of ${target} (${p.certificate.subject}) is not vouched for by a trusted authority: ${p.certificate.reason}. Check that the fingerprint matches the server before trusting it.`)
          : h('p', {}, `This is the first connection to ${target}. Check that the fingerprint matches the server before trusting it.`),
      p.previousFingerprint ? h('p', {}, 'Saved fingerprint:') : null,
      p.previousFingerprint ? h('p', { class: 'fp' }, p.previousFingerprint) : null,
      h('p', {}, p.certificate ? 'Certificate fingerprint:' : `Presented ${p.keyType} key fingerprint:`),
      h('p', { class: 'fp' }, p.fingerprint)),
    h('div', { class: 'dlg-foot' },
      h('button', { class: 'btn left', onclick: () => done('reject'), autofocus: !!p.previousFingerprint }, 'Disconnect'),
      h('button', { class: 'btn', onclick: () => done('accept-once') }, 'Accept Once'),
      h('button', { class: `btn ${p.previousFingerprint ? 'danger' : 'primary'}`, autofocus: !p.previousFingerprint, onclick: () => done('accept-save') },
        p.previousFingerprint ? 'Replace and Save' : 'Accept and Save')),
  ], 'reject');
}

/** Where a sign-in prompt comes from: the session that asked, so a password saved from it is labeled. */
export interface CredentialContext {
  protocol: Protocol; host: string; port?: number; username?: string; sessionName?: string;
  /** The vault entry the session signs in with, when the vault is unlocked; the prompt can update it. */
  vaultEntry?: { id: string; title: string; username: string; patch: (patch: VaultEntryPatch) => Promise<string | null> };
}

export function credentialDialog(p: CredentialPrompt, ctx?: CredentialContext): Promise<string[] | null> {
  return modal<string[] | null>((done) => {
    const inputs = p.prompts.map((q, i) =>
      h('input', { type: q.echo ? 'text' : 'password', autofocus: i === 0, spellcheck: 'false', autocomplete: 'off' }));
    // Secret answers can come from the password vault; a key passphrase picked there is linked to
    // the key (its path is the last line of the instructions), so it fills by itself next time.
    // A sign-in password is linked to the server and user the same way, and saved with their names.
    const keyPath = p.title === 'Key passphrase' ? p.instructions.split('\n').pop()?.trim() : undefined;
    const user = p.prompts.findIndex((q) => q.echo);
    const who = () => (user >= 0 ? inputs[user].value.trim() : '') || ctx?.username || '';
    const server = () => (ctx ? `${ctx.host}${ctx.port ? `:${ctx.port}` : ''}` : '');
    const fields = inputs.map((input, i) => p.prompts[i].echo ? input : vaultAssist(input, {
      kind: 'existing',
      title: () => {
        if (keyPath || !ctx) return p.title;
        const target = [who(), ctx.host].filter(Boolean).join('@');
        return ctx.sessionName && ctx.sessionName !== target ? `${ctx.sessionName} (${target})` : target;
      },
      username: () => (keyPath ? '' : who()),
      usernameField: user >= 0 ? inputs[user] : undefined,
      url: () => (ctx && !keyPath ? `${ctx.protocol}://${server()}` : ''),
      source: () => {
        if (keyPath) return `${tr('SSH key')} ${keyPath}`;
        if (!ctx) return p.title;
        const label = `${PROTOCOL_LABELS[ctx.protocol] ?? ctx.protocol} ${tr('sign-in to')} ${[who(), server()].filter(Boolean).join('@')}`;
        const target = [who(), ctx.host].filter(Boolean).join('@');
        return ctx.sessionName && ctx.sessionName !== target ? `${label} (${tr('session')} “${ctx.sessionName}”)` : label;
      },
      link: () => (keyPath ? sshKeyLink(keyPath) : ctx ? loginLink(ctx.protocol, ctx.host, ctx.port, who() || undefined) : undefined),
    }).el);
    // The session's vault entry gave the wrong password (or none): offer to save the one typed now
    // into that same entry, instead of making a second entry or opening the vault for it.
    const pwIndex = p.prompts.findIndex((q) => !q.echo);
    const entry = !keyPath && pwIndex >= 0 ? ctx?.vaultEntry : undefined;
    const retry = /wrong password/i.test(p.instructions);
    const fixEntry = h('input', { type: 'checkbox', checked: retry, 'aria-label': 'Update the vault entry with this password' }) as HTMLInputElement;
    const fixRow = entry
      ? h('div', { class: 'full inline vault-entry-fix' }, fixEntry,
          h('span', { 'data-no-i18n': true }, tr('Update the vault entry “{title}” with this password').replace('{title}', entry.title || entry.username || '—')))
      : null;
    const problem = h('div', { class: 'error' });
    let busy = false;
    const submit = async () => {
      if (busy) return;
      if (entry && fixEntry.checked && inputs[pwIndex].value) {
        busy = true;
        const typedUser = who();
        const patch: VaultEntryPatch = { password: inputs[pwIndex].value, ...(typedUser && typedUser !== entry.username ? usernamePatch(entry, typedUser) : {}) };
        const err = await entry.patch(patch);
        busy = false;
        if (err) { problem.textContent = err; return; }
      }
      done(inputs.map((i) => i.value));
    };
    const form = h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); void submit(); } },
      ...p.prompts.flatMap((q, i) => [h('label', {}, q.prompt.replace(/:\s*$/, '')), fields[i]]),
      fixRow,
      h('button', { type: 'submit', hidden: true }));
    return [
      h('div', { class: 'dlg-title' }, p.title),
      h('div', { class: 'dlg-body' }, p.instructions ? h(/[\u2580-\u259f]|\n.*\n/.test(p.instructions) ? 'pre' : 'p', { class: 'prompt-instructions' }, p.instructions) : null, form, problem),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void submit() }, 'OK')),
    ];
  }, null);
}

const AUTH_LABELS: Record<AuthMethod, string> = {
  publickey: 'Public key',
  'keyboard-interactive': 'Keyboard interactive',
  password: 'Password',
  agent: 'SSH agent',
  smartcard: 'Smart card (PKCS#11)',
  kerberos: 'Kerberos (GSSAPI)',
};
export const TERM_TYPES = ['xterm-256color', 'xterm', 'vt100', 'vt102', 'vt220', 'ansi', 'linux', 'screen-256color', ...EMULATION_TERMS.map(([t]) => t)];
/** Option text: the TERM value, with the terminal's name for the emulations. */
const termLabel = (t: string) => { const e = EMULATION_TERMS.find(([term]) => term === t); return e ? `${t} (${e[2]})` : t; };

export interface SessionDialogResult {
  session: SessionConfig;
  connect: boolean;
  save: boolean;
}

/**
 * Session properties. mode 'quick' offers Connect with an optional Save; mode 'edit' saves only;
 * mode 'new' saves, with an extra Save and Connect. mode 'default' edits the default session
 * template: no host or name, and nothing is required.
 */
export interface SessionDialogDeps {
  encrypt: (plain: string) => Promise<string | null>;
  chooseKey: () => Promise<string | null>;
  listSerial?: () => Promise<{ path: string; description: string }[]>;
  findBaud?: (path: string, settings: Partial<SerialOptions>, onTry?: (baudRate: number, index: number, total: number) => void) => Promise<BaudSearch>;
  listShells?: () => Promise<ShellInfo[]>;
  /** Saved sessions, offered as jump hosts. */
  savedSessions?: SessionConfig[];
  savedLogins?: import('../shared/logins').SavedLogin[];
  /** Password vault entries to log in with; null when the vault is locked or none is open. */
  vaultEntries?: import('../shared/passwordVault').VaultEntry[] | null;
  /** Changes fields of a vault entry; returns an error message, or null when it worked. */
  patchVaultEntry?: (id: string, patch: import('../shared/passwordVault').VaultEntryPatch) => Promise<string | null>;
  /** Devices in the running Packet Tracer, for the Device field. */
  listPtDevices?: (host?: string, port?: number) => Promise<{ ok: true; devices: import('../shared/packetTracer').PtDevice[] } | { ok: false; error: string; needsPairing?: boolean }>;
  /** Algorithms the SSH library supports, for the SSH page. */
  sshCatalog?: import('../shared/sshAlgorithms').AlgorithmCatalog;
}

const PROXY_LABELS: Record<ProxyType, string> = {
  none: 'None (connect directly)',
  jump: 'Jump host (another saved SSH2 session)',
  socks5: 'SOCKS5 proxy',
  socks4: 'SOCKS4 / 4a proxy',
  http: 'HTTP proxy (CONNECT)',
  command: 'Proxy command',
};

/** Splits a command-line argument string, honouring double quotes. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) out.push(m[1] ?? m[2]);
  return out;
}

const joinArgs = (args: string[]) => args.map((a) => (/\s/.test(a) || !a ? `"${a}"` : a)).join(' ');

export function sessionDialog(
  initial: SessionConfig,
  mode: 'quick' | 'edit' | 'new' | 'default',
  deps: SessionDialogDeps,
): Promise<SessionDialogResult | null> {
  const { encrypt, chooseKey, listSerial = async () => [], findBaud, listShells = async () => [], savedSessions = [], savedLogins = [], vaultEntries = null, patchVaultEntry, listPtDevices } = deps;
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
    const p11Lib = el('input', { type: 'text', value: s.pkcs11?.library ?? '', spellcheck: 'false', placeholder: 'Empty: find OpenSC automatically' });
    const p11Token = el('input', { type: 'text', value: s.pkcs11?.token ?? '', spellcheck: 'false', placeholder: 'Empty: the first card found' });
    const krbPrincipal = el('input', { type: 'text', value: s.kerberos?.principal ?? '', spellcheck: 'false', placeholder: 'Empty: from your ticket, or username@default realm' });
    const krbService = el('input', { type: 'text', value: s.kerberos?.servicePrincipal ?? '', spellcheck: 'false', placeholder: 'Empty: host/<hostname>' });
    const certPath = el('input', { type: 'text', value: s.certificatePath ?? '', spellcheck: 'false', placeholder: 'Optional: <key>-cert.pub is used if present' });
    const browseCert = h('button', { type: 'button', class: 'btn', onclick: async () => {
      const p = await chooseKey();
      if (p) certPath.value = p;
    } }, 'Browse...');
    const algoEditor = deps.sshCatalog ? algorithmEditor(s.sshAlgorithms, deps.sshCatalog) : null;
    const browse = h('button', { type: 'button', class: 'btn', onclick: async () => {
      const p = await chooseKey();
      if (p) keyPath.value = p;
    } }, 'Browse...');
    const loginSel = el('select');
    loginSel.append(h('option', { value: '' }, savedLogins.length ? 'None (use the fields below)' : 'None (add one in Tools > Saved Logins)'),
      ...savedLogins.map((l) => h('option', { value: l.id, selected: l.id === s.loginId }, `${l.name}${l.username ? ` (${l.username})` : ''}`)));
    const loginNote = h('span', { class: 'muted small' });
    const applyLoginSel = () => {
      const l = savedLogins.find((x) => x.id === loginSel.value);
      loginNote.textContent = l
        ? `Uses ${[l.username && `username ${l.username}`, l.encryptedPassword && 'its saved password', l.privateKeyPath && 'its key'].filter(Boolean).join(', ') || 'nothing yet'}; fields below fill any gaps.`
        : '';
    };
    loginSel.onchange = applyLoginSel;
    applyLoginSel();
    // Password vault entry: shown by title; the vault itself is only read when connecting.
    const vaultSel = el('select');
    vaultSel.append(h('option', { value: '' }, 'None'));
    const byGroup = new Map<string, import('../shared/passwordVault').VaultEntry[]>();
    for (const e of vaultEntries ?? []) byGroup.set(e.groupPath, [...(byGroup.get(e.groupPath) ?? []), e]);
    for (const [group, list] of [...byGroup].sort((a, b) => a[0].localeCompare(b[0]))) {
      const opts = list.sort((a, b) => a.title.localeCompare(b.title)).map((e) =>
        h('option', { value: e.id, selected: e.id === s.vaultEntryId, 'data-no-i18n': true }, `${e.title || '—'}${e.username ? ` (${e.username})` : ''}`));
      if (group) vaultSel.append(h('optgroup', { label: group, 'data-no-i18n': true }, ...opts));
      else vaultSel.append(...opts);
    }
    if (s.vaultEntryId && !(vaultEntries ?? []).some((e) => e.id === s.vaultEntryId)) {
      vaultSel.append(h('option', { value: s.vaultEntryId, selected: true, 'data-no-i18n': true }, s.vaultEntryTitle || s.vaultEntryId));
    }
    const vaultNote = h('span', { class: 'muted small' }, vaultEntries
      ? 'Its password is used when the vault is unlocked (and its username, if the session has none); it takes the place of a saved login or password.'
      : 'Unlock or create a vault in Tools > Password Vault to pick an entry.');
    // When the session's username no longer matches its vault entry (say it was mistyped when
    // the entry was saved), offer to fix the entry too, so nobody has to open the vault for it.
    const vaultUserFix = el('input', { type: 'checkbox', checked: true, 'aria-label': 'Also change the username in the vault entry' });
    const vaultUserText = h('span', { 'data-no-i18n': true }); // holds usernames; translated above
    const vaultUserRow = h('div', { class: 'inline vault-user-fix', hidden: true }, vaultUserFix, vaultUserText);
    const vaultUserGap = h('span', { hidden: true }); // its empty label cell, hidden with it so the grid stays aligned
    const vaultEntryFor = (id: string) => (vaultEntries ?? []).find((e) => e.id === id);
    const updateVaultUserRow = () => {
      const e = vaultSel.value ? vaultEntryFor(vaultSel.value) : undefined;
      const typed = user.value.trim();
      const differs = !!e && !!patchVaultEntry && !!typed && typed !== e.username;
      vaultUserRow.hidden = vaultUserGap.hidden = !differs;
      if (differs) {
        vaultUserText.textContent = e!.username
          ? tr('Also change the username in the vault entry from “{old}” to “{new}”').replace('{old}', e!.username).replace('{new}', typed)
          : tr('Also save the username “{new}” in the vault entry').replace('{new}', typed);
      }
    };
    user.addEventListener('input', updateVaultUserRow);
    vaultSel.addEventListener('change', updateVaultUserRow);
    updateVaultUserRow();
    const savePw = el('input', { type: 'checkbox', checked: !!s.encryptedPassword });
    const password = el('input', { type: 'password', autocomplete: 'off', placeholder: s.encryptedPassword ? '(saved, type to replace)' : '' });
    // Generating or picking a vault password makes the session use that vault entry, so the
    // password is kept in one place instead of being copied into the session.
    const passwordVa = vaultAssist(password, {
      kind: 'new', usernameField: user, username: () => user.value.trim(),
      title: () => name.value.trim() || [user.value.trim(), host.value.trim()].filter(Boolean).join('@') || 'Session login',
      url: () => (host.value.trim() ? `${protocol.value}://${host.value.trim()}:${port.value}` : ''),
      source: () => {
        const target = [user.value.trim(), host.value.trim() ? `${host.value.trim()}:${port.value}` : ''].filter(Boolean).join('@');
        const label = `${PROTOCOL_LABELS[protocol.value as Protocol] ?? protocol.value} ${tr('sign-in to')} ${target}`;
        return name.value.trim() ? `${label} (${tr('session')} “${name.value.trim()}”)` : label;
      },
      link: () => (host.value.trim() ? loginLink(protocol.value, host.value.trim(), Number(port.value) || undefined, user.value.trim() || undefined) : undefined),
      onEntry: (e) => {
        if (![...vaultSel.options].some((o) => o.value === e.id)) vaultSel.append(h('option', { value: e.id, 'data-no-i18n': true }, `${e.title || '—'}${e.username ? ` (${e.username})` : ''}`));
        vaultSel.value = e.id;
        pickedVaultTitle = e.title;
        password.value = '';
        vaultNote.textContent = tr('This session now logs in with that vault entry (see Password vault above).');
      },
    });
    let pickedVaultTitle: string | undefined;

    const answerback = el('input', { type: 'text', value: s.terminal.answerback ?? '', spellcheck: 'false', placeholder: 'No reply' });
    const encoding = el('select');
    const curEnc = s.terminal.encoding ?? 'utf-8';
    for (const e of ENCODINGS) encoding.append(h('option', { value: e.id, selected: e.id === curEnc }, e.label));
    if (!ENCODINGS.some((e) => e.id === curEnc)) encoding.append(h('option', { value: curEnc, selected: true }, curEnc));
    const trace = el('input', { type: 'checkbox', checked: !!s.trace });
    const termType = el('select');
    for (const t of new Set([s.terminal.terminalType, ...TERM_TYPES])) termType.append(h('option', { value: t, selected: t === s.terminal.terminalType }, termLabel(t)));
    const fontFamily = el('input', { type: 'text', value: s.terminal.fontFamily });
    const scheme = el('select');
    scheme.append(h('option', { value: '', selected: !s.terminal.scheme }, 'App default'), ...allSchemes().map((c) => h('option', { value: c.id, selected: c.id === s.terminal.scheme, 'data-no-i18n': !isBuiltinScheme(c.id) }, c.name)));
    const fontSize = el('input', { type: 'number', value: s.terminal.fontSize, min: 6, max: 48 });
    const lineHeight = el('input', { type: 'number', value: s.terminal.lineHeight ?? 1, min: 1, max: 2, step: 0.05 });
    const letterSpacing = el('input', { type: 'number', value: s.terminal.letterSpacing ?? 0, min: 0, max: 10, step: 1 });
    const promptsInTerminal = el('input', { type: 'checkbox', checked: !!s.terminal.promptsInTerminal });
    const scrollback = el('input', { type: 'number', value: s.terminal.scrollback, min: 0, max: 1000000, step: 1000 });
    const keepAlive = el('input', { type: 'number', value: s.keepAliveSeconds, min: 0, max: 3600 });
    const logonScript = el('input', { type: 'text', value: s.logonScript ?? '', spellcheck: 'false', placeholder: 'Full path to a .js or .py file (optional)' });
    const logonScriptArgs = el('input', { type: 'text', value: s.logonScriptArgs ?? '', spellcheck: 'false', placeholder: 'Optional arguments (kg.args)' });
    const saveQuick = el('input', { type: 'checkbox', checked: false });
    // Logon actions: wait for text, then send (a secret is encrypted when saved).
    type ActionRow = { expect: HTMLInputElement; send: HTMLInputElement; secret: HTMLInputElement; encrypted?: string; row: HTMLElement };
    const actionRows: ActionRow[] = [];
    const actionTable = h('div', { class: 'la-table' });
    const addAction = (a?: { expect: string; send?: string; encryptedSend?: string }) => {
      const r: ActionRow = {
        expect: el('input', { type: 'text', value: a?.expect ?? '', spellcheck: 'false', placeholder: 'e.g. login: (empty: no wait)' }),
        send: el('input', { type: 'text', value: a?.encryptedSend ? '' : (a?.send ?? ''), spellcheck: 'false', placeholder: a?.encryptedSend ? '(saved secret, type to replace)' : 'e.g. admin\\r' }),
        secret: el('input', { type: 'checkbox', checked: !!a?.encryptedSend, title: 'Secret: encrypted with your OS keychain, sent followed by Enter' }),
        encrypted: a?.encryptedSend,
        row: h('div', { class: 'la-row' }),
      };
      const mask = () => (r.send.type = r.secret.checked ? 'password' : 'text');
      r.secret.onchange = mask;
      mask();
      r.row.append(r.expect, r.send, h('label', { class: 'inline' }, r.secret, 'Secret'),
        h('button', { class: 'icon-btn', title: 'Remove', onclick: () => { actionRows.splice(actionRows.indexOf(r), 1); r.row.remove(); } }, '×'));
      actionRows.push(r);
      actionTable.append(r.row);
    };
    for (const a of s.logonActions ?? []) addAction(a);
    const agentFwd = el('input', { type: 'checkbox', checked: !!s.agentForwarding });
    const x11On = el('input', { type: 'checkbox', checked: !!s.x11?.enabled });
    const x11Display = el('input', { type: 'text', value: s.x11?.display ?? '', spellcheck: 'false', placeholder: 'Default: $DISPLAY, or localhost:0.0 on Windows' });
    const log: LogOptions = { ...DEFAULT_LOG, ...s.logging };
    const logAuto = el('input', { type: 'checkbox', checked: log.auto });
    const logPath = el('input', { type: 'text', value: log.pathTemplate, spellcheck: 'false' });
    const logMode = el('select');
    logMode.append(h('option', { value: 'plain', selected: log.mode === 'plain' }, 'Plain text (escape codes removed)'), h('option', { value: 'raw', selected: log.mode === 'raw' }, 'Raw (exact bytes received)'));
    const logStamps = el('input', { type: 'checkbox', checked: log.timestamps });
    const logAppend = el('select');
    logAppend.append(h('option', { value: 'append', selected: log.append !== false }, 'Add to the end of an existing file'), h('option', { value: 'overwrite', selected: log.append === false }, 'Replace an existing file'));
    const logHeader = el('input', { type: 'text', value: log.header ?? '', spellcheck: 'false', placeholder: 'Nothing' });
    const logFooter = el('input', { type: 'text', value: log.footer ?? '', spellcheck: 'false', placeholder: 'Nothing' });
    const logPrefix = el('input', { type: 'text', value: log.linePrefix ?? '', spellcheck: 'false', placeholder: 'e.g. [%h:%m:%s] ' });
    const logDaily = el('input', { type: 'checkbox', checked: !!log.newFileDaily });

    // Port forwarding rules
    const forwards: PortForward[] = structuredClone(s.forwards ?? []);
    const fwdTable = h('div', { class: 'fwd-table' });
    const FWD_LABELS: Record<ForwardType, string> = { local: 'Local', remote: 'Remote', dynamic: 'SOCKS' };
    const renderForwards = () => {
      fwdTable.replaceChildren(
        h('div', { class: 'fwd-row fwd-head' }, h('span', {}, 'On'), h('span', {}, 'Type'), h('span', {}, 'Listen address'), h('span', {}, 'Port'), h('span', {}), h('span', {}, 'Destination host'), h('span', {}, 'Port'), h('span', {})),
        ...forwards.map((f, i) => {
          const on = el('input', { type: 'checkbox', checked: f.enabled });
          on.onchange = () => (f.enabled = on.checked);
          const type = el('select');
          for (const [v, l] of Object.entries(FWD_LABELS)) type.append(h('option', { value: v, selected: v === f.type }, l));
          const bindHost = el('input', { type: 'text', value: f.bindHost, spellcheck: 'false', placeholder: '127.0.0.1' });
          const bindPort = el('input', { type: 'number', value: f.bindPort || '', min: 0, max: 65535 });
          const destHost = el('input', { type: 'text', value: f.destHost, spellcheck: 'false', placeholder: 'host' });
          const destPort = el('input', { type: 'number', value: f.destPort || '', min: 1, max: 65535 });
          const sync = () => {
            f.type = type.value as ForwardType;
            f.bindHost = bindHost.value.trim();
            f.bindPort = Number(bindPort.value) || 0;
            f.destHost = destHost.value.trim();
            f.destPort = Number(destPort.value) || 0;
            destHost.disabled = destPort.disabled = f.type === 'dynamic';
          };
          for (const x of [type, bindHost, bindPort, destHost, destPort]) x.addEventListener('input', sync);
          type.addEventListener('change', sync);
          sync();
          return h('div', { class: 'fwd-row' }, on, type, bindHost, bindPort, h('span', { class: 'arrow' }, '\u2192'), destHost, destPort,
            h('button', { type: 'button', class: 'del', title: 'Remove', onclick: () => { forwards.splice(i, 1); renderForwards(); } }, '\u00D7'));
        }),
        h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => {
          forwards.push({ id: uid('fw'), type: 'local', enabled: true, bindHost: '127.0.0.1', bindPort: 0, destHost: '', destPort: 0 });
          renderForwards();
        } }, 'Add rule')),
        h('p', { class: 'muted small' },
          'Local: a port on this computer reaches the destination through the server. ',
          'Remote: a port on the server reaches the destination through this computer. ',
          'SOCKS: a SOCKS5 proxy on this computer that sends traffic through the server.'));
    };
    renderForwards();

    const protocol = el('select');
    for (const [value, label] of Object.entries(PROTOCOL_LABELS)) protocol.append(h('option', { value, selected: value === s.protocol }, label));
    const ser: SerialOptions = { ...DEFAULT_SERIAL, ...s.serial };
    const serialPath = el('input', { type: 'text', value: ser.path, spellcheck: 'false', placeholder: 'COM3 or /dev/ttyUSB0', list: 'serial-ports' });
    const serialList = h('datalist', { id: 'serial-ports' });
    void listSerial().then((ports) => serialList.replaceChildren(...ports.map((p) => h('option', { value: p.path }, p.description || p.path))));
    const choice = <T extends string | number>(values: T[], current: T) => {
      const sel = el('select');
      for (const v of values) sel.append(h('option', { value: String(v), selected: v === current }, String(v)));
      return sel;
    };
    // Baud rate: a list of the common speeds, with "Other" for any speed the device needs.
    const isCommonBaud = COMMON_BAUD_RATES.includes(ser.baudRate);
    const baudPick = el('select');
    baudPick.append(...COMMON_BAUD_RATES.map((b) => h('option', { value: String(b), selected: b === ser.baudRate }, String(b))),
      h('option', { value: 'other', selected: !isCommonBaud }, 'Other…'));
    const baud = el('input', { type: 'number', value: ser.baudRate, min: 50, max: 4000000, 'aria-label': 'Custom baud rate', placeholder: 'e.g. 250000' });
    baud.hidden = isCommonBaud;
    baudPick.addEventListener('change', () => {
      const other = baudPick.value === 'other';
      baud.hidden = !other;
      if (other) baud.focus(); else baud.value = baudPick.value;
    });
    const dataBits = choice([8, 7, 6, 5], ser.dataBits);
    const parity = choice(['none', 'even', 'odd', 'mark', 'space'], ser.parity);
    const stopBits = choice([1, 1.5, 2], ser.stopBits);
    const flow = choice(['none', 'rtscts', 'xonxoff'], ser.flowControl);
    // Find: tries each speed on the port and keeps the one whose reply reads as text.
    const baudStatus = h('div', { class: 'muted small baud-status', 'aria-live': 'polite' });
    const setBaud = (rate: number) => {
      const common = COMMON_BAUD_RATES.includes(rate);
      baudPick.value = common ? String(rate) : 'other';
      baud.value = String(rate);
      baud.hidden = common;
    };
    const findBtn = h('button', { type: 'button', class: 'btn baud-find', title: 'Sends Enter to the device at each common speed and picks the one where its reply reads as text. Close any session using this port first.' }, 'Find Baud Rate') as HTMLButtonElement;
    findBtn.hidden = !findBaud;
    findBtn.addEventListener('click', async () => {
      if (!findBaud) return;
      const path = serialPath.value.trim();
      if (!path) { baudStatus.textContent = tr('Choose a port first.'); serialPath.focus(); return; }
      findBtn.disabled = true;
      baudStatus.textContent = tr('Starting…');
      try {
        const result = await findBaud(path, {
          dataBits: Number(dataBits.value) as SerialOptions['dataBits'], parity: parity.value as SerialOptions['parity'],
          stopBits: Number(stopBits.value) as SerialOptions['stopBits'], flowControl: flow.value as SerialOptions['flowControl'],
        }, (rate, i, n) => { baudStatus.textContent = tr('Trying {rate} baud ({n} of {total})…').replace('{rate}', String(rate)).replace('{n}', String(i + 1)).replace('{total}', String(n)); });
        if (result.baudRate) {
          setBaud(result.baudRate);
          const sample = result.tries.find((t) => t.baudRate === result.baudRate)?.sample;
          baudStatus.replaceChildren(tr('Found {rate} baud.').replace('{rate}', String(result.baudRate)),
            ...(sample ? [' ', tr('The device answered:'), ' ', h('code', { 'data-no-i18n': true }, sample)] : []));
        } else if (result.error) {
          baudStatus.textContent = `${tr('Could not test the port:')} ${result.error} ${tr('If a session is using this port, close it and try again.')}`;
        } else if (!result.tries.some((t) => t.bytes > 0)) {
          baudStatus.textContent = tr('The device did not answer at any speed. Check the cable and that the device is on, then try again.');
        } else {
          baudStatus.textContent = tr('No speed gave readable text. Check the data bits, parity and stop bits, or set the speed by hand.');
        }
      } finally {
        findBtn.disabled = false;
      }
    });
    const newline = el('select');
    newline.append(...([['cr', 'CR (carriage return)'], ['crlf', 'CR LF'], ['lf', 'LF (line feed)']] as const)
      .map(([v, l]) => h('option', { value: v, selected: v === (ser.newline ?? 'cr') }, l)));
    const localEcho = el('input', { type: 'checkbox', checked: !!ser.localEcho });
    const mdm = { ...DEFAULT_MODEM, ...ser.modem };
    const useModem = el('input', { type: 'checkbox', checked: !!ser.modem?.phone });
    const phone = el('input', { type: 'text', value: mdm.phone, spellcheck: 'false', placeholder: 'e.g. 1-555-0100 or 9,5550100' });
    const modemInit = el('input', { type: 'text', value: mdm.init, spellcheck: 'false', placeholder: 'ATZ' });
    const dialMode = el('select');
    dialMode.append(h('option', { value: 'tone', selected: mdm.dialMode === 'tone' }, 'Tone'), h('option', { value: 'pulse', selected: mdm.dialMode === 'pulse' }, 'Pulse'));
    const redials = el('input', { type: 'number', value: mdm.redials, min: 0, max: 99 });
    const redialDelay = el('input', { type: 'number', value: mdm.redialDelay, min: 1, max: 3600 });
    const modemHangup = el('input', { type: 'checkbox', checked: mdm.hangup });
    const row = (label: string, field: Node, help?: string) => h('div', { class: 'row' }, h('label', { 'data-help': help }, label), field);

    // Local shell
    const shellPath = el('input', { type: 'text', value: s.local?.shell ?? '', spellcheck: 'false', placeholder: 'Default shell', list: 'local-shells' });
    const shellList = h('datalist', { id: 'local-shells' });
    const shellArgs = el('input', { type: 'text', value: joinArgs(s.local?.args ?? []), spellcheck: 'false', placeholder: 'Optional' });
    const shellCwd = el('input', { type: 'text', value: s.local?.cwd ?? '', spellcheck: 'false', placeholder: 'Home folder' });
    // Installed shells: picking one fills in the program and its arguments. Some (MSYS2) also need environment variables.
    let shellEnv = s.local?.env;
    let envFor = s.local?.shell ?? '';
    const shellPick = el('select');
    shellPick.append(h('option', { value: '' }, 'Choose an installed shell...'));
    void listShells().then((shells) => {
      shellList.replaceChildren(...shells.map((x) => h('option', { value: x.shell }, x.name)));
      shellPick.append(...shells.map((x, i) => h('option', { value: String(i) }, x.name)));
      const current = shells.findIndex((x) => x.shell === s.local?.shell && joinArgs(x.args) === joinArgs(s.local?.args ?? []));
      if (current >= 0) shellPick.value = String(current);
      shellPick.addEventListener('change', () => {
        const hit = shells[Number(shellPick.value)];
        if (!shellPick.value || !hit) return;
        shellPath.value = hit.shell;
        shellArgs.value = joinArgs(hit.args);
        shellEnv = hit.env;
        envFor = hit.shell;
      });
      shellPath.addEventListener('change', () => {
        const hit = shells.find((x) => x.shell === shellPath.value);
        if (hit && !shellArgs.value) shellArgs.value = joinArgs(hit.args);
        shellPick.value = '';
      });
    });
    const localRows = [row('Installed shells', shellPick), row('Shell', h('div', {}, shellPath, shellList)), row('Arguments', shellArgs), row('Start in', shellCwd)];
    const rdpFull = el('input', { type: 'checkbox', checked: !!s.rdp?.fullScreen });
    const rdpCmd = el('input', { type: 'text', value: s.rdp?.command ?? '', spellcheck: 'false', placeholder: 'Empty: the system client (mstsc, FreeRDP, Remmina)' });
    const tnModel = el('select');
    for (const m of MODELS) tnModel.append(h('option', { value: m.model, selected: m.model === (s.tn3270?.model ?? 2) }, `Model ${m.model} (${m.cols} x ${m.rows})`));
    const pr0 = s.tn3270?.printer;
    const tnKind = h('select', {},
      h('option', { value: 'display', selected: !pr0 }, 'Display (3278/3279)'),
      h('option', { value: 'printer', selected: !!pr0 }, 'Printer (3287)'));
    const tnLu = el('input', { type: 'text', value: pr0?.lu ?? '', spellcheck: 'false', placeholder: 'Empty: the host assigns one' });
    const tnOut = h('select', {},
      h('option', { value: 'printer', selected: pr0?.output !== 'file' }, 'The default printer'),
      h('option', { value: 'file', selected: pr0?.output === 'file' }, 'Text files in a folder'));
    const tnFolder = el('input', { type: 'text', value: pr0?.folder ?? '', spellcheck: 'false', placeholder: 'Empty: the download folder' });
    const tnIdle = el('input', { type: 'number', value: pr0?.idleSeconds ?? 15, min: 0, max: 3600 });
    const tnKeysHelp = row('', h('span', { class: 'muted small' }, 'Keys: F1-F12 are PF1-PF12 (Shift for PF13-PF24), Alt+1/2/3 PA1-PA3, Alt+C Clear, Esc Reset, End Erase EOF, Insert toggles insert mode.'));
    const tnPrinterRows = [
      row('Printer LU', tnLu),
      row('Print to', tnOut),
      row('Folder', tnFolder, 'Print folder'),
      row('Job ends after (sec)', tnIdle),
      row('', h('span', { class: 'muted small' }, 'Mainframe applications print to this computer. A job ends when the host says so, or after this many seconds without data (0: only when the host says so).')),
    ];
    const tnRows = [row('Session type', tnKind), row('3270 model', tnModel), tnKeysHelp, ...tnPrinterRows];
    const syncTn = () => {
      const isTn = protocol.value === 'tn3270';
      const printer = tnKind.value === 'printer';
      tnRows[0].hidden = tnRows[1].hidden = !isTn;
      tnKeysHelp.hidden = !isTn || printer;
      for (const r of tnPrinterRows) r.hidden = !isTn || !printer;
      tnPrinterRows[2].hidden = !isTn || !printer || tnOut.value !== 'file';
    };
    tnKind.onchange = syncTn;
    tnOut.onchange = syncTn;
    const rdpRows = [
      row('Full screen', h('div', { class: 'inline' }, rdpFull, h('span', {}, 'Start the remote desktop full screen'))),
      row('Client command', rdpCmd),
      row('', h('span', { class: 'muted small' }, 'Opens the remote desktop in its own window. %h is the host, %p the port, %u the username. The password is asked for by the client, never passed to it.')),
    ];

    // Packet Tracer device
    const ptDevice = el('input', { type: 'text', value: s.packetTracer?.device ?? '', spellcheck: 'false', placeholder: 'e.g. R1', list: 'pt-device-list' });
    const ptList = h('datalist', { id: 'pt-device-list' });
    const ptListBtn = h('button', { type: 'button' }, 'List Devices') as HTMLButtonElement;
    const ptStatus = h('div', { class: 'muted small' });
    const ptIds = new Map<string, string>(s.packetTracer?.id ? [[s.packetTracer.device, s.packetTracer.id]] : []);
    ptListBtn.hidden = !listPtDevices;
    ptListBtn.onclick = async () => {
      if (!listPtDevices) return;
      ptListBtn.disabled = true;
      ptStatus.textContent = tr('Asking Packet Tracer...');
      try {
        const r = await listPtDevices(host.value.trim() || undefined, Number(port.value) || undefined);
        if (!r.ok) { ptStatus.textContent = r.error; return; }
        for (const d of r.devices) if (d.id) ptIds.set(d.name, d.id);
        ptList.replaceChildren(...r.devices.map((d) => h('option', { value: d.name }, d.model)));
        ptStatus.textContent = r.devices.length ? tr('{n} devices found. Pick one from the Device box.').replace('{n}', String(r.devices.length)) : tr('No devices in Packet Tracer yet.');
        if (!ptDevice.value && r.devices.length) ptDevice.value = r.devices[0].name;
      } finally { ptListBtn.disabled = false; }
    };
    const ptRows = [
      row('Device', h('div', {}, h('div', { class: 'inline' }, ptDevice, ptListBtn), ptList, ptStatus)),
      row('', h('span', { class: 'muted small' }, 'The device name as shown in Packet Tracer. Pair Key’s Gate with Packet Tracer once first (Tools > Packet Tracer).')),
    ];

    // Proxy / jump host
    const px: ProxyConfig = { type: 'none', ...s.proxy };
    const proxyType = el('select');
    for (const [v, l] of Object.entries(PROXY_LABELS)) proxyType.append(h('option', { value: v, selected: v === px.type }, l));
    const jumpSel = el('select');
    const jumpChoices = savedSessions.filter((x) => x.protocol === 'ssh2' && x.id !== s.id);
    jumpSel.append(h('option', { value: '' }, jumpChoices.length ? 'Choose a session...' : 'No saved SSH2 sessions yet'),
      ...jumpChoices.map((x) => h('option', { value: x.id, selected: x.id === px.jumpSessionId }, `${x.name} (${x.username ? x.username + '@' : ''}${x.host})`)));
    const proxyHost = el('input', { type: 'text', value: px.host ?? '', spellcheck: 'false', placeholder: 'proxy hostname or IP' });
    const proxyPort = el('input', { type: 'number', value: px.port ?? '', min: 1, max: 65535 });
    const proxyUser = el('input', { type: 'text', value: px.username ?? '', spellcheck: 'false', placeholder: 'Optional. DOMAIN\\user for NTLM proxies' });
    const proxyPass = el('input', { type: 'password', autocomplete: 'off', placeholder: px.encryptedPassword ? '(saved, type to replace)' : 'Optional, saved encrypted' });
    const proxyClear = el('input', { type: 'checkbox' });
    const proxyPassVa = vaultAssist(proxyPass, { kind: 'new', usernameField: proxyUser, username: () => proxyUser.value.trim(), title: () => `Proxy ${proxyHost.value.trim()}`.trim(), source: () => `${tr('Proxy server')} ${proxyHost.value.trim()}`.trim() });
    const proxyCmd = el('input', { type: 'text', value: px.command ?? '', spellcheck: 'false', placeholder: 'e.g. ncat --proxy-type socks5 --proxy gw:1080 %h %p' });
    const proxyRows: Record<string, HTMLElement[]> = {
      jump: [h('label', {}, 'Jump session'), jumpSel,
        h('span', {}), h('span', { class: 'muted small' }, 'This session is opened through an SSH connection to the chosen session. That session can use a jump host too, to chain several hops.')],
      server: [h('label', {}, 'Proxy server'), proxyHost, h('label', {}, 'Proxy port'), proxyPort,
        h('label', {}, 'Proxy username'), proxyUser, h('label', {}, 'Proxy password'), proxyPassVa.el,
        h('span', {}), h('div', { class: 'inline' }, proxyClear, h('span', {}, 'Forget the saved proxy password'))],
      command: [h('label', { 'data-help': 'Proxy › Command' }, 'Command'), proxyCmd,
        h('span', {}), h('span', { class: 'muted small' }, 'Runs on this computer; the session talks to it over standard input and output. %h is the host, %p the port, %r the username.')],
    };
    const applyProxy = () => {
      const t = proxyType.value as ProxyType;
      for (const x of proxyRows.jump) x.hidden = t !== 'jump';
      for (const x of proxyRows.server) x.hidden = !(t === 'socks4' || t === 'socks5' || t === 'http');
      for (const x of proxyRows.command) x.hidden = t !== 'command';
      proxyPort.placeholder = String(PROXY_DEFAULT_PORTS[t] ?? '');
      proxyPass.disabled = t === 'socks4';
    };
    proxyType.onchange = applyProxy;
    applyProxy();

    // Auto-reconnect
    const rc = { ...DEFAULT_RECONNECT, ...s.reconnect };
    const reconnectOn = el('input', { type: 'checkbox', checked: rc.enabled });
    const reconnectMax = el('input', { type: 'number', value: rc.maxAttempts, min: 1, max: 1000 });
    const reconnectRow: HTMLElement[] = [
      h('label', {}, 'Auto reconnect'), h('div', { class: 'inline' }, reconnectOn, h('span', {}, 'Reconnect automatically if the connection drops')),
      h('label', {}, 'Attempts'), h('div', { class: 'inline' }, reconnectMax, h('span', { class: 'muted small' }, 'Waits 2, 4, 8, 16, then 30 seconds between tries')),
    ];
    const netRows = [row('Hostname', host), row('Port', port)];
    const tlsOn = el('input', { type: 'checkbox', checked: !!s.tls?.enabled });
    const tlsName = el('input', { type: 'text', value: s.tls?.serverName ?? '', spellcheck: 'false', placeholder: 'same as hostname' });
    const tlsUntrusted = el('input', { type: 'checkbox', checked: !!s.tls?.allowUntrusted });
    const ftpImplicit = el('input', { type: 'checkbox', checked: !!s.ftp?.implicit });
    ftpImplicit.onchange = () => {
      if (ftpImplicit.checked && Number(port.value) === 21) port.value = '990';
      else if (!ftpImplicit.checked && Number(port.value) === 990) port.value = '21';
    };
    tlsOn.onchange = () => {
      // Telnet over TLS has its own well-known port.
      if (protocol.value === 'telnet') {
        if (tlsOn.checked && Number(port.value) === 23) port.value = '992';
        else if (!tlsOn.checked && Number(port.value) === 992) port.value = '23';
      }
      syncTls();
    };
    const tlsRows = [
      row('TLS', h('div', { class: 'inline' }, tlsOn, h('span', {}, 'Encrypt the connection with TLS'))),
      row('Server name', tlsName),
      row('Untrusted certificates', h('div', { class: 'inline' }, tlsUntrusted, h('span', {}, 'Ask, and remember the fingerprint, instead of refusing self-signed certificates'))),
      row('Implicit TLS', h('div', { class: 'inline' }, ftpImplicit, h('span', {}, 'TLS from the first byte (usually port 990) instead of AUTH TLS'))),
    ];
    const syncTls = () => {
      const pr = protocol.value as Protocol;
      const allowed = pr === 'telnet' || pr === 'raw' || pr === 'tn3270' || pr === 'ftp';
      tlsRows[0].hidden = !allowed;
      tlsRows[1].hidden = tlsRows[2].hidden = !allowed || !tlsOn.checked;
      tlsRows[3].hidden = pr !== 'ftp' || !tlsOn.checked;
    };
    const userRow = row('Username', user);
    const serialRows = [
      row('Port', h('div', {}, serialPath, serialList), 'Serial port'),
      row('Baud rate', h('div', {}, h('div', { class: 'inline' }, baudPick, baud, findBtn), baudStatus)),
      row('Data bits', dataBits), row('Parity', parity), row('Stop bits', stopBits), row('Flow control', flow),
      row('Enter sends', newline),
      row('Local echo', h('div', { class: 'inline' }, localEcho, h('span', {}, 'Show what you type (for devices that do not echo)'))),
      row('Modem', h('div', { class: 'inline' }, useModem, h('span', {}, 'Dial out through a modem on this port first'))),
      row('Phone number', phone),
      row('Init string', modemInit),
      row('Dialing', h('div', { class: 'inline' }, dialMode, h('span', { class: 'muted' }, 'redial'), redials, h('span', { class: 'muted' }, 'times, every'), redialDelay, h('span', { class: 'muted' }, 'seconds'))),
      row('Hang up', h('div', { class: 'inline' }, modemHangup, h('span', {}, 'Hang up when the session closes'))),
    ];
    const modemRows = serialRows.slice(-4);
    const applyModem = () => { for (const r of modemRows) r.hidden = protocol.value !== 'serial' || !useModem.checked; };
    useModem.addEventListener('change', applyModem);
    let currentProtocol = s.protocol;
    const applyProtocol = () => {
      const pr = protocol.value as Protocol;
      if (Number(port.value) === DEFAULT_PORTS[currentProtocol] || !port.value) port.value = String(DEFAULT_PORTS[pr]);
      currentProtocol = pr;
      for (const r of netRows) r.hidden = !hasHostPort(pr);
      userRow.hidden = !hasHostPort(pr) || pr === 'telnet' || pr === 'raw' || pr === 'tn3270' || pr === 'packettracer';
      for (const r of rdpRows) r.hidden = pr !== 'rdp';
      for (const r of ptRows) r.hidden = pr !== 'packettracer';
      if (pr === 'packettracer' && !host.value.trim()) host.value = '127.0.0.1';
      syncTn();
      syncTls();
      for (const r of serialRows) r.hidden = pr !== 'serial';
      applyModem();
      for (const r of localRows) r.hidden = pr !== 'local';
      for (const b of tabs.children) {
        const t = (b as HTMLElement).dataset.page; // not the (possibly translated) label
        if (t === 'Port Forwarding' || t === 'SSH') (b as HTMLElement).hidden = pr !== 'ssh2';
        if (t === 'Authentication') (b as HTMLElement).hidden = pr !== 'ssh2' && pr !== 'ftp';
        if (t === 'Logging' || t === 'Terminal') (b as HTMLElement).hidden = pr === 'rdp' || pr === 'ftp';
        if (t === 'Proxy') (b as HTMLElement).hidden = !isNetworkProtocol(pr);
      }
      reconnectRow.forEach((x) => (x.hidden = pr === 'local' || pr === 'rdp'));
    };
    protocol.onchange = applyProtocol;

    const pages: Record<string, HTMLElement> = {
      Connection: h('div', { class: 'form-grid' },
        h('label', {}, 'Protocol'), protocol,
        ...netRows, userRow, ...tlsRows, ...serialRows, ...localRows, ...rdpRows, ...ptRows, ...tnRows,
        mode === 'edit' || mode === 'new' ? h('label', {}, 'Session name') : null, mode === 'edit' || mode === 'new' ? name : null,
        mode === 'edit' || mode === 'new' ? h('label', {}, 'Description') : null, mode === 'edit' || mode === 'new' ? description : null,
        mode === 'default' ? h('span', { class: 'full muted small' }, 'New sessions and Quick Connect start from these settings. Host, name, serial port, local shell, saved password and port forwards are set per session.') : null,
        mode === 'quick' ? h('label', {}, 'Save session') : null,
        mode === 'quick' ? h('div', { class: 'inline' }, saveQuick, h('span', {}, 'Add to the session manager')) : null),
      Authentication: h('div', { class: 'form-grid' },
        h('label', {}, 'Saved login'), loginSel,
        h('span', {}), loginNote,
        h('label', {}, 'Password vault'), vaultSel,
        h('span', {}), vaultNote,
        vaultUserGap, vaultUserRow,
        h('label', {}, 'Methods'), authList,
        h('label', {}, 'Private key'), h('div', { class: 'inline' }, keyPath, browse),
        h('label', {}, 'Certificate'), h('div', { class: 'inline' }, certPath, browseCert),
        h('span', {}), h('span', { class: 'muted small' }, 'Certificates and security keys (FIDO) held by your SSH agent are used automatically with the SSH agent method.'),
        h('label', {}, 'Smart card library'), p11Lib,
        h('label', {}, 'Card'), p11Token,
        h('label', {}, 'Kerberos principal'), krbPrincipal,
        h('label', {}, 'Server principal'), krbService,
        h('span', {}), h('span', { class: 'muted small' }, 'For the Kerberos method: uses your ticket (from kinit, or your Linux or macOS login); without one it asks for your Kerberos password and keeps the ticket in memory only.'),
        h('span', {}), h('span', { class: 'muted small' }, 'For the Smart card method: the PKCS#11 library of your card middleware (such as opensc-pkcs11). The PIN is asked for each login and never saved.'),
        h('label', {}, 'Save password'), h('div', { class: 'inline' }, savePw, h('span', {}, 'Encrypted with your OS keychain')),
        h('label', { 'data-help': 'Authentication › Password' }, 'Password'), passwordVa.el,
        h('label', {}, 'Agent forwarding'), h('div', { class: 'inline' }, agentFwd, h('span', {}, 'Let the server use your local SSH agent (only for servers you trust)'))),
      'Port Forwarding': h('div', {}, fwdTable,
        h('div', { class: 'form-grid', style: 'margin-top: 14px' },
          h('label', {}, 'X11 forwarding'), h('div', { class: 'inline' }, x11On, h('span', {}, 'Show remote graphical programs on a local X server')),
          h('label', {}, 'X display'), x11Display,
          h('span', {}), h('span', { class: 'muted small' }, 'Needs an X server on this computer (for example VcXsrv on Windows or XQuartz on macOS) and X11Forwarding on the server.'))),
      ...(algoEditor ? { SSH: algoEditor.el } : {}),
      Proxy: h('div', { class: 'form-grid' },
        h('label', {}, 'Connect via'), proxyType,
        ...proxyRows.jump, ...proxyRows.server, ...proxyRows.command),
      Logging: h('div', { class: 'form-grid' },
        h('label', {}, 'Log automatically'), h('div', { class: 'inline' }, logAuto, h('span', {}, 'Start logging when this session connects')),
        h('label', { 'data-help': 'Log file name' }, 'File name'), logPath,
        h('span', {}), h('span', { class: 'muted small' }, 'Relative names go in Documents/KeysGate Logs. %S session, %H host, %Y %M %D date, %h %m %s time.'),
        h('label', {}, 'Format'), logMode,
        h('label', {}, 'Timestamps'), h('div', { class: 'inline' }, logStamps, h('span', {}, 'Add the date and time to each line (plain text only)')),
        h('label', {}, 'Existing file'), logAppend,
        h('label', {}, 'New file daily'), h('div', { class: 'inline' }, logDaily, h('span', {}, 'Automatic logs start a new file at midnight (put the date in the file name)')),
        h('label', {}, 'Header'), logHeader,
        h('label', {}, 'Footer'), logFooter,
        h('label', {}, 'Line prefix'), logPrefix,
        h('span', {}), h('span', { class: 'muted small' }, 'Plain text only. Same codes as the file name, plus \\n for a new line. A line prefix replaces the timestamp.')),
      Terminal: h('div', { class: 'form-grid' },
        h('label', {}, 'Terminal type'), termType,
        h('label', {}, 'Colors'), scheme,
        h('label', {}, 'Font'), fontFamily,
        h('label', {}, 'Font size'), fontSize,
        h('label', {}, 'Line spacing'), lineHeight,
        h('label', {}, 'Letter spacing (px)'), letterSpacing,
        h('label', {}, 'Scrollback lines'), scrollback,
        h('label', {}, 'Character encoding'), encoding,
        h('span', {}), h('span', { class: 'muted small' }, 'For hosts that don\'t send UTF-8, such as older Unix systems and network equipment. File transfers are not affected.'),
        h('label', {}, 'Answerback'), answerback,
        h('span', {}), h('span', { class: 'muted small' }, 'Text sent when the host asks for the terminal\'s identity (ENQ). \\r and \\n work, and %n, %h, %u and %p give the session name, host, username and port.'),
        h('label', {}, 'Sign-in prompts'), h('div', { class: 'inline' }, promptsInTerminal, h('span', {}, 'Ask for passwords, passphrases and codes in the terminal instead of a dialog (shows MFA QR codes as sent)'))),
      Advanced: h('div', { class: 'form-grid' },
        h('label', {}, 'Keepalive (sec)'), keepAlive,
        h('span', { class: 'full', style: 'color: var(--muted)' }, '0 turns keepalive off.'),
        h('label', {}, 'Trace connection'), h('div', { class: 'inline' }, trace, h('span', {}, 'Show the handshake, algorithm choices and login steps in the terminal (SSH2 and Telnet), for troubleshooting')),
        ...reconnectRow,
        h('label', {}, 'Logon script'), logonScript,
        h('label', {}, 'Script arguments'), logonScriptArgs,
        h('span', {}), h('span', { class: 'muted small' }, 'Runs after connecting. See docs/scripting.md for the script API.'),
        h('label', {}, 'Logon actions'), h('div', {},
          h('div', { class: 'la-row la-head' }, h('span', {}, 'Wait for'), h('span', {}, 'Then send'), h('span', {}), h('span', {})),
          actionTable,
          h('button', { class: 'btn', onclick: () => addAction() }, 'Add step'),
          h('div', { class: 'muted small' }, 'Run in order after connecting, without a script. Use \\r for Enter. Each step waits up to 30 seconds.'))),
    };
    const body = h('div', { class: 'dlg-body' });
    const tabs = h('div', { class: 'dlg-tabs' });
    const show = (key: string) => {
      body.replaceChildren(pages[key], error);
      for (const b of tabs.children) b.classList.toggle('active', b.textContent === key);
    };
    for (const key of Object.keys(pages)) tabs.append(h('button', { type: 'button', 'data-page': key, onclick: () => show(key) }, key));
    const error = h('div', { class: 'field-error' });
    applyProtocol();

    const collect = async (): Promise<SessionConfig | null> => {
      const pr = protocol.value as Protocol;
      const isSerial = pr === 'serial';
      const isNet = hasHostPort(pr);
      const hostname = isNet ? host.value.trim() : '';
      const p = isNet ? Number(port.value) : 0;
      const serial: SerialOptions | undefined = isSerial
        ? {
            path: serialPath.value.trim(),
            baudRate: Number(baud.value),
            dataBits: Number(dataBits.value) as SerialOptions['dataBits'],
            parity: parity.value as SerialOptions['parity'],
            stopBits: Number(stopBits.value) as SerialOptions['stopBits'],
            flowControl: flow.value as SerialOptions['flowControl'],
            newline: newline.value as SerialOptions['newline'],
            localEcho: localEcho.checked,
            ...(useModem.checked ? {
              modem: {
                phone: phone.value.trim(), init: modemInit.value.trim(), dialMode: dialMode.value as 'tone' | 'pulse',
                redials: Math.max(0, Math.floor(Number(redials.value) || 0)), redialDelay: Math.max(1, Math.floor(Number(redialDelay.value) || 30)),
                connectTimeout: mdm.connectTimeout, hangup: modemHangup.checked,
              },
            } : {}),
          }
        : undefined;
      if (serial && !serial.path && mode !== 'default') { show('Connection'); error.textContent = 'Enter a serial port.'; return null; }
      if (serial?.modem && !dialString(serial.modem.phone) && mode !== 'default') { show('Connection'); error.textContent = 'Enter the phone number to dial (digits, spaces, dashes, and , * # W).'; return null; }
      if (serial && !(serial.baudRate > 0)) { show('Connection'); error.textContent = 'Enter a baud rate.'; return null; }
      if (isNet && !hostname && mode !== 'default') { show('Connection'); error.textContent = 'Enter a hostname.'; return null; }
      if (pr === 'packettracer' && !ptDevice.value.trim() && mode !== 'default') { show('Connection'); error.textContent = 'Enter the Packet Tracer device name.'; return null; }
      if (isNet && (!Number.isInteger(p) || p < 1 || p > 65535)) { show('Connection'); error.textContent = 'Port must be 1 to 65535.'; return null; }
      let proxy: ProxyConfig | undefined;
      const pt = proxyType.value as ProxyType;
      if (isNetworkProtocol(pr) && pt !== 'none') {
        proxy = { type: pt };
        if (pt === 'jump') {
          if (!jumpSel.value) { show('Proxy'); error.textContent = 'Choose the session to use as a jump host.'; return null; }
          proxy.jumpSessionId = jumpSel.value;
        } else if (pt === 'command') {
          if (!proxyCmd.value.trim()) { show('Proxy'); error.textContent = 'Enter the proxy command.'; return null; }
          proxy.command = proxyCmd.value.trim();
        } else {
          const pp = proxyPort.value ? Number(proxyPort.value) : PROXY_DEFAULT_PORTS[pt]!;
          if (!proxyHost.value.trim()) { show('Proxy'); error.textContent = 'Enter the proxy server.'; return null; }
          if (!Number.isInteger(pp) || pp < 1 || pp > 65535) { show('Proxy'); error.textContent = 'Proxy port must be 1 to 65535.'; return null; }
          proxy.host = proxyHost.value.trim();
          proxy.port = pp;
          proxy.username = proxyUser.value.trim() || undefined;
          if (pt !== 'socks4') {
            proxy.encryptedPassword = proxyClear.checked ? undefined : px.encryptedPassword;
            if (proxyPass.value) {
              proxy.encryptedPassword = (await encrypt(proxyPass.value)) ?? undefined;
              if (!proxy.encryptedPassword) { show('Proxy'); error.textContent = 'This system has no keychain available, so the proxy password cannot be saved securely.'; return null; }
            }
          }
        }
      }
      const local = pr === 'local' && shellPath.value.trim()
        ? { shell: shellPath.value.trim(), args: splitArgs(shellArgs.value), cwd: shellCwd.value.trim() || undefined, ...(shellEnv && envFor === shellPath.value.trim() ? { env: shellEnv } : {}) }
        : pr === 'local' && shellCwd.value.trim() ? { shell: '', args: [], cwd: shellCwd.value.trim() } : undefined;
      const methods = order.filter((m) => enabled.has(m));
      if (pr === 'ssh2' && !methods.length) { show('Authentication'); error.textContent = 'Enable at least one authentication method.'; return null; }
      if (pr === 'ssh2') {
        for (const f of forwards) {
          const problem = f.enabled ? validateForward(f) : null;
          if (problem) { show('Port Forwarding'); error.textContent = problem; return null; }
        }
      }
      const logonActions: { expect: string; send?: string; encryptedSend?: string }[] = [];
      for (const r of actionRows) {
        const expect = r.expect.value, send = r.send.value;
        if (r.secret.checked) {
          const encryptedSend = send ? (await encrypt(send)) ?? undefined : r.encrypted;
          if (!encryptedSend) { show('Advanced'); error.textContent = send ? 'This system has no keychain available, so the secret cannot be saved securely.' : 'Type the secret to send.'; return null; }
          logonActions.push({ expect, encryptedSend, send: '\\r' });
        } else if (expect || send) logonActions.push({ expect, send });
      }
      let encryptedPassword = savePw.checked ? s.encryptedPassword : undefined;
      if (savePw.checked && password.value) {
        encryptedPassword = (await encrypt(password.value)) ?? undefined;
        if (!encryptedPassword) { error.textContent = 'This system has no keychain available, so the password cannot be saved securely.'; return null; }
      }
      if (!vaultUserRow.hidden && vaultUserFix.checked && (pr === 'ssh2' || pr === 'ftp') && patchVaultEntry) {
        const e = vaultEntryFor(vaultSel.value)!;
        const problem = await patchVaultEntry(e.id, usernamePatch(e, user.value.trim()));
        if (problem) { show('Authentication'); error.textContent = problem; return null; }
      }
      return newSession({
        ...s,
        name: name.value.trim() || (pr === 'local' ? (local?.shell.split(/[\\/]/).pop() || 'Local shell') : isSerial ? `${serial!.path} ${serial!.baudRate}` : user.value.trim() && pr !== 'telnet' && pr !== 'raw' ? `${user.value.trim()}@${hostname}` : hostname),
        protocol: pr,
        host: hostname,
        port: p,
        username: isNet && pr !== 'telnet' && pr !== 'raw' ? user.value.trim() : '',
        tls: (pr === 'telnet' || pr === 'raw' || pr === 'tn3270' || pr === 'ftp') && tlsOn.checked
          ? { enabled: true, serverName: tlsName.value.trim() || undefined, allowUntrusted: tlsUntrusted.checked || undefined }
          : undefined,
        serial,
        local,
        proxy,
        tn3270: pr === 'tn3270' ? {
          model: Number(tnModel.value) as 2 | 3 | 4 | 5,
          printer: tnKind.value === 'printer' ? {
            lu: tnLu.value.trim() || undefined, output: tnOut.value as 'printer' | 'file',
            folder: tnOut.value === 'file' ? tnFolder.value.trim() || undefined : undefined,
            idleSeconds: Math.max(0, Math.min(3600, Number(tnIdle.value) || 0)),
          } : undefined,
        } : undefined,
        packetTracer: pr === 'packettracer' && ptDevice.value.trim() ? { device: ptDevice.value.trim(), id: ptIds.get(ptDevice.value.trim()) } : undefined,
        ftp: pr === 'ftp' && tlsOn.checked && ftpImplicit.checked ? { implicit: true } : undefined,
        rdp: pr === 'rdp' && (rdpFull.checked || rdpCmd.value.trim()) ? { fullScreen: rdpFull.checked || undefined, command: rdpCmd.value.trim() || undefined } : undefined,
        reconnect: pr !== 'local' && pr !== 'rdp' && reconnectOn.checked ? { enabled: true, maxAttempts: Math.max(1, Number(reconnectMax.value) || DEFAULT_RECONNECT.maxAttempts) } : undefined,
        description: description.value.trim() || undefined,
        authMethods: methods.length ? methods : s.authMethods,
        agentForwarding: pr === 'ssh2' ? agentFwd.checked : undefined,
        x11: pr === 'ssh2' && (x11On.checked || x11Display.value.trim()) ? { enabled: x11On.checked, display: x11Display.value.trim() || undefined } : undefined,
        logging: {
          auto: logAuto.checked, pathTemplate: logPath.value.trim() || DEFAULT_LOG.pathTemplate, mode: logMode.value as LogOptions['mode'], timestamps: logStamps.checked,
          append: logAppend.value !== 'overwrite', header: logHeader.value, footer: logFooter.value, linePrefix: logPrefix.value, newFileDaily: logDaily.checked,
        },
        forwards: pr === 'ssh2' && forwards.length ? forwards : undefined,
        privateKeyPath: keyPath.value.trim() || undefined,
        certificatePath: pr === 'ssh2' ? certPath.value.trim() || undefined : undefined,
        kerberos: pr === 'ssh2' && (krbPrincipal.value.trim() || krbService.value.trim()) ? { principal: krbPrincipal.value.trim() || undefined, servicePrincipal: krbService.value.trim() || undefined } : undefined,
        pkcs11: pr === 'ssh2' && (p11Lib.value.trim() || p11Token.value.trim()) ? { library: p11Lib.value.trim() || undefined, token: p11Token.value.trim() || undefined } : undefined,
        sshAlgorithms: pr === 'ssh2' ? (algoEditor ? algoEditor.read() : s.sshAlgorithms) : undefined,
        encryptedPassword,
        loginId: pr === 'ssh2' || pr === 'telnet' || pr === 'rlogin' ? loginSel.value || undefined : undefined,
        vaultEntryId: (pr === 'ssh2' || pr === 'ftp') && vaultSel.value ? vaultSel.value : undefined,
        vaultEntryTitle: (pr === 'ssh2' || pr === 'ftp') && vaultSel.value
          ? (vaultEntries ?? []).find((e) => e.id === vaultSel.value)?.title ?? pickedVaultTitle ?? s.vaultEntryTitle
          : undefined,
        keepAliveSeconds: Math.max(0, Number(keepAlive.value) || 0),
        logonScript: logonScript.value.trim() || undefined,
        logonScriptArgs: logonScript.value.trim() && logonScriptArgs.value.trim() ? logonScriptArgs.value.trim() : undefined,
        logonActions: logonActions.length ? logonActions : undefined,
        trace: trace.checked || undefined,
        terminal: {
          ...s.terminal,
          terminalType: termType.value,
          scheme: scheme.value || undefined,
          fontFamily: fontFamily.value.trim() || s.terminal.fontFamily,
          fontSize: Math.min(48, Math.max(6, Number(fontSize.value) || 14)),
          scrollback: Math.max(0, Number(scrollback.value) || 0),
          answerback: answerback.value || undefined,
          lineHeight: spacingValue(lineHeight.value, 1, 2, 1),
          letterSpacing: spacingValue(letterSpacing.value, 0, 10, 0),
          promptsInTerminal: promptsInTerminal.checked || undefined,
          encoding: encoding.value === 'utf-8' ? undefined : encoding.value,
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
        void finish(mode === 'new' || mode === 'quick', mode !== 'quick')();
      }
    });
    show('Connection');
    const title = mode === 'quick' ? 'Quick Connect' : mode === 'new' ? 'New Session' : mode === 'default' ? 'Default Session' : `Session Properties: ${s.name}`;
    if (mode === 'default') {
      for (const r of [...netRows.slice(0, 1), ...serialRows.slice(0, 1)]) r.style.display = 'none';
      fwdTable.style.display = 'none';
    }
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

let lastIndFile: IndFileOptions = { direction: 'get', host: 'tso', hostFile: '', ascii: true };

/** Asks what to transfer with IND$FILE. The local file is chosen next, in a file dialog. */
export function indFileDialog(): Promise<IndFileOptions | null> {
  return modal<IndFileOptions | null>((done) => {
    const o = lastIndFile;
    const direction = h('select', {},
      h('option', { value: 'get', selected: o.direction === 'get' }, 'Receive from host (GET)'),
      h('option', { value: 'put', selected: o.direction === 'put' }, 'Send to host (PUT)'));
    const host = h('select', {},
      h('option', { value: 'tso', selected: o.host === 'tso' }, 'TSO (z/OS)'),
      h('option', { value: 'cms', selected: o.host === 'cms' }, 'CMS (z/VM)'),
      h('option', { value: 'cics', selected: o.host === 'cics' }, 'CICS'));
    const hostFile = h('input', { type: 'text', value: o.hostFile, autofocus: true, spellcheck: 'false' });
    const mode = h('select', {},
      h('option', { value: 'ascii', selected: o.ascii }, 'Text (ASCII, CR LF)'),
      h('option', { value: 'binary', selected: !o.ascii }, 'Binary'));
    const append = h('input', { type: 'checkbox', checked: !!o.append });
    const extra = h('input', { type: 'text', value: o.extra ?? '', spellcheck: 'false', placeholder: 'e.g. RECFM(V) LRECL(132)' });
    const hint = h('span', { class: 'muted small' });
    const err = h('div', { class: 'error', hidden: true });
    const read = (): IndFileOptions => ({
      direction: direction.value as IndFileDirection, host: host.value as IndFileHost, hostFile: hostFile.value.trim(),
      ascii: mode.value === 'ascii', append: append.checked || undefined, extra: extra.value.trim() || undefined,
    });
    const update = () => {
      const v = read();
      hint.textContent = v.hostFile ? `Types: ${indFileCommand(v)}` : (v.host === 'cms' ? 'File name, type and mode, such as PROFILE EXEC A' : v.host === 'tso' ? "Data set, such as MY.DATA or 'USER.MY.DATA'" : 'Queue or file name');
    };
    [direction, host, hostFile, mode, append, extra].forEach((x) => { x.addEventListener('input', update); x.addEventListener('change', update); });
    update();
    const submit = () => {
      const v = read();
      const problem = validateHostFile(v.host, v.hostFile);
      if (problem) { err.textContent = problem; err.hidden = false; return; }
      lastIndFile = v;
      done(v);
    };
    const form = h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); submit(); } },
      h('label', {}, 'Direction'), direction,
      h('label', {}, 'Host system'), host,
      h('label', {}, 'Host file'), hostFile,
      h('span', {}), hint,
      h('label', {}, 'Format'), mode,
      h('label', {}, 'Append'), h('div', { class: 'inline' }, append, h('span', {}, 'Add to the end of the destination file')),
      h('label', {}, 'Host options'), extra,
      h('button', { type: 'submit', hidden: true }));
    return [
      h('div', { class: 'dlg-title' }, 'Mainframe File Transfer'),
      h('div', { class: 'dlg-body' },
        h('p', {}, 'Go to the host\'s command line first (TSO READY, the CMS Ready prompt, or a clear CICS screen). The command is typed at the cursor.'),
        form, err),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: submit }, 'Continue')),
    ];
  }, null);
}

export interface PasteChoice {
  /** The text to send, as edited in the preview. */
  text: string;
  slow: boolean;
  lineDelay: number;
  charDelay: number;
}

/**
 * Shows pasted text before it reaches the session. The text can be edited, then pasted at once
 * or sent slowly, a line at a time with a pause (and optionally a pause after each character).
 */
export function pasteDialog(text: string, target: string, prefs: { slow: boolean; lineDelay: number; charDelay: number }): Promise<PasteChoice | null> {
  return modal<PasteChoice | null>((done) => {
    const area = h('textarea', { class: 'paste-text', rows: 12, spellcheck: 'false', wrap: 'off', 'aria-label': 'Text to paste' }) as HTMLTextAreaElement;
    area.value = text;
    const lines = h('strong', {});
    const chars = h('strong', {});
    const count = () => {
      const s = pasteStats(area.value);
      lines.textContent = String(s.lines);
      chars.textContent = String(s.chars);
      for (const b of [pasteBtn, slowBtn]) b.disabled = !area.value;
    };
    const num = (v: number) => h('input', { type: 'number', min: 0, max: MAX_PASTE_DELAY, step: 10, value: v, class: 'paste-delay' }) as HTMLInputElement;
    const lineDelay = num(prefs.lineDelay);
    const charDelay = num(prefs.charDelay);
    const finish = (slow: boolean) => done({
      text: area.value, slow,
      lineDelay: clampDelay(lineDelay.value, prefs.lineDelay),
      charDelay: clampDelay(charDelay.value, prefs.charDelay),
    });
    const pasteBtn = h('button', { class: `btn ${prefs.slow ? '' : 'primary'}`, autofocus: !prefs.slow, title: 'Send all the text at once', onclick: () => finish(false) }, 'Paste') as HTMLButtonElement;
    const slowBtn = h('button', { class: `btn ${prefs.slow ? 'primary' : ''}`, autofocus: prefs.slow, title: 'Send one line at a time with the pauses set above', onclick: () => finish(true) }, 'Send Slowly') as HTMLButtonElement;
    area.addEventListener('input', count);
    count();
    return [
      h('div', { class: 'dlg-title' }, 'Paste'),
      h('div', { class: 'dlg-body paste-dialog' },
        h('p', { class: 'paste-stats' },
          h('span', {}, h('span', {}, 'Lines'), ': ', lines),
          h('span', {}, h('span', {}, 'Characters'), ': ', chars),
          h('span', {}, h('span', {}, 'Sends to'), ': ', h('strong', { 'data-no-i18n': '' }, target))),
        h('p', { class: 'muted small' }, 'Each line may run as a command. Check the text, and change it here if needed.'),
        area,
        h('div', { class: 'paste-slow' },
          h('span', {}, 'Send slowly'),
          h('label', {}, 'Pause after each line (ms)'), lineDelay,
          h('label', {}, 'Pause after each character (ms)'), charDelay),
        h('p', { class: 'muted small' }, 'Sending slowly helps routers, switches and serial consoles that drop text pasted all at once. Press Stop on the terminal to end it early.')),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        slowBtn, pasteBtn),
    ];
  }, null);
}

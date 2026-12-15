// Key manager: lists SSH keys, generates new ones and imports existing ones.
import type { KeyAlgorithm, KeyInfo } from '../shared/types';
import { modal } from './dialogs';
import { h } from './dom';
import { vaultAssist } from './vaultAssist';
import { sshKeyLink } from '../shared/passwordVault';

const ALGORITHMS: { label: string; algorithm: KeyAlgorithm; bits?: number; file: string }[] = [
  { label: 'Ed25519 (recommended)', algorithm: 'ed25519', file: 'id_ed25519' },
  { label: 'RSA 4096', algorithm: 'rsa', bits: 4096, file: 'id_rsa' },
  { label: 'RSA 3072', algorithm: 'rsa', bits: 3072, file: 'id_rsa' },
  { label: 'ECDSA P-256', algorithm: 'ecdsa', bits: 256, file: 'id_ecdsa' },
  { label: 'ECDSA P-384', algorithm: 'ecdsa', bits: 384, file: 'id_ecdsa' },
  { label: 'ECDSA P-521', algorithm: 'ecdsa', bits: 521, file: 'id_ecdsa' },
];

const CACHE_CHOICES: [number, string][] = [[0, 'until the app closes'], [15, 'for 15 minutes'], [60, 'for 1 hour'], [480, 'for 8 hours'], [-1, 'never (ask every time)']];

/**
 * Opens the key manager. Resolves with a key path when the user picks "Use", otherwise null.
 * onInstall is called (after the dialog closes) when the user wants to put a key on a server.
 */
export function keyManagerDialog(opts: { pick?: boolean; onInstall?: (k: KeyInfo) => void } = {}): Promise<string | null> {
  const api = window.kg;
  return modal<string | null>((done) => {
    const title = h('div', { class: 'dlg-title' }, 'Key Manager');
    const body = h('div', { class: 'dlg-body' });
    const foot = h('div', { class: 'dlg-foot' });
    const status = h('div', { class: 'field-error' });

    const showList = async (highlight?: string) => {
      title.textContent = 'Key Manager';
      body.replaceChildren(h('p', {}, 'Loading keys...'));
      const [{ dirs, keys }, settings] = await Promise.all([api.listKeys(), api.loadSettings()]);
      const rows = keys.map((k) => keyRow(k, k.path === highlight));
      const cache = h('select', {}, ...CACHE_CHOICES.map(([v, l]) => h('option', { value: v, selected: v === settings.passphraseCacheMinutes }, l)));
      cache.onchange = async () => {
        const latest = await api.loadSettings();
        await api.saveSettings({ ...latest, passphraseCacheMinutes: Number(cache.value) });
        status.style.color = 'var(--ok)';
        status.textContent = 'Saved.';
      };
      const forget = h('button', { class: 'btn', onclick: async () => {
        const n = await api.forgetPassphrases();
        status.style.color = 'var(--ok)';
        status.textContent = n ? `Forgot ${n} cached passphrase${n === 1 ? '' : 's'}.` : 'No passphrases were cached.';
      } }, 'Forget now');
      body.replaceChildren(
        h('p', { class: 'muted' }, `Keys found in ${dirs.join(' and ')}. PuTTY .ppk and PKCS#12 .pfx/.p12 files are converted to OpenSSH format when imported.`),
        keys.length ? h('div', { class: 'key-list' }, ...rows) : h('p', {}, 'No keys yet. Generate one to get started.'),
        h('div', { class: 'inline cache-row' }, h('span', {}, 'Remember key passphrases'), cache, forget),
        h('p', { class: 'muted small' }, 'Passphrases are kept in memory only, never written to disk.'),
        status,
      );
      foot.replaceChildren(
        h('button', { class: 'btn left', onclick: () => void doImport() }, 'Import...'),
        h('button', { class: 'btn', onclick: showGenerate }, 'Generate...'),
        h('button', { class: 'btn primary', onclick: () => done(null) }, 'Close'),
      );
    };

    const keyRow = (k: KeyInfo, highlight: boolean) =>
      h('div', { class: `key-row${highlight ? ' highlight' : ''}` },
        h('div', { class: 'key-main' },
          h('div', {}, h('strong', {}, k.type.replace(/^ssh-/, '')), ' ', k.comment || h('span', { class: 'muted' }, '(no comment)'), k.encrypted ? h('span', { class: 'badge' }, 'passphrase') : null),
          h('div', { class: 'mono muted' }, k.fingerprint ?? 'fingerprint unavailable (encrypted, no .pub file)'),
          k.certificate ? h('div', { class: k.certificate.problem ? 'small field-error' : 'small muted' },
            k.certificate.problem && !k.certificate.keyId ? `Certificate: ${k.certificate.problem}`
              : `Certificate "${k.certificate.keyId}" for ${k.certificate.principals.join(', ') || 'any user'}, valid until ${k.certificate.validUntil}${k.certificate.problem ? `. ${k.certificate.problem}` : ''}`) : null,
          h('div', { class: 'mono muted small' }, k.path)),
        h('div', { class: 'key-actions' },
          k.publicKey ? h('button', { class: 'btn', title: 'Copy the public key, to paste into authorized_keys on a server', onclick: async () => {
            await navigator.clipboard.writeText(k.publicKey!);
            status.style.color = 'var(--ok)';
            status.textContent = 'Public key copied to the clipboard.';
          } }, 'Copy public key') : null,
          k.publicKey && opts.onInstall ? h('button', { class: 'btn', title: 'Add this key to authorized_keys on a saved SSH session\'s server', onclick: () => { done(null); opts.onInstall!(k); } }, 'Install on server...') : null,
          h('button', { class: 'btn', onclick: () => api.revealFile(k.path) }, 'Show file'),
          opts.pick ? h('button', { class: 'btn primary', onclick: () => done(k.path) }, 'Use') : null));

    const doImport = async () => {
      const r = await api.importKey();
      if (!r) return;
      if (r.error) { status.style.color = ''; status.textContent = r.error; return; }
      if (r.ppk) return askPpkPassphrase(r.ppk.token, r.ppk.name, r.ppk.kind === 'p12');
      await showList(r.key?.path);
    };

    // A protected PuTTY key: ask for its passphrase here (a second dialog cannot open on top).
    const askPpkPassphrase = (token: string, name: string, p12 = false) => {
      title.textContent = p12 ? 'Import PKCS#12 Key' : 'Import PuTTY Key';
      const pass = h('input', { type: 'password', autocomplete: 'off', autofocus: true });
      const passVa = vaultAssist(pass, { kind: 'existing', title: () => `Key ${name}` });
      const err = h('div', { class: 'field-error' });
      const convert = async () => {
        err.style.color = 'var(--muted)';
        err.textContent = 'Converting...';
        const r = await api.importPpk(token, pass.value);
        if (r.key) {
          const id = passVa.entryId();
          if (id) await api.pwVaultLink(id, sshKeyLink(r.key.path)); // the converted key keeps the passphrase
          return showList(r.key.path);
        }
        err.style.color = '';
        err.textContent = r.error ?? 'The key could not be imported.';
        if (r.retry) { pass.select(); return; }
      };
      pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void convert(); } });
      body.replaceChildren(
        h('p', {}, p12
          ? `${name} is protected by a password. Enter it to take out the private key and save it in OpenSSH format. The saved key uses the same password as its passphrase.`
          : `${name} is protected by a passphrase. Enter it to convert the key to OpenSSH format. The converted key keeps the same passphrase.`),
        h('div', { class: 'form-grid' }, h('label', {}, p12 ? 'Password' : 'Passphrase'), passVa.el),
        err);
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void showList() }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void convert() }, 'Import'));
      pass.focus();
    };

    const showGenerate = () => {
      title.textContent = 'Generate Key';
      const algo = h('select', {}, ...ALGORITHMS.map((a, i) => h('option', { value: i }, a.label)));
      const file = h('input', { type: 'text', value: ALGORITHMS[0].file, spellcheck: 'false' });
      const comment = h('input', { type: 'text', spellcheck: 'false', placeholder: 'e.g. you@laptop' });
      const pass = h('input', { type: 'password', autocomplete: 'new-password' });
      const pass2 = h('input', { type: 'password', autocomplete: 'new-password' });
      const passVa = vaultAssist(pass, { kind: 'new', also: [pass2], title: () => `SSH key ${file.value.trim() || 'key'}${comment.value.trim() ? ` (${comment.value.trim()})` : ''}` });
      let lastDefault = ALGORITHMS[0].file;
      algo.onchange = () => {
        const next = ALGORITHMS[Number(algo.value)].file;
        if (file.value === lastDefault) file.value = next;
        lastDefault = next;
      };
      const err = h('div', { class: 'field-error' });
      body.replaceChildren(
        h('div', { class: 'form-grid' },
          h('label', {}, 'Type'), algo,
          h('label', {}, 'File name'), file,
          h('span', {}, ''), h('span', { class: 'muted small' }, 'Saved in your .ssh folder, with a .pub file next to it.'),
          h('label', {}, 'Comment'), comment,
          h('label', {}, 'Passphrase'), passVa.el,
          h('label', {}, 'Confirm'), pass2,
          h('span', {}, ''), h('span', { class: 'muted small' }, 'Optional but recommended. It encrypts the key file.')),
        err);
      const generate = async () => {
        if (pass.value !== pass2.value) { err.textContent = 'The passphrases do not match.'; return; }
        const a = ALGORITHMS[Number(algo.value)];
        err.style.color = 'var(--muted)';
        err.textContent = a.algorithm === 'rsa' ? 'Generating, this can take a few seconds...' : 'Generating...';
        const r = await api.generateKey({ algorithm: a.algorithm, bits: a.bits, comment: comment.value.trim(), passphrase: pass.value || undefined, path: file.value.trim() });
        if (r.error) { err.style.color = ''; err.textContent = r.error; return; }
        const id = passVa.entryId();
        if (id && r.key && pass.value) await api.pwVaultLink(id, sshKeyLink(r.key.path));
        await showList(r.key?.path);
      };
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void showList() }, 'Back'),
        h('button', { class: 'btn primary', onclick: () => void generate() }, 'Generate'));
      file.focus();
    };

    void showList();
    return [title, body, foot];
  }, null);
}

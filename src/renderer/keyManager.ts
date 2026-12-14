// Key manager: lists SSH keys, generates new ones and imports existing ones.
import type { KeyAlgorithm, KeyInfo } from '../shared/types';
import { modal } from './dialogs';
import { h } from './dom';

const ALGORITHMS: { label: string; algorithm: KeyAlgorithm; bits?: number; file: string }[] = [
  { label: 'Ed25519 (recommended)', algorithm: 'ed25519', file: 'id_ed25519' },
  { label: 'RSA 4096', algorithm: 'rsa', bits: 4096, file: 'id_rsa' },
  { label: 'RSA 3072', algorithm: 'rsa', bits: 3072, file: 'id_rsa' },
  { label: 'ECDSA P-256', algorithm: 'ecdsa', bits: 256, file: 'id_ecdsa' },
  { label: 'ECDSA P-384', algorithm: 'ecdsa', bits: 384, file: 'id_ecdsa' },
  { label: 'ECDSA P-521', algorithm: 'ecdsa', bits: 521, file: 'id_ecdsa' },
];

/** Opens the key manager. Resolves with a key path when the user picks "Use", otherwise null. */
export function keyManagerDialog(opts: { pick?: boolean } = {}): Promise<string | null> {
  const api = window.skrt;
  return modal<string | null>((done) => {
    const title = h('div', { class: 'dlg-title' }, 'Key Manager');
    const body = h('div', { class: 'dlg-body' });
    const foot = h('div', { class: 'dlg-foot' });
    const status = h('div', { class: 'field-error' });

    const showList = async (highlight?: string) => {
      title.textContent = 'Key Manager';
      body.replaceChildren(h('p', {}, 'Loading keys...'));
      const { dirs, keys } = await api.listKeys();
      const rows = keys.map((k) => keyRow(k, k.path === highlight));
      body.replaceChildren(
        h('p', { class: 'muted' }, `Keys found in ${dirs.join(' and ')}.`),
        keys.length ? h('div', { class: 'key-list' }, ...rows) : h('p', {}, 'No keys yet. Generate one to get started.'),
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
          h('div', { class: 'mono muted small' }, k.path)),
        h('div', { class: 'key-actions' },
          k.publicKey ? h('button', { class: 'btn', title: 'Copy the public key, to paste into authorized_keys on a server', onclick: async () => {
            await navigator.clipboard.writeText(k.publicKey!);
            status.style.color = 'var(--ok)';
            status.textContent = 'Public key copied to the clipboard.';
          } }, 'Copy public key') : null,
          h('button', { class: 'btn', onclick: () => api.revealFile(k.path) }, 'Show file'),
          opts.pick ? h('button', { class: 'btn primary', onclick: () => done(k.path) }, 'Use') : null));

    const doImport = async () => {
      const r = await api.importKey();
      if (!r) return;
      if (r.error) { status.style.color = ''; status.textContent = r.error; return; }
      await showList(r.key?.path);
    };

    const showGenerate = () => {
      title.textContent = 'Generate Key';
      const algo = h('select', {}, ...ALGORITHMS.map((a, i) => h('option', { value: i }, a.label)));
      const file = h('input', { type: 'text', value: ALGORITHMS[0].file, spellcheck: 'false' });
      const comment = h('input', { type: 'text', spellcheck: 'false', placeholder: 'e.g. you@laptop' });
      const pass = h('input', { type: 'password', autocomplete: 'new-password' });
      const pass2 = h('input', { type: 'password', autocomplete: 'new-password' });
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
          h('label', {}, 'Passphrase'), pass,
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

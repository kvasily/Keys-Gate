// PGP key manager (Tools > PGP Keys): the OpenPGP keyring, and encrypt / decrypt / sign / verify
// for text and files. Everything runs in main (see pgpIpc.ts); this is only the window.
import type { PgpAlgorithm, PgpKeyInfo, PgpRunRequest, PgpRunResult, PgpSignatureInfo } from '../shared/types';
import { modal } from './dialogs';
import { h } from './dom';
import { vaultAssist } from './vaultAssist';
import { APP_MASTER_LINK, pgpKeyLink } from '../shared/passwordVault';

type Op = PgpRunRequest['op'];

const ALGORITHMS: [PgpAlgorithm, string][] = [['curve25519', 'Curve25519 (recommended)'], ['rsa4096', 'RSA 4096'], ['rsa3072', 'RSA 3072']];
const EXPIRY: [number, string][] = [[0, 'Never'], [365, '1 year'], [730, '2 years'], [1825, '5 years']];
const OPS: [Op, string][] = [['encrypt', 'Encrypt'], ['decrypt', 'Decrypt'], ['sign', 'Sign'], ['verify', 'Verify']];
const SIGN_MODES: [NonNullable<PgpRunRequest['mode']>, string][] = [['cleartext', 'Clear-signed text'], ['detached', 'Detached signature'], ['inline', 'Signed message']];

export function formatFingerprint(fp: string): string {
  return fp.toUpperCase().replace(/(.{4})/g, '$1 ').trim();
}

const day = (iso: string) => iso.slice(0, 10);
/** User data (names, fingerprints, messages) must not be run through the translator. */
const raw = (tag: 'span' | 'strong' | 'div' | 'p', text: string, cls = '') => h(tag, { class: cls, 'data-no-i18n': true }, text);

export function pgpKeyManagerDialog(): Promise<void> {
  const api = window.kg;
  return modal<void>((done) => {
    const title = h('div', { class: 'dlg-title' }, 'PGP Keys');
    const body = h('div', { class: 'dlg-body pgp' });
    const foot = h('div', { class: 'dlg-foot' });
    const status = h('div', { class: 'field-error' });
    let keys: PgpKeyInfo[] = [];

    const say = (text: string, ok = false) => { status.style.color = ok ? 'var(--ok)' : ''; status.textContent = text; };
    const busy = (el: HTMLElement, text: string) => { el.style.color = 'var(--muted)'; el.textContent = text; };
    const show = (heading: string, content: (Node | null)[], buttons: HTMLElement[]) => {
      title.textContent = heading;
      body.replaceChildren(...content.filter((n): n is Node => !!n));
      foot.replaceChildren(...buttons);
      (body.querySelector('[autofocus]') as HTMLElement | null)?.focus();
    };
    const btn = (label: string, onclick: () => void, cls = 'btn') => h('button', { class: cls, type: 'button', onclick }, label);

    // ---------- list ----------

    const showList = async (highlight?: string) => {
      title.textContent = 'PGP Keys';
      body.replaceChildren(h('p', {}, 'Loading keys...'));
      const r = await api.pgpList();
      keys = r.keys;
      const unlock = r.locked ? unlockBox(() => void showList(highlight)) : null;
      show('PGP Keys', [
        h('p', { class: 'muted' }, 'Your OpenPGP keys, and the public keys of people you exchange messages with. Private keys are stored encrypted.'),
        unlock,
        keys.length ? h('div', { class: 'key-list' }, ...keys.map((k) => keyRow(k, k.fingerprint === highlight))) : h('p', {}, 'No PGP keys yet. Generate one or import a key.'),
        status,
      ], [
        btn('Import File...', () => void importFile(), 'btn left'),
        btn('Paste Key...', showPaste),
        btn('Generate...', showGenerate),
        btn('Encrypt / Decrypt...', () => showTools()),
        btn('Close', () => done(), 'btn primary'),
      ]);
    };

    const badges = (k: PgpKeyInfo) => [
      h('span', { class: 'badge' }, k.hasPrivate ? 'secret key' : 'public only'),
      k.passphrase ? h('span', { class: 'badge' }, 'passphrase') : null,
      k.revoked ? h('span', { class: 'badge warn' }, 'revoked') : k.expired ? h('span', { class: 'badge warn' }, 'expired') : null,
    ];

    const keyRow = (k: PgpKeyInfo, highlight: boolean) =>
      h('div', { class: `key-row${highlight ? ' highlight' : ''}` },
        h('div', { class: 'key-main' },
          h('div', {}, raw('strong', k.primaryUserId), ...badges(k)),
          raw('div', formatFingerprint(k.fingerprint), 'mono muted'),
          h('div', { class: 'small muted' }, raw('span', k.algorithm), ' · ', h('span', {}, 'Created'), ' ', raw('span', day(k.created)), ' · ',
            h('span', {}, 'Expires'), ' ', k.expires ? raw('span', day(k.expires)) : h('span', {}, 'never'))),
        h('div', { class: 'key-actions' },
          btn('Copy public key', () => void copyPublic(k)),
          btn('Details', () => showDetails(k))));

    const copyPublic = async (k: PgpKeyInfo) => {
      const r = await api.pgpExport(k.fingerprint, 'public', false);
      if (!r?.text) return say(r?.error ?? 'The key could not be exported.');
      await navigator.clipboard.writeText(r.text);
      say('Public key copied to the clipboard.', true);
    };

    /** Master password entry, inline because a second dialog can't open on top of this one. */
    const unlockBox = (then: () => void) => {
      const pass = h('input', { type: 'password', autocomplete: 'off' });
      const passVa = vaultAssist(pass, { kind: 'existing', title: () => 'Key’s Gate master password', link: () => APP_MASTER_LINK });
      const err = h('span', { class: 'field-error' });
      const go = async () => {
        if (await api.unlockVault(pass.value)) return then();
        err.textContent = 'That master password is not right.';
        pass.select();
      };
      pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void go(); } });
      return h('div', { class: 'pgp-unlock' },
        h('p', {}, 'Private keys are protected by your master password. Unlock it first.'),
        h('div', { class: 'inline' }, h('label', {}, 'Master password'), passVa.el, btn('Unlock', () => void go(), 'btn primary'), err));
    };

    const importDone = (r: { added?: string[]; updated?: string[]; error?: string } | null) => {
      if (!r) return;
      if (r.error) return say(r.error);
      void showList(r.added?.[0] ?? r.updated?.[0]).then(() => {
        const n = (r.added?.length ?? 0) + (r.updated?.length ?? 0);
        status.style.color = 'var(--ok)';
        status.replaceChildren(h('span', {}, 'Keys imported:'), ' ', raw('span', String(n)));
      });
    };

    const importFile = async () => importDone(await api.pgpImportFile());

    const showPaste = () => {
      const text = h('textarea', { class: 'pgp-text', rows: 12, spellcheck: 'false', autofocus: true, placeholder: '-----BEGIN PGP PUBLIC KEY BLOCK-----' });
      const err = h('div', { class: 'field-error' });
      show('Paste Key', [h('p', {}, 'Paste one or more armored public or private keys.'), text, err], [
        btn('Back', () => void showList()),
        btn('Import', async () => {
          const r = await api.pgpImportText(text.value);
          if (r.error) { err.textContent = r.error; return; }
          importDone(r);
        }, 'btn primary'),
      ]);
    };

    // ---------- generate ----------

    const showGenerate = () => {
      const name = h('input', { type: 'text', autofocus: true, spellcheck: 'false' });
      const email = h('input', { type: 'email', spellcheck: 'false', placeholder: 'you@example.com' });
      const comment = h('input', { type: 'text', spellcheck: 'false' });
      const algo = h('select', {}, ...ALGORITHMS.map(([v, l]) => h('option', { value: v }, l)));
      const expiry = h('select', {}, ...EXPIRY.map(([v, l]) => h('option', { value: v, selected: v === 730 }, l)));
      const pass = h('input', { type: 'password', autocomplete: 'new-password' });
      const pass2 = h('input', { type: 'password', autocomplete: 'new-password' });
      const passVa = vaultAssist(pass, {
        kind: 'new', also: [pass2], username: () => email.value.trim(),
        title: () => `PGP key ${name.value.trim()}${email.value.trim() ? ` <${email.value.trim()}>` : ''}`.trim(),
      });
      const err = h('div', { class: 'field-error' });
      const generate = async () => {
        if (pass.value !== pass2.value) { err.textContent = 'The passphrases do not match.'; return; }
        busy(err, algo.value.startsWith('rsa') ? 'Generating, this can take a few seconds...' : 'Generating...');
        const r = await api.pgpGenerate({ name: name.value, email: email.value, comment: comment.value, algorithm: algo.value as PgpAlgorithm, expiresDays: Number(expiry.value), passphrase: pass.value || undefined });
        if (r.error) { err.style.color = ''; err.textContent = r.error; return; }
        const id = passVa.entryId();
        if (id && r.key && pass.value) await api.pwVaultLink(id, pgpKeyLink(r.key.fingerprint));
        await showList(r.key?.fingerprint);
      };
      show('Generate PGP Key', [
        h('div', { class: 'form-grid' },
          h('label', {}, 'Name'), name,
          h('label', {}, 'Email'), email,
          h('label', {}, 'Comment'), comment,
          h('label', {}, 'Type'), algo,
          h('label', {}, 'Expires'), expiry,
          h('label', {}, 'Passphrase'), passVa.el,
          h('label', {}, 'Confirm'), pass2,
          h('span', {}, ''), h('span', { class: 'muted small' }, 'Recommended. Anyone with the key file and its passphrase can read your messages and sign as you.')),
        err,
      ], [btn('Back', () => void showList()), btn('Generate', () => void generate(), 'btn primary')]);
    };

    // ---------- one key ----------

    const showDetails = (k: PgpKeyInfo) => {
      const err = h('div', { class: 'field-error' });
      const exportTo = async (which: 'public' | 'private') => {
        const r = await api.pgpExport(k.fingerprint, which, true);
        if (!r) return;
        if (r.error) { err.style.color = ''; err.textContent = r.error; return; }
        err.style.color = 'var(--ok)';
        err.replaceChildren(h('span', {}, 'Saved to'), ' ', raw('span', r.savedPath ?? ''));
      };
      show('PGP Key', [
        h('div', { class: 'form-grid' },
          h('label', {}, 'User IDs'), h('div', {}, ...k.userIds.map((u) => raw('div', u))),
          h('label', {}, 'Fingerprint'), raw('div', formatFingerprint(k.fingerprint), 'mono'),
          h('label', {}, 'Key ID'), raw('div', k.keyId, 'mono'),
          h('label', {}, 'Type'), raw('div', k.algorithm),
          h('label', {}, 'Created'), raw('div', day(k.created)),
          h('label', {}, 'Expires'), k.expires ? raw('div', day(k.expires)) : h('div', {}, 'never'),
          h('label', {}, 'Status'), h('div', {}, ...badges(k))),
        k.hasPrivate && !k.passphrase ? h('p', { class: 'muted small' }, 'This private key has no passphrase. It is still stored encrypted by the app, but a copy you export is not protected.') : null,
        err,
      ], [
        btn('Delete...', () => showDelete(k), 'btn left'),
        btn('Export Public Key...', () => void exportTo('public')),
        k.hasPrivate ? btn('Export Private Key...', () => void exportTo('private')) : null,
        k.hasPrivate ? btn('Change Passphrase...', () => showPassphrase(k)) : null,
        btn('Back', () => void showList(k.fingerprint), 'btn primary'),
      ].filter((b): b is HTMLButtonElement => !!b));
    };

    const showDelete = (k: PgpKeyInfo) => {
      const err = h('div', { class: 'field-error' });
      const del = async (privateOnly: boolean) => {
        const r = await api.pgpDelete(k.fingerprint, privateOnly);
        if (r.error) { err.textContent = r.error; return; }
        await showList(privateOnly ? k.fingerprint : undefined);
      };
      show('Delete PGP Key', [
        h('p', {}, 'Delete this key from the keyring?'), raw('p', `${k.primaryUserId}\n${formatFingerprint(k.fingerprint)}`, 'mono pgp-pre'),
        k.hasPrivate ? h('p', { class: 'field-error' }, 'This also deletes the private key. Export it first if you may need it again; it cannot be recovered.') : null,
        err,
      ], [
        btn('Cancel', () => showDetails(k)),
        k.hasPrivate ? btn('Delete Private Key Only', () => void del(true)) : null,
        btn('Delete Key', () => void del(false), 'btn primary danger'),
      ].filter((b): b is HTMLButtonElement => !!b));
    };

    const showPassphrase = (k: PgpKeyInfo) => {
      const current = h('input', { type: 'password', autocomplete: 'off', autofocus: k.passphrase });
      const next = h('input', { type: 'password', autocomplete: 'new-password', autofocus: !k.passphrase });
      const next2 = h('input', { type: 'password', autocomplete: 'new-password' });
      const currentVa = vaultAssist(current, { kind: 'existing', title: () => `PGP key ${k.primaryUserId}`, link: () => pgpKeyLink(k.fingerprint) });
      const nextVa = vaultAssist(next, { kind: 'new', also: [next2], title: () => `PGP key ${k.primaryUserId}` });
      const err = h('div', { class: 'field-error' });
      const save = async () => {
        if (next.value !== next2.value) { err.textContent = 'The passphrases do not match.'; return; }
        busy(err, 'Saving...');
        const r = await api.pgpChangePassphrase(k.fingerprint, current.value, next.value);
        err.style.color = '';
        if (r.needPassphrase) { err.textContent = 'The current passphrase is not right.'; current.select(); return; }
        if (r.error) { err.textContent = r.error; return; }
        const id = nextVa.entryId();
        if (id && next.value) await api.pwVaultLink(id, pgpKeyLink(k.fingerprint));
        await showList(k.fingerprint);
        say(next.value ? 'Passphrase changed.' : 'Passphrase removed.', true);
      };
      show('Change Passphrase', [
        h('div', { class: 'form-grid' },
          k.passphrase ? h('label', {}, 'Current passphrase') : null, k.passphrase ? currentVa.el : null,
          h('label', {}, 'New passphrase'), nextVa.el,
          h('label', {}, 'Confirm'), next2,
          h('span', {}, ''), h('span', { class: 'muted small' }, 'Leave the new passphrase empty to remove it.')),
        err,
      ], [btn('Back', () => showDetails(k)), btn('Save', () => void save(), 'btn primary')]);
    };

    // ---------- encrypt / decrypt / sign / verify ----------

    const showTools = (op: Op = 'encrypt') => {
      const secret = keys.filter((k) => k.hasPrivate && !k.revoked && !k.expired);
      const usable = keys.filter((k) => k.canEncrypt);
      const opBar = h('div', { class: 'pgp-ops', role: 'tablist' }, ...OPS.map(([v, l]) =>
        h('button', { type: 'button', role: 'tab', class: `btn${v === op ? ' primary' : ''}`, 'aria-selected': String(v === op), onclick: () => showTools(v) }, l)));

      // Input: text or a file.
      let fileToken: string | undefined, sigToken: string | undefined;
      const useFile = h('input', { type: 'checkbox' });
      const text = h('textarea', { class: 'pgp-text', rows: 8, spellcheck: 'false', autofocus: true, 'data-no-i18n': true });
      const fileName = h('span', { class: 'muted', 'data-no-i18n': true });
      const pickBtn = btn('Choose File...', async () => {
        const r = await api.pickPgpFile('Choose a file');
        if (r) { fileToken = r.token; fileName.textContent = r.name; }
      });
      const fileRow = h('div', { class: 'inline', hidden: true }, pickBtn, fileName);
      const armor = h('input', { type: 'checkbox', checked: true });
      const armorRow = h('label', { class: 'inline', hidden: true }, armor, h('span', {}, 'ASCII armor (.asc) instead of binary'));
      useFile.onchange = () => {
        text.hidden = useFile.checked;
        fileRow.hidden = !useFile.checked;
        armorRow.hidden = !useFile.checked || op === 'decrypt' || op === 'verify';
      };

      // Recipients and signer.
      const recipients = usable.map((k) => ({ k, box: h('input', { type: 'checkbox', checked: k.hasPrivate && usable.length === 1 }) }));
      const recipientList = op === 'encrypt'
        ? (recipients.length ? h('div', { class: 'pgp-recipients' }, ...recipients.map(({ k, box }) => h('label', { class: 'inline' }, box, raw('span', k.primaryUserId), raw('span', k.keyId.slice(-8), 'mono muted small'))))
          : h('p', { class: 'field-error' }, 'There are no keys to encrypt to. Import the recipient\'s public key first.'))
        : null;
      const signer = h('select', {},
        ...(op === 'encrypt' ? [h('option', { value: '' }, 'Do not sign')] : []),
        ...secret.map((k) => h('option', { value: k.fingerprint, 'data-no-i18n': true }, k.primaryUserId)));
      const mode = h('select', {}, ...SIGN_MODES.map(([v, l]) => h('option', { value: v }, l)));
      const sigText = h('textarea', { class: 'pgp-text', rows: 4, spellcheck: 'false', placeholder: '-----BEGIN PGP SIGNATURE-----' });
      const sigName = h('span', { class: 'muted', 'data-no-i18n': true });
      const sigPick = btn('Choose Signature File...', async () => {
        const r = await api.pickPgpFile('Choose the signature file');
        if (r) { sigToken = r.token; sigName.textContent = r.name; }
      });

      // Passphrases, asked for when a key needs one.
      const passphrases: Record<string, string> = {};
      const passRow = h('div', { class: 'form-grid', hidden: true });
      let passFor = '';
      const passInput = h('input', { type: 'password', autocomplete: 'off' });
      const passVa = vaultAssist(passInput, { kind: 'existing', title: () => 'PGP key', link: () => (passFor ? pgpKeyLink(passFor) : undefined) });
      const passLabel = raw('span', '');
      passRow.append(h('label', {}, 'Passphrase'), passVa.el, h('span', {}, ''), passLabel);

      const output = h('textarea', { class: 'pgp-text', rows: 8, readonly: true, spellcheck: 'false', 'data-no-i18n': true, hidden: true });
      const copyOut = btn('Copy Result', async () => { await navigator.clipboard.writeText(output.value); say('Copied to the clipboard.', true); });
      copyOut.hidden = true;
      const sigs = h('div', { class: 'pgp-sigs' });
      const err = h('div', { class: 'field-error' });

      const fields: (Node | null)[] = [];
      if (op === 'encrypt') fields.push(h('div', { class: 'pgp-label' }, 'Recipients'), recipientList, h('div', { class: 'form-grid' }, h('label', {}, 'Sign as'), signer));
      if (op === 'sign') fields.push(secret.length ? h('div', { class: 'form-grid' }, h('label', {}, 'Sign as'), signer, h('label', {}, 'Format'), mode) : h('p', { class: 'field-error' }, 'You need a key with its private part to sign. Generate or import one first.'));
      if (op === 'verify') fields.push(h('details', {}, h('summary', {}, 'Detached signature (optional)'), sigText, h('div', { class: 'inline' }, sigPick, sigName)));

      const run = async () => {
        err.textContent = '';
        sigs.replaceChildren();
        if (useFile.checked && !fileToken) { err.textContent = 'Choose a file first.'; return; }
        if (passFor) passphrases[passFor] = passInput.value;
        const req: PgpRunRequest = {
          op,
          text: useFile.checked ? undefined : text.value,
          fileToken: useFile.checked ? fileToken : undefined,
          armor: armor.checked,
          recipients: recipients.filter((r) => r.box.checked).map((r) => r.k.fingerprint),
          signer: signer.value || undefined,
          passphrase: signer.value ? passphrases[signer.value] : undefined,
          passphrases,
          mode: mode.value as PgpRunRequest['mode'],
          signatureToken: sigToken,
          signatureText: sigToken ? undefined : sigText.value,
        };
        busy(err, 'Working...');
        const r = await api.pgpRun(req);
        err.style.color = '';
        err.textContent = '';
        if (r) showResult(r);
      };

      const showResult = (r: PgpRunResult) => {
        if (r.needPassphrase) {
          passFor = r.needPassphrase.fingerprint;
          passRow.hidden = false;
          passLabel.textContent = r.needPassphrase.userId;
          passInput.value = '';
          passInput.focus();
          if (!r.needPassphrase.wrong) passVa.refresh();
          if (r.needPassphrase.wrong) err.textContent = 'That passphrase is not right.';
          return;
        }
        passRow.hidden = true;
        passFor = '';
        if (r.error) { err.textContent = r.error; return; }
        if (r.signatures) sigs.replaceChildren(...(r.signatures.length ? r.signatures.map(sigLine) : [h('div', { class: 'muted' }, 'Not signed.')]));
        if (r.savedPath) { err.style.color = 'var(--ok)'; err.replaceChildren(h('span', {}, 'Saved to'), ' ', raw('span', r.savedPath)); }
        if (r.text !== undefined) { output.value = r.text; output.hidden = false; copyOut.hidden = false; }
      };
      passInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void run(); } });

      const runLabel = OPS.find(([v]) => v === op)![1];
      show('Encrypt / Decrypt', [
        opBar,
        h('label', { class: 'inline' }, useFile, h('span', {}, 'Use a file instead of text')),
        text, fileRow, armorRow,
        ...fields,
        passRow, err, sigs, output,
      ], [btn('Back', () => void showList(), 'btn left'), copyOut, btn(runLabel, () => void run(), 'btn primary')]);
    };

    const sigLine = (s: PgpSignatureInfo) => s.valid
      ? h('div', { class: 'pgp-sig ok' }, h('span', {}, 'Good signature from'), ' ', raw('strong', s.signer ?? s.keyId), ' ', raw('span', formatFingerprint(s.fingerprint ?? ''), 'mono muted small'))
      : h('div', { class: 'pgp-sig bad' }, h('span', {}, s.fingerprint ? 'BAD signature from' : 'Signature from an unknown key'), ' ', raw('strong', s.signer ?? s.keyId),
        s.problem && s.fingerprint ? raw('div', s.problem, 'small muted') : null);

    void showList();
    return [title, body, foot];
  }, undefined);
}

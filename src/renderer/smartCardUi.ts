// Tools > Smart Card Keys: shows the public keys on a smart card or token so they can be added to
// a server's authorized_keys. Reading public keys needs no PIN on most cards.
import { modal } from './dialogs';
import { h } from './dom';

export function smartCardDialog(): Promise<void> {
  return modal<void>((done) => {
    const lib = h('input', { type: 'text', spellcheck: 'false', placeholder: 'Empty: find OpenSC automatically' });
    const token = h('input', { type: 'text', spellcheck: 'false', placeholder: 'Empty: the first card found' });
    const out = h('div', { class: 'card-keys' });
    const read = async () => {
      out.replaceChildren(h('p', { class: 'muted small' }, 'Reading the card...'));
      const r = await window.skrt.smartCardKeys(lib.value.trim(), token.value.trim());
      if (!r.ok) { out.replaceChildren(h('p', { class: 'error small' }, r.error)); return; }
      const { keys, tokenLabel, library } = r.value;
      out.replaceChildren(
        h('p', { class: 'muted small' }, `${tokenLabel || 'Card'} via ${library}`),
        ...(keys.length ? keys.map((k) => h('div', { class: 'card-key' },
          h('div', {}, h('b', {}, k.label), ` ${k.type}`),
          h('textarea', { readonly: true, rows: 3, spellcheck: 'false' }, k.openssh),
          h('button', { class: 'btn', onclick: () => void navigator.clipboard.writeText(k.openssh) }, 'Copy'))) : [h('p', {}, 'No RSA or ECDSA public keys were found on this card.')]));
    };
    return [
      h('div', { class: 'dlg-title' }, 'Smart Card Keys'),
      h('div', { class: 'dlg-body' },
        h('div', { class: 'form-grid' }, h('label', {}, 'PKCS#11 library'), lib, h('label', {}, 'Card'), token),
        h('p', { class: 'muted small' }, 'Add a key to the server\'s ~/.ssh/authorized_keys, then use the Smart card method in the session\'s Authentication page.'),
        out),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn primary', onclick: () => void read() }, 'Read Card'),
        h('span', { style: 'flex: 1' }),
        h('button', { class: 'btn', onclick: () => done() }, 'Close')),
    ];
  }, undefined);
}

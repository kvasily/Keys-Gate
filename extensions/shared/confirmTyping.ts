// A dialog that shows the lines an extension is about to type into a terminal, so nothing is
// sent to a device without the person seeing it first. Used by note actions.
import type { ExtensionHost } from '../../src/shared/extensionApi';

export function confirmTyping(host: ExtensionHost, opts: { title: string; target: string; intro: string; lines: string[]; ok: string; warn?: string }): Promise<boolean> {
  const { h, tr } = host;
  return host.modal<boolean>((done) => [
    h('div', { class: 'dlg-title' }, opts.title),
    h('div', { class: 'dlg-body' },
      h('p', {}, tr(opts.intro), ' ', h('b', { 'data-no-i18n': true }, opts.target)),
      h('pre', { class: 'kg-confirm-lines', 'data-no-i18n': true, style: 'max-height: 45vh; overflow: auto; padding: 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--bg); font-size: 12px; white-space: pre-wrap;' }, opts.lines.map((l) => (l === '' ? tr('(Enter)') : l)).join('\n')),
      opts.warn ? h('p', { class: 'muted small' }, opts.warn) : null),
    h('div', { class: 'dlg-foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => done(false) }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => done(true) }, opts.ok)),
  ], false);
}

/** A short message with an OK button. */
export function noteMessage(host: ExtensionHost, title: string, text: string): Promise<void> {
  const { h } = host;
  return host.modal<void>((done) => [
    h('div', { class: 'dlg-title' }, title),
    h('div', { class: 'dlg-body' }, h('p', {}, text)),
    h('div', { class: 'dlg-foot' }, h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => done() }, 'OK')),
  ], undefined);
}

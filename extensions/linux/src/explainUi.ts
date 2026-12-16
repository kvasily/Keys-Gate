// The Linux "What Am I Looking At?" window: where you are (user, computer, folder, root or not, or
// which editor or pager has the screen), then each line on the screen colored by what it is, with
// a short explanation under the lines that have one.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { MODE_INFO, MODE_LABELS, explainScreen, splitSpans, type ExplainedLine } from './explain';

export interface ExplainActions {
  /** Opens the command help, searching for a command or explaining a line. */
  openHelp(opts: { query?: string; explain?: string }): void;
}

const LEGEND: [string, string][] = [
  ['lx-user', 'User'], ['lx-host', 'Computer'], ['lx-path', 'Folder'], ['lx-root', 'Root or sudo'], ['lx-keyword', 'Command'],
  ['lx-option', 'Option'], ['lx-value', 'Value'], ['lx-good', 'Fine'], ['lx-warn', 'Needs a look'], ['lx-bad', 'Problem'],
];

export function explainDialog(host: ExtensionHost, view: TerminalView, actions: ExplainActions): Promise<void> {
  const { h, tr } = host;
  const result = explainScreen(view.screenLines());
  let showAll = host.storage.get('explainAllNotes', true);

  return host.modal<void>((done) => {
    const list = h('div', { class: 'lx-lines', role: 'list' });

    const lineEl = (l: ExplainedLine) => {
      const text = h('pre', { class: 'lx-text', 'data-no-i18n': true }, ...splitSpans(l.text || ' ', l.spans).map((p) => (p.cls ? h('span', { class: `lx-${p.cls}` }, p.text) : p.text)));
      const note = l.note ? h('div', { class: 'lx-linenote', hidden: !showAll }, l.note) : null;
      const row = h('div', { class: `lx-line lx-tone-${l.tone} lx-kind-${l.kind}${l.note ? ' lx-has-note' : ''}`, role: 'listitem' }, text, note);
      if (l.note) {
        row.title = showAll ? '' : tr(l.note);
        row.addEventListener('click', () => {
          if (l.kind === 'prompt' && l.command) { done(); actions.openHelp({ explain: l.text }); return; }
          if (note) note.hidden = !note.hidden;
        });
        if (l.command) row.classList.add('lx-link');
      }
      return row;
    };

    const render = () => {
      list.replaceChildren(...(result.lines.length ? result.lines.map(lineEl) : [h('p', { class: 'muted' }, 'The terminal is empty.')]));
      requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    };

    const toggle = h('input', { type: 'checkbox' });
    toggle.checked = showAll;
    toggle.addEventListener('change', () => { showAll = toggle.checked; host.storage.set('explainAllNotes', showAll); render(); });

    const mode = result.mode;
    const facts = [
      result.user ? h('span', {}, h('span', { class: 'muted' }, 'User'), ' ', h('code', { class: mode === 'root' ? 'lx-root' : 'lx-user', 'data-no-i18n': true }, result.user)) : null,
      result.host ? h('span', {}, h('span', { class: 'muted' }, 'Computer'), ' ', h('code', { class: 'lx-host', 'data-no-i18n': true }, result.host)) : null,
      result.path ? h('span', {}, h('span', { class: 'muted' }, 'Folder'), ' ', h('code', { class: 'lx-path', 'data-no-i18n': true }, result.path)) : null,
    ].filter(Boolean) as HTMLElement[];
    const where = mode
      ? h('div', { class: 'lx-where' },
        h('div', { class: 'lx-where-head' },
          h('span', { class: 'muted' }, 'You are in'), ' ',
          h('span', { class: `lx-mode-badge lx-m-${mode}` }, MODE_LABELS[mode]), ' ', ...facts),
        h('p', {}, MODE_INFO[mode].about),
        h('p', { class: 'muted' }, MODE_INFO[mode].leave))
      : h('div', { class: 'lx-where' }, h('p', {}, 'No shell prompt on the screen. Press Enter in the terminal to show the prompt, then try again.'));

    render();
    return [
      h('div', { class: 'dlg-title' }, 'What Am I Looking At? (Linux)'),
      h('div', { class: 'dlg-body lx-dialog' },
        where,
        h('div', { class: 'lx-legend' }, ...LEGEND.map(([cls, label]) => h('span', { class: `lx-chip ${cls}` }, label))),
        list,
        h('label', { class: 'inline small' }, toggle, ' Show the explanation under every line'),
        h('p', { class: 'muted small' }, 'Click a line to show what it means; click a command line to see each of its parts. Lines are read from the screen; scroll the terminal to look at other output.')),
      h('div', { class: 'dlg-foot' },
        h('button', { type: 'button', class: 'btn', onclick: () => { done(); actions.openHelp({}); } }, 'Linux Command Help'),
        h('button', { class: 'btn primary', onclick: () => done() }, 'Close')),
    ];
  }, undefined);
}

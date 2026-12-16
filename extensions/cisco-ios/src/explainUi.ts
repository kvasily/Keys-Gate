// The "What Am I Looking At?" window: the mode you are in, then each line on the terminal screen
// colored by what it is, with a short explanation under the lines that have one.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { MODE_INFO, explainScreen, splitSpans, type ExplainedLine } from './explain';
import { iosModeLabel, type IosMode } from './iosHelp';

export interface ExplainActions {
  /** Opens the command help, searching for a command or listing a mode's commands. */
  openHelp(opts: { query?: string; mode?: IosMode }): void;
}

const LEGEND: [string, string][] = [
  ['cx-host', 'Device name'], ['cx-mode', 'Mode'], ['cx-keyword', 'Command'], ['cx-value', 'Values you typed'],
  ['cx-good', 'Working'], ['cx-warn', 'Needs a look'], ['cx-bad', 'Problem'], ['cx-code', 'Message or route code'],
];

export function explainDialog(host: ExtensionHost, view: TerminalView, actions: ExplainActions): Promise<void> {
  const { h, tr } = host;
  const result = explainScreen(view.screenLines());
  let showAll = host.storage.get('explainAllNotes', true);

  return host.modal<void>((done) => {
    const list = h('div', { class: 'cx-lines', role: 'list' });

    const lineEl = (l: ExplainedLine) => {
      const text = h('pre', { class: 'cx-text' }, ...splitSpans(l.text || ' ', l.spans).map((p) => (p.cls ? h('span', { class: `cx-${p.cls}` }, p.text) : p.text)));
      const note = l.note ? h('div', { class: 'cx-note', hidden: !showAll }, l.note) : null;
      const row = h('div', { class: `cx-line cx-tone-${l.tone} cx-kind-${l.kind}${l.note ? ' cx-has-note' : ''}`, role: 'listitem' }, text, note);
      if (l.note) {
        row.title = showAll ? '' : tr(l.note);
        row.addEventListener('click', () => {
          if (l.command) { done(); actions.openHelp({ query: l.command.cmd }); return; }
          if (note) note.hidden = !note.hidden;
        });
        if (l.command) row.classList.add('cx-link');
      }
      return row;
    };

    const render = () => {
      list.replaceChildren(...(result.lines.length ? result.lines.map(lineEl) : [h('p', { class: 'muted' }, 'The terminal is empty.')]));
      // Show the end of the screen, where the prompt is.
      requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    };

    const toggle = h('input', { type: 'checkbox' });
    toggle.checked = showAll;
    toggle.addEventListener('change', () => { showAll = toggle.checked; host.storage.set('explainAllNotes', showAll); render(); });

    const mode = result.mode;
    const where = mode
      ? h('div', { class: 'cx-where' },
        h('div', { class: 'cx-where-head' },
          h('span', { class: 'muted' }, 'You are in'), ' ',
          h('span', { class: `cx-mode-badge cx-m-${mode}` }, iosModeLabel(mode)), ' ',
          h('code', { 'data-no-i18n': true }, result.prompt ?? '')),
        h('p', {}, MODE_INFO[mode].about),
        h('p', { class: 'muted' }, MODE_INFO[mode].leave),
        h('button', { type: 'button', class: 'btn', onclick: () => { done(); actions.openHelp({ mode }); } }, 'Commands for This Mode'))
      : h('div', { class: 'cx-where' },
        h('p', {}, 'No Cisco IOS prompt on the screen. Press Enter on the device to show the prompt, then try again.'));

    render();
    return [
      h('div', { class: 'dlg-title' }, 'What Am I Looking At?'),
      h('div', { class: 'dlg-body cx-dialog' },
        where,
        h('div', { class: 'cx-legend' }, ...LEGEND.map(([cls, label]) => h('span', { class: `cx-chip ${cls}` }, label))),
        list,
        h('label', { class: 'inline small' }, toggle, ' Show the explanation under every line'),
        h('p', { class: 'muted small' }, 'Click a line to show what it means; click a command to open its help. Lines are read from the screen; scroll the terminal to look at other output.')),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn primary', onclick: () => done() }, 'Close')),
    ];
  }, undefined);
}

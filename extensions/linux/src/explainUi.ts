// The "On Screen" view of the Linux panel: where you are (user, computer, folder, root or not, or
// which editor or pager has the screen), then each line on the terminal screen colored by what it
// is, with a short explanation under the lines that have one. It follows the terminal as it
// changes; pointing at a line here highlights it in the terminal.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { MODE_INFO, MODE_LABELS, NOTES, explainScreen, splitSpans, type ExplainedLine } from './explain';

export interface ExplainActions {
  /** Shows the command help, searching for a command or explaining a line. */
  openHelp(opts: { query?: string; explain?: string }): void;
}

const LEGEND: [string, string][] = [
  ['lx-user', 'User'], ['lx-host', 'Computer'], ['lx-path', 'Folder'], ['lx-root', 'Root or sudo'], ['lx-keyword', 'Command'],
  ['lx-option', 'Option'], ['lx-value', 'Value'], ['lx-good', 'Fine'], ['lx-warn', 'Needs a look'], ['lx-bad', 'Problem'],
];

export interface ExplainView {
  /** Reads the terminal again; does nothing when its screen has not changed. */
  update(view: TerminalView | null, force?: boolean): void;
}

/** Whether a later line on the screen has the same note: then only that one shows it, to cut repetition. */
function repeated(lines: ExplainedLine[], i: number): boolean {
  const n = lines[i].note;
  return !!n && lines.slice(i + 1).some((l) => l.note === n);
}

/** Builds the view into `area`; the list of lines scrolls under the summary. */
export function explainView(host: ExtensionHost, area: HTMLElement, actions: ExplainActions): ExplainView {
  const { h, tr } = host;
  // Starts compact: explanations show when a line is clicked, unless the user ticks the box.
  let showAll = host.storage.get('explainEveryLine', false);
  let aboutOpen = false;
  let lastKey = '';
  let current: TerminalView | null = null;

  const where = h('div', { class: 'lx-where' });
  const list = h('div', { class: 'lx-lines', role: 'list' });
  const toggle = h('input', { type: 'checkbox' });
  toggle.checked = showAll;
  toggle.addEventListener('change', () => { showAll = toggle.checked; host.storage.set('explainEveryLine', showAll); render(true); });
  const legend = h('details', { class: 'lx-legend-box' },
    h('summary', { class: 'muted small' }, 'What the colors mean'),
    h('div', { class: 'lx-legend' }, ...LEGEND.map(([cls, label]) => h('span', { class: `lx-chip ${cls}` }, label))));
  list.addEventListener('mouseleave', () => current?.markLines(null));
  area.append(where, legend, list,
    h('label', { class: 'inline small' }, toggle, ' Show the explanation under every line'),
    h('p', { class: 'muted small' }, 'Point at a line to find it in the terminal; click it to show what it means. Click a command to see each of its parts.'));

  const lineEl = (l: ExplainedLine, row: number, here: boolean, repeat: boolean) => {
    const text = h('pre', { class: 'lx-text', 'data-no-i18n': true }, ...splitSpans(l.text || ' ', l.spans).map((p) => (p.cls ? h('span', { class: `lx-${p.cls}` }, p.text) : p.text)));
    const note = l.note ? h('div', { class: 'lx-linenote', hidden: !showAll || repeat }, l.note) : null;
    const el = h('div', { class: `lx-line lx-tone-${l.tone} lx-kind-${l.kind}${l.note ? ' lx-has-note' : ''}${here ? ' lx-here' : ''}`, role: 'listitem' }, text, note);
    el.addEventListener('mouseenter', () => current?.markLines({ from: row, to: row }));
    if (l.note) {
      el.title = showAll && !repeat ? '' : tr(l.note);
      el.addEventListener('click', () => {
        if (l.kind === 'prompt' && l.command) { actions.openHelp({ explain: l.text }); return; }
        if (note) note.hidden = !note.hidden;
      });
      if (l.command) el.classList.add('lx-link');
    }
    return el;
  };

  // What the mode means: folded until the user opens it; stays as they left it while the panel is open.
  const about = (...children: (HTMLElement | null)[]) => {
    const d = h('details', { class: 'lx-about', open: aboutOpen }, h('summary', { class: 'muted small' }, 'What this means'), ...children);
    d.addEventListener('toggle', () => { aboutOpen = d.open; });
    return d;
  };

  const fact = (label: string, value: string | undefined, cls: string) =>
    value ? h('span', { class: 'lx-fact' }, h('span', { class: 'muted' }, label), ' ', h('code', { class: cls, 'data-no-i18n': true }, value)) : null;

  function render(force = false): void {
    const screen = current?.screenLines() ?? [];
    const key = `${current?.id ?? ''}\n${screen.join('\n')}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    // Stay at the bottom (where the prompt is) unless the user scrolled up to read.
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (!current) {
      where.replaceChildren(h('p', {}, 'Open a terminal tab: this panel explains what its screen shows, and follows it as it changes.'));
      list.replaceChildren();
      return;
    }
    const result = explainScreen(screen);
    const mode = result.mode;
    where.replaceChildren(...(mode
      ? [
        h('div', { class: 'lx-where-head' },
          h('span', { class: 'muted' }, 'You are in'), ' ',
          h('span', { class: `lx-mode-badge lx-m-${mode}` }, MODE_LABELS[mode])),
        h('div', { class: 'lx-facts' },
          fact('User', result.user, mode === 'root' ? 'lx-root' : 'lx-user'),
          fact('Computer', result.host, 'lx-host'),
          fact('Folder', result.path, 'lx-path'),
          fact('Environment', result.system, 'lx-value'),
          fact('Python or conda environment', result.env, 'lx-value')),
        about(h('p', {}, MODE_INFO[mode].about),
          result.system ? h('p', {}, NOTES.msysShell) : null,
          h('p', { class: 'muted' }, MODE_INFO[mode].leave)),
      ].filter(Boolean) as HTMLElement[]
      : [h('p', {}, 'No shell prompt on the screen yet. Press Enter in the terminal to show it.')]));
    list.replaceChildren(...(result.lines.length
      ? result.lines.map((l, i) => lineEl(l, i, i === result.promptLine, repeated(result.lines, i)))
      : [h('p', { class: 'muted' }, 'The terminal is empty.')]));
    if (atBottom || force) requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
  }

  return {
    update(view, force = false) {
      if (view !== current) { current?.markLines(null); current = view; force = true; }
      render(force);
    },
  };
}

// The "On Screen" view of the Cisco IOS panel: the mode you are in, then each line on the terminal
// screen colored by what it is, with a short explanation under the lines that have one. It
// follows the terminal as it changes; pointing at a line here highlights it in the terminal.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { MODE_INFO, explainScreen, splitSpans, type ExplainedLine } from './explain';
import { iosModeLabel, type IosMode } from './iosHelp';

export interface ExplainActions {
  /** Shows the command help, searching for a command or listing a mode's commands. */
  openHelp(opts: { query?: string; mode?: IosMode }): void;
}

const LEGEND: [string, string][] = [
  ['cx-host', 'Device name'], ['cx-mode', 'Mode'], ['cx-keyword', 'Command'], ['cx-value', 'Values you typed'],
  ['cx-good', 'Working'], ['cx-warn', 'Needs a look'], ['cx-bad', 'Problem'], ['cx-code', 'Message or route code'],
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

  const where = h('div', { class: 'cx-where' });
  const list = h('div', { class: 'cx-lines', role: 'list' });
  const toggle = h('input', { type: 'checkbox' });
  toggle.checked = showAll;
  toggle.addEventListener('change', () => { showAll = toggle.checked; host.storage.set('explainEveryLine', showAll); render(true); });
  const legend = h('details', { class: 'cx-legend-box' },
    h('summary', { class: 'muted small' }, 'What the colors mean'),
    h('div', { class: 'cx-legend' }, ...LEGEND.map(([cls, label]) => h('span', { class: `cx-chip ${cls}` }, label))));
  list.addEventListener('mouseleave', () => current?.markLines(null));
  area.append(where, legend, list,
    h('label', { class: 'inline small' }, toggle, ' Show the explanation under every line'),
    h('p', { class: 'muted small' }, 'Point at a line to find it in the terminal; click it to show what it means. Click a command to open its help.'));

  const lineEl = (l: ExplainedLine, row: number, here: boolean, repeat: boolean) => {
    const text = h('pre', { class: 'cx-text', 'data-no-i18n': true }, ...splitSpans(l.text || ' ', l.spans).map((p) => (p.cls ? h('span', { class: `cx-${p.cls}` }, p.text) : p.text)));
    const note = l.note ? h('div', { class: 'cx-note', hidden: !showAll || repeat }, l.note) : null;
    const el = h('div', { class: `cx-line cx-tone-${l.tone} cx-kind-${l.kind}${l.note ? ' cx-has-note' : ''}${here ? ' cx-here' : ''}`, role: 'listitem' }, text, note);
    el.addEventListener('mouseenter', () => current?.markLines({ from: row, to: row }));
    if (l.note) {
      el.title = showAll && !repeat ? '' : tr(l.note);
      el.addEventListener('click', () => {
        if (l.command) { actions.openHelp({ query: l.command.cmd }); return; }
        if (note) note.hidden = !note.hidden;
      });
      if (l.command) el.classList.add('cx-link');
    }
    return el;
  };

  // What the mode means: folded until the user opens it; stays as they left it while the panel is open.
  const about = (...children: HTMLElement[]) => {
    const d = h('details', { class: 'cx-about', open: aboutOpen }, h('summary', { class: 'muted small' }, 'What this means'), ...children);
    d.addEventListener('toggle', () => { aboutOpen = d.open; });
    return d;
  };

  function render(force = false): void {
    const screen = current?.screenLines() ?? [];
    const key = `${current?.id ?? ''}\n${screen.join('\n')}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    if (!current) {
      where.replaceChildren(h('p', {}, 'Open a terminal tab to a router or switch: this panel explains what its screen shows, and follows it as it changes.'));
      list.replaceChildren();
      return;
    }
    const result = explainScreen(screen);
    const mode = result.mode;
    where.replaceChildren(...(mode
      ? [
        h('div', { class: 'cx-where-head' },
          h('span', { class: 'muted' }, 'You are in'), ' ',
          h('span', { class: `cx-mode-badge cx-m-${mode}` }, iosModeLabel(mode)), ' ',
          h('code', { 'data-no-i18n': true }, result.prompt ?? '')),
        about(h('p', {}, MODE_INFO[mode].about), h('p', { class: 'muted' }, MODE_INFO[mode].leave)),
        h('button', { type: 'button', class: 'btn', onclick: () => actions.openHelp({ mode }) }, 'Commands for This Mode'),
      ]
      : [h('p', {}, 'No Cisco IOS prompt on the screen yet. Press Enter on the device to show it.')]));
    let here = -1;
    result.lines.forEach((l, i) => { if (l.kind === 'prompt') here = i; });
    list.replaceChildren(...(result.lines.length
      ? result.lines.map((l, i) => lineEl(l, i, i === here, repeated(result.lines, i)))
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

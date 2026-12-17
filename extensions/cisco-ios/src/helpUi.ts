// The "Commands" view of the Cisco IOS panel, also opened by Look Up IOS Command for the line at
// the cursor.
// The reference and the look-up are in iosHelp.ts; this file only shows them.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import {
  IOS_CATEGORIES, IOS_COMMANDS, IOS_MODES, IOS_TASKS, iosModeLabel, iosSyntax, searchIos,
  type IosCommand, type IosMode, type IosResult, type IosTask,
} from './iosHelp';

export interface IosHelpOptions {
  /** Text to search for, such as the command typed at the prompt. */
  query?: string;
  /** Show only commands for this mode. */
  mode?: IosMode;
  /** The terminal line the look-up came from, shown above the results. */
  context?: string;
  /** Whether a terminal is there to type a command into. */
  canInsert?: boolean;
  /** The mode the context line's prompt shows. */
  contextMode?: IosMode;
  /** Puts the cursor in the search box. */
  focus?: boolean;
  /** The mode of the prompt in the terminal now, for the "Current mode" choice. */
  liveMode?: () => IosMode | undefined;
}

/** The mode choice that follows the terminal's prompt as you change modes. */
export const CURRENT_MODE = 'current';

export interface IosHelpHandle {
  /** The terminal's mode may have changed: refreshes the list when it follows the current mode. */
  modeChanged(): void;
}

/** Fills `area` with the reference; `insertText` types text at the prompt. */
export function iosHelpView(host: ExtensionHost, area: HTMLElement, opts: IosHelpOptions, insertText: (text: string) => void): IosHelpHandle {
  const { h, tr } = host;
  const done = (text: string | null) => { if (text !== null) insertText(text); };
  {
    const input = h('input', { type: 'search', class: 'help-search-input', spellcheck: 'false',
      placeholder: 'Type a command or a word, for example: sh ip int br, trunk or ospf', 'aria-label': 'Search commands' });
    input.value = opts.query ?? '';
    const currentOpt = h('option', { value: CURRENT_MODE, 'data-no-i18n': true });
    const liveMode = () => opts.liveMode?.();
    let shownLive = liveMode();
    const labelCurrent = () => {
      const m = liveMode();
      currentOpt.textContent = m ? `${tr('Current mode')}: ${tr(iosModeLabel(m))}` : `${tr('Current mode')} (${tr('no IOS prompt')})`;
    };
    labelCurrent();
    const modeSel = h('select', { 'aria-label': 'Mode', title: 'Current mode follows the prompt in the terminal as you change modes.' },
      currentOpt,
      h('option', { value: '' }, 'Any mode'),
      ...IOS_MODES.map((m) => h('option', { value: m.id }, iosModeLabel(m.id))));
    // An explicit mode (a look-up from a prompt) wins; otherwise the last choice, at first Current mode.
    modeSel.value = opts.mode ?? host.storage.get('commandsMode', CURRENT_MODE);
    if (!modeSel.value) modeSel.value = '';
    const list = h('div', { class: 'help-results ios-results', role: 'listbox' });
    const count = h('div', { class: 'muted small help-count', 'aria-live': 'polite' });
    let rows: { el: HTMLElement; pick?: () => void }[] = [];
    let selected = -1;

    const select = (i: number) => {
      if (!rows.length) return;
      selected = (i + rows.length) % rows.length;
      rows.forEach((r, n) => r.el.classList.toggle('selected', n === selected));
      rows[selected].el.scrollIntoView({ block: 'nearest' });
    };

    const copy = (text: string, btn: HTMLButtonElement) => {
      void navigator.clipboard.writeText(text);
      btn.textContent = tr('Copied');
    };

    const commandRow = (c: IosCommand) => {
      const insert = opts.canInsert ? () => done(c.args ? `${c.cmd} ` : c.cmd) : undefined;
      const el = h('div', { class: 'help-row ios-row', role: 'option' },
        h('div', { class: 'ios-head' },
          h('code', { class: 'ios-syntax', 'data-no-i18n': true }, iosSyntax(c)),
          h('span', { class: 'ios-mode' }, iosModeLabel(c.mode))),
        h('p', { class: 'help-body' }, c.text),
        c.example ? h('pre', { class: 'ios-example' }, c.example) : null,
        insert ? h('button', { type: 'button', class: 'btn', title: 'Types the command at the prompt without pressing Enter, so you can fill in the rest.', onclick: insert }, 'Insert') : null);
      return { el, pick: insert };
    };

    const taskRow = (t: IosTask) => {
      const steps = t.steps.join('\n');
      const btn = h('button', { type: 'button', class: 'btn' }, 'Copy Commands');
      btn.addEventListener('click', () => copy(steps, btn));
      const el = h('div', { class: 'help-row ios-row ios-task', role: 'option' },
        h('div', { class: 'help-title' }, t.title),
        h('p', { class: 'help-body' }, t.text),
        h('pre', { class: 'ios-example' }, steps),
        btn);
      return { el };
    };

    const render = () => {
      const q = input.value.trim();
      const mode = (modeSel.value === CURRENT_MODE ? liveMode() : modeSel.value || undefined) as IosMode | undefined;
      const parts: HTMLElement[] = [];
      rows = [];
      const add = (row: { el: HTMLElement; pick?: () => void }) => { rows.push(row); parts.push(row.el); };
      if (q) {
        const results: IosResult[] = searchIos(q, tr, mode);
        const cmds = results.filter((r): r is Extract<IosResult, { kind: 'command' }> => r.kind === 'command');
        const tasks = results.filter((r): r is Extract<IosResult, { kind: 'task' }> => r.kind === 'task');
        if (cmds.length) { parts.push(h('div', { class: 'help-heading' }, 'Commands')); cmds.slice(0, 40).forEach((r) => add(commandRow(r.command))); }
        if (tasks.length) { parts.push(h('div', { class: 'help-heading' }, 'Common tasks')); tasks.forEach((r) => add(taskRow(r.task))); }
        count.textContent = `${tr('Results')}: ${Math.min(cmds.length, 40) + tasks.length}`;
        if (!parts.length) parts.push(h('p', { class: 'muted' }, 'Nothing matches. Try another word.'));
      } else {
        count.textContent = '';
        if (!mode) { parts.push(h('div', { class: 'help-heading' }, 'Common tasks')); IOS_TASKS.forEach((t) => add(taskRow(t))); }
        for (const cat of IOS_CATEGORIES) {
          const inCat = IOS_COMMANDS.filter((c) => c.category === cat && (!mode || c.mode === mode));
          if (!inCat.length) continue;
          parts.push(h('div', { class: 'help-heading' }, cat));
          inCat.forEach((c) => add(commandRow(c)));
        }
      }
      list.replaceChildren(...parts);
      selected = -1;
      if (q && rows.length) select(0);
    };

    input.addEventListener('input', render);
    modeSel.addEventListener('change', () => { host.storage.set('commandsMode', modeSel.value); render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1); }
      else if (e.key === 'Enter' && selected >= 0 && rows[selected].pick) { e.preventDefault(); rows[selected].pick!(); }
    });
    render();

    const context = opts.context?.trim()
      ? h('div', { class: 'ios-context small' },
        h('span', { class: 'muted' }, 'From the terminal:'), ' ',
        h('code', { 'data-no-i18n': true }, opts.context.trim()),
        opts.contextMode ? h('span', { class: 'ios-mode' }, iosModeLabel(opts.contextMode)) : null)
      : null;

    area.replaceChildren(
      h('div', { class: 'help-search ios-help' },
        context,
        h('div', { class: 'ios-controls' }, input, modeSel),
        count, list,
        h('p', { class: 'muted small ios-note' }, 'Written for this app, not taken from Cisco documentation. Commands vary between IOS releases and models; type ? at the device\'s prompt to see exactly what it accepts.')));
    area.scrollTop = 0;
    if (opts.focus) requestAnimationFrame(() => input.focus());
    return {
      modeChanged: () => {
        const m = liveMode();
        if (m === shownLive) return;
        shownLive = m;
        labelCurrent();
        if (modeSel.value === CURRENT_MODE) render();
      },
    };
  }
}

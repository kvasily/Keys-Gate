// The "Commands" view of the Linux panel: a searchable command reference, also opened by Explain
// This Linux Command for the line at the cursor, which it shows broken into its parts. The
// reference itself is in linuxHelp.ts.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import {
  LINUX_COMMANDS, LINUX_TASKS, explainCommandLine, linuxCategories, linuxSyntax, searchLinux,
  type LinuxCategory, type LinuxCommand, type LinuxResult, type LinuxTask,
} from './linuxHelp';

export interface LinuxHelpOptions {
  /** Text to search for. */
  query?: string;
  /** A command line to explain part by part, above the reference. */
  explain?: string;
  /** Whether a terminal is there to type a command into. */
  canInsert?: boolean;
  /** Puts the cursor in the search box. */
  focus?: boolean;
}

/** Fills `area` with the reference; `insert` types text at the prompt. */
export function linuxHelpView(host: ExtensionHost, area: HTMLElement, opts: LinuxHelpOptions, insertText: (text: string) => void): void {
  const { h, tr } = host;
  const done = (text: string | null) => { if (text !== null) insertText(text); };
  {
    const input = h('input', { type: 'search', class: 'help-search-input', spellcheck: 'false',
      placeholder: 'Type a command or a word, for example: tar -xzf, disk full or firewall', 'aria-label': 'Search commands' });
    input.value = opts.query ?? '';
    const catSel = h('select', { 'aria-label': 'Topic' }, h('option', { value: '' }, 'All topics'), ...linuxCategories().map((c) => h('option', { value: c }, c)));
    const list = h('div', { class: 'help-results lx-results', role: 'listbox' });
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

    const commandRow = (c: LinuxCommand, highlight: string[] = []) => {
      const insert = opts.canInsert ? () => done(`${c.cmd} `) : undefined;
      const opt = (c.options ?? []).length
        ? h('details', { class: 'lx-opts', open: highlight.length > 0 },
          h('summary', {}, 'Common options'),
          h('dl', {}, ...(c.options ?? []).flatMap((o) => [
            h('dt', { class: highlight.includes(o.flag) ? 'lx-hit' : '', 'data-no-i18n': true }, o.flag),
            h('dd', {}, o.text),
          ])))
        : null;
      const el = h('div', { class: 'help-row lx-row', role: 'option' },
        h('div', { class: 'lx-head' },
          h('code', { class: 'lx-syntax', 'data-no-i18n': true }, linuxSyntax(c)),
          h('span', { class: 'lx-tags' }, c.admin ? h('span', { class: 'lx-tag lx-admin', title: tr('Changes the system: run it with sudo, or as root.') }, 'sudo') : null, h('span', { class: 'lx-tag' }, c.category))),
        h('p', { class: 'help-body' }, c.text),
        c.example ? h('pre', { class: 'lx-example', 'data-no-i18n': true }, c.example) : null,
        opt,
        insert ? h('button', { type: 'button', class: 'btn', title: 'Types the command at the prompt without pressing Enter, so you can fill in the rest.', onclick: insert }, 'Insert') : null);
      return { el, pick: insert };
    };

    const taskRow = (t: LinuxTask) => {
      const steps = t.steps.join('\n');
      const btn = h('button', { type: 'button', class: 'btn' }, 'Copy Commands');
      btn.addEventListener('click', () => copy(steps, btn));
      const el = h('div', { class: 'help-row lx-row lx-task', role: 'option' },
        h('div', { class: 'help-title' }, t.title),
        h('p', { class: 'help-body' }, t.text),
        h('pre', { class: 'lx-example', 'data-no-i18n': true }, steps),
        btn);
      return { el };
    };

    // The line from the terminal, broken into its parts.
    const explained = opts.explain?.trim() ? explainCommandLine(opts.explain) : [];
    const breakdown = explained.length
      ? h('div', { class: 'lx-breakdown' },
        h('div', { class: 'small' }, h('span', { class: 'muted' }, 'From the terminal:'), ' ', h('code', { 'data-no-i18n': true }, opts.explain!.trim())),
        ...explained.map((c, i) => h('div', { class: 'lx-part' },
          explained.length > 1 ? h('div', { class: 'muted small' }, i === 0 ? 'First' : 'Then, with the output of the one before (or after it)') : null,
          c.wrappers.length ? h('div', { class: 'small' }, h('code', { class: 'lx-root', 'data-no-i18n': true }, c.wrappers.join(' ')), ' ',
            c.wrappers.includes('sudo') ? tr('runs what follows as the administrator (root).') : tr('runs the command after it in a special way.')) : null,
          h('div', {}, h('code', { class: 'lx-syntax', 'data-no-i18n': true }, c.name), ' ', c.command ? c.command.text : tr('A command this help does not know. "man" followed by its name, or the name followed by --help, explains it.')),
          c.options.length ? h('dl', { class: 'lx-optlist' }, ...c.options.flatMap((o) => [
            h('dt', { 'data-no-i18n': true }, o.typed),
            h('dd', { class: o.option ? '' : 'muted' }, o.option ? o.option.text : tr('Not in this help: see the command\'s --help or man page.')),
          ])) : null)))
      : null;

    const render = () => {
      const q = input.value.trim();
      const cat = (catSel.value || undefined) as LinuxCategory | undefined;
      const parts: HTMLElement[] = [];
      rows = [];
      const add = (row: { el: HTMLElement; pick?: () => void }) => { rows.push(row); parts.push(row.el); };
      if (q) {
        const results: LinuxResult[] = searchLinux(q, tr, cat);
        const typedFlags = explainCommandLine(q).flatMap((c) => c.options.map((o) => o.option?.flag)).filter((f): f is string => !!f);
        const cmds = results.filter((r): r is Extract<LinuxResult, { kind: 'command' }> => r.kind === 'command');
        const tasks = results.filter((r): r is Extract<LinuxResult, { kind: 'task' }> => r.kind === 'task');
        if (cmds.length) { parts.push(h('div', { class: 'help-heading' }, 'Commands')); cmds.slice(0, 40).forEach((r) => add(commandRow(r.command, typedFlags))); }
        if (tasks.length) { parts.push(h('div', { class: 'help-heading' }, 'Common tasks')); tasks.forEach((r) => add(taskRow(r.task))); }
        count.textContent = `${tr('Results')}: ${Math.min(cmds.length, 40) + tasks.length}`;
        if (!parts.length) parts.push(h('p', { class: 'muted' }, 'Nothing matches. Try another word.'));
      } else {
        count.textContent = '';
        if (!cat) { parts.push(h('div', { class: 'help-heading' }, 'Common tasks')); LINUX_TASKS.forEach((t) => add(taskRow(t))); }
        for (const c of linuxCategories()) {
          if (cat && c !== cat) continue;
          parts.push(h('div', { class: 'help-heading' }, c));
          LINUX_COMMANDS.filter((x) => x.category === c).forEach((x) => add(commandRow(x)));
        }
      }
      list.replaceChildren(...parts);
      selected = -1;
      if (q && rows.length) select(0);
    };

    input.addEventListener('input', render);
    catSel.addEventListener('change', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1); }
      else if (e.key === 'Enter' && selected >= 0 && rows[selected].pick) { e.preventDefault(); rows[selected].pick!(); }
    });
    render();

    area.replaceChildren(
      h('div', { class: 'help-search lx-help' },
        breakdown,
        h('div', { class: 'lx-controls' }, input, catSel),
        count, list,
        h('p', { class: 'muted small lx-note' }, 'Written for this app. Options differ a little between distributions and versions; "man" followed by a command name shows exactly what your system has.')));
    area.scrollTop = 0;
    if (opts.focus) requestAnimationFrame(() => input.focus());
  }
}

// Help > Search Help: a search box over the help topics and every menu command.
import type { MenuAction } from '../shared/api';
import { HELP_TOPICS, searchHelp, type HelpCommand, type HelpResult } from '../shared/helpSearch';
import type { HelpEntry, HelpProvider } from '../shared/extensionApi';
import { modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

/** What the user picked: a feature to open, a menu command to run, or nothing. */
export type HelpPick = { action: MenuAction } | { commandId: string } | { entry: HelpEntry } | null;

const MAX_COMMANDS = 12;
const MAX_EXTENSION = 5;

/** Shows how a shortcut is typed on this computer, e.g. CmdOrCtrl+Shift+/ as Ctrl+Shift+/. */
export function shortcutText(accelerator: string, platform: string): string {
  const mac = platform === 'darwin';
  return accelerator.replace(/CmdOrCtrl|CommandOrControl/g, mac ? 'Cmd' : 'Ctrl').replace(/\bAlt\b/g, mac ? 'Option' : 'Alt');
}

export function helpSearchDialog(commands: HelpCommand[], platform: string, providers: HelpProvider[] = []): Promise<HelpPick> {
  return modal<HelpPick>((done) => {
    const input = h('input', { type: 'search', class: 'help-search-input', autofocus: true, spellcheck: 'false', placeholder: 'Type a keyword, for example: tunnel, log or font', 'aria-label': 'Search help' });
    const list = h('div', { class: 'help-results', role: 'listbox' });
    const count = h('div', { class: 'muted small help-count', 'aria-live': 'polite' });
    let rows: { el: HTMLElement; pick: () => void }[] = [];
    let selected = -1;

    const select = (i: number) => {
      if (!rows.length) return;
      selected = (i + rows.length) % rows.length;
      rows.forEach((r, n) => r.el.classList.toggle('selected', n === selected));
      rows[selected].el.scrollIntoView({ block: 'nearest' });
    };

    const topicRow = (r: Extract<HelpResult, { kind: 'topic' }>) => {
      const { topic } = r;
      const pick = () => (topic.action ? done({ action: topic.action }) : undefined);
      const el = h('div', { class: 'help-row help-topic', role: 'option' },
        h('div', { class: 'help-title' }, topic.title),
        h('p', { class: 'help-body' }, topic.body),
        topic.action ? h('button', { type: 'button', class: 'btn', onclick: pick }, 'Open') : null);
      return { el, pick };
    };

    const commandRow = (r: Extract<HelpResult, { kind: 'command' }>) => {
      const { command } = r;
      const pick = () => done({ commandId: command.id });
      const el = h('div', { class: 'help-row help-command', role: 'option', onclick: pick, title: command.description },
        h('div', { 'data-no-i18n': true },
          h('span', { class: 'help-cmd-label' }, command.label),
          command.description ? h('div', { class: 'help-cmd-desc muted small' }, command.description) : null),
        h('span', { class: 'muted small', 'data-no-i18n': true }, command.path.join(' › ')),
        command.accelerator ? h('kbd', {}, shortcutText(command.accelerator, platform)) : null);
      return { el, pick };
    };

    const render = () => {
      const q = input.value.trim();
      const results: HelpResult[] = q
        ? searchHelp(q, commands, tr)
        : HELP_TOPICS.map((topic) => ({ kind: 'topic' as const, topic, score: 0 }));
      const topics = results.filter((r): r is Extract<HelpResult, { kind: 'topic' }> => r.kind === 'topic');
      const cmds = results.filter((r): r is Extract<HelpResult, { kind: 'command' }> => r.kind === 'command').slice(0, MAX_COMMANDS);
      rows = [];
      const parts: HTMLElement[] = [];
      if (cmds.length) {
        parts.push(h('div', { class: 'help-heading' }, 'Menu commands'));
        for (const c of cmds) { const row = commandRow(c); rows.push(row); parts.push(row.el); }
      }
      if (topics.length) {
        parts.push(h('div', { class: 'help-heading' }, q ? 'Help topics' : 'All help topics'));
        for (const t of topics) { const row = topicRow(t); rows.push(row); parts.push(row.el); }
      }
      // Sections added by extensions.
      let extra = 0;
      for (const p of q ? providers : []) {
        let found: HelpEntry[] = [];
        try { found = p.search(q).slice(0, MAX_EXTENSION); } catch { /* a broken extension must not break help */ }
        if (!found.length) continue;
        parts.push(h('div', { class: 'help-heading' }, p.heading));
        for (const entry of found) {
          const pick = () => done({ entry });
          const el = h('div', { class: 'help-row help-command', role: 'option', onclick: pick },
            h('div', {},
              entry.code ? h('code', { class: 'help-code', 'data-no-i18n': true }, entry.code) : h('span', { class: 'help-cmd-label' }, entry.title),
              entry.text ? h('div', { class: 'help-cmd-desc muted small' }, entry.text) : null),
            h('span', { class: 'muted small' }, entry.code ? entry.title : ''), null);
          rows.push({ el, pick }); parts.push(el);
          extra++;
        }
      }
      if (!parts.length) parts.push(h('p', { class: 'muted' }, 'Nothing matches. Try another word.'));
      list.replaceChildren(...parts);
      count.textContent = q ? `${tr('Results')}: ${topics.length + cmds.length + extra}` : '';
      selected = -1;
      if (q && rows.length) select(0);
    };

    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1); }
      else if (e.key === 'Enter' && selected >= 0) { e.preventDefault(); rows[selected].pick(); }
    });
    render();

    return [
      h('div', { class: 'dlg-title' }, 'Search Help'),
      h('div', { class: 'dlg-body help-search' }, input, count, list),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn', onclick: () => done(null) }, 'Close')),
    ];
  }, null);
}

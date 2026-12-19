// The "Help" view: the Ansible tools, the modules people use most and step-by-step tasks, with a
// search box. The reference itself is in ansibleHelp.ts.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import {
  ANSIBLE_COMMANDS, ANSIBLE_MODULES, ANSIBLE_TASKS, commandSyntax, searchAnsible,
  type AnsibleCommand, type AnsibleModule, type AnsibleOption, type AnsibleTask,
} from './ansibleHelp';
import { copyButton } from './state';

export function helpView(host: ExtensionHost, area: HTMLElement, insert: ((text: string) => void) | null): { show(query?: string, focus?: boolean): void } {
  const { h } = host;
  const input = h('input', { type: 'search', class: 'help-search-input', spellcheck: 'false', placeholder: 'Type a module, a command or a word, for example: copy, vault or restart', 'aria-label': 'Search Ansible help' });
  const list = h('div', { class: 'help-results ans-results' });

  const optList = (summary: string, items: AnsibleOption[]) => items.length
    ? h('details', { class: 'ans-opts' }, h('summary', {}, summary), h('dl', {}, ...items.flatMap((o) => [h('dt', { 'data-no-i18n': true }, o.flag), h('dd', {}, o.text)])))
    : null;

  const commandRow = (c: AnsibleCommand) => {
    const ins = insert ? h('button', { type: 'button', class: 'btn', title: 'Types the command at the prompt without pressing Enter, so you can fill in the rest.' }, 'Insert') : null;
    ins?.addEventListener('click', () => insert?.(`${c.cmd} `));
    return h('div', { class: 'help-row ans-hrow' },
      h('code', { class: 'ans-syntax', 'data-no-i18n': true }, commandSyntax(c)),
      h('p', { class: 'help-body' }, c.text),
      c.example ? h('pre', { class: 'ans-code', 'data-no-i18n': true }, c.example) : null,
      optList('Common options', c.options ?? []),
      ins);
  };

  const moduleRow = (m: AnsibleModule) => h('div', { class: 'help-row ans-hrow' },
    h('div', { class: 'ans-head' }, h('code', { class: 'ans-syntax', 'data-no-i18n': true }, m.name), h('span', { class: 'ans-tag', 'data-no-i18n': true }, m.fqcn)),
    h('p', { class: 'help-body' }, m.text),
    optList('Settings', m.params),
    h('pre', { class: 'ans-code', 'data-no-i18n': true }, m.example),
    copyButton(host, 'Copy Task', () => m.example, 'Copies this task, to paste into a playbook'));

  const taskRow = (t: AnsibleTask) => h('div', { class: 'help-row ans-hrow' },
    h('div', { class: 'help-title' }, t.title),
    h('p', { class: 'help-body' }, t.text),
    h('pre', { class: 'ans-code', 'data-no-i18n': true }, t.steps.join('\n')),
    copyButton(host, 'Copy Commands', () => t.steps.join('\n')));

  const render = () => {
    const q = input.value.trim();
    const parts: HTMLElement[] = [];
    if (q) {
      const res = searchAnsible(q, host.tr);
      const cmds = res.filter((r) => r.kind === 'command');
      const mods = res.filter((r) => r.kind === 'module');
      const tasks = res.filter((r) => r.kind === 'task');
      if (cmds.length) parts.push(h('div', { class: 'help-heading' }, 'Commands'), ...cmds.map((r) => commandRow((r as { command: AnsibleCommand }).command)));
      if (mods.length) parts.push(h('div', { class: 'help-heading' }, 'Modules'), ...mods.map((r) => moduleRow((r as { module: AnsibleModule }).module)));
      if (tasks.length) parts.push(h('div', { class: 'help-heading' }, 'Common tasks'), ...tasks.map((r) => taskRow((r as { task: AnsibleTask }).task)));
      if (!parts.length) parts.push(h('p', { class: 'muted' }, 'Nothing matches. Try another word.'));
    } else {
      parts.push(
        h('div', { class: 'help-heading' }, 'Common tasks'), ...ANSIBLE_TASKS.map(taskRow),
        h('div', { class: 'help-heading' }, 'Commands'), ...ANSIBLE_COMMANDS.map(commandRow),
        h('div', { class: 'help-heading' }, 'Modules'), ...ANSIBLE_MODULES.map(moduleRow));
    }
    list.replaceChildren(...parts);
  };
  input.addEventListener('input', render);

  area.replaceChildren(h('div', { class: 'help-search ans-help' }, input, list,
    h('p', { class: 'muted small' }, 'Written for this app. Settings differ a little between Ansible versions; "ansible-doc" followed by a module name shows exactly what your version has.')));
  render();
  return {
    show(query, focus) {
      if (query !== undefined) { input.value = query; render(); }
      area.scrollTop = 0;
      if (focus) requestAnimationFrame(() => input.focus());
    },
  };
}

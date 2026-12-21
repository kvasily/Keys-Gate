// The ansible extension: an Ansible manager in a panel beside the terminal. "Inventory" keeps your
// hosts in groups (typed in or taken from saved sessions) and runs a single module on them;
// "Playbooks" keeps playbooks, checks them as you type and runs them; "Results" reads the run as it
// happens and says what went wrong on which host; "Help" covers the tools and common modules.
// Runs happen in the terminal in front, on the control node: the panel types the lines that write
// the files and run Ansible, after showing them. Ansible itself is not part of the extension.
// Also shares its help with the Linux extension (topics "linux.help" and "linux.screen").
// Built into ansible.kgext by scripts/build-extensions.mjs.
import type { ExtensionHost, NoteView, TerminalView } from '../../../src/shared/extensionApi';
import { viewedPanel } from '../../shared/panel';
import { commandSyntax, linuxHelpPack, searchAnsible } from './ansibleHelp';
import { helpView } from './helpUi';
import { inventoryIni } from './inventory';
import { inventoryView } from './inventoryUi';
import { TEMPLATES, enterFolderLine, playbookCommand, playbookFile, syntaxCheckCommand, writeFileLines, type Playbook } from './playbooks';
import { playbookView } from './playbookUi';
import { explainAnsibleLine } from './results';
import { resultsView } from './resultsUi';
import { checkBox, loadStore } from './state';

export const EXTENSION_ID = 'ansible';

function activate(host: ExtensionHost): void {
  const { h, tr } = host;
  const store = loadStore(host);
  const st = store.state;

  // The Linux extension shows these in its Commands view and On Screen view when it is installed.
  host.share('linux.help', linuxHelpPack());
  host.share('linux.screen', { explainLine: explainAnsibleLine });

  const ui = viewedPanel(host, 'Ansible', [
    { id: 'inventory', label: 'Inventory', title: 'Your hosts in groups, and running one module on them' },
    { id: 'playbooks', label: 'Playbooks', title: 'Write, check and run playbooks' },
    { id: 'results', label: 'Results', title: 'What happened on each host in the last run' },
    { id: 'help', label: 'Help', title: 'Ansible commands, modules and common tasks' },
  ]);

  const say = (title: string, text: string) => host.modal<void>((done) => [
    h('div', { class: 'dlg-title' }, title),
    h('div', { class: 'dlg-body' }, h('p', {}, text)),
    h('div', { class: 'dlg-foot' }, h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => done() }, 'OK')),
  ], undefined);

  /** Shows what will be typed into which session, unless the person turned that off. */
  const confirmTyping = (t: TerminalView, lines: string[]) => {
    if (!st.confirm) return Promise.resolve(true);
    return host.modal<boolean>((done) => [
      h('div', { class: 'dlg-title' }, 'Type into the Terminal?'),
      h('div', { class: 'dlg-body ans-dialog' },
        h('p', {}, tr('These lines will be typed into'), ' ', h('b', { 'data-no-i18n': true }, t.title), '. ', tr('It should be logged in to the control node, at a shell prompt, with Ansible installed.')),
        h('pre', { class: 'ans-code ans-confirm', 'data-no-i18n': true }, lines.join('\n')),
        checkBox(host, 'Don\'t ask again', false, (v) => { st.confirm = !v; })),
      h('div', { class: 'dlg-foot' },
        h('button', { type: 'button', class: 'btn', onclick: () => { st.confirm = true; done(false); } }, 'Cancel'),
        h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => { store.save(); done(true); } }, 'Type It')),
    ], false);
  };

  /** Types lines into the terminal in front; `watch` follows the output in Results. */
  const typeLines = async (lines: string[], watch: boolean) => {
    const t = host.activeTerminal();
    if (!t || !t.connected) {
      await say('No Terminal', tr('Connect to the computer that runs Ansible (the control node) first, in a terminal tab in front. It can be a local shell or an SSH session.'));
      return;
    }
    if (!(await confirmTyping(t, lines))) return;
    if (watch) { results.watch(t, t.title); ui.open('results'); }
    if (!t.send(`${lines.join('\r')}\r`)) await say('No Terminal', tr('The terminal did not take the text: it may be locked or disconnected.'));
    else t.focus();
  };

  const inventoryLines = () => writeFileLines(st.run.inventory || 'inventory.ini', inventoryIni(st.inv));

  const inventory = inventoryView(host, ui.area('inventory'), store, {
    writeInventory: (then) => void typeLines([enterFolderLine(st.folder), ...inventoryLines(), ...(then ? [then] : [])], false),
    runAdhoc: (command) => void typeLines([enterFolderLine(st.folder), ...inventoryLines(), command], true),
  });

  const playbooks = playbookView(host, ui.area('playbooks'), store, {
    run: (book: Playbook, command: string, watch: boolean) => void typeLines([
      enterFolderLine(st.folder),
      ...(st.run.writeInventory ? inventoryLines() : []),
      ...writeFileLines(playbookFile(book.name), book.text),
      command,
    ], watch),
  });

  const results = resultsView(host, ui.area('results'), {
    retry: (hosts) => { playbooks.setLimit(hosts.join(',')); ui.open('playbooks'); },
  });

  const insert = (text: string) => {
    const t = host.activeTerminal();
    if (t?.send(text)) t.focus();
  };
  const help = helpView(host, ui.area('help'), insert);

  ui.onShow((v) => {
    if (v === 'inventory') inventory.render();
    else if (v === 'playbooks') playbooks.render();
    else if (v === 'results') results.render();
  });

  // Playbooks kept in the app's Notes panel (apps with API 5 and later): the note's title names the file.
  if (host.apiVersion >= 5 && typeof host.addNoteKind === 'function') {
    const noteLines = (n: NoteView, command: (file: string) => string) => {
      const file = playbookFile(n.title);
      return [enterFolderLine(st.folder), ...(st.run.writeInventory ? inventoryLines() : []), ...writeFileLines(file, n.text), command(file)];
    };
    host.addNoteKind({
      id: 'playbook',
      label: 'Ansible playbook',
      description: 'Run writes the note to a playbook file named after the note, in the working folder on the control node (the terminal in front), and runs it with the inventory and options set in the Ansible panel.',
      template: TEMPLATES[0].text,
      actions: [
        { id: 'run', label: 'Run Playbook', description: 'Writes the playbook and runs it with ansible-playbook on the control node, following the run in the Ansible panel.',
          run: (n) => typeLines(noteLines(n, (f) => playbookCommand(f, st.run)), true) },
        { id: 'check', label: 'Check Syntax', description: 'Writes the playbook and runs ansible-playbook --syntax-check on it.',
          run: (n) => typeLines(noteLines(n, (f) => syntaxCheckCommand(f, st.run.inventory)), false) },
      ],
    });
  }

  host.onCommand('panel', () => ui.panel.toggle());
  host.onCommand('inventory', () => ui.open('inventory'));
  host.onCommand('playbooks', () => ui.open('playbooks'));
  host.onCommand('results', () => { ui.open('results'); results.readScreen(); });
  host.onCommand('help', () => { ui.open('help'); help.show(undefined, true); });

  host.addHelpProvider({
    heading: 'Ansible',
    search: (q) => searchAnsible(q, tr).slice(0, 5).map((r) => {
      if (r.kind === 'command') return { title: 'Ansible Help', code: commandSyntax(r.command), text: r.command.text, run: () => { ui.open('help'); help.show(r.command.cmd); } };
      if (r.kind === 'module') return { title: 'Ansible Help', code: r.module.fqcn, text: r.module.text, run: () => { ui.open('help'); help.show(r.module.name); } };
      return { title: r.task.title, text: r.task.text, run: () => { ui.open('help'); help.show(r.task.title); } };
    }),
  });
}

window.keysGateExtensions?.register(EXTENSION_ID, activate);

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
import { bashrcLines, bashrcRemoveLines, envPointsAt, parseProbe, probeLine, tildeFolder, type FolderReport } from './controlNode';
import { inventoryView } from './inventoryUi';
import { TEMPLATES } from './playbooks';
import { playbookView } from './playbookUi';
import { explainAnsibleLine } from './results';
import { resultsView } from './resultsUi';
import { adhocPlan, bashrcPointsHere, bashrcValue, knownKey, playbookPlan, writeInventoryPlan, type Plan } from './runPlan';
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
  const typeLines = async (lines: string[], watch: boolean): Promise<boolean> => {
    const t = host.activeTerminal();
    if (!t || !t.connected) {
      await say('No Terminal', tr('Connect to the computer that runs Ansible (the control node) first, in a terminal tab in front. It can be a local shell or an SSH session.'));
      return false;
    }
    if (!(await confirmTyping(t, lines))) return false;
    if (watch) { results.watch(t, t.title); ui.open('results'); }
    if (!t.send(`${lines.join('\r')}\r`)) {
      await say('No Terminal', tr('The terminal did not take the text: it may be locked or disconnected.'));
      return false;
    }
    t.focus();
    return true;
  };

  /** The control node in front, by its session name ('' when there is no terminal). */
  const terminalName = () => host.activeTerminal()?.title ?? '';

  /** Types a plan's lines and remembers what they put on the control node. */
  const runPlan = async (plan: Plan, watch: boolean) => {
    if (await typeLines(plan.lines, watch)) {
      Object.assign(st.known, plan.learn);
      store.save();
      refreshPlans();
    }
  };

  /** Forgets which files are up to date on the control node in front, so they are written again. */
  const writeAgain = () => {
    const prefix = knownKey(terminalName(), '');
    const keep = knownKey(terminalName(), 'bashrc');
    for (const k of Object.keys(st.known)) if (k.startsWith(prefix) && k !== keep && st.known[k] !== 'dir') delete st.known[k];
    store.save();
    refreshPlans();
  };

  /** Puts the folder the terminal is in into the working folder box, after looking at what is there. */
  const useCurrentFolder = async () => {
    const t = host.activeTerminal();
    if (!t || !t.connected) {
      await say('No Terminal', tr('Connect to the computer that runs Ansible (the control node) first, in a terminal tab in front. It can be a local shell or an SSH session.'));
      return;
    }
    const line = probeLine(st.run.inventory);
    if (!(await confirmTyping(t, [line]))) return;
    let out = '';
    const stop = t.onOutput((x) => { out += x; });
    let report: FolderReport | null = null;
    try {
      if (!t.send(`${line}\r`)) { await say('No Terminal', tr('The terminal did not take the text: it may be locked or disconnected.')); return; }
      for (let waited = 0; waited < 8000 && !(report = parseProbe(out)); waited += 100) await new Promise((r) => setTimeout(r, 100));
    } finally { stop(); }
    if (!report) {
      await say('No Answer', tr('The terminal did not answer. It should be at a shell prompt (bash or zsh) on the control node, not in a program or on a network device.'));
      return;
    }
    const rep = report;
    const folder = tildeFolder(rep.dir, rep.home);
    const inv = st.run.inventory;
    const panelHasHosts = st.inv.groups.some((g) => g.hosts.length);
    const choice = await host.modal<'existing' | 'write' | 'create' | 'use' | null>((done) => {
      let pick: 'existing' | 'write' | 'create' | 'use' = rep.hasInventory ? 'existing' : 'create';
      const radio = (value: typeof pick, label: string) => {
        const r = h('input', { type: 'radio', name: 'ans-folder-choice', value });
        r.checked = pick === value;
        r.addEventListener('change', () => { if (r.checked) pick = value; });
        return h('label', { class: 'ans-check' }, r, ' ', label);
      };
      return [
        h('div', { class: 'dlg-title' }, 'Use This Folder?'),
        h('div', { class: 'dlg-body ans-dialog' },
          h('p', {}, tr('The terminal is in this folder:'), ' ', h('code', { 'data-no-i18n': true }, rep.dir)),
          rep.files.length ? h('p', {}, tr('These are the files there:')) : h('p', { class: 'muted' }, 'The folder is empty.'),
          rep.files.length ? h('pre', { class: 'ans-code ans-files', 'data-no-i18n': true }, rep.files.join('\n')) : null,
          rep.ansible ? null : h('p', { class: 'ans-err' }, 'Ansible is not installed in this shell: the ansible command was not found.'),
          rep.hasInventory
            ? h('div', { class: 'ans-checks' },
              h('p', { class: 'ans-good' }, tr('The inventory file is here:'), ' ', h('code', { 'data-no-i18n': true }, inv)),
              ...(panelHasHosts ? [
                radio('existing', tr('Use the inventory file that is there')),
                radio('write', tr('Replace it with the inventory from this panel when I run something')),
              ] : []))
            : h('div', { class: 'ans-checks' },
              h('p', { class: 'ans-changed' }, tr('Warning: the inventory file is not in this folder. Create it only if you are sure this is the folder to use.'), ' ', h('code', { 'data-no-i18n': true }, inv)),
              radio('create', tr('Create it now from the inventory in this panel')),
              radio('use', tr('Use the folder without creating it'))),
        ),
        h('div', { class: 'dlg-foot' },
          h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => done(pick) }, 'Use This Folder')),
      ];
    }, null);
    if (!choice) return;
    st.folder = folder;
    const term = t.title;
    st.known[knownKey(term, folder)] = 'dir';
    const invKey = knownKey(term, `${folder.replace(/\/+$/, '')}/${inv}`);
    delete st.known[invKey];
    if (envPointsAt(rep.envInventory, folder, inv, rep.home)) st.known[knownKey(term, 'bashrc')] = bashrcValue(folder, inv);
    else if (!rep.envInventory) delete st.known[knownKey(term, 'bashrc')];
    if (choice === 'existing') st.invMode = 'existing';
    else if (choice === 'write' || choice === 'create') st.invMode = 'write';
    store.save();
    inventory.render();
    refreshPlans();
    if (choice === 'create') await runPlan(writeInventoryPlan(st, term), false);
  };

  /** Adds (or takes out) the ~/.bashrc lines that point Ansible at the working folder's inventory file. */
  const setBashrc = async (add: boolean) => {
    const term = terminalName();
    const lines = add ? bashrcLines(st.folder, st.run.inventory) : bashrcRemoveLines();
    if (!(await typeLines(lines, false))) return;
    if (add) st.known[knownKey(term, 'bashrc')] = bashrcValue(st.folder, st.run.inventory);
    else delete st.known[knownKey(term, 'bashrc')];
    store.save();
    inventory.render();
    refreshPlans();
  };

  const inventory = inventoryView(host, ui.area('inventory'), store, {
    terminalName,
    adhocPlan: () => adhocPlan(st, terminalName()),
    runAdhoc: () => void runPlan(adhocPlan(st, terminalName()), true),
    writeInventory: () => void runPlan(writeInventoryPlan(st, terminalName()), false),
    useCurrentFolder: () => void useCurrentFolder(),
    setBashrc: (add) => void setBashrc(add),
    bashrcActive: () => bashrcPointsHere(st, terminalName()),
    writeAgain,
  });

  const playbooks = playbookView(host, ui.area('playbooks'), store, {
    plan: (book, syntax) => playbookPlan(st, terminalName(), book, syntax),
    run: (book, syntax) => void runPlan(playbookPlan(st, terminalName(), book, syntax), !syntax),
    writeAgain,
  });

  function refreshPlans() {
    inventory.refreshPlan();
    playbooks.refreshPlan();
  }
  // The previews depend on which control node is in front.
  let lastTerminal = terminalName();
  host.onTerminalUpdate((t) => {
    const name = t?.title ?? '';
    if (name === lastTerminal) return;
    lastTerminal = name;
    inventory.render();
    refreshPlans();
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
    const notePlan = (n: NoteView, syntax: boolean) => playbookPlan(st, terminalName(), { name: n.title, text: n.text }, syntax);
    host.addNoteKind({
      id: 'playbook',
      label: 'Ansible playbook',
      description: 'Run writes the note to a playbook file named after the note on the control node (the terminal in front) and runs it with the inventory and options set in the Ansible panel, showing the lines first.',
      template: TEMPLATES[0].text,
      actions: [
        { id: 'run', label: 'Run Playbook', description: 'Writes the playbook and runs it with ansible-playbook on the control node, following the run in the Ansible panel.',
          run: (n) => runPlan(notePlan(n, false), true) },
        { id: 'check', label: 'Check Syntax', description: 'Writes the playbook and runs ansible-playbook --syntax-check on it.',
          run: (n) => runPlan(notePlan(n, true), false) },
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

// The "Inventory" view: groups of hosts (typed in or taken from saved sessions), the INI file
// they make, and a box to run one module on them without a playbook.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import { ANSIBLE_MODULES } from './ansibleHelp';
import {
  addHosts, allHosts, groupNameFrom, groupNameProblem, hostNameProblem, hostsFromSessions, inventoryIni, inventoryProblems,
  type InvGroup, type InvHost,
} from './inventory';
import { modeSelect, planPreview } from './planUi';
import type { Plan } from './runPlan';
import { checkBox, copyButton, field, type Store } from './state';

export interface InventoryActions {
  /** The session name of the terminal in front, or ''. */
  terminalName(): string;
  /** The lines Run in Terminal types for Run a Module. */
  adhocPlan(): Plan;
  /** Types those lines and watches the result. */
  runAdhoc(): void;
  /** Types the lines that write the inventory file, then shows how Ansible reads it. */
  writeInventory(): void;
  /** Looks at the folder the terminal is in and offers it as the working folder. */
  useCurrentFolder(): void;
  /** Adds or takes out the ~/.bashrc lines that point Ansible at the working folder. */
  setBashrc(add: boolean): void;
  /** ~/.bashrc on the control node in front points Ansible at the working folder. */
  bashrcActive(): boolean;
  /** Forgets which files are up to date on the control node in front. */
  writeAgain(): void;
}

/** Modules offered in Run a Module, with what to put after -a as a hint. */
const ADHOC = ANSIBLE_MODULES.filter((m) => m.name === 'ping' || m.adhoc);

export function inventoryView(host: ExtensionHost, area: HTMLElement, store: Store, actions: InventoryActions): { render(): void; refreshPlan(): void } {
  const { h, tr } = host;
  const st = store.state;

  const input = (value: string, placeholder: string, onInput: (v: string) => void, attrs: Record<string, string> = {}) => {
    const el = h('input', { type: 'text', spellcheck: 'false', placeholder, ...attrs });
    el.value = value;
    el.addEventListener('input', () => onInput(el.value));
    return el;
  };

  const problems = h('ul', { class: 'ans-problems' });
  const ini = h('pre', { class: 'ans-code', 'data-no-i18n': true });
  const adhocPreview = planPreview(host, () => actions.writeAgain());
  const bashrcNote = h('div', { class: 'muted small' });
  const bashrcBtn = h('button', { type: 'button', class: 'btn' });
  bashrcBtn.addEventListener('click', () => actions.setBashrc(!actions.bashrcActive()));
  const refreshPlan = () => {
    adhocPreview.show(actions.adhocPlan());
    const on = actions.bashrcActive();
    bashrcBtn.textContent = tr(on ? 'Remove from .bashrc' : 'Add to .bashrc');
    bashrcBtn.title = tr(on
      ? 'Types the line that takes the panel\'s lines out of ~/.bashrc on the control node in front'
      : 'Types the lines that add ANSIBLE_INVENTORY for this folder\'s inventory file to ~/.bashrc on the control node in front, so Ansible finds it from any folder and runs need no cd');
    bashrcNote.textContent = on
      ? tr('~/.bashrc points Ansible at this folder, so runs don\'t cd into it and give files by their full path.')
      : '';
    bashrcNote.hidden = !on;
  };
  const patternSel = h('select', { 'aria-label': 'Hosts' });

  const refresh = () => {
    store.save();
    const list = inventoryProblems(st.inv);
    problems.replaceChildren(...list.map((p) => h('li', {}, p.text, p.value ? ' ' : '', p.value ? h('code', { 'data-no-i18n': true }, p.value) : null)));
    problems.hidden = !list.length;
    ini.textContent = inventoryIni(st.inv);
    // Hosts to run a module on: all, each group, each host.
    const opts = ['all', ...st.inv.groups.map((g) => g.name), ...allHosts(st.inv)];
    if (!opts.includes(st.adhoc.pattern)) opts.push(st.adhoc.pattern);
    patternSel.replaceChildren(...[...new Set(opts)].map((o) => h('option', { value: o, 'data-no-i18n': o === 'all' ? undefined : true }, o === 'all' ? tr('all (every host)') : o)));
    patternSel.value = st.adhoc.pattern;
    refreshPlan();
  };

  const hostRow = (g: InvGroup, hst: InvHost) => {
    const name = input(hst.name, 'web01', (v) => { hst.name = v.trim(); name.classList.toggle('ans-bad', !!hostNameProblem(hst.name)); refresh(); }, { 'aria-label': 'Host name' });
    const addr = input(hst.address ?? '', 'Address (optional)', (v) => { hst.address = v.trim() || undefined; refresh(); }, { 'aria-label': 'Address' });
    const user = input(hst.user ?? '', 'User', (v) => { hst.user = v.trim() || undefined; refresh(); }, { 'aria-label': 'User' });
    const port = input(hst.port ? String(hst.port) : '', '22', (v) => { const n = Number(v); hst.port = n > 0 && n < 65536 && n !== 22 ? n : undefined; refresh(); }, { 'aria-label': 'Port', inputmode: 'numeric' });
    const del = h('button', { type: 'button', class: 'ans-x', title: 'Remove this host from the group', 'aria-label': 'Remove host' }, '×');
    del.addEventListener('click', () => { g.hosts.splice(g.hosts.indexOf(hst), 1); render(); });
    return h('div', { class: 'ans-hostrow' }, name, addr, user, port, del);
  };

  const groupCard = (g: InvGroup) => {
    const err = h('div', { class: 'ans-err small' });
    const name = input(g.name, 'web', (v) => {
      const p = groupNameProblem(v.trim(), st.inv, g);
      err.textContent = p ? tr(p) : '';
      if (!p) { g.name = v.trim(); refresh(); }
    }, { 'aria-label': 'Group name', class: 'ans-groupname' });
    const del = h('button', { type: 'button', class: 'btn', title: 'Removes the group and its hosts from the inventory' }, 'Remove Group');
    del.addEventListener('click', () => {
      // Confirm in place: a second click removes it.
      if (del.dataset.sure) { st.inv.groups.splice(st.inv.groups.indexOf(g), 1); render(); return; }
      del.dataset.sure = '1';
      del.textContent = tr('Click again to remove');
      setTimeout(() => { delete del.dataset.sure; del.textContent = tr('Remove Group'); }, 3000);
    });
    const add = h('button', { type: 'button', class: 'btn' }, 'Add Host');
    add.addEventListener('click', () => { g.hosts.push({ name: '' }); render(); (area.querySelector(`[data-group="${g.name}"] .ans-hostrow:last-of-type input`) as HTMLInputElement | null)?.focus(); });
    const vars = h('textarea', { class: 'ans-vars', rows: 3, spellcheck: 'false', 'data-no-i18n': true, placeholder: 'ansible_python_interpreter=/usr/bin/python3' });
    vars.value = g.vars;
    vars.addEventListener('input', () => { g.vars = vars.value; refresh(); });
    return h('section', { class: 'ans-group', 'data-group': g.name },
      h('div', { class: 'ans-grouphead' }, h('span', { class: 'ans-label' }, 'Group'), name, h('span', { class: 'muted small' }, `${g.hosts.length} ${tr(g.hosts.length === 1 ? 'host' : 'hosts')}`), del),
      err,
      g.hosts.length ? h('div', { class: 'ans-hostrow ans-hosthead muted small' }, h('span', {}, 'Name'), h('span', {}, 'Address'), h('span', {}, 'User'), h('span', {}, 'Port'), h('span', {})) : null,
      ...g.hosts.map((x) => hostRow(g, x)),
      h('div', { class: 'ans-row' }, add),
      h('details', { class: 'ans-varsbox', open: !!g.vars.trim() },
        h('summary', { title: 'Settings for every host in this group, one key=value per line' }, 'Group variables'), vars));
  };

  const addGroup = (name?: string): InvGroup => {
    let n = groupNameFrom(name ?? 'servers');
    for (let i = 2; groupNameProblem(n, st.inv); i++) n = `${groupNameFrom(name ?? 'servers')}_${i}`;
    const g: InvGroup = { name: n, hosts: [], vars: '' };
    st.inv.groups.push(g);
    return g;
  };

  const fromSessions = async () => {
    const found = hostsFromSessions(host.savedSessions());
    if (!found.length) {
      await host.modal<void>((done) => [
        h('div', { class: 'dlg-title' }, 'Add from Saved Sessions'),
        h('div', { class: 'dlg-body' }, h('p', {}, 'There are no saved SSH sessions yet.')),
        h('div', { class: 'dlg-foot' }, h('button', { type: 'button', class: 'btn primary', autofocus: true, onclick: () => done() }, 'OK')),
      ], undefined);
      return;
    }
    const picked = await host.modal<{ hosts: InvHost[]; group: string } | null>((done) => {
      const boxes = found.map((f) => {
        const b = h('input', { type: 'checkbox' });
        return { b, f, row: h('label', { class: 'ans-pick' }, b, ' ', h('span', { 'data-no-i18n': true }, f.session.name), ' ', h('span', { class: 'muted small', 'data-no-i18n': true }, `${f.host.user ? `${f.host.user}@` : ''}${f.session.host}${f.host.port ? `:${f.host.port}` : ''}`)) };
      });
      const groupSel = h('select', {}, ...st.inv.groups.map((g) => h('option', { value: g.name, 'data-no-i18n': true }, g.name)), h('option', { value: '' }, 'New group…'));
      const newName = h('input', { type: 'text', spellcheck: 'false', placeholder: 'web' });
      const showNew = () => { newName.hidden = groupSel.value !== ''; };
      groupSel.addEventListener('change', showNew);
      showNew();
      const all = h('button', { type: 'button', class: 'btn' }, 'Select All');
      all.addEventListener('click', () => boxes.forEach((x) => { x.b.checked = true; }));
      const err = h('div', { class: 'ans-err small' });
      return [
        h('div', { class: 'dlg-title' }, 'Add from Saved Sessions'),
        h('div', { class: 'dlg-body ans-dialog' },
          h('p', {}, 'Pick the SSH sessions to add. Each becomes a host with the session\'s address, user and port. Passwords and keys are not copied: Ansible logs in with your SSH key on the control node.'),
          h('div', { class: 'ans-picklist' }, ...boxes.map((x) => x.row)),
          all,
          field(host, 'Add them to the group', h('div', { class: 'ans-row' }, groupSel, newName)),
          err),
        h('div', { class: 'dlg-foot' },
          h('button', { type: 'button', class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { type: 'button', class: 'btn primary', onclick: () => {
            const hosts = boxes.filter((x) => x.b.checked).map((x) => x.f.host);
            if (!hosts.length) { err.textContent = tr('Pick at least one session.'); return; }
            const group = groupSel.value || newName.value.trim();
            if (!groupSel.value) {
              const p = groupNameProblem(group, st.inv);
              if (p) { err.textContent = tr(p); return; }
            }
            done({ hosts, group });
          } }, 'Add')),
      ];
    }, null);
    if (!picked) return;
    let g = st.inv.groups.find((x) => x.name === picked.group);
    if (!g) { g = { name: picked.group, hosts: [], vars: '' }; st.inv.groups.push(g); }
    addHosts(g, picked.hosts);
    render();
  };

  const moduleSel = h('select', { 'aria-label': 'Module' }, ...ADHOC.map((m) => h('option', { value: m.name, 'data-no-i18n': true }, m.name)));
  const argsIn = input(st.adhoc.args, '', (v) => { st.adhoc.args = v; refresh(); }, { 'aria-label': 'Arguments', 'data-no-i18n': 'true' });
  const moduleNote = h('div', { class: 'muted small' });
  const syncModule = () => {
    const m = ADHOC.find((x) => x.name === st.adhoc.module);
    argsIn.placeholder = m?.adhoc ?? '';
    moduleNote.textContent = m ? tr(m.text) : '';
  };
  moduleSel.value = st.adhoc.module;
  moduleSel.addEventListener('change', () => { st.adhoc.module = moduleSel.value; st.adhoc.args = ''; argsIn.value = ''; syncModule(); refresh(); });
  patternSel.addEventListener('change', () => { st.adhoc.pattern = patternSel.value; refresh(); });

  function render() {
    const folder = input(st.folder, '~/ansible', (v) => { st.folder = v.trim() || '~/ansible'; refresh(); }, { 'aria-label': 'Working folder', 'data-no-i18n': 'true' });
    const invFile = input(st.run.inventory, 'inventory.ini', (v) => { st.run.inventory = v.trim() || 'inventory.ini'; refresh(); }, { 'data-no-i18n': 'true' });
    const addG = h('button', { type: 'button', class: 'btn' }, 'Add Group');
    addG.addEventListener('click', () => { addGroup(); render(); });
    const fromS = h('button', { type: 'button', class: 'btn', title: 'Adds hosts from the saved SSH sessions in the session list' }, 'Add from Saved Sessions');
    fromS.addEventListener('click', () => void fromSessions());
    const write = h('button', { type: 'button', class: 'btn', title: 'Types the lines that write this inventory file in the working folder, then shows how Ansible reads it' }, 'Write to Control Node');
    write.addEventListener('click', () => actions.writeInventory());
    const runAd = h('button', { type: 'button', class: 'btn primary', title: 'Types exactly the lines shown above into the terminal in front and shows the result' }, 'Run in Terminal');
    runAd.addEventListener('click', () => actions.runAdhoc());
    const here = h('button', { type: 'button', class: 'btn', title: 'Looks at the folder the terminal in front is in (it only lists the files) and makes it the working folder' }, 'Use Current Folder');
    here.addEventListener('click', () => actions.useCurrentFolder());

    area.replaceChildren(
      h('p', { class: 'muted small ans-intro' }, 'An inventory lists the hosts Ansible manages, in groups. Runs happen on the computer the terminal in front is logged in to (the control node), which needs Ansible installed. Your hosts only need SSH and Python.'),
      h('div', { class: 'ans-grid2' },
        field(host, 'Working folder on the control node', folder),
        field(host, 'Inventory file', invFile)),
      h('div', { class: 'ans-row' }, here, bashrcBtn),
      bashrcNote,
      field(host, 'Hosts come from', modeSelect(host, store, refresh)),
      h('div', { class: 'ans-row' }, addG, fromS),
      ...(st.inv.groups.length ? st.inv.groups.map(groupCard) : [h('p', { class: 'muted' }, 'No groups yet. Add a group, or add hosts from your saved sessions.')]),
      problems,
      h('details', { class: 'ans-ini' }, h('summary', {}, 'Inventory file'), ini, h('div', { class: 'ans-row' }, copyButton(host, 'Copy', () => inventoryIni(st.inv)), write)),
      h('h3', { class: 'ans-h' }, 'Run a Module'),
      h('p', { class: 'muted small' }, 'Runs one module on the hosts you pick, without a playbook. ping checks that Ansible can log in.'),
      h('div', { class: 'ans-grid2' }, field(host, 'Hosts', patternSel), field(host, 'Module', moduleSel)),
      moduleNote,
      field(host, 'Arguments (-a)', argsIn),
      h('div', { class: 'ans-checks' },
        checkBox(host, 'Run as root (-b)', st.adhoc.become, (v) => { st.adhoc.become = v; refresh(); }),
        checkBox(host, 'Ask for the sudo password (-K)', st.adhoc.askBecome, (v) => { st.adhoc.askBecome = v; refresh(); }),
        checkBox(host, 'Check only, change nothing (--check)', st.adhoc.check, (v) => { st.adhoc.check = v; refresh(); })),
      adhocPreview.el,
      h('div', { class: 'ans-row' }, runAd, copyButton(host, 'Copy Command', () => actions.adhocPlan().lines.join('\n'))),
    );
    syncModule();
    refresh();
  }

  render();
  return { render, refreshPlan };
}

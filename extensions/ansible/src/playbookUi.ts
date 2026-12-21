// The "Playbooks" view: playbooks kept in the app, started from a few templates, checked for the
// common YAML mistakes as you type, and run on the control node with the options picked here.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import { allHosts } from './inventory';
import { TEMPLATES, checkPlaybook, freeName, playbookFile, type Playbook } from './playbooks';
import { modeSelect, planPreview } from './planUi';
import type { Plan } from './runPlan';
import { checkBox, copyButton, field, type Store } from './state';

export interface PlaybookActions {
  /** The lines Run in Terminal (or Check Syntax) types for this playbook. */
  plan(book: Playbook, syntaxOnly: boolean): Plan;
  /** Types them; a run (not a syntax check) is followed in Results. */
  run(book: Playbook, syntaxOnly: boolean): void;
  /** Forgets which files are up to date on the control node in front. */
  writeAgain(): void;
}

export function playbookView(host: ExtensionHost, area: HTMLElement, store: Store, actions: PlaybookActions): { render(): void; refreshPlan(): void; setLimit(limit: string): void } {
  const { h, tr } = host;
  const st = store.state;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const book = (): Playbook | undefined => st.books.find((b) => b.name === st.current) ?? st.books[0];

  const create = (tplIndex: number) => {
    const t = TEMPLATES[tplIndex];
    const name = freeName(t.name, st.books.map((b) => b.name));
    st.books.push({ name, text: t.text });
    st.current = name;
    store.save();
    render();
  };

  const newSel = () => {
    const sel = h('select', { 'aria-label': 'New playbook', title: 'Starts a new playbook from one of these' },
      h('option', { value: '' }, 'New Playbook…'), ...TEMPLATES.map((t, i) => h('option', { value: String(i) }, t.title)));
    sel.addEventListener('change', () => { if (sel.value) create(Number(sel.value)); });
    return sel;
  };

  const preview = planPreview(host, () => actions.writeAgain());
  const refreshPlan = () => { const b = book(); if (b) preview.show(actions.plan(b, false)); };

  function render() {
    const b = book();
    if (!b) {
      area.replaceChildren(
        h('p', { class: 'muted small ans-intro' }, 'A playbook is a YAML file that says which hosts to work on and what each should look like: packages, files, services, users. Start from one of these:'),
        h('div', { class: 'ans-templates' }, ...TEMPLATES.map((t, i) => {
          const btn = h('button', { type: 'button', class: 'btn' }, t.title);
          btn.addEventListener('click', () => create(i));
          return btn;
        })));
      return;
    }
    st.current = b.name;
    const pick = h('select', { 'aria-label': 'Playbook' }, ...st.books.map((x) => h('option', { value: x.name, 'data-no-i18n': true }, playbookFile(x.name))));
    pick.value = b.name;
    pick.addEventListener('change', () => { st.current = pick.value; store.save(); render(); });

    const rename = h('button', { type: 'button', class: 'btn', title: 'Changes the playbook\'s file name' }, 'Rename');
    const nameIn = h('input', { type: 'text', spellcheck: 'false', hidden: true, 'aria-label': 'Playbook name', 'data-no-i18n': 'true' });
    rename.addEventListener('click', () => {
      if (nameIn.hidden) { nameIn.hidden = false; nameIn.value = b.name; nameIn.focus(); nameIn.select(); rename.textContent = tr('Save Name'); return; }
      const n = nameIn.value.trim().replace(/\.ya?ml$/i, '');
      if (n && n !== b.name && !st.books.some((x) => x.name === n)) { b.name = n; st.current = n; store.save(); }
      render();
    });
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') rename.click(); else if (e.key === 'Escape') render(); });

    const del = h('button', { type: 'button', class: 'btn', title: 'Deletes this playbook from the app (not from the control node)' }, 'Delete');
    del.addEventListener('click', () => {
      if (!del.dataset.sure) {
        del.dataset.sure = '1';
        del.textContent = tr('Click again to delete');
        setTimeout(() => { delete del.dataset.sure; del.textContent = tr('Delete'); }, 3000);
        return;
      }
      st.books.splice(st.books.indexOf(b), 1);
      st.current = st.books[0]?.name ?? '';
      store.save();
      render();
    });

    const editor = h('textarea', { class: 'ans-editor', spellcheck: 'false', wrap: 'off', 'data-no-i18n': true, 'aria-label': 'Playbook' });
    editor.value = b.text;
    const problems = h('ul', { class: 'ans-problems' });
    const showProblems = () => {
      const list = checkPlaybook(editor.value);
      problems.replaceChildren(...list.map((p) => {
        const li = h('li', { class: p.bad ? 'ans-bad' : 'ans-warn' }, p.line ? h('span', { class: 'ans-lineno' }, `${tr('Line')} ${p.line}`) : null, p.line ? ' ' : '', p.text);
        if (p.line) {
          li.classList.add('ans-link');
          li.addEventListener('click', () => {
            const lines = editor.value.split('\n');
            const start = lines.slice(0, p.line! - 1).reduce((n, l) => n + l.length + 1, 0);
            editor.focus();
            editor.setSelectionRange(start, start + (lines[p.line! - 1]?.length ?? 0));
          });
        }
        return li;
      }));
      problems.hidden = !list.length;
    };
    const showCommand = refreshPlan;
    editor.addEventListener('input', () => {
      b.text = editor.value;
      showProblems();
      showCommand();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => store.save(), 400);
    });
    // Tab indents with two spaces: YAML can't have tab characters.
    editor.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end');
      editor.dispatchEvent(new Event('input'));
    });

    const changed = () => { store.save(); showCommand(); };
    const text = (value: string, placeholder: string, set: (v: string) => void, list?: string) => {
      const el = h('input', { type: 'text', spellcheck: 'false', placeholder, list, 'data-no-i18n': 'true' });
      el.value = value;
      el.addEventListener('input', () => { set(el.value); changed(); });
      return el;
    };
    const hostsList = h('datalist', { id: 'ans-hosts-list' }, ...['all', ...st.inv.groups.map((g) => g.name), ...allHosts(st.inv)].map((x) => h('option', { value: x })));
    const limit = text(st.run.limit ?? '', 'all', (v) => { st.run.limit = v; }, 'ans-hosts-list');
    limit.classList.add('ans-limit');
    const verb = h('select', { 'aria-label': 'Detail' }, ...['Normal', '-v', '-vv', '-vvv'].map((l, i) => h('option', { value: String(i) }, l)));
    verb.value = String(st.run.verbosity ?? 0);
    verb.addEventListener('change', () => { st.run.verbosity = Number(verb.value); changed(); });

    const run = h('button', { type: 'button', class: 'btn primary', title: 'Types exactly the lines shown above into the terminal in front and shows the result' }, 'Run in Terminal');
    run.addEventListener('click', () => { store.save(); actions.run(b, false); });
    const syntax = h('button', { type: 'button', class: 'btn', title: 'Writes the playbook if needed and asks Ansible to check it for mistakes without running it' }, 'Check Syntax');
    syntax.addEventListener('click', () => { store.save(); actions.run(b, true); });

    area.replaceChildren(
      h('div', { class: 'ans-row' }, pick, newSel(), rename, del),
      nameIn,
      editor,
      problems,
      h('h3', { class: 'ans-h' }, 'Run'),
      h('div', { class: 'ans-grid2' },
        field(host, 'Hosts (--limit)', limit, 'Only these hosts or groups; empty means every host the playbook names'),
        field(host, 'Tags (--tags)', text(st.run.tags ?? '', '', (v) => { st.run.tags = v; }), 'Only the tasks with these tags, separated by commas')),
      hostsList,
      h('div', { class: 'ans-checks' },
        checkBox(host, 'Check only, change nothing (--check)', !!st.run.check, (v) => { st.run.check = v; changed(); }, 'Shows what would change. Untick it to make the changes.'),
        checkBox(host, 'Show what changes in files (--diff)', !!st.run.diff, (v) => { st.run.diff = v; changed(); }),
        checkBox(host, 'Ask for the sudo password (-K)', !!st.run.askBecome, (v) => { st.run.askBecome = v; changed(); }, 'For playbooks with become: true when sudo asks for a password'),
        checkBox(host, 'Ask for the vault password', !!st.run.askVault, (v) => { st.run.askVault = v; changed(); })),
      field(host, 'Hosts come from', modeSelect(host, store, showCommand)),
      h('div', { class: 'ans-grid2' },
        field(host, 'Detail', verb),
        field(host, 'Extra variables (-e)', text(st.run.extraVars ?? '', 'version=1.2', (v) => { st.run.extraVars = v; }))),
      preview.el,
      h('div', { class: 'ans-row' }, run, syntax, copyButton(host, 'Copy Command', () => actions.plan(b, false).lines.join('\n')), copyButton(host, 'Copy Playbook', () => b.text)),
    );
    showProblems();
    showCommand();
  }

  render();
  return {
    render,
    refreshPlan,
    setLimit(v: string) { st.run.limit = v; store.save(); render(); },
  };
}

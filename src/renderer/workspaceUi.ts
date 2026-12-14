// Workspaces: named sets of open tabs (with their names, groups and layout) to reopen later.
import type { Workspace, WorkspaceTab } from '../shared/terminalPrefs';
import { modal } from './dialogs';
import { h, uid } from './dom';

/**
 * mode 'open' lists saved workspaces; mode 'save' also asks for a name to save the current tabs.
 * Resolves with the workspace to open, or null.
 */
export function workspaceDialog(mode: 'open' | 'save', current: WorkspaceTab[], layout: string): Promise<Workspace | null> {
  const api = window.skrt;
  return modal<Workspace | null>((done) => {
    const body = h('div', { class: 'dlg-body' });
    const foot = h('div', { class: 'dlg-foot' });
    const status = h('div', { class: 'field-error' });
    let list: Workspace[] = [];

    const render = async () => {
      list = await api.loadWorkspaces();
      const name = h('input', { type: 'text', spellcheck: 'false', placeholder: 'e.g. Core switches' });
      const save = async () => {
        const n = name.value.trim();
        if (!n) { status.textContent = 'Give the workspace a name.'; return; }
        if (!current.length) { status.textContent = 'Open some tabs first.'; return; }
        const existing = list.find((w) => w.name.toLowerCase() === n.toLowerCase());
        const w: Workspace = { id: existing?.id ?? uid('ws'), name: n, layout, activeIndex: 0, tabs: current, savedAt: new Date().toISOString() };
        list = existing ? list.map((x) => (x.id === w.id ? w : x)) : [...list, w];
        await api.saveWorkspaces(list);
        status.style.color = 'var(--ok)';
        status.textContent = `${existing ? 'Updated' : 'Saved'} "${n}" with ${current.length} tab${current.length === 1 ? '' : 's'}.`;
        await render();
      };
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } });
      body.replaceChildren(...([
        mode === 'save'
          ? h('div', { class: 'form-grid' }, h('label', {}, 'Save open tabs as'), h('div', { class: 'inline' }, name, h('button', { class: 'btn primary', onclick: () => void save() }, 'Save')))
          : null,
        h('p', { class: 'muted', style: 'margin-top:10px' }, list.length ? 'Saved workspaces:' : 'No saved workspaces yet. Use File > Save Workspace with some tabs open.'),
        list.length
          ? h('div', { class: 'key-list' }, ...list.map((w) => h('div', { class: 'key-row' },
              h('div', { class: 'key-main' },
                h('div', {}, h('strong', {}, w.name)),
                h('div', { class: 'muted small' }, `${w.tabs.length} tab${w.tabs.length === 1 ? '' : 's'}: ${w.tabs.map((t) => t.title || t.session?.name || 'saved session').slice(0, 4).join(', ')}${w.tabs.length > 4 ? '...' : ''}`)),
              h('div', { class: 'key-actions' },
                h('button', { class: 'btn primary', onclick: () => done(w) }, 'Open'),
                h('button', { class: 'btn', onclick: async () => { await api.saveWorkspaces(list.filter((x) => x.id !== w.id)); await render(); } }, 'Delete')))))
          : null,
        status] as (HTMLElement | null)[]).filter((x): x is HTMLElement => !!x));
      if (mode === 'save') name.focus();
    };
    foot.append(h('button', { class: 'btn', onclick: () => done(null) }, 'Close'));
    void render();
    return [h('div', { class: 'dlg-title' }, mode === 'save' ? 'Save Workspace' : 'Open Workspace'), body, foot];
  }, null);
}

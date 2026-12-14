// Dialogs for Phase 11: bulk edit, the command manager and picker, and the active sessions list.
import { allSchemes, isBuiltinScheme } from '../shared/themes';
import { keyCombo } from '../shared/terminalPrefs';
import { applyBulk, filterCommands, type BulkPatch, type SavedCommand } from '../shared/sessionTools';
import { PROTOCOL_LABELS, sessionTarget, type ConnectionStatus, type SessionConfig } from '../shared/types';
import { TERM_TYPES, modal } from './dialogs';
import { h, uid } from './dom';

// ---------- bulk edit ----------

/**
 * Pick sessions (all ticked to start) and the settings to change. Only settings whose
 * "Change" box is ticked are applied. Resolves with the changed sessions, or null.
 */
export function bulkEditDialog(sessions: SessionConfig[], context: { logins: { id: string; name: string }[]; jumpHosts: SessionConfig[] }): Promise<SessionConfig[] | null> {
  return modal<SessionConfig[] | null>((done) => {
    const picks = sessions.map((s) => ({ s, box: h('input', { type: 'checkbox', checked: true }) }));
    const list = h('div', { class: 'be-list' }, ...picks.map(({ s, box }) =>
      h('label', { class: 'inline' }, box, h('span', {}, s.name), h('span', { class: 'muted small' }, ` ${PROTOCOL_LABELS[s.protocol]} ${sessionTarget(s)}`))));
    const fields: { change: HTMLInputElement; apply: (p: BulkPatch) => void }[] = [];
    const field = (label: string, input: HTMLElement, apply: (p: BulkPatch) => void, note?: string) => {
      const change = h('input', { type: 'checkbox', title: 'Change this setting' });
      input.addEventListener('input', () => (change.checked = true));
      input.addEventListener('change', () => (change.checked = true));
      fields.push({ change, apply });
      return [h('label', { class: 'be-label' }, change, h('span', {}, label)), note ? h('div', { class: 'inline' }, input, h('span', { class: 'muted small' }, note)) : input];
    };
    const text = (placeholder = '') => h('input', { type: 'text', spellcheck: 'false', placeholder });
    const num = (min: number, max: number, value: number) => h('input', { type: 'number', min, max, value });
    const yesNo = () => h('select', {}, h('option', { value: 'on' }, 'On'), h('option', { value: 'off' }, 'Off'));
    const user = text('Empty clears the username');
    const login = h('select', {}, h('option', { value: '' }, 'None'), ...context.logins.map((l) => h('option', { value: l.id }, l.name)));
    const key = text('Path to a private key; empty clears it');
    const keepAlive = num(0, 3600, 30);
    const agent = yesNo(), x11 = yesNo(), reconnect = yesNo(), logAuto = yesNo();
    const jump = h('select', {}, h('option', { value: '' }, 'Direct (no jump host)'),
      ...context.jumpHosts.map((j) => h('option', { value: j.id }, j.name)));
    const term = h('select', {}, ...TERM_TYPES.map((t) => h('option', { value: t }, t)));
    const font = text('e.g. Cascadia Mono, monospace');
    const size = num(6, 48, 14);
    const scrollback = num(0, 1_000_000, 10_000);
    const scheme = h('select', {}, h('option', { value: '' }, 'App default'), ...allSchemes().map((c) => h('option', { value: c.id, 'data-no-i18n': !isBuiltinScheme(c.id) }, c.name)));
    const on = (s: HTMLSelectElement) => s.value === 'on';
    const grid = h('div', { class: 'be-grid' },
      ...field('Username', user, (p) => (p.username = user.value.trim()), 'SSH2 and RLogin'),
      ...field('Saved login', login, (p) => (p.loginId = login.value || null)),
      ...field('Private key', key, (p) => (p.privateKeyPath = key.value.trim() || null), 'SSH2'),
      ...field('Keepalive (sec)', keepAlive, (p) => (p.keepAliveSeconds = Number(keepAlive.value) || 0)),
      ...field('Jump host', jump, (p) => (p.jumpSessionId = jump.value || null), 'Replaces any proxy setting'),
      ...field('Agent forwarding', agent, (p) => (p.agentForwarding = on(agent))),
      ...field('X11 forwarding', x11, (p) => (p.x11 = on(x11))),
      ...field('Auto reconnect', reconnect, (p) => (p.reconnect = on(reconnect))),
      ...field('Log automatically', logAuto, (p) => (p.logAuto = on(logAuto))),
      ...field('Terminal type', term, (p) => (p.terminalType = term.value)),
      ...field('Font', font, (p) => (p.fontFamily = font.value.trim() || undefined)),
      ...field('Font size', size, (p) => (p.fontSize = Math.min(48, Math.max(6, Number(size.value) || 14)))),
      ...field('Scrollback lines', scrollback, (p) => (p.scrollback = Math.max(0, Number(scrollback.value) || 0))),
      ...field('Color scheme', scheme, (p) => (p.scheme = scheme.value || null)),
    );
    const error = h('div', { class: 'error' });
    const ok = () => {
      const chosen = picks.filter((x) => x.box.checked).map((x) => x.s);
      const patch: BulkPatch = {};
      for (const f of fields) if (f.change.checked) f.apply(patch);
      if (!chosen.length) { error.textContent = 'Tick at least one session.'; return; }
      if (!Object.keys(patch).length) { error.textContent = 'Tick "Change" next to at least one setting.'; return; }
      done(chosen.map((s) => applyBulk(s, patch)));
    };
    return [
      h('div', { class: 'dlg-title' }, `Edit ${sessions.length} Sessions`),
      h('div', { class: 'dlg-body be-body' },
        h('div', {}, h('div', { class: 'muted small' }, 'Sessions'), list),
        h('div', {}, h('div', { class: 'muted small' }, 'Tick the settings to change. Others stay as they are in each session.'), grid),
        error),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: ok }, 'Apply')),
    ];
  }, null);
}

// ---------- command manager ----------

export function commandManagerDialog(commands: SavedCommand[]): Promise<SavedCommand[] | null> {
  const list: SavedCommand[] = structuredClone(commands);
  return modal<SavedCommand[] | null>((done) => {
    const table = h('div', { class: 'cm-table' });
    const render = () => {
      table.replaceChildren(
        h('div', { class: 'cm-row cm-head' }, h('span', {}, 'Folder'), h('span', {}, 'Name'), h('span', {}, 'Sends'), h('span', {}, 'Key'), h('span', {})),
        ...list.map((c, i) => {
          const folder = h('input', { type: 'text', value: c.folder, spellcheck: 'false', placeholder: 'e.g. cisco/show' });
          const name = h('input', { type: 'text', value: c.name, spellcheck: 'false', placeholder: 'Name' });
          const text = h('input', { type: 'text', value: c.text, spellcheck: 'false', placeholder: 'e.g. show version\\r' });
          const key = h('input', { type: 'text', value: c.key ?? '', readonly: true, class: 'key-capture', placeholder: 'Optional', title: 'Click, then press keys. Backspace clears.' });
          folder.oninput = () => (c.folder = folder.value.replace(/^\/+|\/+$/g, ''));
          name.oninput = () => (c.name = name.value);
          text.oninput = () => (c.text = text.value);
          key.addEventListener('keydown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Backspace' || e.key === 'Delete') { delete c.key; key.value = ''; return; }
            const combo = keyCombo(e);
            if (combo) { c.key = combo; key.value = combo; }
          });
          return h('div', { class: 'cm-row' }, folder, name, text, key,
            h('button', { class: 'icon-btn', title: 'Remove', onclick: () => { list.splice(i, 1); render(); } }, '×'));
        }));
    };
    render();
    const error = h('div', { class: 'error' });
    const ok = () => {
      const bad = list.find((c) => !c.name.trim() || !c.text);
      if (bad) { error.textContent = 'Every command needs a name and something to send.'; return; }
      const keys = list.filter((c) => c.key).map((c) => c.key);
      if (new Set(keys).size !== keys.length) { error.textContent = 'Two commands use the same key.'; return; }
      done(list.map((c) => ({ ...c, name: c.name.trim() })));
    };
    return [
      h('div', { class: 'dlg-title' }, 'Command Manager'),
      h('div', { class: 'dlg-body' },
        h('p', { class: 'muted small' }, 'Saved commands, grouped in folders. Send one with Tools > Send Saved Command (Ctrl+Shift+Space) or its key. Use \\r for Enter, \\t for Tab, \\e for Escape.'),
        table,
        h('button', { class: 'btn', onclick: () => { list.push({ id: uid('cmd'), name: '', folder: '', text: '' }); render(); } }, 'Add command'),
        error),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: ok }, 'OK')),
    ];
  }, null);
}

/** A type-to-filter list of saved commands. Enter sends the highlighted one. */
export function commandPicker(commands: SavedCommand[]): Promise<SavedCommand | null> {
  return modal<SavedCommand | null>((done) => {
    const input = h('input', { type: 'text', autofocus: true, spellcheck: 'false', placeholder: 'Type to find a command' });
    const ul = h('div', { class: 'cp-list', role: 'listbox' });
    let shown: SavedCommand[] = [];
    let sel = 0;
    const render = () => {
      shown = filterCommands(commands, input.value).slice(0, 50);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      ul.replaceChildren(...(shown.length ? shown.map((c, i) => h('div', {
        class: `cp-item${i === sel ? ' selected' : ''}`, role: 'option',
        onclick: () => done(c),
      }, h('span', {}, c.name), h('span', { class: 'muted small' }, `${c.folder ? c.folder + '  ' : ''}${c.key ?? ''}`))) : [h('div', { class: 'muted small' }, commands.length ? 'No match.' : 'No saved commands yet. Add some in Tools > Command Manager.')]));
      ul.children[sel]?.scrollIntoView({ block: 'nearest' });
    };
    input.oninput = () => { sel = 0; render(); };
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); render(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); render(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[sel]) done(shown[sel]); }
    };
    render();
    return [h('div', { class: 'dlg-title' }, 'Send Saved Command'), h('div', { class: 'dlg-body cp-body' }, input, ul)];
  }, null);
}

// ---------- active sessions ----------

export interface ActiveSessionRow {
  id: number;
  title: string;
  kind: 'terminal' | 'sftp';
  session: SessionConfig;
  status: ConnectionStatus;
  connectedAt: number | null;
  active: boolean;
}

export type ActiveSessionAction = 'activate' | 'reconnect' | 'disconnect' | 'close';

export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}h ${String(mm).padStart(2, '0')}m` : mm ? `${mm}m ${String(ss).padStart(2, '0')}s` : `${ss}s`;
}

/** Lists the open tabs. Buttons act on the ticked rows; the dialog stays open until closed. */
export function activeSessionsDialog(rows: () => ActiveSessionRow[], act: (action: ActiveSessionAction, ids: number[]) => void): Promise<void> {
  return modal<void>((done) => {
    const ticked = new Set<number>();
    const table = h('table', { class: 'as-table' });
    const render = () => {
      const now = Date.now();
      const list = rows();
      for (const id of [...ticked]) if (!list.some((r) => r.id === id)) ticked.delete(id);
      table.replaceChildren(
        h('tr', {}, h('th', {}), h('th', {}, 'Tab'), h('th', {}, 'Type'), h('th', {}, 'Target'), h('th', {}, 'Status'), h('th', {}, 'Connected for')),
        ...list.map((r) => {
          const box = h('input', { type: 'checkbox', checked: ticked.has(r.id) });
          box.onchange = () => (box.checked ? ticked.add(r.id) : ticked.delete(r.id));
          return h('tr', { class: r.active ? 'current' : '', ondblclick: () => { act('activate', [r.id]); done(); } },
            h('td', {}, box), h('td', {}, r.title),
            h('td', {}, r.kind === 'sftp' ? 'SFTP' : PROTOCOL_LABELS[r.session.protocol]),
            h('td', {}, sessionTarget(r.session)),
            h('td', {}, h('span', { class: `dot ${r.status}` }), ` ${r.status}`),
            h('td', {}, r.status === 'connected' && r.connectedAt ? formatDuration(now - r.connectedAt) : ''));
        }));
      if (!list.length) table.append(h('tr', {}, h('td', { colspan: 6, class: 'muted' }, 'No open tabs.')));
    };
    render();
    const timer = window.setInterval(() => { if (table.isConnected) render(); else clearInterval(timer); }, 1000);
    const run = (a: ActiveSessionAction) => () => {
      const ids = [...ticked];
      if (!ids.length) return;
      act(a, ids);
      if (a === 'activate') { clearInterval(timer); done(); } else render();
    };
    const all = h('button', { class: 'btn', onclick: () => { const list = rows(); const every = list.every((r) => ticked.has(r.id)); list.forEach((r) => (every ? ticked.delete(r.id) : ticked.add(r.id))); render(); } }, 'Select All');
    return [
      h('div', { class: 'dlg-title' }, 'Active Sessions'),
      h('div', { class: 'dlg-body' }, table),
      h('div', { class: 'dlg-foot' },
        all,
        h('span', { style: 'flex: 1' }),
        h('button', { class: 'btn', onclick: run('activate') }, 'Go To'),
        h('button', { class: 'btn', onclick: run('reconnect') }, 'Reconnect'),
        h('button', { class: 'btn', onclick: run('disconnect') }, 'Disconnect'),
        h('button', { class: 'btn danger', onclick: run('close') }, 'Close Tabs'),
        h('button', { class: 'btn primary', onclick: () => { clearInterval(timer); done(); } }, 'Done')),
    ];
  }, undefined);
}

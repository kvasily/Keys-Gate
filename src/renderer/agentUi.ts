// Tools > SSH Agent (keys held by the app's own agent and its settings) and
// Tools > Trusted Host Keys (the host keys the app has accepted).
import type { AgentSettings } from '../shared/productivity';
import { parseHostId } from '../shared/knownHosts';
import type { AgentKey, KeyInfo } from '../shared/types';
import { modal } from './dialogs';
import { h } from './dom';
import { vaultAssist } from './vaultAssist';
import { sshKeyLink } from '../shared/passwordVault';

const LIFETIMES: [number, string][] = [[0, 'until the app closes'], [15, '15 minutes'], [60, '1 hour'], [240, '4 hours'], [480, '8 hours'], [1440, '1 day']];
const MODES: [AgentSettings['mode'], string][] = [
  ['auto', 'This app\'s agent when it holds keys, otherwise the system agent'],
  ['builtin', 'Always this app\'s agent'],
  ['system', 'Always the system agent (ssh-agent or Pageant)'],
];

function expiryText(k: AgentKey): string {
  if (!k.expiresAt) return 'kept until removed or the app closes';
  const mins = Math.max(0, Math.round((k.expiresAt - Date.now()) / 60_000));
  return mins >= 120 ? `removed in ${Math.round(mins / 60)} hours` : `removed in ${mins} minute${mins === 1 ? '' : 's'}`;
}

export function sshAgentDialog(): Promise<void> {
  const api = window.kg;
  return modal<void>((done) => {
    const title = h('div', { class: 'dlg-title' }, 'SSH Agent');
    const body = h('div', { class: 'dlg-body agent-dialog' });
    const foot = h('div', { class: 'dlg-foot' });
    const status = h('div', { class: 'field-error' });
    const say = (text: string, ok = true) => { status.style.color = ok ? 'var(--ok)' : ''; status.textContent = text; };
    let closed = false;
    api.onAgentChanged(() => { if (!closed && title.textContent === 'SSH Agent') void showList(); });

    const saveAgent = async (patch: Partial<AgentSettings>) => {
      const latest = await api.loadSettings();
      await api.saveSettings({ ...latest, agent: { ...latest.agent, ...patch } });
      say('Saved.');
    };

    const showList = async () => {
      title.textContent = 'SSH Agent';
      const [keys, settings] = await Promise.all([api.agentList(), api.loadSettings()]);
      const a = settings.agent;
      const mode = h('select', { class: 'agent-mode' }, ...MODES.map(([v, l]) => h('option', { value: v, selected: v === a.mode }, l)));
      mode.onchange = () => void saveAgent({ mode: mode.value as AgentSettings['mode'] });
      const life = h('select', {}, ...LIFETIMES.map(([v, l]) => h('option', { value: v, selected: v === a.lifetimeMinutes }, l)));
      life.onchange = () => void saveAgent({ lifetimeMinutes: Number(life.value) });
      const onLogin = h('input', { type: 'checkbox', checked: a.addOnLogin, class: 'agent-add-on-login' });
      onLogin.onchange = () => void saveAgent({ addOnLogin: onLogin.checked });
      const confirm = h('input', { type: 'checkbox', checked: a.confirm });
      confirm.onchange = () => void saveAgent({ confirm: confirm.checked });
      body.replaceChildren(
        h('p', { class: 'muted' }, 'Keys here are unlocked and kept in memory only. Sessions using the SSH agent login method, and servers you forward the agent to, can sign with them without asking for the passphrase again.'),
        keys.length
          ? h('div', { class: 'key-list agent-keys' }, ...keys.map((k) => h('div', { class: 'key-row' },
            h('div', { class: 'key-main' },
              h('div', {}, h('strong', {}, k.type.replace(/^ssh-/, '')), ' ', k.comment || h('span', { class: 'muted' }, '(no comment)'), k.confirm ? h('span', { class: 'badge' }, 'asks first') : null),
              h('div', { class: 'mono muted' }, k.fingerprint),
              h('div', { class: 'muted small' }, `${k.source ? `${k.source}, ` : ''}${expiryText(k)}`)),
            h('div', { class: 'key-actions' },
              h('button', { class: 'btn', onclick: async () => { await api.agentRemove(k.id); await showList(); } }, 'Remove')))))
          : h('p', { class: 'agent-empty' }, 'The agent holds no keys.'),
        h('div', { class: 'form-grid' },
          h('label', {}, 'Logins use'), mode,
          h('label', {}, 'Keep added keys'), life,
          h('span', {}, ''), h('label', { class: 'inline' }, onLogin, ' Add a key to the agent when it is used to log in'),
          h('span', {}, ''), h('label', { class: 'inline' }, confirm, ' Ask before each use of a newly added key')),
        status);
      foot.replaceChildren(
        h('button', { class: 'btn left', onclick: async () => { const n = await api.agentClear(); say(n ? `Removed ${n} key${n === 1 ? '' : 's'}.` : 'The agent was already empty.'); await showList(); } }, 'Remove All'),
        h('button', { class: 'btn agent-add', onclick: () => void showPick() }, 'Add Key...'),
        h('button', { class: 'btn primary', onclick: () => { closed = true; done(); } }, 'Close'));
    };

    const showPick = async () => {
      title.textContent = 'Add Key to Agent';
      const { keys } = await api.listKeys();
      const usable = keys.filter((k) => !k.type.startsWith('sk-'));
      body.replaceChildren(
        usable.length
          ? h('div', { class: 'key-list' }, ...usable.map((k) => h('div', { class: 'key-row' },
            h('div', { class: 'key-main' },
              h('div', {}, h('strong', {}, k.type.replace(/^ssh-/, '')), ' ', k.comment || h('span', { class: 'muted' }, '(no comment)'), k.encrypted ? h('span', { class: 'badge' }, 'passphrase') : null),
              h('div', { class: 'mono muted small' }, k.path)),
            h('div', { class: 'key-actions' }, h('button', { class: 'btn primary', onclick: () => void add(k) }, 'Add')))))
          : h('p', {}, 'No keys found. Generate or import one in the Key Manager.'),
        status);
      foot.replaceChildren(h('button', { class: 'btn', onclick: () => void showList() }, 'Back'));
    };

    const add = async (k: KeyInfo, passphrase?: string): Promise<void> => {
      const r = await api.agentAdd(k.path, passphrase);
      if (r.entry) { say(`Added ${r.entry.comment || k.path}.`); return showList(); }
      if (r.needPassphrase) return askPassphrase(k, r.error);
      say(r.error ?? 'The key could not be added.', false);
    };

    const askPassphrase = (k: KeyInfo, error?: string) => {
      title.textContent = 'Key Passphrase';
      const pass = h('input', { type: 'password', autocomplete: 'off' });
      const passVa = vaultAssist(pass, { kind: 'existing', title: () => `SSH key ${k.path}`, link: () => sshKeyLink(k.path) });
      const go = () => void add(k, pass.value);
      pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      body.replaceChildren(
        h('p', {}, `Enter the passphrase for ${k.path}.`),
        h('div', { class: 'form-grid' }, h('label', {}, 'Passphrase'), passVa.el),
        h('div', { class: 'field-error' }, error ?? ''));
      foot.replaceChildren(
        h('button', { class: 'btn', onclick: () => void showPick() }, 'Back'),
        h('button', { class: 'btn primary', onclick: go }, 'Add'));
      pass.focus();
    };

    void showList();
    return [title, body, foot];
  }, undefined);
}

export function hostKeysDialog(): Promise<void> {
  const api = window.kg;
  return modal<void>((done) => {
    const filter = h('input', { type: 'search', placeholder: 'Filter by host or fingerprint', spellcheck: 'false' });
    const list = h('div', { class: 'hostkey-list' });
    const status = h('div', { class: 'field-error' });
    const replace = h('input', { type: 'checkbox' });
    const say = (text: string, ok = true) => { status.style.color = ok ? 'var(--ok)' : ''; status.textContent = text; };
    const selected = new Set<string>();

    const render = async () => {
      const known = await api.hostKeysList();
      const q = filter.value.trim().toLowerCase();
      const ids = Object.keys(known).sort().filter((id) => !q || id.toLowerCase().includes(q) || known[id].fingerprint.toLowerCase().includes(q));
      for (const id of [...selected]) if (!(id in known)) selected.delete(id);
      list.replaceChildren(
        ...(ids.length ? ids.map((id) => {
          const e = known[id];
          const { host, port } = parseHostId(id);
          const box = h('input', { type: 'checkbox', checked: selected.has(id) });
          box.onchange = () => { if (box.checked) selected.add(id); else selected.delete(id); };
          return h('label', { class: 'hostkey-row' }, box,
            h('div', { class: 'key-main' },
              h('div', {}, h('strong', {}, host), port !== 22 ? h('span', { class: 'muted' }, ` port ${port}`) : null, ' ', h('span', { class: 'badge' }, e.keyType)),
              h('div', { class: 'mono muted small' }, e.fingerprint),
              h('div', { class: 'muted small' }, `Trusted ${e.addedAt.slice(0, 10)}${e.key || e.keyType === 'tls-certificate' ? '' : ' (accepted before keys were stored: not exported)'}`)));
        }) : [h('p', { class: 'muted' }, q ? 'No host keys match.' : 'No host keys are trusted yet. They are added when you accept a server\'s key on first connect.')]));
    };
    filter.oninput = () => void render();

    void render();
    return [
      h('div', { class: 'dlg-title' }, 'Trusted Host Keys'),
      h('div', { class: 'dlg-body hostkeys-dialog' },
        h('p', { class: 'muted' }, 'The app checks each server\'s key against this list. Remove an entry when a server\'s key was changed on purpose; you will be asked to accept the new key on the next connect.'),
        filter, list,
        h('label', { class: 'inline small' }, replace, ' When importing, replace keys that differ from the ones here'),
        status),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn left', onclick: async () => {
          if (!selected.size) return say('Tick the host keys to remove first.', false);
          const n = await api.hostKeysRemove([...selected]);
          selected.clear();
          say(`Removed ${n} host key${n === 1 ? '' : 's'}.`);
          await render();
        } }, 'Remove Selected'),
        h('button', { class: 'btn', onclick: async () => {
          const r = await api.hostKeysImport(replace.checked);
          if (!r) return;
          if (r.error) return say(r.error, false);
          const parts = [`Added ${r.added}`, r.replaced ? `replaced ${r.replaced}` : '', r.conflicts?.length ? `kept ${r.conflicts.length} that differ (${r.conflicts.slice(0, 3).join(', ')}${r.conflicts.length > 3 ? '...' : ''})` : '', r.hashed ? `${r.hashed} hashed line${r.hashed === 1 ? '' : 's'} can't be read` : '', r.skipped ? `skipped ${r.skipped}` : ''].filter(Boolean);
          say(parts.join(', ') + '.');
          await render();
        } }, 'Import known_hosts...'),
        h('button', { class: 'btn', onclick: async () => {
          const r = await api.hostKeysExport();
          if (!r) return;
          if (r.error) return say(r.error, false);
          say(`Wrote ${r.written} host key${r.written === 1 ? '' : 's'} to ${r.path}${r.missing ? ` (${r.missing} without a stored key left out)` : ''}.`);
        } }, 'Export known_hosts...'),
        h('button', { class: 'btn primary', onclick: () => done() }, 'Close')),
    ];
  }, undefined);
}

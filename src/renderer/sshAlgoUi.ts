// The session dialog's SSH page: which algorithms to offer, in what order, and compression.
import { ALGO_KINDS, ALGO_LABELS, isLegacy, legacyPrefs, type AlgoKind, type AlgorithmCatalog, type SshAlgorithmPrefs } from '../shared/sshAlgorithms';
import { h } from './dom';

interface Row { name: string; on: boolean }

export interface AlgorithmEditor {
  el: HTMLElement;
  /** The settings to save, or undefined when everything is at the defaults. */
  read(): SshAlgorithmPrefs | undefined;
}

export function algorithmEditor(prefs: SshAlgorithmPrefs | undefined, catalog: AlgorithmCatalog): AlgorithmEditor {
  const rows = {} as Record<AlgoKind, Row[]>;
  const load = (p: SshAlgorithmPrefs | undefined) => {
    for (const k of ALGO_KINDS) {
      const chosen = (p?.[k] ?? catalog[k].defaults).filter((n) => catalog[k].supported.includes(n));
      const rest = catalog[k].supported.filter((n) => !chosen.includes(n));
      rows[k] = [...chosen.map((name) => ({ name, on: true })), ...rest.map((name) => ({ name, on: false }))];
    }
  };
  load(prefs);
  const compression = h('input', { type: 'checkbox', checked: !!prefs?.compression });
  const lists = h('div', { class: 'algo-lists' });
  const warn = h('div', { class: 'small field-error' });

  const render = () => {
    // Keep each list's scroll position while rows move.
    const scroll = [...lists.querySelectorAll<HTMLElement>('.algo-list')].map((l) => l.scrollTop);
    lists.replaceChildren(...ALGO_KINDS.map((k) => {
      const list = rows[k];
      return h('div', { class: 'algo-col' },
        h('div', { class: 'algo-head' }, ALGO_LABELS[k]),
        h('div', { class: 'algo-list' }, ...list.map((r, i) => {
          const box = h('input', { type: 'checkbox', checked: r.on, onchange: () => { r.on = box.checked; render(); } });
          const move = (d: number) => () => {
            const j = i + d;
            if (j < 0 || j >= list.length) return;
            [list[i], list[j]] = [list[j], list[i]];
            render();
          };
          const legacy = isLegacy(catalog, k, r.name);
          return h('div', { class: `algo-row${r.on ? '' : ' off'}`, title: legacy ? 'Older algorithm, off by default because it is weak. Turn on only for devices that need it.' : '' },
            box,
            h('span', { class: 'algo-name' }, r.name),
            legacy ? h('span', { class: 'badge warn' }, 'legacy') : null,
            h('button', { type: 'button', class: 'icon-btn', title: 'Move up', disabled: i === 0, onclick: move(-1) }, '▲'),
            h('button', { type: 'button', class: 'icon-btn', title: 'Move down', disabled: i === list.length - 1, onclick: move(1) }, '▼'));
        })));
    }));
    lists.querySelectorAll<HTMLElement>('.algo-list').forEach((l, i) => { l.scrollTop = scroll[i] ?? 0; });
    const empty = ALGO_KINDS.filter((k) => !rows[k].some((r) => r.on));
    warn.textContent = empty.length ? `Turn on at least one ${empty.map((k) => ALGO_LABELS[k].toLowerCase()).join(', ')} algorithm, or the built-in list is used.` : '';
  };
  render();

  const el = h('div', {},
    h('p', { class: 'muted small' }, 'Algorithms are offered in this order; the server picks the first one it also supports. Most servers work with the defaults. Older routers and switches may need a legacy algorithm turned on.'),
    h('div', { class: 'inline', style: 'gap: 8px; margin-bottom: 8px' },
      h('button', { type: 'button', class: 'btn', onclick: () => { load(undefined); render(); } }, 'Use Defaults'),
      h('button', { type: 'button', class: 'btn', onclick: () => { load(legacyPrefs(catalog)); render(); } }, 'Allow Legacy Algorithms')),
    lists,
    warn,
    h('div', { class: 'inline', style: 'margin-top: 10px' }, compression, h('span', {}, 'Compression (zlib): faster on slow links, slower on fast ones')));

  return {
    el,
    read() {
      const out: SshAlgorithmPrefs = {};
      for (const k of ALGO_KINDS) {
        const on = rows[k].filter((r) => r.on).map((r) => r.name);
        const d = catalog[k].defaults;
        if (on.length && !(on.length === d.length && on.every((n, i) => n === d[i]))) out[k] = on;
      }
      if (compression.checked) out.compression = true;
      return Object.keys(out).length ? out : undefined;
    },
  };
}

// What the Ansible panel keeps between runs (in the extension's storage), and small UI helpers
// the views share.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import type { InventoryMode } from './controlNode';
import { loadInventory, type Inventory } from './inventory';
import { loadPlaybooks, type Playbook, type RunOptions } from './playbooks';

export interface AdhocState {
  pattern: string;
  module: string;
  args: string;
  become: boolean;
  askBecome: boolean;
  check: boolean;
}

export interface PanelState {
  inv: Inventory;
  books: Playbook[];
  /** The playbook open in the editor, by name. */
  current: string;
  /** The working folder on the control node. */
  folder: string;
  run: RunOptions & { inventory: string };
  /** Where a run's hosts come from. */
  invMode: InventoryMode;
  adhoc: AdhocState;
  /**
   * What the panel knows is on each control node, keyed by the session name, a NUL and a path:
   * the folder ("dir"), the text of each file it wrote (its fingerprint), and for the key
   * "bashrc" the folder and inventory file ~/.bashrc points Ansible at.
   */
  known: Record<string, string>;
  /** Ask before typing into the terminal. */
  confirm: boolean;
}

export interface Store {
  state: PanelState;
  save(): void;
}

export function loadStore(host: ExtensionHost): Store {
  const run = host.storage.get<Partial<PanelState['run']>>('run', {});
  const adhoc = host.storage.get<Partial<AdhocState>>('adhoc', {});
  const state: PanelState = {
    inv: loadInventory(host.storage.get('inventory', null)),
    books: loadPlaybooks(host.storage.get('playbooks', [])),
    current: host.storage.get('current', ''),
    folder: host.storage.get('folder', '~/ansible'),
    run: {
      inventory: typeof run.inventory === 'string' && run.inventory ? run.inventory : 'inventory.ini',
      limit: typeof run.limit === 'string' ? run.limit : '',
      tags: typeof run.tags === 'string' ? run.tags : '',
      extraVars: typeof run.extraVars === 'string' ? run.extraVars : '',
      check: run.check !== false,
      diff: run.diff !== false,
      askBecome: run.askBecome === true,
      askVault: run.askVault === true,
      verbosity: typeof run.verbosity === 'number' ? run.verbosity : 0,
    },
    invMode: loadMode(host.storage.get<unknown>('invMode', null), (run as { writeInventory?: boolean }).writeInventory),
    known: loadKnown(host.storage.get<unknown>('known', {})),
    adhoc: {
      pattern: typeof adhoc.pattern === 'string' ? adhoc.pattern : 'all',
      module: typeof adhoc.module === 'string' ? adhoc.module : 'ping',
      args: typeof adhoc.args === 'string' ? adhoc.args : '',
      become: adhoc.become === true,
      askBecome: adhoc.askBecome === true,
      check: adhoc.check === true,
    },
    confirm: host.storage.get('confirm', true),
  };
  return {
    state,
    save() {
      host.storage.set('inventory', state.inv);
      host.storage.set('playbooks', state.books);
      host.storage.set('current', state.current);
      host.storage.set('folder', state.folder);
      host.storage.set('run', state.run);
      host.storage.set('invMode', state.invMode);
      host.storage.set('known', state.known);
      host.storage.set('adhoc', state.adhoc);
      host.storage.set('confirm', state.confirm);
    },
  };
}

function loadMode(v: unknown, writeInventory: boolean | undefined): InventoryMode {
  if (v === 'write' || v === 'existing' || v === 'inline') return v;
  return writeInventory === false ? 'existing' : 'write';
}

function loadKnown(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x;
  return out;
}

/** A button that copies text and says so. */
export function copyButton(host: ExtensionHost, label: string, text: () => string, title?: string): HTMLButtonElement {
  const b = host.h('button', { type: 'button', class: 'btn', title }, label);
  b.addEventListener('click', () => {
    void navigator.clipboard.writeText(text());
    b.textContent = host.tr('Copied');
    setTimeout(() => { b.textContent = host.tr(label); }, 1500);
  });
  return b;
}

/** A labelled check box. */
export function checkBox(host: ExtensionHost, label: string, checked: boolean, onChange: (v: boolean) => void, title?: string): HTMLLabelElement {
  const box = host.h('input', { type: 'checkbox' });
  box.checked = checked;
  box.addEventListener('change', () => onChange(box.checked));
  return host.h('label', { class: 'ans-check', title }, box, ' ', label);
}

/** A label above a field. */
export function field(host: ExtensionHost, label: string, control: HTMLElement, title?: string): HTMLElement {
  return host.h('label', { class: 'ans-field', title }, host.h('span', { class: 'ans-label' }, label), control);
}

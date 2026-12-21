// The preview above Run in Terminal: every line that button types, and why some lines are left
// out (files already up to date). Shared by the Inventory and Playbooks views.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import type { InventoryMode } from './controlNode';
import type { Plan } from './runPlan';
import type { Store } from './state';

export interface PlanPreview {
  el: HTMLElement;
  show(plan: Plan): void;
}

/** `writeAgain` forgets that the skipped files are up to date, so the next run writes them. */
export function planPreview(host: ExtensionHost, writeAgain: () => void): PlanPreview {
  const { h, tr } = host;
  const code = h('code', { class: 'ans-cmd ans-plan', 'data-no-i18n': true });
  const notes = h('ul', { class: 'ans-problems' });
  const skipped = h('div', { class: 'muted small ans-row' });
  const el = h('div', { class: 'ans-planbox' }, code, skipped, notes);
  return {
    el,
    show(plan) {
      code.textContent = plan.lines.join('\n');
      notes.replaceChildren(...plan.notes.map((n) => h('li', {}, tr(n))));
      notes.hidden = !plan.notes.length;
      if (plan.skipped.length) {
        const again = h('button', { type: 'button', class: 'btn ans-small', title: 'Writes these files again on the next run, for example if they were changed or deleted on the control node' }, 'Write Again');
        again.addEventListener('click', writeAgain);
        skipped.replaceChildren(
          h('span', {}, tr('Already up to date on the control node, so not written again:'), ' ', h('span', { 'data-no-i18n': true }, plan.skipped.join(', '))),
          again);
        skipped.hidden = false;
      } else {
        skipped.replaceChildren();
        skipped.hidden = true;
      }
    },
  };
}

const MODES: { id: InventoryMode; label: string }[] = [
  { id: 'write', label: 'The inventory file, written from this panel' },
  { id: 'existing', label: 'The inventory file already on the control node' },
  { id: 'inline', label: 'The command line (ad hoc, no inventory file)' },
];

/** Where a run's hosts come from. The same setting in both views. */
export function modeSelect(host: ExtensionHost, store: Store, changed: () => void): HTMLSelectElement {
  const sel = host.h('select', { 'aria-label': 'Hosts come from', title: 'Ad hoc lists the hosts on the command line, so nothing is written to the inventory file. Groups and group variables are left out then, and the command runs on the hosts picked.' },
    ...MODES.map((m) => host.h('option', { value: m.id }, m.label)));
  sel.value = store.state.invMode;
  sel.addEventListener('change', () => { store.state.invMode = sel.value as InventoryMode; store.save(); changed(); });
  return sel;
}

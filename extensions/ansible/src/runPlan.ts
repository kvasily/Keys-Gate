// The exact lines a run types into the terminal, built from the panel's state and what it knows
// about the control node in front. The previews show these lines and Run in Terminal types the
// same ones, so what you see is what runs. Pure, so testable.
import { fileArg, fingerprint, inlineHosts, setupLines, type NeededFile, type Place } from './controlNode';
import { inventoryIni } from './inventory';
import { adhocCommand, playbookCommand, playbookFile, shQuote, syntaxCheckCommand, type Playbook } from './playbooks';
import type { PanelState } from './state';

export interface Plan {
  lines: string[];
  /** What the panel will know once the lines are typed: keys of PanelState.known and their values. */
  learn: Record<string, string>;
  /** Files that are up to date on the control node, so they aren't written again. */
  skipped: string[];
  /** Things to say under the preview (English, translated by the view). */
  notes: string[];
}

/** A key of PanelState.known. */
export function knownKey(terminal: string, what: string): string {
  return `${terminal}\u0000${what}`;
}

/** The folder, as the panel knows it on this control node. */
export function placeFor(st: PanelState, terminal: string): Place {
  const folder = st.folder.trim() || '~/ansible';
  return {
    folder,
    exists: st.known[knownKey(terminal, folder)] === 'dir',
    inBashrc: bashrcPointsHere(st, terminal),
  };
}

/** ~/.bashrc on this control node points Ansible at the working folder's inventory file. */
export function bashrcPointsHere(st: PanelState, terminal: string): boolean {
  return st.known[knownKey(terminal, 'bashrc')] === bashrcValue(st.folder, st.run.inventory);
}

export function bashrcValue(folder: string, inventoryFile: string): string {
  return `${folder.trim() || '~/ansible'}\u0000${inventoryFile || 'inventory.ini'}`;
}

function fileKey(folder: string, file: string): string {
  return `${folder.replace(/\/+$/, '')}/${file}`;
}

function build(st: PanelState, terminal: string, files: { file: string; text: string; force?: boolean }[], usesFolder: boolean, command: string): Plan {
  const place = placeFor(st, terminal);
  const needed: NeededFile[] = files.map((f) => ({
    file: f.file,
    text: f.text,
    upToDate: !f.force && st.known[knownKey(terminal, fileKey(place.folder, f.file))] === fingerprint(f.text),
  }));
  const setup = setupLines(place, needed, usesFolder && !place.inBashrc);
  const learn: Record<string, string> = {};
  if (setup.length) learn[knownKey(terminal, place.folder)] = 'dir';
  for (const f of needed) if (!f.upToDate) learn[knownKey(terminal, fileKey(place.folder, f.file))] = fingerprint(f.text);
  return { lines: [...setup, command], learn, skipped: needed.filter((f) => f.upToDate).map((f) => f.file), notes: [] };
}

/** The inventory file to write before a run, when the panel writes it. */
function inventoryFiles(st: PanelState): { file: string; text: string }[] {
  return st.invMode === 'write' ? [{ file: st.run.inventory, text: inventoryIni(st.inv) }] : [];
}

/** -i for a run: the file, nothing when ~/.bashrc names it, or the hosts themselves. */
function inventoryArg(st: PanelState, place: Place, pattern: string): { inventory: string | null; user?: string; pattern: string; notes: string[] } {
  if (st.invMode === 'inline') {
    const ih = inlineHosts(st.inv, pattern);
    const notes: string[] = [];
    if (!ih.count) notes.push('There are no hosts to list: add some in the Inventory view.');
    if (ih.mixedUsers) notes.push('The hosts have different SSH users, and the command line can give only one: write the inventory file instead.');
    return { inventory: ih.list || ',', user: ih.user, pattern: 'all', notes };
  }
  return { inventory: place.inBashrc ? null : st.run.inventory, pattern, notes: [] };
}

/** Running one module (Inventory > Run a Module). */
export function adhocPlan(st: PanelState, terminal: string): Plan {
  const place = placeFor(st, terminal);
  const inv = inventoryArg(st, place, st.adhoc.pattern);
  const command = adhocCommand({ ...st.adhoc, pattern: inv.pattern, inventory: inv.inventory, user: inv.user });
  if (st.invMode === 'inline') return { lines: [command], learn: {}, skipped: [], notes: inv.notes };
  return { ...build(st, terminal, inventoryFiles(st), true, command), notes: inv.notes };
}

/** Writing the inventory file now and showing how Ansible reads it (Inventory > Write to Control Node). */
export function writeInventoryPlan(st: PanelState, terminal: string): Plan {
  const place = placeFor(st, terminal);
  const graph = ['ansible-inventory', ...(place.inBashrc ? [] : ['-i', shQuote(st.run.inventory)]), '--graph'].join(' ');
  return build(st, terminal, [{ file: st.run.inventory, text: inventoryIni(st.inv), force: true }], true, graph);
}

/** Running a playbook, or only checking it (`syntaxOnly`). */
export function playbookPlan(st: PanelState, terminal: string, book: Playbook, syntaxOnly = false): Plan {
  const place = placeFor(st, terminal);
  const file = playbookFile(book.name);
  const inv = inventoryArg(st, place, 'all');
  const arg = fileArg(place, file);
  const command = syntaxOnly
    ? syntaxCheckCommand(arg, inv.inventory)
    : playbookCommand(arg, { ...st.run, inventory: inv.inventory, user: inv.user });
  const plan = build(st, terminal, [...(st.invMode === 'inline' ? [] : inventoryFiles(st)), { file, text: book.text }], true, command);
  return { ...plan, notes: inv.notes };
}

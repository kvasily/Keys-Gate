import { addFolder, findNode, removeNode, upsertSession } from './tree';
import type { SessionConfig, SessionTree, TreeNode } from './types';

// Packet Tracer device lists, shared by the main process and the window: grouping for the
// device panel, and spotting devices renamed in Packet Tracer between two reads of the list.

export interface PtDevice {
  name: string;
  model: string;
  /** Packet Tracer's device type number (0 router, 1 switch, 8 PC...). */
  type: number;
  /** A stable id for the device that survives renames; empty when Packet Tracer gave none. */
  id: string;
}

/** Groups, in the order they show. Types are Packet Tracer's device type numbers. */
export const PT_GROUPS: { label: string; types: number[] }[] = [
  { label: 'Routers', types: [0, 11] },
  { label: 'Switches', types: [1, 16, 17] },
  { label: 'Firewalls', types: [27] },
  { label: 'Wireless', types: [7, 33, 41] },
  { label: 'PCs and servers', types: [8, 9, 18, 19] },
];

/** Splits devices into the panel's groups, leaving out devices with no command line. */
export function groupDevices<D extends Pick<PtDevice, 'type'>>(devices: D[]): { label: string; devices: D[] }[] {
  return PT_GROUPS.map((g) => ({ label: g.label, devices: devices.filter((d) => g.types.includes(d.type)) })).filter((g) => g.devices.length);
}

export interface PtRename { from: string; to: string; id: string }

/**
 * Devices whose name changed between two reads. Matched by id; for devices without one, a
 * single device gone and a single new one of the same model and type count as a rename.
 */
export function findRenames(before: PtDevice[], after: PtDevice[]): PtRename[] {
  const out: PtRename[] = [];
  const byId = new Map(before.filter((d) => d.id).map((d) => [d.id, d]));
  for (const d of after) {
    const old = d.id ? byId.get(d.id) : undefined;
    if (old && old.name !== d.name) out.push({ from: old.name, to: d.name, id: d.id });
  }
  const names = (l: PtDevice[]) => new Set(l.map((d) => d.name));
  const gone = before.filter((d) => !d.id && !names(after).has(d.name));
  const added = after.filter((d) => !d.id && !names(before).has(d.name));
  if (gone.length === 1 && added.length === 1 && gone[0].model === added[0].model && gone[0].type === added[0].type) {
    out.push({ from: gone[0].name, to: added[0].name, id: '' });
  }
  return out;
}

/** Packet Tracer refuses empty names; keep names on one line and of a sane length. */
export function cleanDeviceName(name: string): string | null {
  const n = name.replace(/[\r\n\t]+/g, ' ').trim();
  return n && n.length <= 64 ? n : null;
}

// ---------- the "Packet Tracer" folder in the session manager ----------

/** The folder's fixed id, so it is found again whatever the user renames it to. */
export const PT_FOLDER_ID = 'packet-tracer';

/**
 * Makes the session manager's Packet Tracer folder list the devices of the network open now:
 * adds a session for each new device, follows renames (by id, else by name) and drops sessions
 * of devices that are gone. Sessions the user moved out of the folder are left alone, and so are
 * their other settings. Returns whether anything changed, and whether the folder is new.
 */
export function syncPtFolder(
  tree: SessionTree,
  devices: PtDevice[],
  make: (d: PtDevice) => SessionConfig,
): { changed: boolean; created: boolean } {
  let folder = findNode(tree.root, PT_FOLDER_ID)?.node;
  let created = false;
  if (!folder || folder.type !== 'folder') {
    folder = addFolder(tree, tree.root.id, PT_FOLDER_ID, 'Packet Tracer');
    created = true;
  }
  const shown = groupDevices(devices).flatMap((g) => g.devices);
  const inFolder = folder.children.filter((c): c is Extract<TreeNode, { type: 'session' }> => c.type === 'session' && c.session.protocol === 'packettracer' && !!c.session.packetTracer);
  let changed = created;
  const used = new Set<string>();
  for (const d of shown) {
    const hit = inFolder.find((c) => !used.has(c.id) && (d.id && c.session.packetTracer!.id ? c.session.packetTracer!.id === d.id : c.session.packetTracer!.device === d.name));
    if (!hit) {
      const s = make(d);
      upsertSession(tree, folder.id, s);
      used.add(s.id);
      changed = true;
      continue;
    }
    used.add(hit.id);
    const s = hit.session;
    const pt = s.packetTracer!;
    if (pt.device !== d.name || (d.id && pt.id !== d.id)) {
      const next: SessionConfig = { ...s, packetTracer: { device: d.name, id: d.id || pt.id } };
      if (s.name === pt.device) next.name = d.name;
      upsertSession(tree, folder.id, next);
      changed = true;
    }
  }
  for (const c of inFolder) {
    if (!used.has(c.id)) { removeNode(tree, c.id); changed = true; }
  }
  return { changed, created };
}

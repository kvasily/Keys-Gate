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

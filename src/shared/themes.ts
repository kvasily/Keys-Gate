// Terminal color schemes (original palettes made for this project).

export interface ColorScheme {
  id: string;
  name: string;
  light?: boolean;
  background: string;
  foreground: string;
  cursor: string;
  selection: string;
  /** black, red, green, yellow, blue, magenta, cyan, white, then the 8 bright variants */
  ansi: string[];
  /** Font used by sessions that kept the default font. */
  fontFamily?: string;
}

/** The "LARP" scheme: green phosphor on black with an old-school monospace font. */
export const LARP_SCHEME_ID = 'larp';

export const SCHEMES: ColorScheme[] = [
  {
    id: 'slate', name: 'Slate (default)', background: '#1b1f24', foreground: '#d5dae1', cursor: '#2bb3a3', selection: '#2bb3a355',
    ansi: ['#1b1f24', '#e06c6c', '#4cc38a', '#e3b341', '#5aa2e8', '#c08add', '#2bb3a3', '#d5dae1',
      '#5c6673', '#f08a8a', '#6fdca6', '#f2cc6b', '#82bdf5', '#d6a9ee', '#5fd4c6', '#ffffff'],
  },
  {
    id: 'midnight', name: 'Midnight', background: '#0d1117', foreground: '#c9d4e3', cursor: '#7aa7ff', selection: '#7aa7ff40',
    ansi: ['#0d1117', '#ff6b6b', '#5ed39a', '#f5c451', '#6c9cff', '#b98cff', '#4fd1e0', '#c9d4e3',
      '#4a5568', '#ff8f8f', '#86e7b8', '#ffd97a', '#94b8ff', '#d0b0ff', '#7fe3ee', '#f4f7fb'],
  },
  {
    id: 'paper', name: 'Paper (light)', light: true, background: '#fbfaf7', foreground: '#2e3338', cursor: '#1f7a70', selection: '#1f7a7033',
    ansi: ['#2e3338', '#c0392b', '#2e8b57', '#b7791f', '#2b6cb0', '#8e44ad', '#1f7a70', '#d9d6cf',
      '#6b7280', '#e05a4b', '#38a169', '#d69e2e', '#4a8fd6', '#a569bd', '#2c9c8f', '#ffffff'],
  },
  {
    id: 'amber', name: 'Amber Phosphor', background: '#140d02', foreground: '#ffb340', cursor: '#ffcc66', selection: '#ffb34040',
    ansi: ['#140d02', '#ff7a3d', '#ffb340', '#ffcc66', '#e69a2e', '#ff9e5e', '#ffc04d', '#ffb340',
      '#7a5418', '#ff9966', '#ffc266', '#ffdd88', '#f0b050', '#ffb880', '#ffd070', '#ffe0a0'],
  },
  {
    id: 'green', name: 'Green Phosphor', background: '#03140a', foreground: '#39e27a', cursor: '#7dffae', selection: '#39e27a40',
    ansi: ['#03140a', '#5fd38a', '#39e27a', '#8af0a8', '#2fbf66', '#6ce59a', '#4ff0a0', '#39e27a',
      '#1e6b3c', '#7de0a2', '#6dff9e', '#b0ffc8', '#4ddf88', '#94f2b8', '#88ffc4', '#c8ffdc'],
  },
  {
    id: 'contrast', name: 'High Contrast', background: '#000000', foreground: '#ffffff', cursor: '#ffff00', selection: '#ffffff55',
    ansi: ['#000000', '#ff5555', '#55ff55', '#ffff55', '#5599ff', '#ff55ff', '#55ffff', '#e5e5e5',
      '#808080', '#ff8080', '#80ff80', '#ffff80', '#80b3ff', '#ff80ff', '#80ffff', '#ffffff'],
  },
  {
    id: LARP_SCHEME_ID, name: 'LARP', background: '#000000', foreground: '#00ff41', cursor: '#00ff41', selection: '#00ff4140',
    fontFamily: '"Lucida Console", "Courier New", "Liberation Mono", "DejaVu Sans Mono", monospace',
    ansi: ['#000000', '#00b32c', '#00ff41', '#7dff9b', '#008f11', '#39ff14', '#00d936', '#b3ffc4',
      '#0d3b14', '#22ff55', '#66ff80', '#adffbe', '#1fbf3a', '#7cff5c', '#4dff74', '#e6ffeb'],
  },
];

export function schemeById(id: string | undefined): ColorScheme {
  return SCHEMES.find((s) => s.id === id) ?? customSchemes.find((s) => s.id === id) ?? SCHEMES[0];
}

const ANSI_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const;

/** Converts a scheme to an xterm.js ITheme object. */
export function toXtermTheme(s: ColorScheme): Record<string, string> {
  const t: Record<string, string> = {
    background: s.background, foreground: s.foreground, cursor: s.cursor, cursorAccent: s.background, selectionBackground: s.selection,
  };
  ANSI_KEYS.forEach((k, i) => {
    t[k] = s.ansi[i];
    t[`bright${k[0].toUpperCase()}${k.slice(1)}`] = s.ansi[i + 8];
  });
  return t;
}

// ---------- custom schemes ----------

/** Names of the 8 ANSI colors, in palette order (the bright ones follow in the same order). */
export const ANSI_NAMES = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

let customSchemes: ColorScheme[] = [];

/** Schemes the user made (from settings). Built-in ids can't be replaced. */
export function setCustomSchemes(list: ColorScheme[]): void {
  customSchemes = list.filter((s) => !SCHEMES.some((b) => b.id === s.id));
}

export function allSchemes(): ColorScheme[] {
  return [...SCHEMES, ...customSchemes];
}

/** Is there a scheme with this id (built in, or made by the user and not deleted)? */
export function hasScheme(id: string | undefined): boolean {
  return !!id && allSchemes().some((s) => s.id === id);
}

export function isBuiltinScheme(id: string): boolean {
  return SCHEMES.some((s) => s.id === id);
}

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** Keeps only well-formed schemes, so a hand-edited settings file can't break the terminal. */
export function normaliseSchemes(raw: unknown): ColorScheme[] {
  if (!Array.isArray(raw)) return [];
  const out: ColorScheme[] = [];
  for (const r of raw as Partial<ColorScheme>[]) {
    if (!r || typeof r.id !== 'string' || !r.id || isBuiltinScheme(r.id) || out.some((s) => s.id === r.id)) continue;
    const colors = [r.background, r.foreground, r.cursor, r.selection];
    if (!colors.every((c) => typeof c === 'string' && HEX.test(c))) continue;
    if (!Array.isArray(r.ansi) || r.ansi.length !== 16 || !r.ansi.every((c) => typeof c === 'string' && HEX.test(c))) continue;
    out.push({
      id: r.id, name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Custom', light: r.light === true,
      background: r.background!, foreground: r.foreground!, cursor: r.cursor!, selection: r.selection!, ansi: [...r.ansi],
      ...(typeof r.fontFamily === 'string' && r.fontFamily.trim() ? { fontFamily: r.fontFamily.trim() } : {}),
    });
  }
  return out;
}

/** A new custom scheme copied from another one, with an unused id. */
export function copyScheme(base: ColorScheme, name: string, taken: string[]): ColorScheme {
  let n = 1;
  while (taken.includes(`custom-${n}`)) n++;
  return { ...base, id: `custom-${n}`, name, ansi: [...base.ansi] };
}

/** Splits #rrggbbaa into a color for <input type=color> and an opacity from 0 to 1. */
export function splitAlpha(color: string): { rgb: string; alpha: number } {
  const c = color.toLowerCase();
  return c.length === 9 ? { rgb: c.slice(0, 7), alpha: parseInt(c.slice(7), 16) / 255 } : { rgb: c.slice(0, 7), alpha: 1 };
}

export function joinAlpha(rgb: string, alpha: number): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return a === 255 ? rgb.toLowerCase() : `${rgb.toLowerCase()}${a.toString(16).padStart(2, '0')}`;
}

/** True when a background is light enough that the app should treat the scheme as light. */
export function isLightColor(rgb: string): boolean {
  const n = parseInt(rgb.slice(1, 7), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150;
}

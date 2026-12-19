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
  /**
   * Colors to use instead while the app is in light mode, so one scheme follows the user's
   * light or dark choice (built-in schemes only).
   */
  lightVersion?: SchemeColors;
  /** A color key shown under the terminal: what each color usually marks (built-in schemes only). */
  legend?: LegendEntry[];
}

export type SchemeColors = Pick<ColorScheme, 'background' | 'foreground' | 'cursor' | 'selection' | 'ansi'>;

export interface LegendEntry {
  /** 0-15 for a palette color, or one of the scheme's own colors. */
  color: number | 'foreground' | 'cursor' | 'selection';
  /** A word or two, shown beside the swatch. */
  label: string;
  /** A sentence that says where the color shows up, shown on hover. */
  tip: string;
}

/** The "LARP" scheme: green phosphor on black with an old-school monospace font. */
export const LARP_SCHEME_ID = 'larp';

/**
 * The "Terminal Guide" scheme for people new to the command line: every common part of a shell
 * prompt and of a file listing gets its own clearly different color, the cursor stands out, and a
 * color key under the terminal says what each color means. It has a dark and a light version and
 * follows the app's mode. The Linux extension offers it as the "new to Linux" look.
 */
export const GUIDE_SCHEME_ID = 'guide';

/** What the Terminal Guide colors mean. Shells and ls color things this way by default on most Linux systems. */
export const GUIDE_LEGEND: LegendEntry[] = [
  { color: 10, label: 'You@computer', tip: 'Green: in the prompt, your user name and the computer you are on. In file lists, programs you can run.' },
  { color: 12, label: 'Folders', tip: 'Blue: in the prompt, the folder you are in. In file lists, folders.' },
  { color: 'foreground', label: 'Text and files', tip: 'The plain text color: what you type, what commands print, and ordinary files.' },
  { color: 14, label: 'Links', tip: 'Cyan: links (shortcuts that point to another file or folder).' },
  { color: 9, label: 'Archives, errors', tip: 'Red: compressed files such as .zip and .tar.gz, and many error messages.' },
  { color: 13, label: 'Pictures, media', tip: 'Purple: pictures, sound and video files. Some prompts also show the shell name in purple.' },
  { color: 11, label: 'Devices, warnings', tip: 'Yellow: devices and other special files, warnings, and in some prompts the folder you are in.' },
  { color: 'cursor', label: 'Cursor', tip: 'The cursor: where the next thing you type will appear.' },
  { color: 'selection', label: 'Selected', tip: 'Text you have selected with the mouse, ready to copy.' },
];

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
    id: GUIDE_SCHEME_ID, name: 'Terminal Guide (new users)', background: '#14181e', foreground: '#e8ebf0', cursor: '#ffd400', selection: '#3d7fff66',
    ansi: ['#14181e', '#ff6464', '#5fdc7f', '#ffd75e', '#5ca8ff', '#df7dff', '#3fdede', '#d6dbe3',
      '#7f8998', '#ff8c8c', '#7cf29a', '#ffe48a', '#84bfff', '#eaa2ff', '#74f0f0', '#ffffff'],
    lightVersion: {
      background: '#fdfdfb', foreground: '#1b2129', cursor: '#e25a00', selection: '#2f6fe040',
      ansi: ['#1b2129', '#c62828', '#16803a', '#946400', '#1d5fd0', '#9a29b6', '#00808c', '#7d8591',
        '#5b6470', '#d93636', '#11873a', '#9e6b00', '#1a5bd6', '#a32ec0', '#007f8a', '#3d444e'],
    },
    legend: GUIDE_LEGEND,
  },
  {
    id: 'harbor', name: 'Harbor', background: '#0f1a24', foreground: '#cfe1e8', cursor: '#f0a35e', selection: '#4d93b04d',
    ansi: ['#0f1a24', '#e8716a', '#6cc7a0', '#e9c46a', '#5c9fd6', '#b591d9', '#4cc2c9', '#cfe1e8',
      '#4f6475', '#f2918b', '#8ddbb8', '#f2d68f', '#85bae6', '#cdb0ea', '#79d7dd', '#f3f8fa'],
  },
  {
    id: 'ember', name: 'Ember', background: '#1d1512', foreground: '#f0dccb', cursor: '#ff8a3d', selection: '#ff8a3d40',
    ansi: ['#1d1512', '#ef6a5a', '#a7c96b', '#f2b449', '#7aa2d8', '#d48bb5', '#6dc2b0', '#f0dccb',
      '#6e5a4e', '#f68a7c', '#bfdc8a', '#f7c873', '#9bbbe6', '#e3a9cb', '#8dd6c6', '#fff4ea'],
  },
  {
    id: 'dusk', name: 'Dusk', background: '#1a1626', foreground: '#ddd6f0', cursor: '#ff7eb6', selection: '#9d86e94d',
    ansi: ['#1a1626', '#f2708a', '#7fd6a0', '#f0c674', '#7d9cf0', '#bb8cf2', '#6fd0e0', '#ddd6f0',
      '#5d5478', '#f68fa5', '#9be6b7', '#f6d697', '#9db5f6', '#cfabf7', '#93e0ec', '#f8f5ff'],
  },
  {
    id: 'meadow', name: 'Meadow (light)', light: true, background: '#f4f8f1', foreground: '#24302a', cursor: '#2f8f4e', selection: '#2f8f4e33',
    ansi: ['#24302a', '#b8402f', '#2f8045', '#977000', '#2d63a8', '#8b4aa8', '#16808a', '#cfd8cc',
      '#66756c', '#cf5a47', '#3c9a56', '#b08a1a', '#4a80c4', '#a565c2', '#2a99a3', '#ffffff'],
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

/** The colors to draw a scheme with: its light version while the app is light, if it has one. */
export function forMode(s: ColorScheme, appLight: boolean): ColorScheme {
  if (!appLight || !s.lightVersion) return s;
  return { ...s, ...s.lightVersion, ansi: [...s.lightVersion.ansi], light: true };
}

/** The color a color-key entry stands for, in the colors being drawn. */
export function legendColor(s: ColorScheme, e: LegendEntry): string {
  return typeof e.color === 'number' ? s.ansi[e.color] : s[e.color];
}

// ---------- brightness ----------

export const MIN_BRIGHTNESS = 50;
export const MAX_BRIGHTNESS = 150;

/** A brightness setting in percent, kept within the allowed range; anything else is 100. */
export function clampBrightness(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 100;
  return Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, n));
}

/** The CSS filter for a brightness in percent; none at 100 so nothing extra is drawn. */
export function brightnessFilter(percent: number): string {
  const p = clampBrightness(percent);
  return p === 100 ? 'none' : `brightness(${p / 100})`;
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
  const { lightVersion: _light, legend: _legend, ...rest } = base;
  return { ...rest, id: `custom-${n}`, name, ansi: [...base.ansi] };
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

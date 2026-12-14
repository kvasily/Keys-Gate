// Where settings live: the normal per-user folder, a folder named on the command line or in
// KEYSGATE_DATA_DIR, or (portable mode) a "data" folder next to the program. Pure, so testable.

export interface DataDirInput {
  argv: string[];
  env: Record<string, string | undefined>;
  /** Folder that holds the program (for a packaged app, next to the .exe or the AppImage). */
  exeDir: string;
  exists: (path: string) => boolean;
  join: (...parts: string[]) => string;
  resolve: (path: string) => string;
}

export interface DataDirChoice {
  dir: string;
  reason: 'command-line' | 'environment' | 'portable';
}

/** Files that turn on portable mode when placed next to the program. */
export const PORTABLE_MARKERS = ['portable', 'portable.txt'];

export function chooseDataDir(input: DataDirInput): DataDirChoice | null {
  for (const a of input.argv) {
    const m = /^--data-dir=(.+)$/.exec(a);
    if (m) return { dir: input.resolve(m[1]), reason: 'command-line' };
  }
  const env = input.env.KEYSGATE_DATA_DIR?.trim();
  if (env) return { dir: input.resolve(env), reason: 'environment' };
  if (PORTABLE_MARKERS.some((f) => input.exists(input.join(input.exeDir, f)))) {
    return { dir: input.join(input.exeDir, 'data'), reason: 'portable' };
  }
  return null;
}

export interface LegacyDirFs {
  exists: (path: string) => boolean;
  rename: (from: string, to: string) => void;
  copy: (from: string, to: string) => void;
}

/**
 * Returns the settings folder to use, moving the folder of an install from before the app was
 * renamed into place first when the new one doesn't exist yet. Falls back to copying when the
 * folder can't be moved (for example, another program holds a file open).
 */
export function adoptLegacyDataDir(legacy: string, current: string, fs: LegacyDirFs): string {
  if (fs.exists(current) || !fs.exists(legacy)) return current;
  try {
    fs.rename(legacy, current);
  } catch {
    try { fs.copy(legacy, current); } catch { /* start fresh */ }
  }
  return current;
}

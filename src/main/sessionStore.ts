// Persists the session tree as JSON in the user data folder, writing atomically.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { emptyTree, parseTree } from '../shared/tree';
import type { SessionTree } from '../shared/types';

export class SessionStore {
  /** Modification time of the unreadable file already copied aside. */
  private keptCorrupt: number | null = null;

  constructor(private readonly file: string) {}

  load(): SessionTree {
    if (!existsSync(this.file)) return emptyTree();
    try {
      return parseTree(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (err) {
      // Keep the unreadable file for the user rather than overwriting it silently: one copy for
      // each version of it, although the tree is loaded again on almost every action.
      const stamp = statSync(this.file).mtimeMs;
      if (this.keptCorrupt !== stamp) {
        this.keptCorrupt = stamp;
        copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        console.error('Session file unreadable, starting empty:', err);
      }
      return emptyTree();
    }
  }

  save(tree: SessionTree): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(tree, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

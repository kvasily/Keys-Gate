import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normaliseSettings, type AppSettings } from '../shared/productivity';
import { parseLogins } from '../shared/logins';
import { parseWorkspaces, type Workspace } from '../shared/terminalPrefs';

export class SettingsStore {
  constructor(private readonly file: string) {}

  load(): AppSettings {
    try {
      return normaliseSettings(existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : null);
    } catch {
      return normaliseSettings(null);
    }
  }

  save(settings: AppSettings): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(normaliseSettings(settings), null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** Saved logins, in their own file so settings exports never include them. */
export class LoginStore {
  constructor(private readonly file: string) {}

  load(): import('../shared/logins').SavedLogin[] {
    try {
      return parseLogins(existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : []);
    } catch {
      return [];
    }
  }

  save(logins: import('../shared/logins').SavedLogin[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(parseLogins(logins), null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** Named sets of open tabs. */
export class WorkspaceStore {
  constructor(private readonly file: string) {}

  load(): Workspace[] {
    try {
      return parseWorkspaces(existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : []);
    } catch {
      return [];
    }
  }

  save(list: Workspace[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(parseWorkspaces(list), null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

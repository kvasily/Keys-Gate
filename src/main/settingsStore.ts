import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { normaliseSettings, type AppSettings } from '../shared/productivity';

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

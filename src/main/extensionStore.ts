// Installed extensions: one .kgext file each in the extensions folder of the settings folder,
// named after the extension's id. Free of Electron so it can be unit-tested.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION_FILE_EXT, parseExtension, type ExtensionManifest, type ExtensionPackage } from '../shared/extensions';

export class ExtensionStore {
  constructor(private readonly dir: string) {}

  private file(id: string): string {
    return join(this.dir, `${id}.${EXTENSION_FILE_EXT}`);
  }

  /** Every installed extension that still reads correctly, sorted by name. */
  list(): ExtensionPackage[] {
    if (!existsSync(this.dir)) return [];
    const out: ExtensionPackage[] = [];
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith(`.${EXTENSION_FILE_EXT}`)) continue;
      try {
        const r = parseExtension(readFileSync(join(this.dir, f), 'utf8'));
        if (r.ok && `${r.pkg.manifest.id}.${EXTENSION_FILE_EXT}` === f) out.push(r.pkg);
      } catch { /* unreadable: leave it out */ }
    }
    return out.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  get(id: string): ExtensionPackage | undefined {
    return this.list().find((p) => p.manifest.id === id);
  }

  /** Saves a package (replacing an older copy of the same extension). Returns what it replaced. */
  install(pkg: ExtensionPackage): { replaced?: ExtensionManifest } {
    const replaced = this.get(pkg.manifest.id)?.manifest;
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.file(pkg.manifest.id), JSON.stringify(pkg));
    return { replaced };
  }

  remove(id: string): boolean {
    const f = this.file(id);
    if (!existsSync(f)) return false;
    rmSync(f);
    return true;
  }
}

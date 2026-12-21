// Extensions: optional add-ons kept out of the base app and installed from a .kgext file
// (Tools > Extensions). A .kgext file is JSON: a manifest, the extension's script and its
// optional style sheet and translations. The script runs in the app window and gets the host API
// described in shared/extensionApi.ts. See docs/extensions.md. Pure, so testable.
import { isAccelerator } from './customMenu';

export const EXTENSION_FILE_EXT = 'kgext';
/** The host API version this app offers. An extension asks for the one it was built against. */
export const EXTENSION_API_VERSION = 4;
const MAX_SCRIPT = 4 * 1024 * 1024;

/** Where an extension's command appears. "own" is a top-level menu named after the extension. */
export type ExtensionMenu = 'own' | 'edit' | 'tools' | 'help';

export interface ExtensionCommand {
  /** Unique inside the extension. */
  id: string;
  /** Menu label, in English; translated with the extension's catalog. */
  label: string;
  /** What it does, shown as the menu tooltip and in Search Help. */
  description?: string;
  menu?: ExtensionMenu;
  accelerator?: string;
  /** Also offered on the terminal's right-click menu. */
  terminalMenu?: boolean;
}

export interface ExtensionManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  /** The host API version the extension needs. */
  apiVersion: number;
  /** Label of the extension's own menu (commands with menu "own"). Defaults to the name. */
  menuLabel?: string;
  commands: ExtensionCommand[];
}

export interface ExtensionPackage {
  format: 1;
  manifest: ExtensionManifest;
  /** The bundled script (a classic script, run once when the window loads). */
  script: string;
  style?: string;
  /** Translations keyed by language, then by the English text. */
  locales?: Record<string, Record<string, string>>;
}

/** What the window and the Extensions dialog are told about an installed extension. */
/** A file chosen for installing, read and checked but not installed yet. */
export interface StagedExtension {
  /** The file's name, for showing. */
  file: string;
  /** Set when the file is a valid extension: pass it to installExtension. */
  token?: string;
  manifest?: ExtensionManifest;
  /** Version already installed under the same id, if any. */
  installed?: string;
  /** Why the file can't be installed. */
  error?: string;
}

export interface InstalledExtension {
  manifest: ExtensionManifest;
  /** Loaded this session (installed before start-up or since, and not blocked). */
  enabled: boolean;
  locales: Record<string, Record<string, string>>;
  hasStyle: boolean;
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MENUS: ExtensionMenu[] = ['own', 'edit', 'tools', 'help'];

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

/** Reads a .kgext file. Anything malformed is refused with a reason a person can act on. */
export function parseExtension(text: string): { ok: true; pkg: ExtensionPackage } | { ok: false; error: string } {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: 'This is not an extension file.' }; }
  if (!raw || typeof raw !== 'object' || raw.format !== 1) return { ok: false, error: 'This is not an extension file, or it needs a newer version of the app.' };
  const m = (raw.manifest ?? {}) as Record<string, unknown>;
  const id = typeof m.id === 'string' && ID.test(m.id) ? m.id : undefined;
  const name = str(m.name, 60);
  const version = typeof m.version === 'string' && /^\d+\.\d+\.\d+([-+][\w.-]+)?$/.test(m.version) ? m.version : undefined;
  if (!id || !name || !version) return { ok: false, error: 'The extension has no valid id, name or version.' };
  const apiVersion = typeof m.apiVersion === 'number' ? m.apiVersion : NaN;
  if (!(apiVersion >= 1)) return { ok: false, error: 'The extension does not say which app version it is for.' };
  if (apiVersion > EXTENSION_API_VERSION) return { ok: false, error: `"${name}" needs a newer version of the app. Update the app, then install it again.` };
  if (typeof raw.script !== 'string' || !raw.script.trim()) return { ok: false, error: 'The extension has no script.' };
  if (raw.script.length > MAX_SCRIPT) return { ok: false, error: 'The extension is too large.' };

  const commands: ExtensionCommand[] = [];
  for (const c of Array.isArray(m.commands) ? m.commands : []) {
    const cmd = (c ?? {}) as Record<string, unknown>;
    const cid = typeof cmd.id === 'string' && ID.test(cmd.id) ? cmd.id : undefined;
    const label = str(cmd.label, 60);
    if (!cid || !label || commands.some((x) => x.id === cid)) return { ok: false, error: 'The extension lists a command without a valid id or label.' };
    commands.push({
      id: cid, label,
      description: str(cmd.description, 300),
      menu: MENUS.includes(cmd.menu as ExtensionMenu) ? (cmd.menu as ExtensionMenu) : 'own',
      accelerator: typeof cmd.accelerator === 'string' && isAccelerator(cmd.accelerator) ? cmd.accelerator : undefined,
      terminalMenu: cmd.terminalMenu === true,
    });
  }

  const locales: Record<string, Record<string, string>> = {};
  if (raw.locales && typeof raw.locales === 'object') {
    for (const [lang, cat] of Object.entries(raw.locales as Record<string, unknown>)) {
      if (!/^[a-z]{2}$/.test(lang) || !cat || typeof cat !== 'object') continue;
      locales[lang] = Object.fromEntries(Object.entries(cat as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));
    }
  }
  return {
    ok: true,
    pkg: {
      format: 1,
      manifest: { id, name, version, description: str(m.description, 500) ?? '', author: str(m.author, 100), apiVersion, menuLabel: str(m.menuLabel, 40), commands },
      script: raw.script,
      style: typeof raw.style === 'string' ? raw.style : undefined,
      locales,
    },
  };
}

/** Check for Updates found newer versions of installed extensions: the window asks which to install. */
export interface ExtensionUpdateOffer {
  /** A new version of the app was offered in the same check. */
  appOffered: boolean;
  /** Found by the check at start-up rather than Check for Updates, so the question can offer to stop asking. */
  automatic?: boolean;
  updates: { id: string; name: string; installed: string; available: string }[];
  /** Extensions (by name) whose newer version needs a newer app. */
  needApp: string[];
}

/** The id a menu click or Search Help uses for an extension command. */
export function extensionCommandKey(extId: string, commandId: string): string {
  return `${extId}/${commandId}`;
}

/** Compares dotted versions ("1.2.10" > "1.2.9"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[-+]/)[0].split('.').map(Number);
  const pb = b.split(/[-+]/)[0].split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** Adds newly chosen files to the waiting list: a later file for the same extension replaces the earlier one. */
export function mergeStaged(list: StagedExtension[], added: StagedExtension[]): { list: StagedExtension[]; dropped: string[] } {
  const out = [...list];
  const dropped: string[] = [];
  for (const a of added) {
    const id = a.manifest?.id;
    const at = id ? out.findIndex((x) => x.manifest?.id === id) : out.findIndex((x) => !x.token && x.file === a.file && x.error === a.error);
    if (at >= 0) {
      if (out[at].token) dropped.push(out[at].token as string);
      out[at] = a;
    } else out.push(a);
  }
  return { list: out, dropped };
}

/**
 * Values extensions share with each other (host.share / host.onShared), by topic. A listener gets
 * what was shared before it started listening as well as what comes later, so the order in which
 * extensions load does not matter.
 */
export class SharedTopics {
  private readonly values = new Map<string, { value: unknown; from: string }[]>();
  private readonly listeners = new Map<string, ((value: unknown, from: string) => void)[]>();

  share(topic: string, value: unknown, from: string): void {
    const list = this.values.get(topic) ?? [];
    list.push({ value, from });
    this.values.set(topic, list);
    for (const fn of this.listeners.get(topic) ?? []) this.deliver(fn, value, from);
  }

  listen(topic: string, fn: (value: unknown, from: string) => void): void {
    const list = this.listeners.get(topic) ?? [];
    list.push(fn);
    this.listeners.set(topic, list);
    for (const v of this.values.get(topic) ?? []) this.deliver(fn, v.value, v.from);
  }

  private deliver(fn: (value: unknown, from: string) => void, value: unknown, from: string): void {
    try { fn(value, from); } catch { /* one extension's listener must not break the one sharing */ }
  }
}

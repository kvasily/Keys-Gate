// Loads installed extensions into the window and gives each the host API (shared/extensionApi.ts).
// An extension's script is served by main from kgext://<id>/main.js and calls
// window.keysGateExtensions.register(id, activate) once; commands from the menu arrive here.
import type { ExtensionHost, HelpProvider, NoteKind, SavedSessionInfo, SidePanel, TerminalView } from '../shared/extensionApi';
import { EXTENSION_API_VERSION, SharedTopics, extensionCommandKey, type ExtensionCommand, type InstalledExtension } from '../shared/extensions';
import { addTranslations } from '../shared/i18n';
import { modal } from './dialogs';
import { h } from './dom';
import { currentLanguage, tr } from './localize';
import type { SideDock } from './sideDock';
import type { SessionConfig } from '../shared/types';
import type { TerminalTab } from './terminalTab';

interface Loaded {
  info: InstalledExtension;
  commands: Map<string, () => void>;
  help: HelpProvider[];
  terminalWatchers: ((t: TerminalView | null) => void)[];
  noteKinds: Map<string, NoteKind>;
}

/** A kind of note offered by a loaded extension, keyed "<extension id>/<kind id>". */
export interface OfferedNoteKind {
  key: string;
  extensionName: string;
  kind: NoteKind;
}

const views = new WeakMap<TerminalTab, TerminalView>();
let nextView = 1;

function viewOf(t: TerminalTab): TerminalView {
  let v = views.get(t);
  if (!v) {
    const id = `t${nextView++}`;
    v = {
      id,
      get title() { return t.displayTitle; },
      get connected() { return t.status === 'connected'; },
      cursorLine: () => t.cursorLineText(),
      selection: () => t.selectionText(),
      screenLines: () => t.screenLines(),
      send: (text) => t.send(text),
      focus: () => t.term.focus(),
      overlay: () => t.overlay(),
      markLines: (rows) => t.markLines(rows),
      onOutput: (fn) => t.onOutput(fn),
    };
    views.set(t, v);
  }
  return v;
}

export class ExtensionManager {
  private readonly loaded = new Map<string, Loaded>();
  private readonly topics = new SharedTopics();
  private onError: (message: string) => void = () => {};
  private noteKindWatchers: (() => void)[] = [];

  constructor(private readonly activeTerminal: () => TerminalTab | null, private readonly dock: SideDock, private readonly sessions: () => SessionConfig[] = () => []) {
    window.keysGateExtensions = {
      register: (id, activate) => {
        const ext = this.loaded.get(id);
        if (!ext) return; // only extensions this window asked for
        try { activate(this.hostFor(ext)); } catch (e) { this.onError(`${ext.info.manifest.name}: ${(e as Error).message}`); }
      },
    };
  }

  setErrorHandler(fn: (message: string) => void): void {
    this.onError = fn;
  }

  private hostFor(ext: Loaded): ExtensionHost {
    const prefix = `ext:${ext.info.manifest.id}:`;
    return {
      apiVersion: EXTENSION_API_VERSION,
      language: currentLanguage(),
      tr,
      h,
      modal,
      onCommand: (id, fn) => void ext.commands.set(id, fn),
      addHelpProvider: (p) => void ext.help.push(p),
      activeTerminal: () => { const t = this.activeTerminal(); return t ? viewOf(t) : null; },
      onTerminalUpdate: (fn) => void ext.terminalWatchers.push(fn),
      panel: (title) => this.panelFor(ext, title),
      share: (topic, value) => this.topics.share(String(topic), value, ext.info.manifest.id),
      onShared: (topic, fn) => this.topics.listen(String(topic), fn),
      addNoteKind: (kind) => {
        if (!kind || !/^[A-Za-z0-9._-]{1,40}$/.test(String(kind.id)) || !Array.isArray(kind.actions)) throw new Error('addNoteKind: the kind needs an id (letters, digits, ".", "_", "-") and a list of actions.');
        ext.noteKinds.set(kind.id, kind);
        for (const fn of this.noteKindWatchers) fn();
      },
      savedSessions: () => this.sessions().map((s): SavedSessionInfo => ({ name: s.name, protocol: s.protocol, host: s.host, port: s.port, username: s.username ?? '' })),
      storage: {
        get: <T>(key: string, fallback: T): T => {
          try { const v = localStorage.getItem(prefix + key); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; }
        },
        set: (key, value) => localStorage.setItem(prefix + key, JSON.stringify(value)),
      },
    };
  }

  private panelFor(ext: Loaded, title: string): SidePanel {
    const key = ext.info.manifest.id;
    const dock = this.dock;
    const { body } = dock.add(key, title);
    return {
      body,
      get visible() { return dock.isVisible(key); },
      show: () => dock.show(key),
      hide: () => dock.close(key),
      toggle: () => dock.toggle(key),
      setTitle: (t) => dock.setTitle(key, t),
      onVisibilityChange: (fn) => dock.onVisibility(key, fn),
    };
  }

  /** Loads one extension's translations, style sheet and script. */
  load(info: InstalledExtension): void {
    const id = info.manifest.id;
    if (this.loaded.has(id) || !info.enabled) return;
    this.loaded.set(id, { info, commands: new Map(), help: [], terminalWatchers: [], noteKinds: new Map() });
    for (const [lang, cat] of Object.entries(info.locales)) addTranslations(lang, cat);
    if (info.hasStyle) document.head.append(h('link', { rel: 'stylesheet', href: `kgext://${id}/style.css` }));
    const script = h('script', { src: `kgext://${id}/main.js` });
    script.addEventListener('error', () => this.onError(`${info.manifest.name}: the extension could not be loaded.`));
    document.head.append(script);
  }

  /** Runs a command picked from the menu ("extension-id/command-id"). */
  run(key: string): void {
    const [id, cmd] = key.split('/');
    const ext = this.loaded.get(id);
    const fn = ext?.commands.get(cmd);
    if (!ext || !fn) return;
    try { fn(); } catch (e) { this.onError(`${ext.info.manifest.name}: ${(e as Error).message}`); }
  }

  /** Commands to add to the terminal's right-click menu. */
  terminalMenuEntries(): { label: string; run: () => void }[] {
    const out: { label: string; run: () => void }[] = [];
    for (const [id, ext] of this.loaded) {
      ext.info.manifest.commands.filter((c: ExtensionCommand) => c.terminalMenu && ext.commands.has(c.id))
        .forEach((c) => out.push({ label: c.label, run: () => this.run(extensionCommandKey(id, c.id)) }));
    }
    return out;
  }

  /** Kinds of note the loaded extensions offer. */
  noteKinds(): OfferedNoteKind[] {
    return [...this.loaded.entries()].flatMap(([id, ext]) => [...ext.noteKinds.values()].map((kind) => ({ key: `${id}/${kind.id}`, extensionName: ext.info.manifest.name, kind })));
  }

  /** Calls `fn` when an extension offers a kind of note (they load after the window). */
  onNoteKindsChanged(fn: () => void): void {
    this.noteKindWatchers.push(fn);
  }

  /** Name of an installed extension, for "needs the … extension". */
  extensionName(id: string): string | undefined {
    return this.loaded.get(id)?.info.manifest.name;
  }

  /** Reports an error from an extension's code. */
  reportError(extensionId: string, e: unknown): void {
    const name = this.loaded.get(extensionId)?.info.manifest.name ?? extensionId;
    this.onError(`${name}: ${(e as Error)?.message ?? String(e)}`);
  }

  helpProviders(): HelpProvider[] {
    return [...this.loaded.values()].flatMap((e) => e.help);
  }

  /** Tells extensions which terminal is in front, or that its screen changed. */
  terminalChanged(t: TerminalTab | null): void {
    const v = t ? viewOf(t) : null;
    for (const ext of this.loaded.values()) {
      for (const fn of ext.terminalWatchers) {
        try { fn(v); } catch { /* an extension's watcher must not break the terminal */ }
      }
    }
  }
}

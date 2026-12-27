// The API the app hands to an extension's script. Extensions import these types only (they are
// bundled separately and get the real objects at run time): keep this file free of code, and
// bump EXTENSION_API_VERSION in shared/extensions.ts when something is removed or changed.
// Documented in docs/extensions.md.

/** Builds an element: h('div', { class: 'x', onclick: fn }, 'text', child). */
export type ElementBuilder = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | boolean | EventListener | undefined>,
  ...children: (Node | string | null | undefined | false)[]
) => HTMLElementTagNameMap[K];

/** Shows a dialog built by `build`; resolves with what `done` was called with (or `cancelValue` on Esc). */
export type ModalFn = <T>(build: (done: (v: T) => void) => HTMLElement[], cancelValue: T) => Promise<T>;

/** A terminal tab, as an extension sees it. */
export interface TerminalView {
  /** Stays the same for the life of the tab. */
  readonly id: string;
  /** Session name shown on the tab (user data: never translate it). */
  readonly title: string;
  readonly connected: boolean;
  /** The text of the line the cursor is on. */
  cursorLine(): string;
  /** The selected text, or ''. */
  selection(): string;
  /** The lines on screen now, top to bottom, trailing blank lines dropped. */
  screenLines(): string[];
  /** Sends text as if typed. False when not connected or the tab is locked. */
  send(text: string): boolean;
  focus(): void;
  /**
   * A layer over the top right of the terminal for small controls such as a badge. Created on
   * first use; the extension owns its contents.
   */
  overlay(): HTMLElement;
  /**
   * Highlights rows of the screen (0 is the top row, as in screenLines()), for example while the
   * pointer is over a panel row that explains them. Null removes the highlight. (API 2)
   */
  markLines(rows: { from: number; to: number } | null): void;
  /**
   * Calls `fn` with the text the host sends from now on, as it arrives (decoded, escape sequences
   * and all), for reading a command's whole output even when it scrolls off the screen. Returns a
   * function that stops it. (API 3)
   */
  onOutput(fn: (text: string) => void): () => void;
}

/** A panel in the side dock, to the right of the terminals. (API 2) */
export interface SidePanel {
  /** The extension owns its contents. It fills the dock below the dock's tabs. */
  readonly body: HTMLElement;
  readonly visible: boolean;
  show(): void;
  hide(): void;
  toggle(): void;
  setTitle(title: string): void;
  /** Called when the panel is shown or hidden, by the extension or by the user. */
  onVisibilityChange(fn: (visible: boolean) => void): void;
}

export interface HelpEntry {
  title: string;
  /** Shown under the title. */
  text?: string;
  /** Shown in a code font, never translated. */
  code?: string;
  run(): void;
}

export interface HelpProvider {
  /** The heading in Help > Search Help, such as "Cisco IOS commands". */
  heading: string;
  search(query: string): HelpEntry[];
}

/** A saved session, as an extension sees it: where it connects, never its password or keys. (API 4) */
export interface SavedSessionInfo {
  /** Session name (user data: never translate it). */
  name: string;
  /** "ssh2", "telnet", "serial" and so on. */
  protocol: string;
  host: string;
  port: number;
  /** Empty when the session asks for it. */
  username: string;
}

/** A note in the Notes panel, as an extension sees it. (API 5) */
export interface NoteView {
  /** Stays the same for the life of the note. */
  readonly id: string;
  /** User data: never translate it. */
  readonly title: string;
  /** The text now (it may have changed since the action started), without the note's formatting. */
  readonly text: string;
  /** Set by the user so nothing changes the note: setText refuses while it is. */
  readonly readOnly: boolean;
  /** Replaces the note's text. False when the note is read-only or was deleted. */
  setText(text: string): boolean;
}

/** Something a kind of note can do, shown as a button on notes of that kind. (API 5) */
export interface NoteAction {
  /** Unique inside the kind. */
  id: string;
  /** Button label, in English; translated with the extension's catalog. */
  label: string;
  /** Tooltip. */
  description?: string;
  /** True when it changes the note's text: the button is off while the note is read-only. */
  writesNote?: boolean;
  run(note: NoteView): void | Promise<void>;
}

/**
 * A kind of note the extension knows how to use, such as "Cisco IOS configuration". The user links
 * a note to it in the Notes panel; the note then shows the kind's actions. (API 5)
 */
export interface NoteKind {
  /** Unique inside the extension. Letters, digits, ".", "_" and "-". Kept with the note: don't change it. */
  id: string;
  /** In English; translated with the extension's catalog. */
  label: string;
  /** Shown under the note's buttons: what the actions do. */
  description?: string;
  /** Text a new note of this kind starts with. */
  template?: string;
  actions: NoteAction[];
}

export interface ExtensionHost {
  readonly apiVersion: number;
  /** The interface language, such as 'en' or 'ja'. */
  readonly language: string;
  /** Translates interface text with the app's and the extension's catalogs. */
  tr(text: string): string;
  h: ElementBuilder;
  modal: ModalFn;
  /** Runs `fn` when the user picks one of the extension's commands (menu, shortcut or right-click). */
  onCommand(commandId: string, fn: () => void): void;
  /** Adds a section to Help > Search Help. */
  addHelpProvider(p: HelpProvider): void;
  /** The terminal tab in front, if any. */
  activeTerminal(): TerminalView | null;
  /**
   * Calls `fn` when a terminal's screen settles after new output, when its cursor line may have
   * changed, and when another tab comes to the front (with that tab). Called with null when no
   * terminal tab is in front.
   */
  onTerminalUpdate(fn: (t: TerminalView | null) => void): void;
  /**
   * The extension's panel in the side dock (one per extension; later calls return the same
   * panel). Hidden until show() unless it was open when the app last closed. (API 2)
   */
  panel(title: string): SidePanel;
  /**
   * Offers `value` to other extensions under `topic`, for example extra help for another
   * extension's panel. Extensions that listen with onShared get it whether they load before or
   * after this one. Name topics after the extension that reads them ("linux.help"). (API 4)
   */
  share(topic: string, value: unknown): void;
  /**
   * Calls `fn` with each value another extension shares under `topic`, including those shared
   * before this call, and the id of the extension that shared it. Check the value's shape: it
   * comes from another extension. (API 4)
   */
  onShared(topic: string, fn: (value: unknown, fromExtension: string) => void): void;
  /** The saved sessions, in the order of the session list. (API 4) */
  savedSessions(): SavedSessionInfo[];
  /**
   * Offers a kind of note in the Notes panel (later calls with the same id replace it). Notes in a
   * folder with a password are only seen while it is unlocked. (API 5)
   */
  addNoteKind(kind: NoteKind): void;
  /** Small per-extension settings kept between runs. */
  storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
}

/** What an extension's script calls, once, when it loads. */
export interface ExtensionRegistry {
  register(id: string, activate: (host: ExtensionHost) => void): void;
}

declare global {
  interface Window {
    keysGateExtensions?: ExtensionRegistry;
  }
}

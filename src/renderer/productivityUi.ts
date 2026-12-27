// Button bar, command window, and the dialogs that edit buttons and keyword rules.
import { larpSpeed, type LarpSpeed } from '../shared/larp';
import { commandKeymaps, type SavedCommand } from '../shared/sessionTools';
import type { SessionConfig, ShellInfo } from '../shared/types';
import type { AppLockOptions, AppSettings, Appearance, ButtonDef, KeywordRule } from '../shared/productivity';
import { appearanceOf, compileKeywords, splitArgs, unescapeSendText } from '../shared/productivity';
import { alertDialog, confirmDialog, modal } from './dialogs';
import { currentLanguage, startLocalizing } from './localize';
import { LANGUAGES, resolveLanguage, type LanguageSetting } from '../shared/i18n';
import { h, uid } from './dom';
import { allSchemes, clampBrightness, copyScheme, isBuiltinScheme, MAX_BRIGHTNESS, MIN_BRIGHTNESS, schemeById, setCustomSchemes } from '../shared/themes';
import { schemeEditor } from './schemeEditor';
import { describeTarget, DEFAULT_BEHAVIOR, DEFAULT_WEB_SEARCH, KEYMAP_PRESETS, webSearchLink, MAPPABLE_ACTIONS, keyCombo, type KeyMapping, type TerminalBehavior } from '../shared/terminalPrefs';

export interface SendTarget {
  /** Sends to the tabs a target names ('current', 'all', 'visible', 'group:<name>'); returns how many got it. */
  send(text: string, target: string): number;
  /** Tab group names in use, for the target menus. */
  groups(): string[];
  /** Runs a script file in the active tab. */
  runScript?(path: string, args?: string[]): void;
}

/** Options for a "send to" menu, keeping `current` even if its group is gone. */
function targetOptions(groups: string[], current: string): HTMLOptionElement[] {
  const values: [string, string][] = [['current', 'Active session'], ['all', 'All sessions'], ['visible', 'Visible sessions (tiled)'],
    ...groups.map((g): [string, string] => [`group:${g}`, `Group: ${g}`])];
  if (!values.some(([v]) => v === current)) values.push([current, describeTarget(current)]);
  return values.map(([v, l]) => h('option', { value: v, selected: v === current }, l));
}

/** The command window is this many lines tall until its top edge is dragged. */
const COMMAND_WINDOW_LINES = 5;
const MIN_COMMAND_HEIGHT = 30;
const COMMAND_HEIGHT_KEY = 'command-window-height';

export class ProductivityUi {
  private settings!: AppSettings;
  private readonly bar = document.getElementById('buttonbar') as HTMLDivElement;
  private readonly cmd = document.getElementById('command-window') as HTMLDivElement;
  private readonly cmdInput: HTMLTextAreaElement;
  private readonly cmdTarget: HTMLSelectElement;
  private readonly cmdHint: HTMLSpanElement;
  private history: string[] = [];
  private historyIndex = -1;
  private readonly menu = document.getElementById('context-menu') as HTMLDivElement;

  /** Sends button-style text (with escapes) to a target; returns how many sessions got it. */
  sendText(text: string, target: string): number {
    return this.target.send(unescapeSendText(text), target);
  }

  runScriptFile(path: string, args?: string): void {
    this.target.runScript?.(path, splitArgs(args));
  }

  constructor(private readonly target: SendTarget, private readonly onKeywords: (compiled: ReturnType<typeof compileKeywords>) => void, private readonly onLayout: () => void, private readonly onAppearance: (a: Appearance) => void = () => {}) {
    this.cmdInput = h('textarea', { rows: COMMAND_WINDOW_LINES, spellcheck: 'false', placeholder: 'Type a command and press Enter to send it. Shift+Enter adds a line.' });
    this.cmdTarget = h('select', { title: 'Where commands are sent' });
    this.cmdHint = h('span', { class: 'cmd-hint' });
    const grip = h('div', { class: 'cmd-grip', title: 'Drag to make the command window taller or shorter. Double-click for 5 lines.' });
    this.cmd.append(
      grip,
      h('div', { class: 'cmd-head' },
        h('strong', {}, 'Command Window'),
        h('label', { class: 'inline' }, 'Send to', this.cmdTarget),
        this.cmdHint,
        h('button', { class: 'icon-btn', title: 'Hide (Alt+C)', onclick: () => void this.toggleCommandWindow(false) }, '×')),
      this.cmdInput);
    this.cmdTarget.onchange = () => { this.settings.commandTarget = this.cmdTarget.value; void this.save(); };
    // Groups come and go with tabs, so the list is rebuilt whenever it is opened.
    this.cmdTarget.addEventListener('mousedown', () => this.refreshTargets());
    this.cmdTarget.addEventListener('focus', () => this.refreshTargets());
    this.cmdInput.addEventListener('keydown', (e) => this.onCmdKey(e));
    this.setupCommandResize(grip);
  }

  /** The command window's text box is resized by dragging the window's top edge (saved per computer). */
  private setupCommandResize(grip: HTMLElement): void {
    const saved = Number(localStorage.getItem(COMMAND_HEIGHT_KEY));
    if (saved > 0) this.cmdInput.style.height = `${saved}px`;
    let frame = 0;
    const relayout = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; this.onLayout(); }); };
    grip.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.classList.add('dragging');
      const startY = e.clientY;
      const startH = this.cmdInput.offsetHeight;
      const move = (ev: MouseEvent) => {
        // Dragging up (smaller clientY) makes the box taller.
        const max = Math.max(MIN_COMMAND_HEIGHT, window.innerHeight * 0.6);
        this.cmdInput.style.height = `${Math.round(Math.max(MIN_COMMAND_HEIGHT, Math.min(max, startH + startY - ev.clientY)))}px`;
        relayout();
      };
      const up = () => {
        grip.classList.remove('dragging');
        localStorage.setItem(COMMAND_HEIGHT_KEY, String(this.cmdInput.offsetHeight));
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        this.onLayout();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    grip.addEventListener('dblclick', () => {
      this.cmdInput.style.height = '';
      localStorage.removeItem(COMMAND_HEIGHT_KEY);
      this.onLayout();
    });
  }

  async load(): Promise<void> {
    this.settings = await window.kg.loadSettings();
    setCustomSchemes(this.settings.customSchemes);
    this.refreshTargets();
    this.renderBar();
    this.cmd.hidden = !this.settings.showCommandWindow;
    this.onKeywords(compileKeywords(this.settings.keywords));
    this.onAppearance(appearanceOf(this.settings));
  }

  get appearance(): Appearance | null {
    return this.settings ? appearanceOf(this.settings) : null;
  }

  /** Changes part of the look (first-run choice, the Linux look offer, the color key's ×) and saves it. */
  async setAppearance(patch: Partial<Appearance>): Promise<void> {
    const a = { ...appearanceOf(this.settings), ...patch };
    this.storeAppearance(a);
    this.onAppearance(a);
    await this.save();
  }

  private storeAppearance(a: Appearance): void {
    this.settings.terminalScheme = a.scheme;
    this.settings.uiTheme = a.ui;
    this.settings.appBrightness = clampBrightness(a.appBrightness);
    this.settings.terminalBrightness = clampBrightness(a.terminalBrightness);
    this.settings.showColorKey = a.colorKey;
    this.settings.keysAmpersand = a.keysAmpersand;
  }

  refreshTargets(): void {
    if (!this.settings) return;
    this.cmdTarget.replaceChildren(...targetOptions(this.target.groups(), this.settings.commandTarget));
  }

  get behavior(): TerminalBehavior {
    return this.settings?.behavior ?? DEFAULT_BEHAVIOR;
  }

  get keymap(): KeyMapping[] {
    return this.settings?.keymap ?? [];
  }

  /** Key mappings plus the keys of saved commands; the user's own mappings win. */
  get effectiveKeymap(): KeyMapping[] {
    return [...this.keymap, ...commandKeymaps(this.commands)];
  }

  get commands(): SavedCommand[] {
    return this.settings?.commands ?? [];
  }

  async setCommands(list: SavedCommand[]): Promise<void> {
    this.settings.commands = list;
    await this.save();
    this.onBehaviorChange();
  }

  get defaultSession(): SessionConfig | undefined {
    return this.settings?.defaultSession;
  }

  async setDefaultSession(s: SessionConfig): Promise<void> {
    this.settings.defaultSession = s;
    await this.save();
  }

  /** The shell the Local button opens, if the user chose one. */
  get localShell(): ShellInfo | undefined {
    return this.settings?.localShell;
  }

  async setLocalShell(shell: ShellInfo | undefined): Promise<void> {
    this.settings.localShell = shell;
    await this.save();
  }

  get larpSpeed(): LarpSpeed {
    return larpSpeed(this.settings?.larpSpeed);
  }

  async setLarpSpeed(speed: LarpSpeed): Promise<void> {
    this.settings.larpSpeed = speed;
    await this.save(); // main rebuilds the menu, so the right speed is ticked
  }

  get autoLockMinutes(): number {
    return this.settings?.autoLockMinutes ?? 0;
  }

  /** The app lock options (Tools > App Lock). */
  get appLockOptions(): AppLockOptions {
    return { autoLockMinutes: this.autoLockMinutes, onStart: !!this.settings?.appLockOnStart, onSleep: !!this.settings?.appLockOnSleep };
  }

  async saveAppLockOptions(o: AppLockOptions): Promise<void> {
    this.settings.autoLockMinutes = o.autoLockMinutes;
    this.settings.appLockOnStart = o.onStart;
    this.settings.appLockOnSleep = o.onSleep;
    await this.save();
  }

  get checkUpdates(): boolean {
    return !!this.settings?.checkUpdates;
  }

  /** Unset until the installer or the first start asked. */
  get checkUpdatesChosen(): boolean {
    return this.settings?.checkUpdates !== undefined;
  }

  async setCheckUpdates(on: boolean): Promise<void> {
    this.settings.checkUpdates = on;
    await this.save();
  }

  /** Offer extension updates found at start-up (on unless turned off). */
  get offerExtensionUpdates(): boolean {
    return this.settings?.offerExtensionUpdates !== false;
  }

  async setOfferExtensionUpdates(on: boolean): Promise<void> {
    this.settings.offerExtensionUpdates = on;
    await this.save();
  }

  get restoreTabs(): boolean {
    return !!this.settings?.restoreTabs;
  }

  get defaultScheme(): string {
    return this.settings?.terminalScheme ?? 'slate';
  }

  /** Current settings, for export. */
  snapshot(): AppSettings {
    return structuredClone(this.settings);
  }

  async replace(next: AppSettings): Promise<void> {
    this.settings = next;
    await this.save();
    await this.load();
  }

  compiledKeywords() {
    return compileKeywords(this.settings?.keywords ?? []);
  }

  private async save(): Promise<void> {
    await window.kg.saveSettings(this.settings);
  }

  // ---------- button bar ----------

  private renderBar(): void {
    this.bar.hidden = !this.settings.showButtonBar;
    const buttons = this.settings.buttons.map((b) => {
      const badge = b.target === 'all' ? 'ALL' : b.target === 'visible' ? 'VIS' : b.target.startsWith('group:') ? b.target.slice(6).slice(0, 6).toUpperCase() : null;
      const el = h('button', { class: 'bb-btn', title: b.script ? `Runs the script ${b.script} in the active session` : `Sends to ${describeTarget(b.target)}: ${b.text}` },
        !b.script && badge ? h('span', { class: 'bb-all' }, badge) : null, b.label);
      el.addEventListener('click', () => {
        if (b.script) this.target.runScript?.(b.script, splitArgs(b.scriptArgs));
        else this.flash(this.target.send(unescapeSendText(b.text), b.target));
      });
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.buttonMenu(e, b); });
      return el;
    });
    this.bar.replaceChildren(
      ...buttons,
      h('button', { class: 'bb-add', title: 'Add a button', onclick: () => void this.editButton() }, buttons.length ? '+' : '+ Add a button that sends text to your sessions'));
    this.onLayout();
  }

  private flash(count: number): void {
    if (count === 0) this.cmdHint.textContent = 'No connected session to send to.';
  }

  private buttonMenu(e: MouseEvent, b: ButtonDef): void {
    const item = (label: string, fn: () => void, cls = '') => h('button', { class: cls, onclick: () => { this.menu.hidden = true; fn(); } }, label);
    const i = this.settings.buttons.indexOf(b);
    const move = (d: number) => () => {
      const j = i + d;
      if (j < 0 || j >= this.settings.buttons.length) return;
      [this.settings.buttons[i], this.settings.buttons[j]] = [this.settings.buttons[j], this.settings.buttons[i]];
      this.renderBar();
      void this.save();
    };
    this.menu.replaceChildren(
      item('Edit...', () => void this.editButton(b)),
      item('Move Left', move(-1)),
      item('Move Right', move(1)),
      h('hr'),
      item('Delete', () => void this.deleteButton(b), 'danger'));
    this.menu.hidden = false;
    const r = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.min(e.clientX, innerWidth - r.width - 4)}px`;
    this.menu.style.top = `${Math.max(4, e.clientY - r.height)}px`;
  }

  private async deleteButton(b: ButtonDef): Promise<void> {
    if (!(await confirmDialog('Delete Button', `Delete the "${b.label}" button?`, 'Delete', true))) return;
    this.settings.buttons = this.settings.buttons.filter((x) => x.id !== b.id);
    this.renderBar();
    await this.save();
  }

  async editButton(existing?: ButtonDef): Promise<void> {
    const result = await modal<ButtonDef | null>((done) => {
      const label = h('input', { type: 'text', value: existing?.label ?? '', autofocus: true, spellcheck: 'false' });
      const text = h('input', { type: 'text', value: existing?.text ?? '', spellcheck: 'false', placeholder: 'e.g. df -h\\r' });
      const target = h('select', {}, ...targetOptions(this.target.groups(), existing?.target ?? 'current'));
      const kind = h('select', {}, h('option', { value: 'send' }, 'Send text'), h('option', { value: 'script', selected: !!existing?.script }, 'Run a script'));
      const script = h('input', { type: 'text', value: existing?.script ?? '', spellcheck: 'false', placeholder: 'Path to a .js file' });
      const browse = h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await window.kg.chooseScriptFile(); if (p) script.value = p; } }, 'Browse...');
      const scriptArgs = h('input', { type: 'text', value: existing?.scriptArgs ?? '', spellcheck: 'false', placeholder: 'Optional, e.g. backup "Site A"' });
      const sendRows = [h('label', {}, 'Text to send'), text, h('span', {}), h('span', { class: 'muted small' }, 'Use \\r for Enter, \\t for Tab, \\e for Escape, \\x03 for Ctrl+C.'), h('label', {}, 'Send to'), target];
      const scriptRows = [h('label', {}, 'Script'), h('div', { class: 'inline' }, script, browse), h('label', {}, 'Arguments'), scriptArgs, h('span', {}), h('span', { class: 'muted small' }, 'Runs in the active session. The script reads the arguments as kg.args.')];
      const showKind = () => {
        sendRows.forEach((el) => { el.hidden = kind.value !== 'send'; });
        scriptRows.forEach((el) => { el.hidden = kind.value !== 'script'; });
      };
      kind.addEventListener('change', showKind);
      showKind();
      const err = h('div', { class: 'field-error' });
      const ok = () => {
        if (!label.value.trim()) { err.textContent = 'Give the button a label.'; return; }
        if (kind.value === 'script') {
          if (!script.value.trim()) { err.textContent = 'Choose the script to run.'; return; }
          done({ id: existing?.id ?? uid('btn'), label: label.value.trim(), text: '', target: 'current', script: script.value.trim(), scriptArgs: scriptArgs.value.trim() || undefined });
          return;
        }
        if (!text.value) { err.textContent = 'Enter the text to send.'; return; }
        done({ id: existing?.id ?? uid('btn'), label: label.value.trim(), text: text.value, target: target.value as ButtonDef['target'] });
      };
      return [
        h('div', { class: 'dlg-title' }, existing ? 'Edit Button' : 'New Button'),
        h('div', { class: 'dlg-body' },
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            h('label', {}, 'Label'), label,
            h('label', {}, 'Action'), kind,
            ...sendRows, ...scriptRows,
            h('button', { type: 'submit', hidden: true })),
          err),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'OK')),
      ];
    }, null);
    if (!result) return;
    const i = this.settings.buttons.findIndex((b) => b.id === result.id);
    if (i >= 0) this.settings.buttons[i] = result; else this.settings.buttons.push(result);
    this.settings.showButtonBar = true;
    this.renderBar();
    await this.save();
  }

  async toggleButtonBar(show = !this.settings.showButtonBar): Promise<void> {
    this.settings.showButtonBar = show;
    this.renderBar();
    await this.save();
  }

  // ---------- command window ----------

  async toggleCommandWindow(show: boolean = this.cmd.hidden !== false): Promise<void> {
    this.cmd.hidden = !show;
    this.settings.showCommandWindow = show;
    this.onLayout();
    if (show) this.cmdInput.focus();
    await this.save();
  }

  private onCmdKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const value = this.cmdInput.value;
      // Each line is sent followed by Enter; an empty box sends a bare Enter.
      const text = value.split('\n').map((l) => l + '\r').join('');
      const to = this.cmdTarget.value || 'current';
      const n = this.target.send(text, to);
      this.cmdHint.textContent = n === 0 ? `No connected session in ${describeTarget(to)}.` : to !== 'current' ? `Sent to ${n} session${n === 1 ? '' : 's'}.` : '';
      if (n > 0 && value.trim()) {
        if (this.history.at(-1) !== value) this.history.push(value);
        if (this.history.length > 200) this.history.shift();
        this.cmdInput.value = '';
      }
      this.historyIndex = -1;
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !this.cmdInput.value.includes('\n')) {
      if (!this.history.length) return;
      e.preventDefault();
      if (e.key === 'ArrowUp') this.historyIndex = this.historyIndex < 0 ? this.history.length - 1 : Math.max(0, this.historyIndex - 1);
      else this.historyIndex = this.historyIndex < 0 ? -1 : this.historyIndex + 1;
      if (this.historyIndex >= this.history.length) this.historyIndex = -1;
      this.cmdInput.value = this.historyIndex < 0 ? '' : this.history[this.historyIndex];
    }
  }

  // ---------- keyword rules ----------

  async editKeywords(): Promise<void> {
    const rules: KeywordRule[] = structuredClone(this.settings.keywords);
    const result = await modal<KeywordRule[] | null>((done) => {
      const table = h('div', { class: 'kw-table' });
      const err = h('div', { class: 'field-error' });
      const render = () => {
        table.replaceChildren(
          h('div', { class: 'kw-row kw-head' }, h('span', {}, 'On'), h('span', {}, 'Text or pattern'), h('span', {}, 'Regex'), h('span', {}, 'Match case'), h('span', {}, 'Color'), h('span', {})),
          ...rules.map((r, i) => {
            const on = h('input', { type: 'checkbox', checked: r.enabled });
            on.onchange = () => (r.enabled = on.checked);
            const pat = h('input', { type: 'text', value: r.pattern, spellcheck: 'false' });
            pat.oninput = () => (r.pattern = pat.value);
            const rx = h('input', { type: 'checkbox', checked: r.regex });
            rx.onchange = () => (r.regex = rx.checked);
            const cs = h('input', { type: 'checkbox', checked: r.caseSensitive });
            cs.onchange = () => (r.caseSensitive = cs.checked);
            const color = h('input', { type: 'color', value: r.color });
            color.oninput = () => (r.color = color.value);
            return h('div', { class: 'kw-row' }, on, pat, rx, cs, color,
              h('button', { type: 'button', class: 'del', title: 'Remove', onclick: () => { rules.splice(i, 1); render(); } }, '×'));
          }),
          h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => {
            rules.push({ id: uid('kw'), pattern: '', regex: false, caseSensitive: false, color: '#5aa2e8', enabled: true });
            render();
          } }, 'Add keyword')));
      };
      render();
      const ok = () => {
        for (const r of rules) {
          if (!r.regex || !r.pattern) continue;
          try { new RegExp(r.pattern); } catch { err.textContent = `"${r.pattern}" is not a valid regular expression.`; return; }
        }
        done(rules.filter((r) => r.pattern));
      };
      return [
        h('div', { class: 'dlg-title' }, 'Keyword Highlighting'),
        h('div', { class: 'dlg-body' }, h('p', { class: 'muted' }, 'Matching text in terminal output is shown in the chosen color. Earlier rows win when matches overlap.'), table, err),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'OK')),
      ];
    }, null);
    if (!result) return;
    this.settings.keywords = result;
    this.onKeywords(compileKeywords(result));
    await this.save();
  }

  /** Keeps a quick highlight as a saved keyword rule. */
  async addKeyword(pattern: string, color: string): Promise<void> {
    if (this.settings.keywords.some((k) => !k.regex && k.pattern.toLowerCase() === pattern.toLowerCase())) return;
    this.settings.keywords.push({ id: uid('kw'), pattern, regex: false, caseSensitive: false, color, enabled: true });
    this.onKeywords(compileKeywords(this.settings.keywords));
    await this.save();
  }

  // ---------- appearance ----------

  async editAppearance(): Promise<void> {
    type Choice = Appearance & { language: LanguageSetting };
    type Outcome = { kind: 'ok' | 'new' | 'edit' | 'delete'; choice: Choice } | null;
    let choice: Choice = { ...appearanceOf(this.settings), language: this.settings.language ?? 'auto' };
    // The scheme editor is its own dialog, so the Appearance dialog closes while it is open
    // and comes back afterwards with the same choices.
    for (;;) {
      const outcome = await modal<Outcome>((done) => {
        const language = h('select', {},
          h('option', { value: 'auto', selected: choice.language === 'auto' }, 'Match the system'),
          ...LANGUAGES.map((l) => h('option', { value: l.id, selected: choice.language === l.id, 'data-no-i18n': '' }, l.name)));
        let scheme = choice.scheme;
        const ui = h('select', {},
          h('option', { value: 'dark', selected: choice.ui === 'dark' }, 'Dark'),
          h('option', { value: 'light', selected: choice.ui === 'light' }, 'Light'),
          h('option', { value: 'system', selected: choice.ui === 'system' }, 'Match the system'));
        const slider = (value: number, label: string) => {
          const input = h('input', { type: 'range', min: String(MIN_BRIGHTNESS), max: String(MAX_BRIGHTNESS), step: '5', value: String(value), 'aria-label': label });
          const shown = h('span', { class: 'bright-value', 'data-no-i18n': true }, `${value}%`);
          const reset = h('button', { type: 'button', class: 'btn small', title: 'Back to 100%' }, 'Reset');
          reset.onclick = () => { input.value = '100'; input.dispatchEvent(new Event('input')); };
          input.addEventListener('input', () => { shown.textContent = `${input.value}%`; preview(); });
          return { input, row: h('div', { class: 'bright-row' }, input, shown, reset) };
        };
        const appBright = slider(choice.appBrightness, 'App brightness');
        const termBright = slider(choice.terminalBrightness, 'Terminal brightness');
        const colorKey = h('input', { type: 'checkbox' });
        colorKey.checked = choice.colorKey;
        const ampersand = h('input', { type: 'checkbox' });
        ampersand.checked = choice.keysAmpersand;
        const current = (): Choice => ({
          scheme, ui: ui.value as AppSettings['uiTheme'], language: language.value as LanguageSetting,
          appBrightness: Number(appBright.input.value), terminalBrightness: Number(termBright.input.value), colorKey: colorKey.checked,
          keysAmpersand: ampersand.checked,
        });
        const preview = () => this.onAppearance(current());
        const editBtn = h('button', { type: 'button', class: 'btn', onclick: () => done({ kind: 'edit', choice: current() }) }, 'Edit...');
        const deleteBtn = h('button', { type: 'button', class: 'btn', onclick: () => done({ kind: 'delete', choice: current() }) }, 'Delete');
        const list = h('div', { class: 'scheme-list' });
        const render = () => {
          list.replaceChildren(...allSchemes().map((s) => {
            const b = h('button', { type: 'button', class: `scheme${s.id === scheme ? ' selected' : ''}`, style: `background:${s.background};color:${s.foreground}` },
              h('div', { class: 'sname', 'data-no-i18n': !isBuiltinScheme(s.id) }, s.name),
              h('div', {}, h('span', { style: `color:${s.ansi[2]}` }, 'user@host'), ':', h('span', { style: `color:${s.ansi[4]}` }, '~'), '$ ls'),
              h('div', { class: 'swatches' }, ...s.ansi.slice(0, 8).map((c) => h('span', { style: `background:${c}` }))),
              s.lightVersion ? h('div', { class: 'scheme-note' }, 'Follows light or dark mode') : null);
            b.onclick = () => { scheme = s.id; render(); preview(); };
            b.ondblclick = () => done({ kind: 'edit', choice: current() });
            return b;
          }));
          const builtin = isBuiltinScheme(scheme);
          editBtn.textContent = builtin ? 'Customize a Copy...' : 'Edit...';
          deleteBtn.disabled = builtin;
        };
        render();
        ui.onchange = preview;
        colorKey.onchange = preview;
        ampersand.onchange = preview;
        preview();
        return [
          h('div', { class: 'dlg-title' }, 'Appearance'),
          h('div', { class: 'dlg-body' },
            h('div', { class: 'form-grid' },
              h('label', {}, 'App theme'), ui,
              h('label', {}, 'App brightness'), appBright.row,
              h('label', {}, 'Terminal brightness'), termBright.row,
              h('label', {}, 'Language'), language),
            h('label', { class: 'inline', style: 'margin-top:8px' }, ampersand, 'Key’s Ampersand: show & as a hand-drawn mark, except in terminals'),
            h('p', { class: 'muted', style: 'margin-top:12px' }, 'Terminal colors (sessions can choose their own on the Terminal page):'),
            list,
            h('label', { class: 'inline', style: 'margin-top:8px' }, colorKey, 'Show the color key under the terminal (for schemes that have one, such as Terminal Guide)'),
            h('div', { class: 'scheme-actions' },
              h('button', { type: 'button', class: 'btn', onclick: () => done({ kind: 'new', choice: current() }) }, 'New Scheme...'),
              editBtn, deleteBtn)),
          h('div', { class: 'dlg-foot' },
            h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
            h('button', { class: 'btn primary', onclick: () => done({ kind: 'ok', choice: current() }) }, 'OK')),
        ];
      }, null);
      if (!outcome) {
        this.onAppearance(appearanceOf(this.settings)); // undo the preview
        return;
      }
      choice = outcome.choice;
      if (outcome.kind === 'ok') break;
      const base = schemeById(choice.scheme);
      if (outcome.kind === 'delete') {
        if (isBuiltinScheme(base.id) || !(await confirmDialog('Delete Color Scheme', `Delete the color scheme "${base.name}"? Sessions that use it go back to the app default.`, 'Delete', true))) continue;
        this.settings.customSchemes = this.settings.customSchemes.filter((s) => s.id !== base.id);
        if (this.settings.terminalScheme === base.id) this.settings.terminalScheme = 'slate';
        choice.scheme = this.settings.terminalScheme;
      } else {
        const copy = outcome.kind === 'new' || isBuiltinScheme(base.id);
        const taken = allSchemes().map((s) => s.id);
        const start = copy ? copyScheme(base, outcome.kind === 'new' ? 'My scheme' : `${base.name} (custom)`, taken) : base;
        const edited = await schemeEditor(start, copy ? 'New Color Scheme' : 'Edit Color Scheme');
        if (!edited) continue;
        const list = this.settings.customSchemes.filter((s) => s.id !== edited.id);
        const at = this.settings.customSchemes.findIndex((s) => s.id === edited.id);
        list.splice(at < 0 ? list.length : at, 0, edited);
        this.settings.customSchemes = list;
        choice.scheme = edited.id;
      }
      setCustomSchemes(this.settings.customSchemes);
      await this.save();
    }
    const result = choice;
    this.storeAppearance(result);
    const before = resolveLanguage(this.settings.language, navigator.language);
    this.settings.language = result.language === 'auto' ? undefined : result.language;
    const after = resolveLanguage(this.settings.language, navigator.language);
    if (after !== before) {
      if (currentLanguage() === 'en') startLocalizing(after); // English to another language works at once
      else void alertDialog('Language', 'Restart the app to finish changing the language. The menus have changed already.');
    }
    this.onAppearance(appearanceOf(this.settings));
    await this.save();
  }

  // ---------- terminal options ----------

  /** Called after behaviour or key mappings change, so open tabs can pick them up. */
  onBehaviorChange: () => void = () => {};

  async editTerminalOptions(): Promise<void> {
    const b = { ...this.behavior };
    const result = await modal<{ b: TerminalBehavior; restore: boolean; updates: boolean; extUpdates: boolean; tray: boolean } | null>((done) => {
      const check = (v: boolean) => h('input', { type: 'checkbox', checked: v });
      const sel = <T extends string>(pairs: [T, string][], v: T) => h('select', {}, ...pairs.map(([k, l]) => h('option', { value: k, selected: k === v }, l)));
      const alt = check(b.altSendsMeta);
      const copySel = check(b.copyOnSelect);
      const right = sel([['paste-or-copy', 'Copy if text is selected, otherwise paste'], ['menu', 'Show a menu'], ['paste', 'Always paste']], b.rightClick);
      const middle = check(b.middleClickPaste);
      const confirmPaste = check(b.confirmMultilinePaste);
      const longPaste = h('input', { type: 'number', min: 0, step: 100, value: b.pasteConfirmChars, class: 'paste-delay', 'aria-label': 'Characters' }) as HTMLInputElement;
      const hostPrint = check(b.hostPrinting);
      const reader = check(b.screenReader);
      const colSwitch = check(b.hostColumnSwitch);
      const search = h('input', { type: 'text', value: b.webSearchUrl, spellcheck: 'false', placeholder: DEFAULT_WEB_SEARCH });
      const words = h('input', { type: 'text', value: b.wordSeparators, spellcheck: 'false' });
      const bell = sel([['none', 'Off'], ['visual', 'Flash the terminal'], ['sound', 'Play a short tone'], ['both', 'Flash and tone']], b.bell);
      const cursor = sel([['block', 'Block'], ['underline', 'Underline'], ['bar', 'Bar']], b.cursorStyle);
      const blink = check(b.cursorBlink);
      const restore = check(this.restoreTabs);
      const updates = check(this.checkUpdates);
      const extUpdates = check(this.offerExtensionUpdates);
      const trayIcon = check(!!this.settings?.trayIcon);
      const row = (label: string, field: HTMLElement, note?: string) => [h('label', {}, label), note ? h('div', { class: 'inline' }, field, h('span', {}, note)) : field];
      const ok = () => done({
        restore: restore.checked,
        updates: updates.checked,
        extUpdates: extUpdates.checked,
        tray: trayIcon.checked,
        b: {
          altSendsMeta: alt.checked, copyOnSelect: copySel.checked, rightClick: right.value as TerminalBehavior['rightClick'],
          middleClickPaste: middle.checked, confirmMultilinePaste: confirmPaste.checked,
          pasteConfirmChars: Math.max(0, Math.floor(Number(longPaste.value) || 0)), pasteLineDelay: b.pasteLineDelay, pasteCharDelay: b.pasteCharDelay, pasteSlowly: b.pasteSlowly,
          wordSeparators: words.value, hostPrinting: hostPrint.checked, screenReader: reader.checked,
          hostColumnSwitch: colSwitch.checked, webSearchUrl: webSearchLink(search.value, 'x') ? search.value.trim() : DEFAULT_WEB_SEARCH,
          bell: bell.value as TerminalBehavior['bell'], cursorStyle: cursor.value as TerminalBehavior['cursorStyle'], cursorBlink: blink.checked,
        },
      });
      return [
        h('div', { class: 'dlg-title' }, 'Terminal Options'),
        h('div', { class: 'dlg-body' }, h('div', { class: 'form-grid' },
          ...row('Keyboard', alt, 'Alt sends Meta (Escape prefix) for Emacs and shells; turns off Alt menu shortcuts'),
          ...row('Selection', copySel, 'Copy text as soon as it is selected'),
          ...row('Right click', right),
          ...row('Middle click', middle, 'Paste'),
          ...row('Paste safety', confirmPaste, 'Show the text first when pasting more than one line'),
          h('span', {}), h('div', { class: 'inline' }, h('span', {}, 'or at least'), longPaste, h('span', {}, 'characters (0 = only for several lines)')),
          h('span', {}), h('span', { class: 'muted small' }, 'The preview can send the text slowly, a line at a time. Right-click the terminal > Paste Slowly opens it for any paste.'),
          ...row('Screen reader', reader, 'Let screen readers (NVDA, JAWS, VoiceOver, Orca) read terminal output'),
          ...row('Host printing', hostPrint, 'Let the remote host print (opens the print dialog for each job)'),
          ...row('132 columns', colSwitch, 'Let the host switch between 80 and 132 columns; the text gets smaller if 132 don\'t fit'),
          ...row('Web search', search),
          h('span', {}), h('span', { class: 'muted small' }, 'Used by Search the Web on selected text. %s is replaced by the text.'),
          ...row('Word characters', words),
          h('span', {}), h('span', { class: 'muted small' }, 'Double-click selection stops at these characters.'),
          ...row('Bell', bell),
          ...row('Cursor', cursor),
          ...row('', blink, 'Blinking cursor'),
          ...row('Startup', restore, 'Reopen the tabs that were open when the app closed'),
          ...row('Updates', updates, 'Check for updates automatically when the app starts'),
          ...row('', extUpdates, 'Ask me when new versions of my extensions are published'),
          h('span', {}), h('span', { class: 'muted small' }, 'When this is off, Help > Check for Updates still lists them.'),
          ...row('Tray icon', trayIcon, 'Show saved sessions in the system tray; closing the window keeps the app there'),
          h('span', {}), h('span', { class: 'muted small' }, 'Locking the app and auto lock are in Tools > App Lock.'))),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'OK')),
      ];
    }, null);
    if (!result) return;
    this.settings.behavior = result.b;
    this.settings.restoreTabs = result.restore;
    this.settings.checkUpdates = result.updates;
    this.settings.offerExtensionUpdates = result.extUpdates;
    this.settings.trayIcon = result.tray;
    await this.save();
    this.onBehaviorChange();
  }

  /** Saves a few behaviour settings chosen outside Terminal Options (the paste preview's pauses). */
  async patchBehavior(patch: Partial<TerminalBehavior>): Promise<void> {
    if (!this.settings) return;
    this.settings.behavior = { ...this.behavior, ...patch };
    await this.save();
    this.onBehaviorChange();
  }

  /** View > Screen Reader Mode. Returns the new state. */
  async toggleScreenReader(): Promise<boolean> {
    this.settings.behavior = { ...this.behavior, screenReader: !this.behavior.screenReader };
    await this.save();
    this.onBehaviorChange();
    return this.settings.behavior.screenReader;
  }

  // ---------- file transfer options ----------

  async editTransferOptions(): Promise<void> {
    const t = { ...this.settings.transfer };
    const result = await modal<typeof t | null>((done) => {
      const dir = h('input', { type: 'text', value: t.downloadDir, placeholder: 'Your Downloads folder', spellcheck: 'false' });
      const auto = h('input', { type: 'checkbox', checked: t.zmodemAuto });
      return [
        h('div', { class: 'dlg-title' }, 'File Transfer Options'),
        h('div', { class: 'dlg-body' }, h('div', { class: 'form-grid' },
          h('label', {}, 'Save received files in'), dir,
          h('span', {}), h('span', { class: 'muted small' }, 'Used for ZMODEM and YMODEM downloads. Leave empty for the Downloads folder.'),
          h('label', {}, 'ZMODEM'), h('div', { class: 'inline' }, auto, h('span', {}, 'Start automatically when the remote side runs sz or rz')))),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => done({ downloadDir: dir.value.trim(), zmodemAuto: auto.checked }) }, 'OK')),
      ];
    }, null);
    if (!result) return;
    this.settings.transfer = result;
    await this.save();
  }

  // ---------- key mapping ----------

  async editKeymap(): Promise<void> {
    const maps: KeyMapping[] = structuredClone(this.keymap);
    const result = await modal<KeyMapping[] | null>((done) => {
      const table = h('div', { class: 'km-table' });
      const err = h('div', { class: 'field-error' });
      const render = () => {
        table.replaceChildren(
          h('div', { class: 'km-row km-head' }, h('span', {}, 'Key'), h('span', {}, 'Does'), h('span', {}, ''), h('span', {})),
          ...maps.map((m, i) => {
            const key = h('input', { type: 'text', value: m.key, readonly: true, class: 'key-capture', placeholder: 'Click, then press keys' });
            key.addEventListener('keydown', (e) => {
              e.preventDefault();
              e.stopPropagation();
              const combo = keyCombo(e);
              if (combo) { m.key = combo; key.value = combo; }
            });
            const kind = h('select', {}, h('option', { value: 'send', selected: m.kind === 'send' }, 'Send text'), h('option', { value: 'action', selected: m.kind === 'action' }, 'Run command'));
            const text = h('input', { type: 'text', value: m.text ?? '', spellcheck: 'false', placeholder: 'e.g. \\x1b[15~ or ls -la\\r' });
            text.oninput = () => (m.text = text.value);
            const action = h('select', {}, ...MAPPABLE_ACTIONS.map((a) => h('option', { value: a.action, selected: a.action === m.action }, a.label)));
            action.onchange = () => (m.action = action.value as KeyMapping['action']);
            const what = h('div', {});
            const sync = () => {
              m.kind = kind.value as KeyMapping['kind'];
              if (m.kind === 'action' && !m.action) m.action = action.value as KeyMapping['action'];
              what.replaceChildren(m.kind === 'send' ? text : action);
            };
            kind.onchange = sync;
            sync();
            return h('div', { class: 'km-row' }, key, kind, what,
              h('button', { type: 'button', class: 'del', title: 'Remove', onclick: () => { maps.splice(i, 1); render(); } }, '×'));
          }),
          h('div', { class: 'inline' },
            h('button', { type: 'button', class: 'btn', onclick: () => { maps.push({ id: uid('km'), key: '', kind: 'send', text: '' }); render(); } }, 'Add mapping'),
            h('select', { onchange: (e: Event) => {
              const sel = e.target as HTMLSelectElement;
              const preset = KEYMAP_PRESETS[Number(sel.value)];
              if (preset && !maps.some((m) => m.key === preset.mapping.key)) { maps.push({ id: uid('km'), ...preset.mapping }); render(); }
              sel.value = '';
            } }, h('option', { value: '' }, 'Add a common one...'), ...KEYMAP_PRESETS.map((p, i) => h('option', { value: i }, p.label)))));
      };
      render();
      const ok = () => {
        const seen = new Set<string>();
        for (const m of maps) {
          if (!m.key) { err.textContent = 'Every mapping needs a key. Click a key box and press the keys.'; return; }
          if (seen.has(m.key)) { err.textContent = `${m.key} is mapped twice.`; return; }
          seen.add(m.key);
          if (m.kind === 'send' && !m.text) { err.textContent = `Enter the text ${m.key} should send.`; return; }
        }
        done(maps.map((m) => (m.kind === 'send' ? { id: m.id, key: m.key, kind: m.kind, text: m.text } : { id: m.id, key: m.key, kind: m.kind, action: m.action })));
      };
      return [
        h('div', { class: 'dlg-title' }, 'Key Mapping'),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted' }, 'Mapped keys are caught while a terminal has focus. Text can use \\r for Enter, \\t for Tab, \\e for Escape and \\xHH for any byte.'),
          table, err),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: ok }, 'OK')),
      ];
    }, null);
    if (!result) return;
    this.settings.keymap = result;
    await this.save();
    this.onBehaviorChange();
  }
}

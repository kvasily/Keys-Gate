// Button bar, command window, and the dialogs that edit buttons and keyword rules.
import type { AppSettings, ButtonDef, KeywordRule } from '../shared/productivity';
import { compileKeywords, unescapeSendText } from '../shared/productivity';
import { confirmDialog, modal } from './dialogs';
import { h, uid } from './dom';
import { SCHEMES } from '../shared/themes';

export interface SendTarget {
  /** Sends to the active terminal or to every connected terminal; returns how many got it. */
  send(text: string, toAll: boolean): number;
}

export class ProductivityUi {
  private settings!: AppSettings;
  private readonly bar = document.getElementById('buttonbar') as HTMLDivElement;
  private readonly cmd = document.getElementById('command-window') as HTMLDivElement;
  private readonly cmdInput: HTMLTextAreaElement;
  private readonly cmdAll: HTMLInputElement;
  private readonly cmdHint: HTMLSpanElement;
  private history: string[] = [];
  private historyIndex = -1;
  private readonly menu = document.getElementById('context-menu') as HTMLDivElement;

  constructor(private readonly target: SendTarget, private readonly onKeywords: (compiled: ReturnType<typeof compileKeywords>) => void, private readonly onLayout: () => void, private readonly onAppearance: (scheme: string, ui: AppSettings['uiTheme']) => void = () => {}) {
    this.cmdInput = h('textarea', { rows: 1, spellcheck: 'false', placeholder: 'Type a command and press Enter to send it. Shift+Enter adds a line.' });
    this.cmdAll = h('input', { type: 'checkbox' });
    this.cmdHint = h('span', { class: 'cmd-hint' });
    this.cmd.append(
      h('div', { class: 'cmd-head' },
        h('strong', {}, 'Command Window'),
        h('label', { class: 'inline' }, this.cmdAll, 'Send to all sessions'),
        this.cmdHint,
        h('button', { class: 'icon-btn', title: 'Hide (Alt+C)', onclick: () => void this.toggleCommandWindow(false) }, '×')),
      this.cmdInput);
    this.cmdAll.onchange = () => { this.settings.commandSendToAll = this.cmdAll.checked; void this.save(); };
    this.cmdInput.addEventListener('keydown', (e) => this.onCmdKey(e));
  }

  async load(): Promise<void> {
    this.settings = await window.skrt.loadSettings();
    this.cmdAll.checked = this.settings.commandSendToAll;
    this.renderBar();
    this.cmd.hidden = !this.settings.showCommandWindow;
    this.onKeywords(compileKeywords(this.settings.keywords));
    this.onAppearance(this.settings.terminalScheme, this.settings.uiTheme);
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
    await window.skrt.saveSettings(this.settings);
  }

  // ---------- button bar ----------

  private renderBar(): void {
    this.bar.hidden = !this.settings.showButtonBar;
    const buttons = this.settings.buttons.map((b) => {
      const el = h('button', { class: 'bb-btn', title: `${b.target === 'all' ? 'Sends to all sessions: ' : 'Sends: '}${b.text}` },
        b.target === 'all' ? h('span', { class: 'bb-all' }, 'ALL') : null, b.label);
      el.addEventListener('click', () => this.flash(this.target.send(unescapeSendText(b.text), b.target === 'all')));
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
      const target = h('select', {},
        h('option', { value: 'current', selected: existing?.target !== 'all' }, 'The active session'),
        h('option', { value: 'all', selected: existing?.target === 'all' }, 'All connected sessions'));
      const err = h('div', { class: 'field-error' });
      const ok = () => {
        if (!label.value.trim()) { err.textContent = 'Give the button a label.'; return; }
        if (!text.value) { err.textContent = 'Enter the text to send.'; return; }
        done({ id: existing?.id ?? uid('btn'), label: label.value.trim(), text: text.value, target: target.value as ButtonDef['target'] });
      };
      return [
        h('div', { class: 'dlg-title' }, existing ? 'Edit Button' : 'New Button'),
        h('div', { class: 'dlg-body' },
          h('form', { class: 'form-grid', onsubmit: (e: Event) => { e.preventDefault(); ok(); } },
            h('label', {}, 'Label'), label,
            h('label', {}, 'Text to send'), text,
            h('span', {}), h('span', { class: 'muted small' }, 'Use \\r for Enter, \\t for Tab, \\e for Escape, \\x03 for Ctrl+C.'),
            h('label', {}, 'Send to'), target,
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
      const n = this.target.send(text, this.cmdAll.checked);
      this.cmdHint.textContent = n === 0 ? 'No connected session to send to.' : this.cmdAll.checked ? `Sent to ${n} session${n === 1 ? '' : 's'}.` : '';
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

  // ---------- appearance ----------

  async editAppearance(): Promise<void> {
    const result = await modal<{ scheme: string; ui: AppSettings['uiTheme'] } | null>((done) => {
      let scheme = this.settings.terminalScheme;
      const ui = h('select', {},
        h('option', { value: 'dark', selected: this.settings.uiTheme === 'dark' }, 'Dark'),
        h('option', { value: 'light', selected: this.settings.uiTheme === 'light' }, 'Light'),
        h('option', { value: 'system', selected: this.settings.uiTheme === 'system' }, 'Match the system'));
      const list = h('div', { class: 'scheme-list' });
      const render = () => list.replaceChildren(...SCHEMES.map((s) => {
        const b = h('button', { type: 'button', class: `scheme${s.id === scheme ? ' selected' : ''}`, style: `background:${s.background};color:${s.foreground}` },
          h('div', { class: 'sname' }, s.name),
          h('div', {}, h('span', { style: `color:${s.ansi[2]}` }, 'user@host'), ':~$ ls'),
          h('div', { class: 'swatches' }, ...s.ansi.slice(0, 8).map((c) => h('span', { style: `background:${c}` }))));
        b.onclick = () => { scheme = s.id; render(); this.onAppearance(scheme, ui.value as AppSettings['uiTheme']); };
        return b;
      }));
      render();
      ui.onchange = () => this.onAppearance(scheme, ui.value as AppSettings['uiTheme']);
      return [
        h('div', { class: 'dlg-title' }, 'Appearance'),
        h('div', { class: 'dlg-body' },
          h('div', { class: 'form-grid' }, h('label', {}, 'App theme'), ui),
          h('p', { class: 'muted', style: 'margin-top:12px' }, 'Terminal colors (sessions can choose their own on the Terminal page):'),
          list),
        h('div', { class: 'dlg-foot' },
          h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => done({ scheme, ui: ui.value as AppSettings['uiTheme'] }) }, 'OK')),
      ];
    }, null);
    if (!result) {
      this.onAppearance(this.settings.terminalScheme, this.settings.uiTheme); // undo the preview
      return;
    }
    this.settings.terminalScheme = result.scheme;
    this.settings.uiTheme = result.ui;
    this.onAppearance(result.scheme, result.ui);
    await this.save();
  }
}

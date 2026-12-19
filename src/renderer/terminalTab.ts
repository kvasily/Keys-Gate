// A tab: one xterm.js terminal bound to one SSH connection.
import { unlockForSession } from './vaultUi';
import { createEmulationFilter, emulationFor, translateKeys, type Emulation, type EmulationFilter } from '../shared/emulation';
import { LineSizes } from './lineSize';
import { ByteRing, hexDump } from '../shared/hexView';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { forMode, hasScheme, schemeById, toXtermTheme, type ColorScheme } from '../shared/themes';
import { DEFAULT_TERMINAL, PROTOCOL_LABELS, reconnectDelay, sessionTarget, type ConnectionStatus, type CredentialPrompt, type SessionConfig } from '../shared/types';
import { LineReader, promptText } from '../shared/linePrompt';
import { DEFAULT_BEHAVIOR, findMapping, fontForColumns, webSearchLink, type KeyMapping, type TerminalBehavior } from '../shared/terminalPrefs';
import { expandAnswerback, unescapeSendText } from '../shared/productivity';
import { PrintCapture, printableText } from '../shared/printCapture';
import type { MenuAction } from '../shared/api';
import { pasteDialog } from './dialogs';
import { tr } from './localize';
import { needsPasteConfirm, pasteStats, sendSlowly, type SlowSendOptions } from '../shared/pasteSend';
import { h } from './dom';
import { KeywordHighlighter } from './keywordHighlighter';


export class TerminalTab {
  readonly term: Terminal;
  readonly host: HTMLDivElement;
  private readonly termEl: HTMLDivElement;
  private readonly paneDot: HTMLSpanElement;
  private paneName!: HTMLSpanElement;
  readonly tabEl: HTMLDivElement;
  /** Set while a sign-in prompt reads an answer in the terminal. */
  private lineInput: ((data: string) => void) | null = null;
  connectionId: string | null = null;
  status: ConnectionStatus = 'disconnected';
  statusMessage = '';
  /** When the current connection came up (ms since 1970), for the Active Sessions list. */
  connectedAt: number | null = null;
  private readonly fit = new FitAddon();
  /** Wyse, TeleVideo or SCO ANSI translation, from the terminal type; null for xterm. */
  private readonly emulation: Emulation;
  private readonly emulationFilter: EmulationFilter | null;
  readonly lineSizes: LineSizes;
  readonly search = new SearchAddon();
  private readonly dot: HTMLSpanElement;
  private readonly titleEl: HTMLSpanElement;
  private resizeObserver: ResizeObserver;
  private zoom = 0;
  readonly keywords: KeywordHighlighter;
  logPath: string | null = null;
  logPaused = false;
  /** Connection id a script recording was started on, if recording. */
  recording: string | null = null;
  /** Negotiated cipher and friends, for the status bar (SSH only). */
  info: import('../shared/api').ConnectionInfo | null = null;
  private readonly recBadge: HTMLSpanElement;
  private readonly recBadge2: HTMLSpanElement;
  /** Auto-reconnect state: attempts so far in this outage, and the pending timer. */
  private retry = { attempt: 0, timer: 0 as ReturnType<typeof setTimeout> | 0, wasConnected: false };
  private userDisconnected = false;
  /** Name chosen with Rename Tab; null shows the session name. */
  customTitle: string | null = null;
  group: string | null = null;
  private behavior: TerminalBehavior = DEFAULT_BEHAVIOR;
  /** Printer pass-through: what the host sends to the printer is kept off the screen. */
  private readonly printer = new PrintCapture((bytes, kind) => void this.printJob(bytes, kind));
  /** Raw bytes received, for the hex view. */
  private readonly received = new ByteRing();
  private readonly hexEl: HTMLPreElement;
  private hexTimer: number | null = null;
  private keymap: KeyMapping[] = [];

  constructor(
    readonly session: SessionConfig,
    private readonly events: {
      onActivate(t: TerminalTab): void;
      onClose(t: TerminalTab): void;
      onChange(t: TerminalTab): void;
      /** Right-click on the tab itself. */
      onTabMenu?(t: TerminalTab, e: MouseEvent): void;
      /** Right-click in the terminal when the right-click action is "menu". */
      onTerminalMenu?(t: TerminalTab, e: MouseEvent): void;
      onAction?(action: MenuAction): void;
      /** The screen settled after output (for extensions that watch the prompt). */
      onScreen?(t: TerminalTab): void;
      /** Remembers settings chosen in the tab, such as the paste preview's slow send pauses. */
      onBehaviorPatch?(patch: Partial<TerminalBehavior>): void;
    },
  ) {
    this.term = new Terminal({
      fontFamily: session.terminal.fontFamily,
      fontSize: session.terminal.fontSize,
      lineHeight: session.terminal.lineHeight ?? 1,
      letterSpacing: session.terminal.letterSpacing ?? 0,
      scrollback: session.terminal.scrollback,
      cursorBlink: true,
      allowProposedApi: true,
      theme: toXtermTheme(schemeById(session.terminal.scheme)),
      rightClickSelectsWord: false,
    });
    // DECCOLM (CSI ? 3 h / l): the host asks for 132 or 80 columns. Handled here instead of by
    // xterm.js, which would reset the whole terminal; other modes in the same sequence still apply.
    const deccolm = (cols: 80 | 132) => (params: (number | number[])[]) => {
      if (params.includes(3) && this.behavior.hostColumnSwitch) this.setColumns(cols === 132 ? 132 : null, true);
      return false;
    };
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, deccolm(132));
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, deccolm(80));
    this.emulation = emulationFor(session.terminal.terminalType);
    this.emulationFilter = createEmulationFilter(this.emulation, {
      reply: (text) => { if (this.connectionId && this.status === 'connected') window.kg.write(this.connectionId, text); },
      cursor: () => ({ row: this.term.buffer.active.cursorY, col: this.term.buffer.active.cursorX }),
    });
    this.lineSizes = new LineSizes(this.term, () => this.termEl.querySelector('.xterm-rows'));
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri)));

    this.termEl = h('div', { class: 'term-body' });
    this.paneDot = h('span', { class: 'dot' });
    this.host = h('div', { class: 'term-host' },
      h('div', { class: 'pane-title' }, this.paneDot, (this.paneName = h('span', {}, session.name)),
        h('span', { class: 'sub' }, `${PROTOCOL_LABELS[session.protocol]} ${sessionTarget(session)}`)),
      this.termEl,
      (this.hexEl = h('pre', { class: 'hex-view', hidden: true, title: 'Bytes received, newest at the bottom' })));
    this.host.addEventListener('mousedown', () => { if (!this.host.classList.contains('active')) events.onActivate(this); });
    this.dot = h('span', { class: 'dot' });
    this.titleEl = h('span', { class: 'title' }, session.name);
    this.recBadge = h('span', { class: 'rec', hidden: true, title: 'Logging to a file' }, 'LOG');
    this.recBadge2 = h('span', { class: 'rec script', hidden: true, title: 'Recording a script' }, 'REC');
    this.tabEl = h('div', { class: 'tab', role: 'tab', draggable: 'true', title: `${PROTOCOL_LABELS[session.protocol]}: ${sessionTarget(session)}` },
      this.dot, this.titleEl, this.recBadge, this.recBadge2,
      h('button', { class: 'close', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); events.onClose(this); } }, '×'));
    this.tabEl.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); events.onClose(this); }
    });
    this.tabEl.addEventListener('click', () => { events.onActivate(this); });
    this.tabEl.addEventListener('contextmenu', (e) => { e.preventDefault(); events.onTabMenu?.(this, e); });
    this.tabEl.addEventListener('dblclick', () => events.onAction?.('rename-tab'));

    this.term.onData((d) => {
      if (this.lineInput) return this.lineInput(d);
      if (this.locked) return;
      if (this.connectionId && this.status === 'connected') window.kg.write(this.connectionId, translateKeys(this.emulation, d));
      else if (this.status === 'disconnected' || this.status === 'error') {
        if (d === '\r') { this.cancelRetry(); void this.connect(); }
        else if (d === '\x1b' && this.retry.timer) { this.cancelRetry(); this.term.write('\x1b[90mAuto reconnect cancelled. Press Enter to reconnect.\x1b[0m\r\n'); }
      }
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.connectionId) window.kg.resize(this.connectionId, cols, rows);
      events.onChange(this);
    });
    this.host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if ((e.target as HTMLElement).closest('.pane-title')) return events.onTabMenu?.(this, e);
      switch (this.behavior.rightClick) {
        case 'menu': events.onTerminalMenu?.(this, e); break;
        case 'paste': void this.paste(); break;
        default: if (this.term.hasSelection()) void this.copy(); else void this.paste(); // copies when something is selected
      }
    });
    this.termEl.addEventListener('auxclick', (e) => {
      if (e.button === 1 && this.behavior.middleClickPaste) { e.preventDefault(); void this.paste(); }
    });
    this.term.onSelectionChange(() => {
      if (this.behavior.copyOnSelect && this.term.hasSelection()) void navigator.clipboard.writeText(this.term.getSelection());
    });
    this.term.onBell(() => this.ring());
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !this.keymap.length) return true;
      const m = findMapping(this.keymap, e);
      if (!m) return true;
      e.preventDefault();
      if (m.kind === 'send' && m.text) this.send(unescapeSendText(m.text));
      else if (m.kind === 'action' && m.action) events.onAction?.(m.action);
      return false;
    });
    this.resizeObserver = new ResizeObserver(() => this.refit());
    this.keywords = new KeywordHighlighter(this.term);
  }

  mount(parent: HTMLElement): void {
    parent.append(this.host);
    this.term.open(this.termEl);
    this.resizeObserver.observe(this.termEl);
  }

  /** Fixed column count (132 mode), or null to fit the window. */
  columns: number | null = null;

  /**
   * Switches to a fixed number of columns (null: back to fitting the window). The screen is not
   * cleared, so a host that redraws right after switching keeps its output.
   */
  setColumns(cols: number | null, _fromHost = false): void {
    if (this.columns === cols) return;
    this.columns = cols;
    this.refit();
    this.events.onChange(this);
  }

  refit(): void {
    if (!(this.termEl.clientWidth > 0 && this.termEl.clientHeight > 0)) return;
    const base = Math.max(6, this.session.terminal.fontSize + this.zoom);
    try {
      if (this.columns === null) {
        if (this.term.options.fontSize !== base) this.term.options.fontSize = base;
        this.fit.fit();
        return;
      }
      if (this.term.options.fontSize !== base) this.term.options.fontSize = base;
      const at = this.fit.proposeDimensions();
      if (!at) return;
      const font = fontForColumns(base, at.cols, this.columns);
      if (font !== base) this.term.options.fontSize = font;
      const dims = this.fit.proposeDimensions();
      if (dims && (dims.rows !== this.term.rows || this.term.cols !== this.columns)) this.term.resize(this.columns, dims.rows);
    } catch { /* not laid out yet */ }
  }

  /** Opens a web search for the selected text in the browser. */
  searchWeb(): boolean {
    const text = this.term.getSelection();
    if (!text.trim()) return false;
    const url = webSearchLink(this.behavior.webSearchUrl, text);
    if (url) window.open(url);
    return !!url;
  }

  async connect(): Promise<void> {
    this.userDisconnected = false;
    if (this.retry.timer) clearTimeout(this.retry.timer);
    this.retry.timer = 0;
    const target = sessionTarget(this.session);
    this.setStatus('connecting', `Connecting to ${target}...`);
    this.term.write(this.session.protocol === 'local'
      ? `\x1b[90mStarting ${target || 'the default shell'}...\x1b[0m\r\n`
      : `\x1b[90mConnecting to ${target} (${PROTOCOL_LABELS[this.session.protocol]})...\x1b[0m\r\n`);
    await unlockForSession(this.session);
    this.connectionId = await window.kg.open(this.session, this.term.cols, this.term.rows);
    this.events.onChange(this);
  }

  disconnect(): void {
    this.userDisconnected = true;
    this.cancelRetry();
    if (this.connectionId && (this.status === 'connected' || this.status === 'connecting')) window.kg.close(this.connectionId);
  }

  private readonly outputListeners = new Set<(text: string) => void>();
  private outputDecoder: TextDecoder | null = null;

  /** Calls `fn` with the host's output as it arrives, until the returned function is called (extension API 3). */
  onOutput(fn: (text: string) => void): () => void {
    this.outputListeners.add(fn);
    return () => { this.outputListeners.delete(fn); if (!this.outputListeners.size) this.outputDecoder = null; };
  }

  handleData(data: Uint8Array): void {
    this.received.push(data);
    if (this.outputListeners.size) {
      this.outputDecoder ??= new TextDecoder();
      const text = this.outputDecoder.decode(data, { stream: true });
      for (const fn of [...this.outputListeners]) { try { fn(text); } catch { /* an extension's error must not stop the terminal */ } }
    }
    if (this.hexVisible) this.scheduleHex();
    if (this.session.terminal.answerback && data.includes(0x05)) this.answerback();
    const printed = this.printer.filter(data);
    const screen = this.emulationFilter && printed.length ? this.emulationFilter.filter(printed) : printed;
    if (screen.length) this.term.write(screen, () => { this.keywords.schedule(); this.scheduleScreen(); });
  }

  /** Replies to ENQ with the session's answerback text (even while the tab is locked, like a real terminal). */
  private answerback(): void {
    if (this.connectionId && this.status === 'connected') window.kg.write(this.connectionId, unescapeSendText(expandAnswerback(this.session.terminal.answerback!, this.session)));
  }

  private async printJob(bytes: Uint8Array, kind: 'controller' | 'auto'): Promise<void> {
    const { pages } = printableText(bytes);
    if (!pages.some((p) => p.trim())) return;
    this.term.write(`\r\n\x1b[90mThe host sent a print job (${bytes.length} bytes${kind === 'auto' ? ', auto print' : ''}).\x1b[0m\r\n`);
    const r = await window.kg.printText(`${this.session.name} - host print`, pages);
    if (!r.ok) this.term.write(`\x1b[33mPrinting failed: ${r.error}\x1b[0m\r\n`);
  }

  /** The text on screen now (the visible rows, wherever the view is scrolled). */
  screenText(): string {
    const buf = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = buf.viewportY; y < buf.viewportY + this.term.rows; y++) lines.push(buf.getLine(y)?.translateToString(true) ?? '');
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  }

  private screenTimer: number | null = null;
  private scheduleScreen(): void {
    if (!this.events.onScreen) return;
    if (this.screenTimer !== null) clearTimeout(this.screenTimer);
    this.screenTimer = window.setTimeout(() => { this.screenTimer = null; this.events.onScreen?.(this); }, 150);
  }

  private overlayEl: HTMLElement | null = null;
  /** A layer over the top right of the terminal, for extensions' badges. */
  overlay(): HTMLElement {
    if (!this.overlayEl) {
      this.overlayEl = h('div', { class: 'ext-overlay' });
      this.termEl.append(this.overlayEl);
    }
    return this.overlayEl;
  }

  private markEl: HTMLElement | null = null;
  /** Highlights screen rows (0 is the top row) for an extension's panel; null removes it. */
  markLines(rows: { from: number; to: number } | null): void {
    if (!rows) { if (this.markEl) this.markEl.hidden = true; return; }
    const screen = this.termEl.querySelector('.xterm-screen') as HTMLElement | null;
    if (!screen || !this.term.rows) return;
    if (!this.markEl) { this.markEl = h('div', { class: 'term-mark' }); this.termEl.append(this.markEl); }
    const rowH = screen.clientHeight / this.term.rows;
    const from = Math.max(0, Math.min(rows.from, this.term.rows - 1));
    const to = Math.max(from, Math.min(rows.to, this.term.rows - 1));
    const top = screen.getBoundingClientRect().top - this.termEl.getBoundingClientRect().top;
    Object.assign(this.markEl.style, { top: `${top + from * rowH}px`, height: `${(to - from + 1) * rowH}px` });
    this.markEl.hidden = false;
  }

  /** The lines on screen now, top to bottom (trailing blank lines dropped). */
  screenLines(): string[] {
    const text = this.screenText();
    return text ? text.split('\n') : [];
  }

  /** The text of the line the cursor is on (where a prompt and what is typed after it are). */
  cursorLineText(): string {
    const buf = this.term.buffer.active;
    return buf.getLine(buf.baseY + buf.cursorY)?.translateToString(true) ?? '';
  }

  selectionText(): string {
    return this.term.getSelection();
  }

  get hexVisible(): boolean {
    return !this.hexEl.hidden;
  }

  /** Shows or hides a hex dump of the bytes received, under the terminal. */
  toggleHex(show = !this.hexVisible): void {
    this.hexEl.hidden = !show;
    if (show) this.renderHex();
    this.refit();
  }

  private scheduleHex(): void {
    if (this.hexTimer !== null) return;
    this.hexTimer = window.setTimeout(() => { this.hexTimer = null; this.renderHex(); }, 200);
  }

  private renderHex(): void {
    const { offset, bytes } = this.received.tail(4096);
    const lines = hexDump(bytes, offset);
    this.hexEl.textContent = lines.length ? lines.join('\n') : 'Nothing received yet.';
    this.hexEl.scrollTop = this.hexEl.scrollHeight;
  }

  /** Sends text as if typed, when connected. Returns whether it was sent. */
  /** While locked, the screen is covered and nothing typed or sent reaches the session. */
  locked = false;

  send(text: string): boolean {
    if (this.locked) return false;
    if (!this.connectionId || this.status !== 'connected') return false;
    window.kg.write(this.connectionId, text);
    return true;
  }

  setLogPath(path: string | null): void {
    this.logPath = path;
    this.logPaused = false;
    this.updateLogBadge();
  }

  /**
   * Asks sign-in questions in the terminal: the title and instructions as the host sent them
   * (so MFA QR codes keep their shape), then one line per prompt. Null when cancelled (Ctrl+C or Esc).
   */
  async readPrompts(p: CredentialPrompt): Promise<string[] | null> {
    const t = this.term;
    const intro = [p.title, p.instructions].filter((x) => x && x.trim()).map((x) => promptText(x.replace(/\s+$/, ''))).join('\r\n');
    if (intro) t.write(`\r\n${intro}\r\n`);
    const answers: string[] = [];
    for (const q of p.prompts) {
      t.write(promptText(q.prompt));
      const value = await new Promise<string | null>((resolve) => {
        const reader = new LineReader(q.echo);
        this.lineInput = (d) => {
          const r = reader.feed(d);
          if (r.echo) t.write(r.echo);
          if (r.done) { this.lineInput = null; resolve(r.done.value); }
        };
      });
      if (value === null) return null;
      answers.push(value);
    }
    return answers;
  }

  /** Stops a prompt in progress (the connection closed). */
  cancelPrompt(): void {
    this.lineInput?.('\x03');
  }

  setRecording(connectionId: string | null): void {
    this.recording = connectionId;
    this.recBadge2.hidden = !connectionId;
    this.events.onChange(this);
  }

  setLogPaused(paused: boolean): void {
    this.logPaused = paused;
    this.updateLogBadge();
  }

  private updateLogBadge(): void {
    const path = this.logPath;
    this.recBadge.hidden = !path;
    this.recBadge.textContent = this.logPaused ? 'PAUSED' : 'LOG';
    this.recBadge.classList.toggle('paused', this.logPaused);
    this.recBadge.title = path ? `${this.logPaused ? 'Logging paused' : 'Logging'} to ${path}` : '';
    this.events.onChange(this);
  }

  setStatus(status: ConnectionStatus, message = ''): void {
    if (status === 'connected' && this.status !== 'connected') this.connectedAt = Date.now();
    else if (status !== 'connected') this.connectedAt = null;
    const was = this.status;
    this.status = status;
    if (status === 'disconnected' || status === 'error') this.cancelPrompt();
    this.statusMessage = message;
    this.dot.className = `dot ${status}`;
    this.paneDot.className = `dot ${status}`;
    if (status === 'connected') this.retry = { attempt: 0, timer: 0, wasConnected: true };
    if ((status === 'disconnected' || status === 'error') && was !== status) {
      this.printer.flush();
      const color = status === 'error' ? '31' : '90';
      this.term.write(`\r\n\x1b[${color}m${message || 'Disconnected.'}\x1b[0m\r\n`);
      if (!this.scheduleRetry(status)) this.term.write('\x1b[90mPress Enter to reconnect.\x1b[0m\r\n');
    }
    this.events.onChange(this);
  }

  /** True while an automatic reconnect is waiting. */
  get reconnecting(): boolean {
    return !!this.retry.timer;
  }

  /**
   * Starts the next automatic reconnect when the session asks for it and the connection dropped
   * on its own (an error after it had been up). Returns whether one was scheduled.
   */
  private scheduleRetry(status: ConnectionStatus): boolean {
    const opts = this.session.reconnect;
    if (!opts?.enabled || this.userDisconnected || status !== 'error' || !this.retry.wasConnected) return false;
    if (this.retry.attempt >= opts.maxAttempts) {
      this.term.write(`\x1b[33mGave up after ${opts.maxAttempts} reconnect attempts.\x1b[0m\r\n`);
      this.retry.wasConnected = false;
      return false;
    }
    this.retry.attempt += 1;
    const wait = reconnectDelay(this.retry.attempt);
    this.term.write(`\x1b[90mReconnecting in ${wait}s (attempt ${this.retry.attempt} of ${opts.maxAttempts}). Press Enter to retry now or Esc to cancel.\x1b[0m\r\n`);
    this.retry.timer = setTimeout(() => { this.retry.timer = 0; void this.connect(); }, wait * 1000);
    return true;
  }

  private cancelRetry(): void {
    if (this.retry.timer) clearTimeout(this.retry.timer);
    this.retry = { attempt: 0, timer: 0, wasConnected: false };
  }

  setActive(active: boolean): void {
    this.host.classList.toggle('active', active);
    this.tabEl.classList.toggle('active', active);
    this.tabEl.setAttribute('aria-selected', String(active));
    if (active) this.tabEl.classList.remove('rang');
    if (active) {
      requestAnimationFrame(() => { this.refit(); this.term.focus(); });
    }
  }

  async copy(): Promise<void> {
    if (this.locked) return;
    const text = this.term.getSelection();
    if (text) await navigator.clipboard.writeText(text);
  }

  /**
   * Pastes the clipboard. Several lines, or a long line, open the paste preview first (Terminal
   * Options > Paste safety); `preview` always opens it, offering Send Slowly first.
   */
  async paste(preview = false): Promise<void> {
    if (this.locked) return;
    const text = await navigator.clipboard.readText();
    if (!text) return;
    if (this.slowSend) { this.term.write(`\r\n\x1b[33m${tr('Still sending the last paste. Press Stop to end it first.')}\x1b[0m\r\n`); return; }
    if (this.status !== 'connected' || (!preview && !needsPasteConfirm(text, this.behavior))) { this.term.paste(text); return; }
    const b = this.behavior;
    const choice = await pasteDialog(text, this.displayTitle, { slow: preview || b.pasteSlowly, lineDelay: b.pasteLineDelay, charDelay: b.pasteCharDelay });
    if (!choice || !choice.text) return;
    if (choice.slow !== b.pasteSlowly || choice.lineDelay !== b.pasteLineDelay || choice.charDelay !== b.pasteCharDelay) {
      this.events.onBehaviorPatch?.({ pasteSlowly: choice.slow, pasteLineDelay: choice.lineDelay, pasteCharDelay: choice.charDelay });
    }
    this.term.focus();
    if (choice.slow) await this.sendSlowly(choice.text, choice);
    else this.term.paste(choice.text);
  }

  private slowSend: { cancel: boolean; el: HTMLElement } | null = null;

  /** True while a slow paste is going out. */
  get sendingSlowly(): boolean {
    return !!this.slowSend;
  }

  /** Stops a slow paste. */
  stopSlowSend(): void {
    if (this.slowSend) this.slowSend.cancel = true;
  }

  /** Sends text a line (or a character) at a time, with a Stop bar over the terminal. */
  async sendSlowly(text: string, opts: SlowSendOptions): Promise<boolean> {
    if (this.slowSend) return false;
    const label = h('span', {});
    const bar = h('div', { class: 'paste-progress', role: 'status' }, label,
      h('button', { class: 'btn small', onclick: () => this.stopSlowSend() }, 'Stop'));
    const state = { cancel: false, el: bar };
    this.slowSend = state;
    this.termEl.append(bar);
    const total = pasteStats(text).lines;
    const show = (line: number) => { label.textContent = `${tr('Sending slowly')}: ${line} / ${total}`; };
    show(0);
    try {
      return await sendSlowly(text, opts, {
        write: (piece) => this.send(piece),
        sleep: (ms) => new Promise((r) => window.setTimeout(r, ms)),
        progress: (line) => show(line),
        cancelled: () => state.cancel,
      });
    } finally {
      bar.remove();
      this.slowSend = null;
    }
  }

  get displayTitle(): string {
    return this.customTitle || this.session.name;
  }

  setTitle(title: string | null): void {
    this.customTitle = title?.trim() || null;
    this.titleEl.textContent = this.displayTitle;
    this.paneName.textContent = this.displayTitle;
    this.events.onChange(this);
  }

  setGroup(group: string | null, color?: string): void {
    this.group = group || null;
    this.tabEl.style.setProperty('--group-color', color ?? 'transparent');
    this.tabEl.classList.toggle('grouped', !!this.group);
    this.host.style.setProperty('--group-color', color ?? 'transparent');
    this.host.classList.toggle('grouped', !!this.group);
    this.tabEl.title = `${this.group ? `Group ${this.group}. ` : ''}${PROTOCOL_LABELS[this.session.protocol]}: ${sessionTarget(this.session)}`;
    this.events.onChange(this);
  }

  applyBehavior(b: TerminalBehavior, keymap: KeyMapping[]): void {
    this.behavior = b;
    this.printer.enabled = b.hostPrinting;
    this.term.options.screenReaderMode = b.screenReader;
    this.keymap = keymap;
    this.term.options.wordSeparator = b.wordSeparators;
    this.term.options.cursorStyle = b.cursorStyle;
    this.term.options.cursorBlink = b.cursorBlink;
    this.term.options.macOptionIsMeta = b.altSendsMeta;
  }

  /** The bell: a flash, a short tone, and a marker on a background tab. */
  private ring(): void {
    const b = this.behavior.bell;
    if (b === 'none') return;
    if (b === 'visual' || b === 'both') {
      this.host.classList.remove('bell');
      void this.host.offsetWidth; // restart the animation
      this.host.classList.add('bell');
    }
    if (b === 'sound' || b === 'both') beep();
    if (!this.tabEl.classList.contains('active')) this.tabEl.classList.add('rang');
  }

  /** Applies the app default scheme unless the session chose its own (and it still exists). */
  applyScheme(defaultId: string): void {
    const scheme = this.schemeFor(defaultId);
    this.term.options.theme = toXtermTheme(scheme);
    this.termEl.style.background = scheme.background;
    // A scheme can bring its own font, used only while the session keeps the default font.
    const usesDefaultFont = this.session.terminal.fontFamily === DEFAULT_TERMINAL.fontFamily;
    const font = scheme.fontFamily && usesDefaultFont ? scheme.fontFamily : this.session.terminal.fontFamily;
    if (this.term.options.fontFamily !== font) { this.term.options.fontFamily = font; this.refit(); }
  }

  /** The scheme this tab draws with: its own or the app default, in the light or dark version the app is in. */
  schemeFor(defaultId: string): ColorScheme {
    const own = this.session.terminal.scheme;
    return forMode(schemeById(hasScheme(own) ? own : defaultId), document.body.classList.contains('light'));
  }

  setZoom(delta: number | 'reset'): void {
    this.zoom = delta === 'reset' ? 0 : Math.max(-8, Math.min(24, this.zoom + delta));
    this.refit();
  }

  dispose(): void {
    if (this.hexTimer !== null) clearTimeout(this.hexTimer);
    this.disconnect();
    this.cancelRetry();
    this.resizeObserver.disconnect();
    this.keywords.dispose();
    this.term.dispose();
    this.host.remove();
    this.tabEl.remove();
  }
}

let audio: AudioContext | null = null;
/** A short, soft tone made on the fly (no sound files). */
function beep(): void {
  try {
    audio ??= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.08, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.15);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.16);
  } catch { /* no audio device */ }
}

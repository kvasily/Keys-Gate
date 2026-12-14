// A tab: one xterm.js terminal bound to one SSH connection.
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { schemeById, toXtermTheme } from '../shared/themes';
import { PROTOCOL_LABELS, reconnectDelay, sessionTarget, type ConnectionStatus, type SessionConfig } from '../shared/types';
import { h } from './dom';
import { KeywordHighlighter } from './keywordHighlighter';


export class TerminalTab {
  readonly term: Terminal;
  readonly host: HTMLDivElement;
  private readonly termEl: HTMLDivElement;
  private readonly paneDot: HTMLSpanElement;
  readonly tabEl: HTMLDivElement;
  connectionId: string | null = null;
  status: ConnectionStatus = 'disconnected';
  statusMessage = '';
  private readonly fit = new FitAddon();
  readonly search = new SearchAddon();
  private readonly dot: HTMLSpanElement;
  private readonly titleEl: HTMLSpanElement;
  private resizeObserver: ResizeObserver;
  private zoom = 0;
  readonly keywords: KeywordHighlighter;
  logPath: string | null = null;
  private readonly recBadge: HTMLSpanElement;
  /** Auto-reconnect state: attempts so far in this outage, and the pending timer. */
  private retry = { attempt: 0, timer: 0 as ReturnType<typeof setTimeout> | 0, wasConnected: false };
  private userDisconnected = false;

  constructor(
    readonly session: SessionConfig,
    private readonly events: { onActivate(t: TerminalTab): void; onClose(t: TerminalTab): void; onChange(t: TerminalTab): void },
  ) {
    this.term = new Terminal({
      fontFamily: session.terminal.fontFamily,
      fontSize: session.terminal.fontSize,
      scrollback: session.terminal.scrollback,
      cursorBlink: true,
      allowProposedApi: true,
      theme: toXtermTheme(schemeById(session.terminal.scheme)),
      rightClickSelectsWord: false,
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new WebLinksAddon((_e, uri) => window.open(uri)));

    this.termEl = h('div', { class: 'term-body' });
    this.paneDot = h('span', { class: 'dot' });
    this.host = h('div', { class: 'term-host' },
      h('div', { class: 'pane-title' }, this.paneDot, h('span', {}, session.name),
        h('span', { class: 'sub' }, `${PROTOCOL_LABELS[session.protocol]} ${sessionTarget(session)}`)),
      this.termEl);
    this.host.addEventListener('mousedown', () => { if (!this.host.classList.contains('active')) events.onActivate(this); });
    this.dot = h('span', { class: 'dot' });
    this.titleEl = h('span', { class: 'title' }, session.name);
    this.recBadge = h('span', { class: 'rec', hidden: true, title: 'Logging to a file' }, 'LOG');
    this.tabEl = h('div', { class: 'tab', role: 'tab', draggable: 'true', title: `${PROTOCOL_LABELS[session.protocol]}: ${sessionTarget(session)}` },
      this.dot, this.titleEl, this.recBadge,
      h('button', { class: 'close', title: 'Close tab', onclick: (e: Event) => { e.stopPropagation(); events.onClose(this); } }, '×'));
    this.tabEl.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); events.onClose(this); }
    });
    this.tabEl.addEventListener('click', () => events.onActivate(this));

    this.term.onData((d) => {
      if (this.connectionId && this.status === 'connected') window.skrt.write(this.connectionId, d);
      else if (this.status === 'disconnected' || this.status === 'error') {
        if (d === '\r') { this.cancelRetry(); void this.connect(); }
        else if (d === '\x1b' && this.retry.timer) { this.cancelRetry(); this.term.write('\x1b[90mAuto reconnect cancelled. Press Enter to reconnect.\x1b[0m\r\n'); }
      }
    });
    this.term.onResize(({ cols, rows }) => {
      if (this.connectionId) window.skrt.resize(this.connectionId, cols, rows);
      events.onChange(this);
    });
    this.host.addEventListener('contextmenu', (e) => {
      // Right-click pastes, or copies when there is a selection.
      e.preventDefault();
      if (this.term.hasSelection()) void this.copy();
      else void this.paste();
    });
    this.resizeObserver = new ResizeObserver(() => this.refit());
    this.keywords = new KeywordHighlighter(this.term);
  }

  mount(parent: HTMLElement): void {
    parent.append(this.host);
    this.term.open(this.termEl);
    this.resizeObserver.observe(this.termEl);
  }

  refit(): void {
    if (this.termEl.clientWidth > 0 && this.termEl.clientHeight > 0) {
      try { this.fit.fit(); } catch { /* not laid out yet */ }
    }
  }

  async connect(): Promise<void> {
    this.userDisconnected = false;
    if (this.retry.timer) clearTimeout(this.retry.timer);
    this.retry.timer = 0;
    const target = sessionTarget(this.session);
    this.setStatus('connecting', `Connecting to ${target}...`);
    this.term.write(`\x1b[90mConnecting to ${target} (${PROTOCOL_LABELS[this.session.protocol]})...\x1b[0m\r\n`);
    this.connectionId = await window.skrt.open(this.session, this.term.cols, this.term.rows);
    this.events.onChange(this);
  }

  disconnect(): void {
    this.userDisconnected = true;
    this.cancelRetry();
    if (this.connectionId && (this.status === 'connected' || this.status === 'connecting')) window.skrt.close(this.connectionId);
  }

  handleData(data: Uint8Array): void {
    this.term.write(data, () => this.keywords.schedule());
  }

  /** Sends text as if typed, when connected. Returns whether it was sent. */
  send(text: string): boolean {
    if (!this.connectionId || this.status !== 'connected') return false;
    window.skrt.write(this.connectionId, text);
    return true;
  }

  setLogPath(path: string | null): void {
    this.logPath = path;
    this.recBadge.hidden = !path;
    this.recBadge.title = path ? `Logging to ${path}` : '';
    this.events.onChange(this);
  }

  setStatus(status: ConnectionStatus, message = ''): void {
    const was = this.status;
    this.status = status;
    this.statusMessage = message;
    this.dot.className = `dot ${status}`;
    this.paneDot.className = `dot ${status}`;
    if (status === 'connected') this.retry = { attempt: 0, timer: 0, wasConnected: true };
    if ((status === 'disconnected' || status === 'error') && was !== status) {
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
    if (active) {
      requestAnimationFrame(() => { this.refit(); this.term.focus(); });
    }
  }

  async copy(): Promise<void> {
    const text = this.term.getSelection();
    if (text) await navigator.clipboard.writeText(text);
  }

  async paste(): Promise<void> {
    const text = await navigator.clipboard.readText();
    if (text) this.term.paste(text);
  }

  /** Applies the app default scheme unless the session chose its own. */
  applyScheme(defaultId: string): void {
    const scheme = schemeById(this.session.terminal.scheme ?? defaultId);
    this.term.options.theme = toXtermTheme(scheme);
    this.termEl.style.background = scheme.background;
  }

  setZoom(delta: number | 'reset'): void {
    this.zoom = delta === 'reset' ? 0 : Math.max(-8, Math.min(24, this.zoom + delta));
    this.term.options.fontSize = Math.max(6, this.session.terminal.fontSize + this.zoom);
    this.refit();
  }

  dispose(): void {
    this.disconnect();
    this.cancelRetry();
    this.resizeObserver.disconnect();
    this.keywords.dispose();
    this.term.dispose();
    this.host.remove();
    this.tabEl.remove();
  }
}

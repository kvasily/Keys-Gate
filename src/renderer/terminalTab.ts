// A tab: one xterm.js terminal bound to one SSH connection.
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { PROTOCOL_LABELS, sessionTarget, type ConnectionStatus, type SessionConfig } from '../shared/types';
import { h } from './dom';
import { KeywordHighlighter } from './keywordHighlighter';

const THEME = {
  background: '#1b1f24',
  foreground: '#d5dae1',
  cursor: '#2bb3a3',
  cursorAccent: '#1b1f24',
  selectionBackground: '#2bb3a355',
  black: '#1b1f24', red: '#e06c6c', green: '#4cc38a', yellow: '#e3b341',
  blue: '#5aa2e8', magenta: '#c08add', cyan: '#2bb3a3', white: '#d5dae1',
  brightBlack: '#5c6673', brightRed: '#f08a8a', brightGreen: '#6fdca6', brightYellow: '#f2cc6b',
  brightBlue: '#82bdf5', brightMagenta: '#d6a9ee', brightCyan: '#5fd4c6', brightWhite: '#ffffff',
};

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
      theme: THEME,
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
      else if (d === '\r' && (this.status === 'disconnected' || this.status === 'error')) void this.connect();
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
    const target = sessionTarget(this.session);
    this.setStatus('connecting', `Connecting to ${target}...`);
    this.term.write(`\x1b[90mConnecting to ${target} (${PROTOCOL_LABELS[this.session.protocol]})...\x1b[0m\r\n`);
    this.connectionId = await window.skrt.open(this.session, this.term.cols, this.term.rows);
    this.events.onChange(this);
  }

  disconnect(): void {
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
    if ((status === 'disconnected' || status === 'error') && was !== status) {
      const color = status === 'error' ? '31' : '90';
      this.term.write(`\r\n\x1b[${color}m${message || 'Disconnected.'}\x1b[0m\r\n\x1b[90mPress Enter to reconnect.\x1b[0m\r\n`);
    }
    this.events.onChange(this);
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

  setZoom(delta: number | 'reset'): void {
    this.zoom = delta === 'reset' ? 0 : Math.max(-8, Math.min(24, this.zoom + delta));
    this.term.options.fontSize = Math.max(6, this.session.terminal.fontSize + this.zoom);
    this.refit();
  }

  dispose(): void {
    this.disconnect();
    this.resizeObserver.disconnect();
    this.keywords.dispose();
    this.term.dispose();
    this.host.remove();
    this.tabEl.remove();
  }
}

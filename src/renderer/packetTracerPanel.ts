// The Packet Tracer panel in the side dock: the routers, switches and PCs of the network open in
// Packet Tracer, grouped by kind. Clicking one opens its command line in a tab, or switches to
// that tab when it is already open. Once Key's Gate is paired, the panel opens by itself when
// Packet Tracer starts answering, and the list is read again every few seconds, which is also
// how renames made in Packet Tracer reach the tabs and saved sessions here.
import { h } from './dom';
import { tr } from './localize';
import type { SideDock } from './sideDock';
import { findRenames, groupDevices, type PtDevice, type PtRename } from '../shared/packetTracer';

const api = window.kg;
const KEY = 'packet-tracer';
const SYNC_MS = 8_000;

/** A tab on a Packet Tracer device, as the panel needs to know it. */
export interface PtTabInfo { device: string; connected: boolean; active: boolean }

export interface PacketTracerPanelEvents {
  tabs(): PtTabInfo[];
  open(device: PtDevice): void;
  /** Pairing window; resolves when it closes. */
  pair(): Promise<void>;
  /** Asks for a new name and renames the device in Packet Tracer and here. */
  rename(device: PtDevice): Promise<void>;
  /** Devices renamed in Packet Tracer since the last read. */
  renamed(renames: PtRename[]): void;
}

export class PacketTracerPanel {
  private readonly body: HTMLElement;
  private readonly status = h('div', { class: 'pt-panel-status small muted' });
  private readonly list = h('div', { class: 'pt-panel-list' });
  private devices: PtDevice[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  /** The user closed the panel: it doesn't pop up again by itself in this run. */
  private dismissed = false;
  private showingByItself = false;
  /** A read just finished: show it instead of asking again. */
  private fresh = false;

  constructor(private readonly dock: SideDock, private readonly events: PacketTracerPanelEvents) {
    this.body = dock.add(KEY, 'Packet Tracer').body;
    this.body.classList.add('pt-panel');
    const refresh = h('button', { type: 'button', class: 'btn small', title: 'Read the device list from Packet Tracer again' }, 'Refresh');
    refresh.addEventListener('click', () => void this.sync(true));
    const pairBtn = h('button', { type: 'button', class: 'btn small', title: 'Make or show the pairing file' }, 'Pairing...');
    pairBtn.addEventListener('click', () => void this.events.pair().then(() => this.sync(true)));
    this.body.append(h('div', { class: 'pt-panel-head' }, this.status, h('div', { class: 'inline' }, refresh, pairBtn)), this.list);
    dock.onVisibility(KEY, (visible) => {
      if (visible) {
        this.dismissed = false;
        if (this.fresh) this.render(); else void this.sync(true);
      } else if (!this.showingByItself) this.dismissed = true;
      this.showingByItself = false;
    });
  }

  /** Starts reading the device list in the background. Call once the window is unlocked. */
  start(): void {
    if (this.timer) return;
    void this.sync();
    this.timer = setInterval(() => void this.sync(), SYNC_MS);
  }

  show(): void { this.dismissed = false; this.dock.show(KEY); }
  toggle(): void { if (this.dock.isVisible(KEY)) this.dock.close(KEY); else this.show(); }

  /** Marks which devices have a tab open; call when tabs open, close, connect or switch. */
  syncTabs(): void {
    if (!this.dock.isVisible(KEY)) return;
    const tabs = this.events.tabs();
    for (const row of this.list.querySelectorAll<HTMLElement>('.pt-row')) {
      const name = (row.dataset.device ?? '').toLowerCase();
      const mine = tabs.filter((x) => x.device.toLowerCase() === name);
      row.classList.toggle('open', mine.length > 0);
      row.classList.toggle('connected', mine.some((x) => x.connected));
      row.classList.toggle('active', mine.some((x) => x.active));
    }
  }

  /**
   * Reads the device list. In the background it only asks while it matters: the panel shows,
   * a Packet Tracer tab is open, or the panel may still pop up by itself.
   */
  async sync(loud = false): Promise<void> {
    if (this.busy) return;
    if (!loud && !this.dock.isVisible(KEY) && this.dismissed && !this.events.tabs().length) return;
    this.busy = true;
    try {
      if (!loud && !(await api.ptStatus()).paired) return;
      if (loud) this.status.textContent = tr('Asking Packet Tracer...');
      const r = await api.ptDevices();
      if (!r.ok) {
        if (this.dock.isVisible(KEY)) this.renderProblem(r.error, !!r.needsPairing);
        return;
      }
      const renames = this.devices.length ? findRenames(this.devices, r.devices) : [];
      this.devices = r.devices;
      if (renames.length) this.events.renamed(renames);
      if (this.dock.isVisible(KEY)) this.render();
      else if (!this.dismissed) {
        this.fresh = true;
        this.showingByItself = true;
        this.dock.show(KEY);
      }
    } finally {
      this.busy = false;
    }
  }

  /** Called after a rename made here, so the next read doesn't report it as a Packet Tracer rename. */
  renamedHere(from: string, to: string): void {
    for (const d of this.devices) if (d.name === from) d.name = to;
    if (this.dock.isVisible(KEY)) this.render();
  }

  private renderProblem(error: string, needsPairing: boolean): void {
    this.fresh = false;
    this.status.textContent = error;
    this.status.classList.add('error');
    const pairNow = h('button', { type: 'button', class: 'btn primary' }, 'Pair with Packet Tracer...');
    pairNow.addEventListener('click', () => void this.events.pair().then(() => this.sync(true)));
    this.list.replaceChildren(needsPairing
      ? h('div', { class: 'pt-panel-empty' }, h('p', {}, 'Pair Key’s Gate with Packet Tracer once, and its devices show here.'), pairNow)
      : h('p', { class: 'pt-panel-empty small muted' }, 'Start Packet Tracer and open your network. This list fills in by itself.'));
  }

  private render(): void {
    this.fresh = false;
    this.status.classList.remove('error');
    const groups = groupDevices(this.devices);
    const count = groups.reduce((n, g) => n + g.devices.length, 0);
    this.status.textContent = count ? tr('{n} devices in Packet Tracer').replace('{n}', String(count)) : tr('No devices with a command line yet');
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.pt-row')?.dataset.device;
    const sections = groups.map((g) => h('section', { class: 'pt-group' },
      h('h4', {}, g.label),
      ...g.devices.map((d) => {
        const open = h('button', { type: 'button', class: 'pt-open', title: tr('Open {name}, or switch to its tab').replace('{name}', d.name) },
          h('span', { class: 'pt-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'pt-name', 'data-no-i18n': true }, d.name),
          h('span', { class: 'pt-model muted small', 'data-no-i18n': true }, d.model));
        open.addEventListener('click', () => this.events.open(d));
        const rename = h('button', { type: 'button', class: 'pt-rename icon-btn', title: tr('Rename {name} in Packet Tracer and here').replace('{name}', d.name), 'aria-label': 'Rename' }, '✎');
        rename.addEventListener('click', () => void this.events.rename(d));
        const row = h('div', { class: 'pt-row', 'data-device': d.name }, open, rename);
        row.addEventListener('keydown', (e) => { if (e.key === 'F2') { e.preventDefault(); rename.click(); } });
        return row;
      })));
    this.list.replaceChildren(...(sections.length ? sections : [h('p', { class: 'pt-panel-empty small muted' }, 'Add a router, switch or PC in Packet Tracer and it shows here.')]));
    if (focused) this.list.querySelector<HTMLElement>(`.pt-row[data-device="${CSS.escape(focused)}"] .pt-open`)?.focus();
    this.syncTabs();
  }
}

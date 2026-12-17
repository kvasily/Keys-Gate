// The "Running Config" view of the Cisco IOS panel: runs show running-config on the device in
// front, then shows an overview you can click through (sections, then each interface, VLAN,
// routing process and so on, with its key settings). Filler is left out but can be shown.
// Sections start folded, like the rest of the panel.
import type { ExtensionHost } from '../../../src/shared/extensionApi';
import { parseIosLine } from './iosHelp';
import { RunConfigCapture, overview, readConfig, shortInterface, type ConfigItem, type ConfigOverview, type Fact } from './runConfig';

export interface RunConfigView {
  /** Runs show running-config on the terminal in front and shows the result. */
  read(): void;
}

/** No output for this long means the device stopped answering. */
const QUIET_MS = 15000;

export function runConfigView(host: ExtensionHost, area: HTMLElement): RunConfigView {
  const { h, tr } = host;
  const status = h('p', { class: 'muted small rc-status' }, 'Runs show running-config on the router or switch in front and sums it up here.');
  const readBtn = h('button', { type: 'button', class: 'btn primary' }, 'Read Running Config');
  const cancelBtn = h('button', { type: 'button', class: 'btn', hidden: true }, 'Stop');
  const body = h('div', { class: 'rc-body' });
  area.append(h('div', { class: 'rc-bar' }, readBtn, cancelBtn), status, body);
  readBtn.addEventListener('click', () => read());

  let stop: (() => void) | null = null;
  let lastText = '';

  const say = (text: string, tone = '') => { status.className = `small rc-status ${tone || 'muted'}`; status.textContent = tr(text); };

  const factEl = (f: Fact) => h('span', { class: `rc-fact${f.tone ? ` rc-${f.tone}` : ''}` },
    h('span', { class: 'rc-label' }, f.label), ' ',
    f.text ? h('span', { class: 'rc-value' }, f.value) : h('span', { class: 'rc-value', 'data-no-i18n': true }, f.value));

  const itemEl = (it: ConfigItem, short: boolean) => {
    const raw = h('pre', { class: 'rc-raw', 'data-no-i18n': true, hidden: true }, it.lines.join('\n'));
    const name = it.titleText ? h('span', { class: 'rc-name' }, it.title) : h('span', { class: 'rc-name', 'data-no-i18n': true, title: it.title }, short ? shortInterface(it.title) : it.title);
    const row = h('div', { class: 'rc-item', role: 'button', tabindex: 0, title: tr('Click to show or hide its configuration') },
      h('div', { class: 'rc-item-head' }, name, h('span', { class: 'rc-facts' }, ...it.facts.map(factEl))), raw);
    const flip = () => { raw.hidden = !raw.hidden; row.classList.toggle('open', !raw.hidden); };
    row.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('.rc-raw')) flip(); });
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
    return row;
  };

  function render(ov: ConfigOverview, from: string): void {
    const sections = new Map<string, HTMLDetailsElement>();
    const sectionEls = ov.sections.map((s) => {
      const d = h('details', { class: 'rc-section' },
        h('summary', {}, h('span', {}, s.title), ' ', h('span', { class: 'rc-count' }, String(s.items.length))),
        ...s.items.map((it) => itemEl(it, s.id === 'interfaces')));
      if (s.id === 'interfaces' && ov.idleInterfaces.length) {
        d.append(h('div', { class: 'rc-idle' },
          h('span', { class: 'muted' }, 'Not set up'), ' ',
          h('span', { 'data-no-i18n': true }, ov.idleInterfaces.map((i) => shortInterface(i.name)).join(', '))));
      }
      sections.set(s.id, d);
      return d;
    });
    // Interfaces with nothing set up still get a section when they are all there is.
    if (!ov.sections.some((s) => s.id === 'interfaces') && ov.idleInterfaces.length) {
      const d = h('details', { class: 'rc-section' }, h('summary', {}, h('span', {}, 'Interfaces'), ' ', h('span', { class: 'rc-count' }, '0')),
        h('div', { class: 'rc-idle' }, h('span', { class: 'muted' }, 'Not set up'), ' ', h('span', { 'data-no-i18n': true }, ov.idleInterfaces.map((i) => shortInterface(i.name)).join(', '))));
      sections.set('interfaces', d);
      sectionEls.splice(0, 0, d);
    }
    const jump = (id: string) => {
      const d = sections.get(id);
      if (!d) return;
      d.open = true;
      d.scrollIntoView({ block: 'start', behavior: 'smooth' });
    };
    const chips = h('div', { class: 'rc-chips' }, ...ov.sections.map((s) => h('button', { type: 'button', class: 'rc-chip', onclick: () => jump(s.id) },
      h('span', {}, s.title), ' ', h('span', { class: 'rc-count' }, String(s.items.length)))));
    const head = h('div', { class: 'rc-overview' },
      h('div', { class: 'rc-host' },
        h('span', { class: 'rc-hostname', 'data-no-i18n': true }, ov.hostname ?? from),
        ov.version ? h('span', { class: 'muted small' }, 'IOS', ' ', h('span', { 'data-no-i18n': true }, ov.version)) : null),
      h('div', { class: 'small muted' },
        tr('{n} interfaces set up, {idle} not set up').replace('{n}', String(ov.sections.find((s) => s.id === 'interfaces')?.items.length ?? 0)).replace('{idle}', String(ov.idleInterfaces.length))),
      chips);
    const checks = ov.checks.length
      ? h('div', { class: 'rc-checks' }, h('div', { class: 'small' }, 'Worth a look'),
        ...ov.checks.map((c) => h('div', { class: `rc-check rc-${c.tone}`, title: c.detail }, c.text)))
      : null;
    const hidden = ov.hidden.length
      ? h('details', { class: 'rc-hidden' },
        h('summary', { class: 'muted small' }, tr('Left out: {n} lines of defaults and filler').replace('{n}', String(ov.hidden.length))),
        h('pre', { class: 'rc-raw', 'data-no-i18n': true }, ov.hidden.join('\n')))
      : null;
    const copy = h('button', { type: 'button', class: 'btn' }, 'Copy Config');
    copy.addEventListener('click', () => { void navigator.clipboard.writeText(lastText).then(() => { copy.textContent = tr('Copied'); setTimeout(() => { copy.textContent = tr('Copy Config'); }, 1500); }); });
    body.replaceChildren(head, checks ?? '', ...sectionEls, hidden ?? '', h('div', { class: 'rc-bar' }, copy),
      h('p', { class: 'muted small' }, 'Click a section, then an item, to see its lines. The running configuration is what the device uses now; it may not be saved yet.'));
  }

  function finish(cap: RunConfigCapture, from: string, why: 'done' | 'quiet' | 'stopped'): void {
    stop?.();
    stop = null;
    readBtn.hidden = false;
    cancelBtn.hidden = true;
    readBtn.textContent = tr('Read Again');
    const read = readConfig(cap.lines());
    if (read.error) { say(tr('The device answered: {error}').replace('{error}', read.error), 'rc-bad'); return; }
    if (!read.blocks.length) {
      say(why === 'stopped' ? 'Stopped.' : 'No configuration came back. Check that the terminal shows the device prompt, then try again.', 'rc-warn');
      return;
    }
    const ov = overview(read);
    lastText = read.blocks.flatMap((b) => [b.head, ...b.body]).join('\n');
    render(ov, from);
    const when = new Date().toLocaleTimeString(host.language, { hour: 'numeric', minute: '2-digit' });
    if (ov.complete) say(tr('Read from {device} at {time}.').replace('{device}', ov.hostname ?? from).replace('{time}', when));
    else say(why === 'stopped' ? 'Stopped before the end: showing what arrived.' : 'The device stopped answering before the end: showing what arrived.', 'rc-warn');
  }

  function read(): void {
    if (stop) return;
    const t = host.activeTerminal();
    if (!t || !t.connected) { say('Connect to a router or switch first, then try again.', 'rc-warn'); return; }
    const line = parseIosLine(t.cursorLine());
    if (!line.mode) { say('No Cisco IOS prompt at the cursor. Press Enter on the device so its prompt shows, then try again.', 'rc-warn'); return; }
    if (line.mode === 'user') { say('show running-config needs privileged EXEC mode (the # prompt). Type enable, then try again.', 'rc-warn'); return; }
    const from = line.prompt?.replace(/(\(.*\))?[>#]$/, '') ?? t.title;
    // In configuration modes the command needs "do" in front. Ctrl+U clears anything typed at the prompt.
    const command = line.mode === 'exec' ? 'show running-config' : 'do show running-config';
    const cap = new RunConfigCapture();
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const arm = () => { clearTimeout(quiet); quiet = setTimeout(() => finish(cap, from, 'quiet'), QUIET_MS); };
    const off = t.onOutput((text) => {
      arm();
      const r = cap.add(text);
      if (r.more) t.send(' '); // next page
      say(tr('Reading… {n} lines').replace('{n}', String(Math.max(0, cap.lines().length - 1))));
      if (r.done) finish(cap, from, 'done');
    });
    stop = () => { off(); clearTimeout(quiet); };
    cancelBtn.onclick = () => finish(cap, from, 'stopped');
    readBtn.hidden = true;
    cancelBtn.hidden = false;
    say('Reading…');
    arm();
    if (!t.send(`\x15${command}\r`)) finish(cap, from, 'stopped');
  }

  return { read };
}

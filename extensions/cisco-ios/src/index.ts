// The cisco-ios extension: help for configuring Cisco IOS routers and switches, in a panel beside
// the terminal. "On Screen" explains the mode and every line on the screen as it changes;
// "Commands" is a command reference with tasks, also used by Look Up IOS Command for the command
// at the cursor; "Running Config" sums up show running-config. A badge on the terminal shows the
// mode. Built into cisco-ios.kgext by scripts/build-extensions.mjs.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { viewedPanel } from '../../shared/panel';
import { explainView } from './explainUi';
import { iosHelpView, type DeviceCommands, type IosHelpHandle, type IosHelpOptions } from './helpUi';
import { deviceScanner } from './deviceScanUi';
import { runConfigView } from './runConfigUi';
import { registerCiscoNotes } from './notesUi';
import { IOS_COMMANDS, iosModeLabel, iosSyntax, parseIosLine, planIosLookup, searchIos } from './iosHelp';

export const EXTENSION_ID = 'cisco-ios';

function activate(host: ExtensionHost): void {
  const ui = viewedPanel(host, 'Cisco IOS', [
    { id: 'screen', label: 'On Screen', title: 'What the terminal shows, line by line' },
    { id: 'commands', label: 'Commands', title: 'IOS command reference and step-by-step tasks' },
    { id: 'config', label: 'Running Config', title: 'An overview of the running configuration, section by section' },
  ]);

  let helpShown = false;
  let help: IosHelpHandle | null = null;
  /** The mode of the prompt at the cursor of the terminal in front. */
  const liveMode = () => { const t = host.activeTerminal(); return t ? parseIosLine(t.cursorLine()).mode : undefined; };
  const scanner = deviceScanner(host);
  const learn = () => {
    if (scanner.busy) return;
    ui.open('commands');
    help?.scanStatus('Starting…', true);
    scanner.learn((text) => help?.scanStatus(text, true))
      .then((scan) => { help?.scanChanged(scan); help?.scanStatus(tr('Learned {n} commands from {device}.').replace('{device}', scan.hostname).replace('{n}', String(Object.values(scan.modes).reduce((n, m) => n + m!.top.length + Object.values(m!.sub).reduce((k, l) => k + l.length, 0), 0))), false); })
      .catch((e: Error) => help?.scanStatus(e.message, false, 'warn'));
  };
  const device: DeviceCommands = {
    get scan() { return scanner.current(host.activeTerminal()); },
    learn,
    stop: () => scanner.stop(),
    forget: (key) => { scanner.forget(key); help?.scanChanged(scanner.current(host.activeTerminal())); },
  };
  const tr = (s: string) => host.tr(s);
  const showHelp = (opts: IosHelpOptions, clearLine = false) => {
    helpShown = true;
    help = iosHelpView(host, ui.area('commands'), { ...opts, liveMode, device, canInsert: !!host.activeTerminal()?.connected }, (text) => {
      const t = host.activeTerminal();
      // Ctrl+U clears what was typed at the prompt before the looked-up command replaces it.
      if (t?.send(clearLine ? `\x15${text}` : text)) t.focus();
    });
    ui.open('commands');
  };

  const screen = explainView(host, ui.area('screen'), { openHelp: (o) => showHelp(o) });
  const config = runConfigView(host, ui.area('config'));
  ui.onShow((v) => {
    if (v === 'screen') screen.update(host.activeTerminal(), true);
    else if (v === 'commands') { if (!helpShown) showHelp({}); else help?.modeChanged(); }
  });

  const explain = () => { ui.open('screen'); screen.update(host.activeTerminal(), true); };

  host.onCommand('panel', () => ui.panel.toggle());
  host.onCommand('help', () => showHelp({ focus: true }));
  host.onCommand('showrun', () => { ui.open('config'); config.read(); });
  host.onCommand('learn', () => { if (!helpShown) showHelp({}); learn(); });
  host.onCommand('explain', () => explain());
  host.onCommand('lookup', () => {
    const t = host.activeTerminal();
    if (!t) return void showHelp({ focus: true });
    const plan = planIosLookup(t.cursorLine(), t.selection());
    showHelp(plan, plan.clearLine);
  });

  host.addHelpProvider({
    heading: 'Cisco IOS commands',
    search: (q) => searchIos(q, host.tr).filter((r) => r.kind === 'command').slice(0, 5).map((r) => {
      const c = r.kind === 'command' ? r.command : IOS_COMMANDS[0];
      return { title: 'IOS Command Help', code: iosSyntax(c), text: c.text, run: () => showHelp({ query: c.cmd }) };
    }),
  });

  // ----- the mode badge: shows the mode of the prompt at the cursor; click it to explain -----
  let badgeOn = host.storage.get('badge', true);
  const badges = new WeakMap<TerminalView, HTMLButtonElement>();
  let current: TerminalView | null = null;

  const update = (t: TerminalView | null) => {
    current = t;
    if (ui.panel.visible && ui.view === 'screen') screen.update(t);
    if (ui.panel.visible && ui.view === 'commands') { help?.modeChanged(); if (!scanner.busy) help?.scanChanged(scanner.current(t)); }
    if (!t) return;
    const mode = parseIosLine(t.cursorLine()).mode;
    let b = badges.get(t);
    if (!mode || !badgeOn) { if (b) b.hidden = true; return; }
    if (!b) {
      const btn = host.h('button', { type: 'button', class: 'cx-badge', title: 'What am I looking at? Explains the mode you are in and each line on the screen.' });
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', () => explain());
      t.overlay().append(btn);
      badges.set(t, btn);
      b = btn;
    }
    b.hidden = false;
    b.className = `cx-badge cx-m-${mode}`;
    b.replaceChildren(host.h('span', { class: 'cx-dot' }), host.tr(iosModeLabel(mode)), host.h('span', { class: 'cx-q' }, '?'));
  };
  host.onTerminalUpdate(update);
  host.onCommand('badge', () => {
    badgeOn = !badgeOn;
    host.storage.set('badge', badgeOn);
    update(current ?? host.activeTerminal());
  });
  update(host.activeTerminal());

  // Notes linked to this extension (apps with API 5 and later).
  if (host.apiVersion >= 5 && typeof host.addNoteKind === 'function') registerCiscoNotes(host);
}

window.keysGateExtensions?.register(EXTENSION_ID, activate);

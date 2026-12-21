// The linux extension: help for working at a Linux command line, in a panel beside the terminal.
// "On Screen" explains the prompt and every line on the screen as it changes; "Commands" is a
// command reference with tasks, and shows the parts of a command line. A badge on the terminal
// warns when you are root or stuck in an editor or pager.
// Built into linux.kgext by scripts/build-extensions.mjs.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { viewedPanel } from '../../shared/panel';
import { confirmTyping, noteMessage } from '../../shared/confirmTyping';
import { MODE_LABELS, addScreenReader, modeAtCursor } from './explain';
import { explainView } from './explainUi';
import { linuxHelpView, type LinuxHelpOptions } from './helpUi';
import { LINUX_COMMANDS, addLinuxHelp, linuxSyntax, parsePrompt, searchLinux } from './linuxHelp';

export const EXTENSION_ID = 'linux';

function activate(host: ExtensionHost): void {
  const ui = viewedPanel(host, 'Linux', [
    { id: 'screen', label: 'On Screen', title: 'What the terminal shows, line by line' },
    { id: 'commands', label: 'Commands', title: 'Linux command reference and common tasks' },
  ]);

  const insert = (text: string) => {
    const t = host.activeTerminal();
    if (t?.send(text)) t.focus();
  };
  let helpShown = false;
  let lastHelp: LinuxHelpOptions = {};
  const showHelp = (opts: LinuxHelpOptions) => {
    helpShown = true;
    lastHelp = opts;
    linuxHelpView(host, ui.area('commands'), { ...opts, canInsert: !!host.activeTerminal()?.connected }, insert);
    ui.open('commands');
  };

  const screen = explainView(host, ui.area('screen'), { openHelp: (o) => showHelp(o) });
  ui.onShow((v) => {
    if (v === 'screen') screen.update(host.activeTerminal(), true);
    else if (!helpShown) showHelp({});
  });

  const explain = () => { ui.open('screen'); screen.update(host.activeTerminal(), true); };

  // Other extensions can add to the reference: the Ansible extension adds Ansible's commands.
  // Only apps with API 4 have this; older ones simply show the built-in reference.
  if (host.apiVersion >= 4 && typeof host.onShared === 'function') {
    host.onShared('linux.help', (pack) => {
      if (addLinuxHelp(pack) && helpShown) linuxHelpView(host, ui.area('commands'), { query: lastHelp.query, explain: lastHelp.explain, canInsert: !!host.activeTerminal()?.connected }, insert);
    });
    host.onShared('linux.screen', (reader) => {
      if (addScreenReader(reader) && ui.panel.visible && ui.view === 'screen') screen.update(host.activeTerminal(), true);
    });
  }

  host.onCommand('panel', () => ui.panel.toggle());
  host.onCommand('help', () => showHelp({ focus: true }));
  host.onCommand('explain', () => explain());
  host.onCommand('lookup', () => {
    const t = host.activeTerminal();
    if (!t) return void showHelp({ focus: true });
    const sel = t.selection().trim();
    const line = sel || t.cursorLine();
    const p = parsePrompt(line);
    const cmd = (p ? p.rest : line).trim();
    showHelp(cmd ? { explain: cmd, query: cmd } : { focus: true });
  });

  host.addHelpProvider({
    heading: 'Linux commands',
    search: (q) => searchLinux(q, host.tr).filter((r) => r.kind === 'command').slice(0, 5).map((r) => {
      const c = r.kind === 'command' ? r.command : LINUX_COMMANDS[0];
      return { title: 'Linux Command Help', code: linuxSyntax(c), text: c.text, run: () => showHelp({ query: c.cmd }) };
    }),
  });

  // ----- the badge: root shell, editor, pager or password prompt; click it to explain -----
  let badgeOn = host.storage.get('badge', true);
  const badges = new WeakMap<TerminalView, HTMLButtonElement>();
  let current: TerminalView | null = null;

  const update = (t: TerminalView | null) => {
    current = t;
    if (ui.panel.visible && ui.view === 'screen') screen.update(t);
    if (!t) return;
    const mode = modeAtCursor(t.cursorLine(), t.screenLines());
    let b = badges.get(t);
    // An ordinary user shell needs no badge; the rest are worth a glance.
    if (!mode || mode === 'user' || !badgeOn) { if (b) b.hidden = true; return; }
    if (!b) {
      const btn = host.h('button', { type: 'button', class: 'lx-badge', title: 'What am I looking at? Explains where you are and each line on the screen.' });
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', () => explain());
      t.overlay().append(btn);
      badges.set(t, btn);
      b = btn;
    }
    b.hidden = false;
    b.className = `lx-badge lx-m-${mode}`;
    b.replaceChildren(host.h('span', { class: 'lx-dot' }), host.tr(MODE_LABELS[mode]), host.h('span', { class: 'lx-q' }, '?'));
  };
  host.onTerminalUpdate(update);
  host.onCommand('badge', () => {
    badgeOn = !badgeOn;
    host.storage.set('badge', badgeOn);
    update(current ?? host.activeTerminal());
  });
  update(host.activeTerminal());

  // Shell notes in the app's Notes panel (apps with API 5 and later).
  if (host.apiVersion >= 5 && typeof host.addNoteKind === 'function') {
    host.addNoteKind({
      id: 'shell',
      label: 'Shell commands',
      description: 'Run types the note\'s lines at the shell prompt in the terminal in front, after showing them. Lines starting with # are comments: the shell skips them.',
      template: '# Commands typed at the shell prompt, one per line.\nuname -a\ndf -h\n',
      actions: [{
        id: 'run', label: 'Run in Terminal', description: 'Types the note\'s lines into the terminal in front, after showing them.',
        run: async (note) => {
          const title = host.tr('Run in Terminal');
          const t = host.activeTerminal();
          if (!t?.connected) { await noteMessage(host, title, host.tr('Open a terminal tab first, at a shell prompt.')); return; }
          const lines = note.text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
          if (!lines.length) { await noteMessage(host, title, host.tr('The note has no lines to send.')); return; }
          if (!(await confirmTyping(host, { title, target: t.title, intro: 'These lines will be typed into', lines, ok: host.tr('Run') }))) return;
          if (t.send(`${lines.join('\r')}\r`)) t.focus();
          else await noteMessage(host, title, host.tr('The terminal did not take the text: it may be locked or disconnected.'));
        },
      }],
    });
  }
}

window.keysGateExtensions?.register(EXTENSION_ID, activate);

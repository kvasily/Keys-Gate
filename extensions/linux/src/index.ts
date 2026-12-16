// The linux extension: help for working at a Linux command line. A command reference with tasks,
// "Explain This Linux Command" for the line at the cursor, "What Am I Looking At?" for the whole
// screen, and a badge that warns when you are root or stuck in an editor or pager.
// Built into linux.kgext by scripts/build-extensions.mjs.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { MODE_LABELS, modeAtCursor } from './explain';
import { explainDialog } from './explainUi';
import { linuxHelpDialog, type LinuxHelpOptions } from './helpUi';
import { LINUX_COMMANDS, linuxSyntax, parsePrompt, searchLinux } from './linuxHelp';

export const EXTENSION_ID = 'linux';

function activate(host: ExtensionHost): void {
  const openHelp = async (opts: LinuxHelpOptions) => {
    const t = host.activeTerminal();
    const text = await linuxHelpDialog(host, { ...opts, canInsert: !!t?.connected });
    if (text !== null && t) { t.send(text); t.focus(); }
  };

  const explain = (t: TerminalView | null = host.activeTerminal()) => {
    if (!t) return void openHelp({});
    void explainDialog(host, t, { openHelp: (o) => void openHelp(o) });
  };

  host.onCommand('help', () => void openHelp({}));
  host.onCommand('explain', () => explain());
  host.onCommand('lookup', () => {
    const t = host.activeTerminal();
    if (!t) return void openHelp({});
    const sel = t.selection().trim();
    const line = sel || t.cursorLine();
    const p = parsePrompt(line);
    const cmd = (p ? p.rest : line).trim();
    void openHelp(cmd ? { explain: cmd, query: cmd } : {});
  });

  host.addHelpProvider({
    heading: 'Linux commands',
    search: (q) => searchLinux(q, host.tr).filter((r) => r.kind === 'command').slice(0, 5).map((r) => {
      const c = r.kind === 'command' ? r.command : LINUX_COMMANDS[0];
      return { title: 'Linux Command Help', code: linuxSyntax(c), text: c.text, run: () => void openHelp({ query: c.cmd }) };
    }),
  });

  // ----- the badge: root shell, editor, pager or password prompt; click it to explain -----
  let badgeOn = host.storage.get('badge', true);
  const badges = new WeakMap<TerminalView, HTMLButtonElement>();
  let current: TerminalView | null = null;

  const update = (t: TerminalView | null) => {
    current = t;
    if (!t) return;
    const mode = modeAtCursor(t.cursorLine(), t.screenLines());
    let b = badges.get(t);
    // An ordinary user shell needs no badge; the rest are worth a glance.
    if (!mode || mode === 'user' || !badgeOn) { if (b) b.hidden = true; return; }
    if (!b) {
      const btn = host.h('button', { type: 'button', class: 'lx-badge', title: 'What am I looking at? Explains where you are and each line on the screen.' });
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', () => explain(t));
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
}

window.keysGateExtensions?.register(EXTENSION_ID, activate);

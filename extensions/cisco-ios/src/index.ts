// The cisco-ios extension: command help for configuring Cisco IOS routers and switches, a look-up
// for the command at the cursor, and "What Am I Looking At?", which explains the mode and every
// line on screen. Built into cisco-ios.kgext by scripts/build-extensions.mjs.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { explainDialog } from './explainUi';
import { iosHelpDialog, type IosHelpOptions } from './helpUi';
import { IOS_COMMANDS, iosModeLabel, iosSyntax, parseIosLine, planIosLookup, searchIos } from './iosHelp';

export const EXTENSION_ID = 'cisco-ios';

function activate(host: ExtensionHost): void {
  const openHelp = async (opts: IosHelpOptions) => {
    const t = host.activeTerminal();
    const text = await iosHelpDialog(host, { ...opts, canInsert: !!t?.connected });
    if (text !== null && t) { t.send(text); t.focus(); }
  };

  const explain = (t: TerminalView | null = host.activeTerminal()) => {
    if (!t) return void openHelp({});
    void explainDialog(host, t, { openHelp: (o) => void openHelp(o) });
  };

  host.onCommand('help', () => void openHelp({}));
  host.onCommand('explain', () => explain());
  host.onCommand('lookup', async () => {
    const t = host.activeTerminal();
    if (!t) return void openHelp({});
    const plan = planIosLookup(t.cursorLine(), t.selection());
    const text = await iosHelpDialog(host, { ...plan, canInsert: t.connected });
    if (text !== null) {
      t.send(plan.clearLine ? `\x15${text}` : text); // Ctrl+U clears what was typed at the prompt
      t.focus();
    }
  });

  host.addHelpProvider({
    heading: 'Cisco IOS commands',
    search: (q) => searchIos(q, host.tr).filter((r) => r.kind === 'command').slice(0, 5).map((r) => {
      const c = r.kind === 'command' ? r.command : IOS_COMMANDS[0];
      return { title: 'IOS Command Help', code: iosSyntax(c), text: c.text, run: () => void openHelp({ query: c.cmd }) };
    }),
  });

  // ----- the mode badge: shows the mode of the prompt at the cursor; click it to explain -----
  let badgeOn = host.storage.get('badge', true);
  const badges = new WeakMap<TerminalView, HTMLButtonElement>();
  let current: TerminalView | null = null;

  const update = (t: TerminalView | null) => {
    current = t;
    if (!t) return;
    const mode = parseIosLine(t.cursorLine()).mode;
    let b = badges.get(t);
    if (!mode || !badgeOn) { if (b) b.hidden = true; return; }
    if (!b) {
      const btn = host.h('button', { type: 'button', class: 'cx-badge', title: 'What am I looking at? Explains the mode you are in and each line on the screen.' });
      btn.addEventListener('mousedown', (e) => e.stopPropagation());
      btn.addEventListener('click', () => explain(t));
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
}

window.keysGateExtensions?.register(EXTENSION_ID, activate);

// A user-defined menu, hidden toolbar buttons and the kiosk profile (Options > Customize Menus
// and Toolbar). Pure, so testable.
import type { MenuAction } from './api';

export type CustomItemKind = 'action' | 'send' | 'script' | 'separator';

export interface CustomMenuItem {
  id: string;
  label: string;
  kind: CustomItemKind;
  /** action: a menu action name; send: text with escapes; script: a script file path. */
  value: string;
  /** For send: where the text goes ('current', 'all', 'visible', 'group:<name>'). */
  target?: string;
  /** For script: arguments, split like a command line. */
  args?: string;
  /** Optional shortcut, in Electron accelerator form such as CmdOrCtrl+Alt+1. */
  accelerator?: string;
}

export interface Customization {
  /** Title of the extra top-level menu; it is only shown when it has items. */
  menuTitle: string;
  items: CustomMenuItem[];
  /** Toolbar buttons to hide, by id (see TOOLBAR_BUTTONS). */
  hiddenToolbar: string[];
  /** Locked-down profile: only connecting to saved sessions and the custom menu. */
  kiosk: boolean;
}

export const DEFAULT_CUSTOMIZATION: Customization = { menuTitle: 'Custom', items: [], hiddenToolbar: [], kiosk: false };

/** The toolbar buttons, by id, with the names shown in the customize dialog. */
export const TOOLBAR_BUTTONS: [string, string][] = [
  ['sessions', 'Session manager'], ['notes', 'Notes'], ['quick', 'Quick Connect'], ['connect', 'Connect'], ['local', 'Local shell'],
  ['connect-bar', 'Connect bar'], ['reconnect', 'Reconnect'], ['disconnect', 'Disconnect'], ['clone', 'Clone'],
  ['sftp', 'SFTP'], ['log', 'Log'], ['keys', 'Keys'], ['layout', 'Layout'], ['copy', 'Copy'], ['paste', 'Paste'],
  ['find', 'Find'], ['highlight', 'Highlight box'],
];

/** What kiosk mode leaves on the toolbar. */
export const KIOSK_TOOLBAR = new Set(['sessions', 'connect', 'reconnect', 'disconnect', 'copy', 'paste', 'find']);

/** Menu actions that still work in kiosk mode (from menus, shortcuts and custom items). */
export const KIOSK_ACTIONS = new Set<MenuAction>([
  'toggle-session-manager', 'connect-selected', 'close-tab', 'next-tab', 'prev-tab', 'reconnect',
  'copy', 'paste', 'paste-slowly', 'select-all', 'clear-scrollback', 'find', 'zoom-in', 'zoom-out', 'zoom-reset', 'about', 'search-help',
  'print-screen', 'print-selection', 'toggle-screen-reader', 'send-break', 'quick-highlight', 'clear-highlights',
  'lock-tab', 'lock-all', 'lock-app', 'layout-tabs', 'layout-tile-v', 'layout-tile-h', 'layout-grid', 'layout-cycle',
]);

const ACCEL = /^((CmdOrCtrl|CommandOrControl|Ctrl|Control|Alt|Option|Shift|Super|Meta|Cmd|Command)\+)*([A-Z0-9]|F([1-9]|1[0-9]|2[0-4])|Plus|Space|Tab|Enter|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|[`\-=[\];',./\\])$/i;

export function isAccelerator(s: string): boolean {
  return ACCEL.test(s.trim());
}

export function normaliseCustomization(raw: unknown): Customization {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Customization>;
  const items = Array.isArray(r.items) ? r.items : [];
  return {
    menuTitle: typeof r.menuTitle === 'string' && r.menuTitle.trim() ? r.menuTitle.trim().slice(0, 40) : DEFAULT_CUSTOMIZATION.menuTitle,
    items: items
      .filter((i): i is CustomMenuItem => !!i && typeof i === 'object' && typeof i.id === 'string' && ['action', 'send', 'script', 'separator'].includes(i.kind))
      .map((i) => ({
        id: i.id,
        kind: i.kind,
        label: typeof i.label === 'string' ? i.label : '',
        value: typeof i.value === 'string' ? i.value : '',
        ...(i.kind === 'send' ? { target: typeof i.target === 'string' && i.target ? i.target : 'current' } : {}),
        ...(i.kind === 'script' && typeof i.args === 'string' && i.args ? { args: i.args } : {}),
        ...(typeof i.accelerator === 'string' && isAccelerator(i.accelerator) ? { accelerator: i.accelerator.trim() } : {}),
      }))
      .filter((i) => i.kind === 'separator' || (i.label.trim() && i.value)),
    hiddenToolbar: Array.isArray(r.hiddenToolbar) ? r.hiddenToolbar.filter((x) => typeof x === 'string' && TOOLBAR_BUTTONS.some(([id]) => id === x)) : [],
    kiosk: r.kiosk === true,
  };
}

/** Whether a toolbar button shows, given the customization and kiosk mode. */
export function toolbarVisible(id: string, c: Customization, kiosk: boolean): boolean {
  if (kiosk && !KIOSK_TOOLBAR.has(id)) return false;
  return !c.hiddenToolbar.includes(id);
}

/** Whether a custom item may run: in kiosk mode, actions must be on the kiosk list and scripts are allowed (an admin put them there). */
export function itemAllowed(item: CustomMenuItem, kiosk: boolean, scriptsDisabled: boolean): boolean {
  if (item.kind === 'script') return !scriptsDisabled;
  if (item.kind === 'action') return !kiosk || KIOSK_ACTIONS.has(item.value as MenuAction);
  return true;
}

/** Menu commands offered for custom items (any action name works in the settings file). */
export const ACTION_CHOICES: [MenuAction, string][] = [
  ['quick-connect', 'Quick Connect'], ['connect-selected', 'Connect selected session'], ['new-local-shell', 'New local shell'],
  ['reconnect', 'Reconnect'], ['close-tab', 'Close tab'], ['duplicate-tab', 'Clone tab'], ['open-sftp', 'Open SFTP tab'],
  ['toggle-logging', 'Start or stop logging'], ['run-script', 'Run script...'], ['stop-script', 'Stop script'],
  ['command-picker', 'Send saved command...'], ['send-break', 'Send break'], ['ind-file', 'Mainframe file transfer (IND$FILE)...'], ['clear-scrollback', 'Clear scrollback'],
  ['print-screen', 'Print screen'], ['find', 'Find'], ['lock-all', 'Lock all tabs'], ['lock-app', 'Lock Key’s Gate'], ['layout-cycle', 'Next layout'],
  ['key-manager', 'Key Manager'], ['ssh-agent', 'SSH Agent'], ['host-keys', 'Trusted Host Keys'], ['active-sessions', 'Active sessions'],
  ['toggle-button-bar', 'Show or hide the button bar'], ['toggle-command-window', 'Show or hide the command window'],
  ['toggle-notes', 'Show or hide notes'], ['copy-to-notes', 'Copy to notes'], ['import-notes', 'Import notes'], ['notes-sharing', 'Show or hide notes in screen sharing'],
];

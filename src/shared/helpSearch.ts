// Help search: short help topics plus every menu command, ranked against what the user typed.
// Pure, so it can be unit-tested; the renderer shows the results and main supplies the commands.
import type { MenuAction } from './api';

export interface HelpTopic {
  id: string;
  title: string;
  /** Extra words people might search for. Searched, never shown. */
  keywords: string;
  body: string;
  /** Opens the feature the topic is about. */
  action?: MenuAction;
}

/** A menu item, as main collects it from the application menu (already in the UI language). */
export interface HelpCommand {
  id: string;
  label: string;
  /** Menus above the item, for example ['Tools']. */
  path: string[];
  accelerator?: string;
  /** What the command does and when to use it (already in the UI language). */
  description?: string;
}

export type HelpResult =
  | { kind: 'topic'; topic: HelpTopic; score: number }
  | { kind: 'command'; command: HelpCommand; score: number };

export const HELP_TOPICS: HelpTopic[] = [
  { id: 'connect', title: 'Connect to a server', keywords: 'ssh login host quick connect open new connection',
    body: 'Use Quick Connect to type a host name, port and user name, or type user@host in the connect bar and press Enter. Tick "Save session" to keep it in the Session Manager.', action: 'quick-connect' },
  { id: 'sessions', title: 'Save and organize sessions', keywords: 'session manager folder tree favorites saved hosts edit',
    body: 'The Session Manager lists saved sessions in folders. Double-click a session to connect, drag it to another folder, or right-click it to change its properties, rename, duplicate or delete it.', action: 'toggle-session-manager' },
  { id: 'notes', title: 'Keep notes beside your sessions', keywords: 'notes notepad commands snippets folder password lock read-only playbook config copy',
    body: 'File > Notes (Alt+N) shows your notes. Keep commands and configurations in folders, right-click terminal text and choose Copy to Notes, and lock a folder with its own password (it can be saved in the password vault). The pencil on a note makes it read-only. Link a note to an extension, such as Cisco IOS, to apply it to the device in front.', action: 'toggle-notes' },
  { id: 'notes-find', title: 'Find text in a note', keywords: 'notes search find text ctrl+f match',
    body: 'Press Ctrl+F in an open note, or click the search box in its top right corner, and type. Matches are marked in the note: Enter goes to the next one, Shift+Enter to the previous one, and Esc returns to the text.' },
  { id: 'notes-export', title: 'Export notes, or import them again', keywords: 'notes export import zip backup share locked password save file move computer',
    body: 'Right-click a note or folder, or several picked with Ctrl+click or Shift+click, and choose Export as Zip. A folder with a password can stay locked in the zip, as a page that asks for the password in any browser. File > Import Notes reads the zip or the locked page back in. The password can come from your password vault.', action: 'import-notes' },
  { id: 'notes-sharing', title: 'Keep notes out of screen sharing', keywords: 'notes zoom teams meet screen share sharing capture hide hidden private presenter present record',
    body: 'People you share your screen with in Zoom and other apps can see your notes until you hide them. The eye button above the notes, or File > Show or Hide Notes in Screen Sharing, moves them into a window of their own that is left out: others see what is behind it. This works on Windows 10 version 2004 and later. Macs and Linux can’t reliably hide a window when you share the whole screen, so share only the main Key’s Gate window there; the notes window says which applies.', action: 'notes-sharing' },
  { id: 'auth', title: 'Passwords and public keys', keywords: 'authentication publickey private key password keyboard interactive passphrase login',
    body: 'Each session lists the sign-in methods to try in order. Pick a key file on the Authentication page, or create and manage keys in the Key Manager. Saved passwords are encrypted by your operating system.', action: 'key-manager' },
  { id: 'password-vault', title: 'Password vault', keywords: 'password manager kdbx database vault generator entry credentials safe clipboard',
    body: 'Tools > Password Vault keeps passwords in an encrypted .kdbx file that other password managers can open too. Add entries in groups, generate strong passwords, and copy them; a copied password clears from the clipboard after a while. Pick an entry on a session\'s Authentication page to log in with it.', action: 'password-vault' },
  { id: 'agent', title: 'SSH agent and agent forwarding', keywords: 'agent forwarding pageant ssh-agent keys cache',
    body: 'The built-in agent holds unlocked keys for the whole app. Turn on agent forwarding for a session to use those keys on the server you connect to.', action: 'ssh-agent' },
  { id: 'hostkeys', title: 'Trusted host keys', keywords: 'host key fingerprint known hosts changed warning man in the middle',
    body: 'The first time you connect, the app shows the server\'s fingerprint and asks whether to trust it. A changed key is refused until you remove the old one in Trusted Host Keys.', action: 'host-keys' },
  { id: 'forwarding', title: 'Port forwarding and tunnels', keywords: 'tunnel local remote dynamic socks port forward',
    body: 'Add local, remote or dynamic (SOCKS) forwards on a session\'s Port Forwarding page. They start when the session connects and stop when it closes.' },
  { id: 'jump', title: 'Jump hosts and proxies', keywords: 'bastion jump host proxy socks http firewall gateway',
    body: 'On a session\'s Proxy page, connect through another saved session (a jump host) or through a SOCKS or HTTP proxy. This works for every network protocol.' },
  { id: 'sftp', title: 'Transfer files with SFTP', keywords: 'sftp file browser upload download copy files ftp ftps',
    body: 'Open an SFTP tab for the current session to browse the server\'s files. Drag files between the two panes or from your desktop to upload them. FTP and FTPS sessions open the same browser.', action: 'open-sftp' },
  { id: 'zmodem', title: 'ZMODEM, XMODEM, YMODEM and Kermit', keywords: 'zmodem xmodem ymodem kermit sz rz serial transfer',
    body: 'Run rz or sz on the server and the transfer starts by itself, or use the Transfer menu. Received files go to the download folder set in Transfer Options.', action: 'transfer-options' },
  { id: 'logging', title: 'Log a session to a file', keywords: 'log logging capture record output save text',
    body: 'Start or stop logging from the Tools menu. Set the file name and what to log on a session\'s Logging page; relative names go in the logs folder in your Documents.', action: 'toggle-logging' },
  { id: 'scripts', title: 'Run scripts', keywords: 'script automation javascript python macro automate record',
    body: 'Scripts written in JavaScript or Python can send text, wait for prompts and read the screen. Run one from the Tools menu, or record your typing as a new script.', action: 'run-script' },
  { id: 'buttons', title: 'Button bar and saved commands', keywords: 'button bar command manager macro send text shortcut snippets',
    body: 'Buttons send text or run a script with one click. Keep longer commands in the Command Manager and send them from the picker.', action: 'command-manager' },
  { id: 'command-window', title: 'Send to several sessions at once', keywords: 'command window broadcast send all chat multiple sessions',
    body: 'The Command Window lets you type a whole line before sending it. Choose "All sessions" as the target to send it to every open session at once.', action: 'toggle-command-window' },
  { id: 'highlight', title: 'Highlight keywords', keywords: 'keyword highlight color error warning regex',
    body: 'Keyword Highlighting colors words such as "error" in every session. Highlight a Word marks one word in the current tab only.', action: 'keywords' },
  { id: 'find', title: 'Find text in the scrollback', keywords: 'search find scrollback buffer text',
    body: 'Find searches the current tab\'s screen and scrollback. Clear Scrollback empties it.', action: 'find' },
  { id: 'keys', title: 'Keyboard mapping', keywords: 'keymap key mapping alt meta backspace delete function keys shortcuts',
    body: 'Key Mapping changes what a key sends, for example Backspace or Alt as Meta. Menu shortcuts are listed next to each command in this search.', action: 'key-mapping' },
  { id: 'appearance', title: 'Colors, fonts and language', keywords: 'theme color scheme custom colours editor palette ansi background text font size dark light language japanese appearance brightness dim bright beginner new linux color key guide ampersand & and sign',
    body: 'Appearance sets the terminal color scheme, the app theme, the brightness of the app and of the terminal, and the interface language; use New Scheme or Edit there to make your own colors. Key’s Ampersand there shows & as a hand-drawn mark everywhere but in terminals. Terminal Guide is made for new users: it follows light or dark mode and shows a color key under the terminal. Font, font size, spacing and colors for one session are on its Terminal page; Default Session sets them for new sessions.', action: 'appearance' },
  { id: 'layout', title: 'Tabs and tiled layouts', keywords: 'tabs tile split side by side grid layout window workspace',
    body: 'Every session opens in its own tab. Tile the open tabs side by side, stacked or in a grid from the View menu, or drag a tab onto the terminal. To hide a window of a split screen, drag its title to the tabs or press its ×: the session keeps running in its own tab. To keep several notes or sessions in one window of the split, drop them on its title: they become tabs there. Save the open tabs as a workspace to open them all again later.', action: 'layout-cycle' },
  { id: 'protocols', title: 'Telnet, serial and other connections', keywords: 'telnet rlogin serial com port raw tcp tls tn3270 mainframe local shell rdp',
    body: 'Choose the protocol on a session\'s Connection page: SSH2, Telnet, RLogin, Raw TCP, Serial, Local shell, Remote Desktop, TN3270 or FTP.' },
  { id: 'master-password', title: 'Master password and locking', keywords: 'master password lock tabs security protect saved passwords',
    body: 'A master password protects saved passwords with a password of your own. Lock a tab or all tabs to stop typing into them until you unlock them.', action: 'master-password' },
  { id: 'app-lock', title: 'App lock', keywords: 'lock app password startup idle sleep away protect screen',
    body: 'Lock Key’s Gate with a password when you step away or at startup. Open sessions stay connected. Set it up in Tools > App Lock; File > Lock Key’s Gate locks now.', action: 'app-lock' },
  { id: 'import', title: 'Import and export settings', keywords: 'import export backup migrate openssh config move computer',
    body: 'Export saves your sessions and settings to a file without passwords. Import reads such a file, or your OpenSSH config, on another computer.', action: 'export-settings' },
  { id: 'cli', title: 'Command line', keywords: 'cli command line terminal headless batch exec keysgate',
    body: 'The keysgate command lists sessions, runs a command or script over SSH and copies files with SFTP, using your saved sessions, without opening a window.' },
  { id: 'portable', title: 'Portable mode', keywords: 'portable usb stick settings folder data',
    body: 'Put a file named "portable" next to the program to keep settings in a "data" folder beside it. Open Settings Folder shows where settings are kept.' },
  { id: 'larp', title: 'LARP mode', keywords: 'larp hacker matrix fun green screen movie speed slow fast',
    body: 'Choose the LARP color scheme in Appearance and a LARP Mode menu appears next to Help. It fills the window with made-up logs for fun; nothing it shows is real. Pick Slow, Normal or Fast under LARP Mode > Speed, or press 1, 2 or 3 while it runs; the choice is remembered. Press Esc to leave.', action: 'appearance' },
  { id: 'pgp', title: 'PGP keys', keywords: 'pgp gpg gnupg openpgp encrypt decrypt sign verify signature email public key private key',
    body: 'Tools > PGP Keys keeps your OpenPGP keys and other people\'s public keys. Generate, import, export and delete keys there, and encrypt, decrypt, sign or verify text and files. Private keys are stored encrypted, under your master password when one is set.', action: 'pgp-keys' },
  { id: 'extensions', title: 'Extensions', keywords: 'extension add-on addon plugin module install kgext cisco ios network router switch',
    body: 'Extensions add optional features that are not part of the app, such as help for configuring Cisco routers and switches. Download a .kgext file from the releases page, then choose Tools > Extensions > Install from File.', action: 'extensions' },
  { id: 'updates', title: 'Updates', keywords: 'update upgrade new version download release',
    body: 'Check for Updates looks for a newer release and asks before downloading it.' },
];

/** Lower case, accents and full-width letters folded, so "Zmodem" finds "ZMODEM". */
function fold(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

function words(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** Fields searched, with weights. Each query word must match at least one field. */
function scoreFields(fields: [string, number][], terms: string[]): number {
  let total = 0;
  for (const term of terms) {
    let best = 0;
    for (const [text, weight] of fields) {
      const t = fold(text);
      const at = t.indexOf(term);
      if (at < 0) continue;
      const wordStart = at === 0 || /[^\p{L}\p{N}]/u.test(t[at - 1]);
      best = Math.max(best, weight * (wordStart ? 2 : 1));
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

/**
 * Ranks topics and commands for a query. `translate` gives the text in the interface language;
 * both it and the English text are searched, so English words work in any language.
 */
export function searchHelp(query: string, commands: HelpCommand[], translate: (s: string) => string = (s) => s, topics: HelpTopic[] = HELP_TOPICS): HelpResult[] {
  const terms = words(query);
  if (!terms.length) return [];
  const results: HelpResult[] = [];
  for (const topic of topics) {
    const score = scoreFields([
      [topic.title, 5], [translate(topic.title), 5],
      [topic.keywords, 3],
      [topic.body, 1], [translate(topic.body), 1],
    ], terms);
    if (score) results.push({ kind: 'topic', topic, score });
  }
  for (const command of commands) {
    const score = scoreFields([[command.label, 4], [command.path.join(' '), 1], [command.description ?? '', 1]], terms);
    if (score) results.push({ kind: 'command', command, score });
  }
  return results.sort((a, b) => b.score - a.score);
}

/** Removes the mnemonic marker (&File) and the trailing dots of a menu label. */
export function cleanMenuLabel(label: string): string {
  return label.replace(/&(.)/g, '$1').replace(/\.\.\.$/, '').trim();
}

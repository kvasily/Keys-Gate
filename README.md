# Key’s Gate

A free, source-available, cross-platform SSH and terminal client with a session manager, tabbed sessions and a full xterm-compatible terminal.

![Key’s Gate connected to a session](docs/screenshot.png)

> **Status:** phases 1 to 27 are implemented. Expect rough edges. Expect breaking changes.

## Features

Available now:

- **Session manager**: folders, saved sessions, filter, drag and drop, rename, duplicate, context menu, keyboard navigation
- **Quick Connect**: connect without saving, or save in one step
- **Notes** (File > Notes, Alt+N, or the note button on the toolbar): notes in folders, for commands, configurations and playbooks. Notes sit under the session list and open in tabs beside the terminals, like sessions. The eye button above them hides them from screen sharing: they move to a window of their own, which Zoom and other apps leave out when you share your screen (see [docs/notes-and-screen-sharing.md](docs/notes-and-screen-sharing.md) for what works on which system). Right-click terminal text > Copy to Notes adds it to the open note. Each folder can have its own password (its notes are encrypted on disk and hidden until unlocked; the password can be kept in the password vault), so people sharing the app keep their own folder. The formatting buttons above a note give it headings, fonts and sizes, bold, italics, underline, colors, highlights, bulleted and numbered lists, checklists, code, links and alignment; an extension sends only the text (see [docs/formatting-notes.md](docs/formatting-notes.md)). Ctrl+F, or the search box in the top right corner of an open note, finds text in it. Right-click a note or folder (or several, picked with Ctrl+click or Shift+click) > Export as Zip saves them outside the app; folders with a password can stay locked in the zip, and File > Import Notes reads them back (see [docs/exporting-notes.md](docs/exporting-notes.md)). The pencil on a note makes it read-only, so nothing changes it by accident. Link a note to an extension to run it: apply a Cisco IOS configuration to the device in front and save it to the startup configuration, run a list of IOS commands, run an Ansible playbook, or type shell commands
- **Protocols**: SSH2, Telnet (with terminal type and window size negotiation), RLogin, Raw TCP (bytes passed through untouched, for terminal servers and device ports), Serial (baud rate, data bits, parity, stop bits, flow control, port discovery), TN3270 for IBM mainframes, and the command lines of routers, switches and PCs inside Cisco Packet Tracer ([docs/packet-tracer.md](docs/packet-tracer.md))
- **TLS for Telnet and Raw TCP** (session Connection page): encrypts the session; certificates from a trusted authority are accepted silently, and self-signed ones can be checked by fingerprint and remembered like SSH host keys (off unless turned on per session)
- **Local shell tabs** (File > New Local Shell, Ctrl+Shift+L, or the Local button): PowerShell, Command Prompt, WSL, Git Bash, bash, zsh and others, side by side with remote sessions. The arrow next to Local lists every shell found on the computer (Git Bash wherever Git is installed, each WSL distribution, MSYS2, Cygwin, Nushell, Homebrew shells) and lets you choose which one the Local button opens
- **Jump hosts and proxies** (session Properties > Proxy): go through another saved SSH session (chains of several hops work), a SOCKS4/4a, SOCKS5 or HTTP CONNECT proxy with optional login (Basic, or NTLM for corporate proxies, as `DOMAIN\\user`; the password is only sent once the proxy asks for it), or a proxy command; `ProxyJump` and `ProxyCommand` are picked up from `~/.ssh/config`
- **Auto reconnect** (session Properties > Advanced): when a connection drops, reconnect with growing waits (2, 4, 8, 16, then 30 seconds); Enter retries now, Esc cancels
- **Connect bar** (in the toolbar, Ctrl+Shift+O): type `user@host`, `host:port`, `telnet://host`, `telnets://host` (Telnet over TLS, port 992), `raw://host:port`, `ssh -p 2222 admin@box` or the name of a saved session (suggestions appear as you type) and press Enter
- **Default session** (Tools > Default Session): the settings every new session and Quick Connect starts from, such as username, authentication, terminal, logging, keepalive and reconnect
- **Bulk edit** (Tools > Edit Several Sessions, or right-click a folder > Edit All Sessions): change the username, saved login, key, jump host, forwarding, reconnect, logging, terminal type, font or colors on many sessions at once; only the settings you tick change
- **Logon actions** (session Properties > Advanced): wait for a prompt such as `login:`, then send a reply, step by step, with no scripting. A step can send a secret (encrypted with the OS keychain and never exported)
- **Command manager** (Tools > Command Manager): a library of saved commands in folders, each with an optional shortcut key. Tools > Send Saved Command (Ctrl+Shift+Space) finds one as you type
- **Active sessions** (Window > Active Sessions, Ctrl+Shift+S): every open tab with its status and how long it has been connected; jump to, reconnect, disconnect or close several at once
- **Tab names and groups**: double-click or right-click a tab to rename it or put it in a colored group
- **Send to many**: buttons and the command window can send to the active session, all sessions, the visible (tiled) ones, or one tab group
- **Workspaces** (File > Save Workspace / Open Workspace): save the open tabs with their names, groups and layout, and reopen them in one step; optionally reopen the last tabs at startup. Right-click a folder and choose Connect All to open every session in it
- **Key mapping** (Tools > Key Mapping): make any key combination send text or run a command, with presets such as Backspace sending Ctrl+H
- **Terminal options** (Tools > Terminal Options): Alt sends Meta for Emacs and readline, copy on select, right-click behaviour (copy/paste or a menu), middle-click paste, a paste preview for multi-line or long pastes (edit the text, then paste it or send it slowly a line at a time with a pause, with a Stop button; Edit > Paste Slowly opens it for any paste), word characters for double-click, visual or audible bell (a dot marks background tabs that rang), and cursor shape
- **Tabbed sessions** with reconnect, clone session, drag-to-reorder tabs and status indicators
- **Tiled layouts**: show the open sessions at once side by side, stacked, or in a grid (Alt+1 to Alt+4), or drag a tab onto the terminal. New sessions always open in their own tab. Drag a window's title to the tabs, or press its ×, to hide it while its session keeps running in its own tab. Drop a note or tab on a window's title to keep several in that window and switch between them with tabs
- **Terminal emulation** via xterm.js: xterm/VT100/VT220/ANSI, 256 and true color, mouse reporting, scrollback search, clickable links, zoom, double-width and double-height lines (used by VT menus and banners), and per-session line spacing and letter spacing (session Terminal page)
- **TN3270** (protocol TN3270, port 23, or 992 with TLS): a 3270 display, model 2 to 5 (80x24, 80x32, 80x43, 132x27), with fields, protected and hidden input, numeric fields, insert mode, extended colors and highlighting, and the status line under the screen. Keys: Enter sends, F1 to F12 are PF1 to PF12 and Shift+F1 to F12 are PF13 to PF24, Alt+1/2/3 are PA1 to PA3, Alt+C is Clear, Alt+E erases input, End erases to the end of the field, Insert toggles insert mode, Esc or Ctrl+R resets a locked keyboard. The connect bar takes `tn3270://host` and `tn3270s://host`
- **TN3270 printer sessions** (TN3270 session, Session type: Printer): acts as an IBM 3287 printer over TN3270E, optionally on a named printer LU, so mainframe applications can print here. SCS (LU1) and 3270 data stream (LU3) jobs go to the default printer or are saved as text files; the tab shows a log of jobs
- **Mainframe file transfer (IND$FILE)**: Transfer > Mainframe File Transfer sends or receives a file through TSO, CMS or CICS, as text (ASCII with CR LF) or binary, with append and host options such as `RECFM(V) LRECL(132)`. Go to the host's command line first; the command is typed for you and progress shows on the 3270 status line
- **Hover help**: rest the mouse on an option in any dialog (session properties, PGP Keys, Key Manager, Terminal Options, Password Vault and more), or on a choice in a list, to see what it does and when you would use it. Menu commands are described in Help > Search Help, and as menu tooltips on macOS. In English and Japanese
- **Interface languages**: English and Japanese (View > Appearance > Language; "Match the system" follows the OS). Menus, toolbar, session manager and dialogs are translated; anything not yet in a catalog shows in English. Translations live in `src/shared/locales/`, keyed by the English text, so adding a language is one file
- **Sign-in prompts in the terminal** (session Terminal page): passwords, key passphrases and one-time codes are asked in the terminal instead of a dialog, so MFA enrolment QR codes show as the host drew them. Hidden answers echo nothing; Ctrl+U clears, Ctrl+C or Esc cancels. The dialog also keeps QR codes in shape
- **Wyse 50, Wyse 60, TeleVideo 910/925 and SCO ANSI emulation**: pick `wy50`, `wy60`, `tvi910`, `tvi925` or `scoansi` as the session's terminal type. Their cursor addressing, erase, insert/delete and video attribute codes are translated for the screen, and arrows, Home, function keys (F1 to F12, shifted too) and editing keys send what those terminals send. Use a Latin-1 or code page 437 encoding for SCO line drawing
- **Modem dialing** (serial sessions, Connection page): dial out through a Hayes-compatible modem with an init string, tone or pulse dialing, automatic redial on busy or no answer, and hang up when the session closes. Works on every platform, no telephony drivers needed
- **132 columns**: hosts that switch between 80 and 132 columns (DECCOLM, used by VMS and menu systems) get them; the text shrinks to fit when the window is too narrow. View > 132 Columns switches by hand
- **Search the Web** (Edit menu, Ctrl+Shift+G, or the terminal's right-click menu): looks up the selected text, such as an error message, with DuckDuckGo or any search address you set in Terminal Options
- **Tray icon** (Tools > Terminal Options): saved sessions, by folder, in the system tray, plus Quick Connect and a local shell; with it on, closing the window keeps the app in the tray
- **Remote Desktop launcher** (protocol Remote Desktop): saved RDP sessions open in the system's client (Remote Desktop Connection on Windows, FreeRDP or Remmina on Linux, the Microsoft app on macOS) or a client command of your own. The password is asked for by that client, never passed to it
- **Character encodings** (session Terminal page): UTF-8 by default, or ISO-8859 and Windows code pages, KOI8-R/U, DOS code pages, Shift JIS, EUC-JP, EUC-KR, GBK, GB18030 and Big5 for hosts that don't speak UTF-8. File transfers are not converted
- **Connection trace** (session Advanced page): prints the SSH handshake, chosen algorithms and each login step, or the Telnet option negotiation, in the terminal to troubleshoot a failed connection. Passwords are never shown
- **Authentication**: public key (with passphrase prompt), keyboard-interactive, password, SSH agent (Pageant on Windows), in a per-session order
- **OpenSSH certificates**: a key's `-cert.pub` file is used automatically (or pick one in session Properties > Authentication); certificates held by your SSH agent work too. The Key Manager shows each certificate's ID, principals and expiry
- **Hardware security keys** (FIDO2 / U2F, such as YubiKey `sk-ssh-ed25519` and `sk-ecdsa` keys) through your SSH agent: add them with `ssh-add` and use the SSH agent method
- **Algorithm control** (session Properties > SSH): choose and order the key exchange, host key, cipher and MAC algorithms, turn on older ones for legacy routers and switches in one click, and turn on zlib compression. `Ciphers`, `MACs`, `KexAlgorithms`, `HostKeyAlgorithms`, `Compression` and `CertificateFile` are read from `~/.ssh/config` on import
- **Key manager** (Tools > Key Manager, Alt+K): generate Ed25519, RSA or ECDSA keys with an optional passphrase, import existing keys (PuTTY `.ppk` files, versions 2 and 3, are converted to OpenSSH format with the same passphrase), see fingerprints, copy the public key, or **install it on a server** in one step (adds it to `~/.ssh/authorized_keys` over SFTP and offers to switch the session to the key)
- **PGP keys** (Tools > PGP Keys): an OpenPGP keyring built on [OpenPGP.js](https://openpgpjs.org/). Generate Curve25519 or RSA keys with an optional passphrase and expiry, import armored or binary keys (merging updates), export public and private keys, change passphrases, and encrypt, decrypt, sign (clear-signed, detached or inline) and verify text or files. Private keys are stored encrypted by the OS keychain or your master password. Works with GnuPG
- **Key passphrase cache**: unlock an encrypted key once and it stays unlocked until the app closes, or for 15 minutes to 8 hours, or never; kept in memory only (Tools > Forget Cached Key Passphrases clears it)
- **Password vault** (Tools > Password Vault): a built-in password manager that keeps passwords in an encrypted `.kdbx` (KDBX 4, Argon2id) file, so the same vault also opens in other password managers that read `.kdbx` files, on desktop or phone. Groups, search, a password generator, copy with clipboard auto-clear, lock on idle or when the computer locks, optional key file. A session can log in with a vault entry (Authentication page). See [docs/password-vault.md](docs/password-vault.md)
- **Saved logins** (Tools > Saved Logins): a username with an optional password and key that many sessions share; change the password once and every session using it follows
- **Kerberos single sign-on** (tick Kerberos (GSSAPI) in the session's Authentication page): logs in with the ticket you already have from `kinit` or your Linux or macOS login, with no password prompt. Without a ticket, Key’s Gate asks for your Kerberos password once, gets a ticket itself and keeps it in memory until the app closes. Reads `krb5.conf` / `krb5.ini` and the MIT file ticket cache; AES encryption types only (RFC 3962 and RFC 8009). The user and server principals can be set per session. On Windows, the ticket from your domain sign-in is used through the system's own Kerberos (SSPI), with no password prompt
- **Port forwarding** per session: local, remote, and dynamic (SOCKS5 proxy), with results shown when you connect
- **Agent forwarding** (opt-in per session)
- **Built-in SSH agent** (Tools > SSH Agent): holds unlocked keys in memory so the SSH agent login method and agent forwarding work without Pageant or ssh-agent. Add keys from the key list, or have each key added after it is used to log in; keys can expire after a set time and can ask before every use (handy when forwarding to a server you trust less). Choose whether logins use this agent, the system agent, or this one only when it holds keys
- **Trusted host keys** (Tools > Trusted Host Keys): see, filter and remove the server keys you have accepted, and import or export them as an OpenSSH `known_hosts` file (hashed host names can't be read back and are skipped)
- **Command line** (`keysgate`): list saved sessions, run a command over SSH, run a script against a session, or copy files over SFTP without opening a window, using the same saved sessions, logins, keys and trusted host keys as the app (see [Command line](#command-line))
- **Search Help** (Help menu, Ctrl+Shift+/): type a keyword to find help topics and any menu command with its shortcut; pick a result to open that feature
- **Welcome tour**: the first time the app starts, a short tour points at the toolbar, saved sessions, tabs, the button bar and the menus, with Back, Next, Skip Step and Skip Tour. Help > Welcome Tour shows it again.
- **Extensions** (Tools > Extensions): optional add-ons that are not part of the app. Download a `.kgext` file from the releases page and install it. Administrators can turn extensions off by policy. See [docs/extensions.md](docs/extensions.md). Available: **Cisco IOS** (`cisco-ios.kgext`). In a panel beside the terminal that follows the screen as it changes, it explains what is on the screen of a router or switch: the mode you are in, shown as a badge on the terminal, and each line colored and explained (commands, errors, log messages, interface and neighbor states, routes, configuration). It also explains the command at the cursor and includes a reference of about 180 commands with step-by-step tasks, in English and Japanese. **Linux Shell Help** (`linux.kgext`) does the same for a Linux command line, Git Bash on Windows included: who and where you are (and a warning badge when you are root, in vim or nano, or in a pager), each line of output explained and colored (errors, file listings, disks, services, network output, logs), each part of the command at the cursor explained, and a reference of about 150 commands with their common options and step-by-step tasks. **Ansible Manager** (`ansible.kgext`) keeps your Ansible inventory (hosts in groups, also taken from saved sessions), playbooks (started from templates and checked for common YAML mistakes as you type) and run options in a panel, runs them on the control node in the terminal in front after showing what it will type, and reads the run as it prints: a line per host, and each failure with Ansible's message and a hint on how to fix it. It also adds Ansible to the Linux extension's help
- **Custom menu and toolbar** (Options > Customize Menus and Toolbar): add your own menu of commands, text to send and scripts (with optional shortcuts), and hide toolbar buttons you don't use
- **Kiosk mode**: a locked-down profile for shared or operator machines that only connects saved sessions; session editing, settings, local shells and Quick Connect are hidden
- **Admin policy**: administrators can turn off saved passwords, update checks, scripts, local shells and forwarding, accept only trusted host keys, limit protocols or force kiosk mode for everyone on a computer, with a policy file or Group Policy (see [For administrators](#for-administrators))
- **PKCS#12 import**: the Key Manager reads `.pfx` / `.p12` files (RSA, ECDSA and Ed25519 keys; AES or 3DES protected) and saves the private key in OpenSSH format, protected by the same password
- **Smart cards and hardware tokens** (PIV, CAC, YubiKey PIV, HSMs) through a PKCS#11 library such as OpenSC: tick Smart card in the session's Authentication page and enter the PIN when asked (it is never saved). The key never leaves the card. Tools > Smart Card Keys shows the card's public keys for `authorized_keys`. Uses the optional `pkcs11js` native module; without it, load the card into your SSH agent instead
- **SFTP file browser** (Alt+P, the SFTP button, or right-click a saved session): this computer and the server side by side, upload and download files and whole folders, drag and drop between panes or from your desktop, rename, delete, new folder, and a transfer list with progress
- **FTP and FTPS** (protocol FTP / FTPS): the same file browser for FTP servers, with explicit TLS (AUTH TLS) or implicit TLS (port 990), protected data connections, passive mode through proxies and jump hosts, and untrusted certificates checked by fingerprint like SSH host keys. The connect bar takes `ftp://`, `ftpes://` (explicit TLS) and `ftps://` (implicit TLS)
- **ZMODEM, XMODEM and YMODEM transfers** (Transfer menu) over any terminal session, including Telnet, serial and local shells: run `sz file` on the server and the download starts by itself; run `rz` (or use Transfer > Upload with ZMODEM, Alt+Z) to upload. XMODEM (128-byte or 1K blocks, CRC or checksum), YMODEM batch and Kermit transfers are started from the menu; Kermit works with C-Kermit and G-Kermit and uses long packets and CRC checks when the other side offers them. Progress shows in the terminal, Ctrl+C cancels, and keys typed during a transfer are held back. Received files go to your Downloads folder or one you pick (Transfer > Transfer Options)
- **X11 forwarding** (session Properties > Port Forwarding): show remote graphical programs on a local X server. The server only gets a random stand-in cookie; each X connection must present it before it is passed on to your display with your real cookie
- **TFTP server** (Tools > TFTP Server): serve a folder to routers, switches and phones for firmware and config files, with optional uploads, the blksize, tsize and timeout options, a live request log, and a status bar note while it runs. Requests can't reach outside the folder
- **Printing** (File > Print Screen, Ctrl+Shift+P, and Print Selection) through the system print dialog. Hosts can print too (ESC [ 5 i … ESC [ 4 i and auto print); that output is kept off the screen and each job opens the print dialog. Turn it off in Tools > Terminal Options
- **Accessibility**: View > Screen Reader Mode (Ctrl+Alt+R) lets NVDA, JAWS, VoiceOver and Orca read terminal output, and status messages are announced
- **Answerback** (session Terminal page): the text sent when a host asks for the terminal's identity (ENQ); %n, %h, %u and %p insert the session name, host, username and port
- **Hex view** (View > Hex View, Ctrl+Shift+H): a live hex and text dump of the bytes a session receives, for debugging devices and escape sequences
- **Send Break** (Transfer > Send Break, Ctrl+Shift+B) for serial ports, Telnet and SSH (RFC 4335, for console servers that pass it on to a serial port). Serial sessions can also choose what Enter sends (CR, LF or CR LF) and turn on local echo
- **Button bar** (View > Button Bar, Alt+B): your own buttons that send text, such as commands or key sequences, to the active session or all sessions, or run a script file
- **Command window** (View > Command Window, Alt+C): type once and send to the active session or every connected session, with history
- **Session logging** (Alt+L or the Log button, or automatic per session): plain text with escape codes removed and optional timestamps, or raw bytes; file names can include the session, host and date. Per session you can append or overwrite, write a header and footer line (with `%S` session, `%H` host, `%Y-%M-%D %h:%m:%s`), put your own prefix before each line, and start a new file each day. Tools > Pause or Resume Logging stops writing for a while without closing the log
- **Keyword highlighting** (Tools > Keyword Highlighting): color matching words or regular expressions in output; errors, warnings and successes are set up by default
- **Quick highlight** (the Highlight box in the toolbar, Ctrl+Shift+K): color a word in every session as you type it; Enter keeps it on screen, ★ saves it as a keyword
- **Scripting** (Tools > Run Script, Alt+S, a button, or a per-session logon script): JavaScript or Python (your own Python 3) with arguments, message boxes, yes/no questions, file pickers, `send`, `waitFor`, `prompt`, other tabs (`tabs`, `connect`), SFTP file transfers, the clipboard and text files; see [docs/scripting.md](docs/scripting.md)
- **Script recorder** (Tools > Start or Stop Recording Script): type in a session as usual and save it as a script that waits for each prompt and sends the same lines; answers to password prompts are never saved
- **Status bar**: protocol, terminal type, the negotiated SSH cipher (hover for MAC, key exchange and host key type), cursor line and column, size, and time connected
- **Command line and links**: `keysgate -s "Core switch"`, `keysgate admin@10.0.0.1:2222`, `--telnet host:23`, `--local`, `-l user`, `-p port`. A second launch opens its tabs in the running window. Tools > Open ssh:// and telnet:// Links with This App makes it the handler for those links; it asks before each connection a link starts
- **Themes** (Tools > Appearance): twelve original terminal color schemes, including Terminal Guide for new users (it follows light or dark mode and shows a color key under the terminal; installing the Linux extension offers it as the "new to Linux" look), plus your own (New Scheme or Edit: text, background, cursor, selection and all 16 ANSI colors with a live preview), a per-session override, a dark, light or system app theme (asked on first start), separate brightness sliders for the app and the terminal, and Key’s Ampersand (off by default), which shows & as a hand-drawn mark everywhere but in terminals
- **Import and export** (File menu): import hosts from your OpenSSH `~/.ssh/config` (including forwards), and export or import sessions and settings as JSON (saved passwords are never exported)
- **Host key verification** (trust on first use) with a loud warning when a key changes
- **Saved passwords encrypted** with the OS keychain (DPAPI, Keychain, libsecret), never stored in plain text
- **App lock** (Tools > App Lock, File > Lock Key’s Gate Ctrl+Alt+Shift+L): covers the whole window with a password prompt while sessions stay connected. Optionally asks for the password every time the app starts, and locks after a set idle time or when the computer locks or sleeps. The first run offers to set the password. Unlocks with the master password when one is set, otherwise with a lock password (only a salted scrypt hash of it is stored). It keeps people at your desk out of the window; saved passwords themselves are protected by the master password
- **Tab lock** (File > Lock Tab, Lock All Tabs Ctrl+Alt+L): hides a tab's contents and blocks typing while the session stays connected; unlock with the master password or the lock password
- **Updates** (Help > Check for Updates, or at start-up if turned on in Terminal Options): finds a newer release on GitHub, and downloads and installs it only when you say so
- **Portable mode**: put an empty file named `portable` next to the program and its settings, sessions and logs live in a `data` folder beside it, for a USB stick or share. `--data-dir=PATH` or the `KEYSGATE_DATA_DIR` variable choose another folder. Saved passwords use the OS keychain of the computer they were saved on, so set a master password to carry them between computers
- **Master password** (Tools > Master Password): encrypt saved passwords with a key derived from a password only you know (scrypt and AES-256-GCM) instead of the OS keychain, and unlock them once per start. Tools > Lock Saved Passwords locks them again. Works on computers without a keychain

## Roadmap

| Phase | Scope |
| --- | --- |
| 1 | Session manager, tabbed SSH2 terminal *(done)* |
| 2 | Telnet, RLogin, Serial; tiled sessions; clone session *(done)* |
| 3 | Key manager (generate/import keys, agent forwarding); local, remote and dynamic port forwarding *(done)* |
| 4 | SFTP tab and drag-and-drop file transfer *(done)* |
| 5 | Button bar, command window (send to one or all tabs), session logging, keyword highlighting *(done)* |
| 6 | Scripting API, themes, settings import and export *(done)* |
| 7 | Jump hosts and proxies, auto reconnect, local shell tabs *(done)* |
| 8 | Saved logins, key passphrase cache, install public key on a server, PuTTY key import *(done)* |
| 9 | Key mapping, Alt as Meta, mouse and clipboard options, tab rename and groups, send to a group, saved workspaces *(done)* |
| 10 | Zmodem/Xmodem/Ymodem transfers, X11 forwarding, serial break, hex view *(done)* |
| 11 | Default session, bulk edit, logon actions, command manager, connect bar, active sessions list *(done)* |
| 12 | Script API depth, script recorder, logging extras, status bar details, master password, command line and link launching *(done)* |
| 13 | SSH algorithm choice and compression, OpenSSH certificates, hardware security keys, quick highlight *(done)* |
| 14 | Tab lock, updates, portable mode, SFTP from scripts *(done)* |
| 15 | Raw TCP, Telnet over TLS, Kermit, TFTP server, printing *(done)* |
| 16 | Screen reader mode, answerback, break over SSH, smart cards (PKCS#11) *(done)* |
| 17 | Kerberos (GSSAPI) login, Python scripting *(done)* |
| 18 | Character encodings, connection trace, script dialogs and arguments, NTLM proxy login *(done)* |
| 19 | Windows sign-in Kerberos, tray icon, web search for selected text, 132-column mode, remote desktop launcher *(done)* |
| 20 | Built-in SSH agent, trusted host key manager, PKCS#12 key import *(done)* |
| 21 | Command-line tool, custom menus and toolbar, kiosk mode, admin policy *(done)* |
| 22 | Double-size lines, Wyse/TeleVideo/SCO ANSI emulations, modem dialer *(done)* |
| 23 | TN3270 mainframe sessions *(done)* |
| 24 | Sign-in prompts in the terminal, line and letter spacing, IND$FILE transfers *(done)* |
| 25 | Interface translations (Japanese) *(done)* |
| 26 | FTP/FTPS in the file browser, TN3270 printer sessions *(done)* |
| 27 | Answerback variables, more key mapping presets *(this release)* |

RLogin servers usually only accept clients from a reserved source port (below 1024). Key’s Gate tries one first, which works on Windows or with elevated rights, and falls back to a normal port otherwise.

Kermit transfers are stop-and-wait (no sliding windows), which is plenty over terminal links.

SSH1 is intentionally not supported: the protocol is broken and no maintained library implements it.

## Getting started

Requires Node.js 22+.

```sh
npm install
npm start
```

To try it without a server, run the bundled toy SSH server in another terminal and connect to `127.0.0.1:2222` as `demo` / `demo` (it also accepts local and SOCKS port forwards, and serves SFTP from a temporary folder):

```sh
node scripts/dev-ssh-server.mjs
```

### Command line

`bin/keysgate` (`bin\keysgate.cmd` on Windows; installed copies have it in the app's `resources/bin` folder) runs the app without a window:

```sh
keysgate list                                   # saved sessions, as Folder/Name
keysgate exec "Lab/Core switch" show version    # exit status is the remote command's
keysgate run router1 backup.js --full           # a .js or .py script, as in the app; --quiet hides the session output
keysgate get router1:/etc/hosts .               # download over SFTP
keysgate put config.txt router1:/tmp/           # upload
```

A session is a saved session's name or folder path, or `user@host[:port]`. Passwords and passphrases are asked on the terminal when they aren't saved. A host key the app hasn't seen is asked about too, or refused when there is no terminal; `--accept-new` trusts it. A changed host key is always refused. `keysgate --help` lists every option. Use `--data-dir=DIR` to point at another settings folder. Set `KEYSGATE_APP` to the app's executable if the wrapper can't find it.

### For administrators

A policy applies to everyone on the computer and can't be changed in the app. Write it as JSON to `/etc/keysgate/policy.json` (Linux), `/Library/Application Support/KeysGate/policy.json` (macOS) or `%ProgramData%\KeysGate\policy.json` (Windows); see `policy/policy.example.json`. On Windows you can use Group Policy instead: copy `policy/KeysGate.admx` to `C:\Windows\PolicyDefinitions` and `policy/en-US/KeysGate.adml` to its `en-US` folder; the settings are written to `Software\Policies\KeysGate`.

| Setting | Effect |
| --- | --- |
| `disableSavedPasswords` | Passwords can't be saved in sessions or saved logins |
| `disableUpdateCheck` | No update checks; the menu item is removed |
| `strictHostKeys` | Only host keys already trusted are accepted (import a `known_hosts` to hand them out) |
| `blockChangedHostKeys` | A changed host key is refused instead of offered |
| `disableScripts` | Scripts can't run, in the app or from the command line |
| `disableLocalShell` | No local shell tabs |
| `disablePortForwarding`, `disableAgentForwarding` | Turned off for every session |
| `allowedProtocols` | Only these protocols connect, e.g. `["ssh2", "serial"]` |
| `kiosk` | Always start in kiosk mode |

Help > About shows the settings in effect. Kiosk mode can also be turned on per user in Options > Customize Menus and Toolbar, or with `--kiosk`; start with `--no-kiosk` to leave a per-user kiosk mode.

### Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Quick Connect | Alt+Q |
| New local shell | Ctrl+Shift+L |
| Show/hide session manager | Alt+M |
| Reconnect | Alt+R |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V (or right-click) |
| Find in scrollback | Ctrl+Shift+F |
| Close tab | Ctrl+Shift+W |
| Clone session | Ctrl+Shift+T |
| Key Manager | Alt+K |
| Open SFTP tab | Alt+P |
| Start or stop logging | Alt+L |
| Button bar / command window | Alt+B / Alt+C |
| Run script | Alt+S |
| Tabbed / side by side / stacked / grid | Alt+1 / Alt+2 / Alt+3 / Alt+4 |
| Upload with ZMODEM | Alt+Z |
| Go to the connect bar | Ctrl+Shift+O |
| Send saved command | Ctrl+Shift+Space |
| Active sessions | Ctrl+Shift+S |
| Hex view | Ctrl+Shift+H |
| Send break | Ctrl+Shift+B |
| Quick highlight | Ctrl+Shift+K |
| Lock all tabs | Ctrl+Alt+L |

## Releases

Pushing a version tag (for example `git tag v0.2.0 && git push origin v0.2.0`, after setting the same version in `package.json`) runs `.github/workflows/release.yml`, which builds installers for Windows, macOS and Linux and attaches them to a draft GitHub release. Publish the draft and installed copies offer the update. Builds are not code-signed, so macOS users update by downloading.

## Development

```sh
npm run typecheck
npm test          # unit tests plus an SSH integration test against an in-process server
npm run dist      # build installers with electron-builder
```

Layout:

- `src/main` Electron main process: window, menus, IPC, session storage, and one connection class per protocol behind a common `Connection` interface
- `src/preload` the narrow, typed bridge the UI is allowed to use
- `src/renderer` the UI: session manager, tabs, dialogs, terminal
- `src/shared` types and pure logic shared by both sides

Session data is stored in your user data folder (`sessions.json`, `known_hosts.json`, `settings.json`). Logs go to `Documents/KeysGate Logs` unless you choose another place. New keys go to `~/.ssh`; imported keys are copied to `keys/` in the user data folder.

## Legal

Key’s Gate is an independent project written from scratch. It is not affiliated with, endorsed by, or derived from any commercial terminal emulator, and it contains no third-party proprietary code or assets. All product names and trademarks belong to their respective owners.

Licensed under the [MIT License with the Commons Clause](LICENSE): you may use, change and share Key’s Gate, at home or at work, and publish your own version, but you may not charge anyone money for it or for a product or service built mainly on it. Because of that condition Key’s Gate is free and source-available rather than “open source” in the OSI sense. Versions published before this change were released under the plain MIT License, and copies of those keep it. It builds on open-source libraries under their own licenses, among them xterm.js, ssh2, node-pty, serialport, zmodem.js (Apache-2.0, used for ZMODEM) and OpenPGP.js (LGPL-3.0, used unmodified as a separate module in `node_modules`, so it can be replaced). The XMODEM, YMODEM, Kermit, TFTP and X11 forwarding code is our own, written from the public protocol descriptions.

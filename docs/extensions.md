# Extensions

Extensions add optional features that are not part of the app. Each one is a single `.kgext`
file: download it from the [releases page](https://github.com/kvasily/Keys-Gate/releases), then
open **Tools > Extensions > Install from File** (or drop the files on that window). You can
choose several files at once. They are listed under **Ready to install** with their name, version
and whether each is new or an update; **Remove** takes a file off that list, and **Install**
installs the rest. The **Installed** list shows what is installed, and its **Remove** button
uninstalls an extension after you confirm in the same row. Its menu commands disappear right
away, and the rest stops when you restart the app. An extension you install starts at once. An update to one that is
already running starts at the next restart.

Installed extensions are kept in the `extensions` folder of the settings folder (Help > Open
Settings Folder). Administrators can turn extensions off with the `disableExtensions` policy
(`DisableExtensions` in the ADMX template). The app then neither installs nor loads them.

An extension runs inside the app window with the same access as the app, including your open
sessions. Only install extensions from a source you trust.

## Available extensions

| File | What it does |
|------|--------------|
| `ansible.kgext` | An Ansible manager. It adds an **Ansible** menu and an **Ansible** panel beside the terminal (Ansible > Show or Hide Ansible Panel) with four views. **Inventory** keeps your hosts in groups, with their address, SSH user and port and each group's variables; **Add from Saved Sessions** turns saved SSH sessions into hosts (never their passwords or keys), and the inventory file it makes is shown as you edit. **Run a Module** runs one module (`ping`, `command`, `apt`, `service` and others) on all hosts, a group or one host, as root or not, in check mode or not. **Playbooks** keeps playbooks in the app, starts new ones from six templates, flags the usual YAML mistakes as you type (tabs, a value starting with `{{` without quotes, a missing `hosts:` line, odd indenting) and runs them with the options picked in the panel: hosts (`--limit`), tags, check mode, differences, the sudo and vault passwords, detail and extra variables. Runs happen in the terminal in front, which should be logged in to the control node (the computer with Ansible installed, local shell or SSH). Above each **Run in Terminal** button the panel shows every line that button types, and it types exactly those once you agree: `mkdir` and `cd` into the working folder (`~/ansible` by default), a here-document for each file that changed since it last wrote it on that control node, then the `ansible` or `ansible-playbook` command. Lines that aren't needed drop out: no `mkdir` once the folder is known to be there, files that are up to date aren't written again (**Write Again** forgets that), and with **Add to .bashrc** (which puts `ANSIBLE_INVENTORY` for the working folder's inventory file in `~/.bashrc`, between marker lines, keeping the old file as `~/.bashrc.kgbak`; **Remove from .bashrc** takes it out) there is no `cd` and no `-i` at all. **Use Current Folder** looks at the folder the terminal is in (one read-only line that prints the folder, whether the inventory file is there, `$ANSIBLE_INVENTORY`, where `ansible` is, and the files), shows the files, warns when there is no inventory file and offers to create it, and makes it the working folder. **Hosts come from** picks the inventory file written from the panel, the inventory file already on the control node, or the command line: ad hoc, the hosts picked go after `-i` (`web01,10.0.0.5:2222,`, with `-u` when they share a user) and no inventory file is written. **Results** follows the run as it prints and shows a line per host (ok, changed, failed, unreachable, skipped), each failure with Ansible's own message and a hint on what usually fixes it (sudo password, SSH key, host key, no Python, unknown package, undefined variable and more), warnings, and each task's result per host; **Run Again on Failed Hosts** fills the hosts box with them. **What Happened in This Ansible Run?** (also on the terminal's right-click menu) reads a run already on the screen. **Help** covers the Ansible tools with their common options, 28 common modules with their settings and an example task, and 7 step-by-step tasks; Help > Search Help finds them too. With the Linux extension installed, Ansible's tools and tasks also appear in its **Commands** view under the topic *Ansible* (so **Explain This Linux Command** explains an `ansible-playbook` line), and its **On Screen** view explains Ansible's output lines. Ansible itself is not included: install it on the control node. Needs app 1.0.36 (API 4). In English and Japanese. |
| `cisco-ios.kgext` | Help for configuring Cisco IOS routers and switches. It adds a **Cisco IOS** menu and a **Cisco IOS** panel beside the terminal (Cisco IOS > Show or Hide Cisco IOS Panel) with three views. **On Screen** follows the terminal as it changes: **What Am I Looking At?** (Ctrl+Shift+X, or right-click in a terminal) opens it. It explains the mode you are in and colors and explains each line on the screen: prompts and commands, errors, log messages, interface, port and OSPF neighbor states, routes, and configuration listings. Pointing at a line in the panel highlights it in the terminal. A badge at the top right of the terminal shows the current mode, and clicking it opens the same view. **Commands**: **Look Up IOS Command** (Ctrl+Shift+E) explains the command at the cursor, even when shortened, and **IOS Command Help** is a reference of about 180 commands with 13 step-by-step tasks. **Learn Commands from This Device** (a button at the top of Commands, and on the terminal's right-click menu) types `?` in each mode on the device in front: user or privileged EXEC, global configuration, its first interface, the console line and an existing routing process, plus a second look at words such as `show`, `ip` and `switchport`. It only enters modes that change nothing, sets `terminal length 0` for the session, and leaves with `end`. What the device lists, with its own descriptions, is shown and searched in Commands after the built-in reference, and kept on this computer per model and IOS version (never shipped with the extension). The mode list's **Current mode** choice follows the prompt as you change modes. **Running Config**: **Show Running Config** (also on the terminal's right-click menu) runs `show running-config` on the device in front (`do show running-config` in configuration modes; it needs the `#` prompt), answers `--More--` pages itself, and shows an overview you can click through: device, interfaces (with their addresses, VLANs and state, and the ones not set up listed together), VLANs and switching, routing, passwords and access, console and remote access lines, and services, plus a few things worth a look such as Telnet on the remote lines. Separators, defaults and certificate dumps are left out, under a folded list. Needs app 1.0.20 (API 3). In English and Japanese. |
| `linux.kgext` | Help for working at a Linux command line, including Git Bash and MSYS2 on Windows. It adds a **Linux** menu and a **Linux** panel beside the terminal (Linux > Show or Hide Linux Panel) with two views. **On Screen**, opened by **What Am I Looking At? (Linux)** (right-click in a terminal), follows the terminal as it changes and shows who and where you are (user, computer, folder, Git Bash environment, root or not, or which editor or pager has the screen; two-line prompts such as Git Bash's are read too) and colors and explains each line: the command typed, error messages such as *command not found* and *Permission denied*, `ls -l` listings (with risky permissions flagged), `df` disks by how full they are, `free`, `systemctl status`, `ip addr`, routes, `ping`, `ss` ports, package-tool output and logs. Pointing at a line in the panel highlights it in the terminal. A badge at the top right warns when you are root, in vim or nano, in a pager or at a password prompt. **Commands**: **Explain This Linux Command** breaks the line at the cursor into its parts: `sudo`, the program, and each option, bundled flags like `-lah` included. **Linux Command Help** covers about 150 commands with their common options and 14 step-by-step tasks. Other extensions can add to it: with the Ansible extension installed, it covers Ansible too. In English and Japanese. |

## First start

The first time Key’s Gate starts on a computer, before the welcome tour, it offers the extensions attached to the latest release in an **Add Extensions?** window, one switch per extension with its version and description. Every switch starts off, and **Install Selected** stays greyed out until at least one is on; **Not Now** installs nothing. The window is shown once (remembered in the window's local storage as `extension-offer-done`); people upgrading from an earlier version are not asked. It is skipped in kiosk mode and when the `DisableExtensions` policy is set. Without a connection it says so and points to Tools > Extensions.

Tools > Extensions has the same list under **Available**: every extension from the latest release, with an **Install** button, **Update** when an older version is installed, or a greyed-out **Installed** when it is up to date. **Open Releases Page** opens the download page in the browser. Files from elsewhere still go through **Install from File** or drag and drop.

## Updates

Help > Check for Updates also looks for newer versions of installed extensions among the files attached to the latest release (`<id>.kgext`). If there are any, it warns that extensions are out of date and asks whether to update them, with a tick box per extension and Select all; the ticked ones are installed and start the next time the app starts. This works even where the app can't update itself (portable copies, macOS, running from source). A newer extension that needs a newer app (`apiVersion`) is held back until the app is updated. Extensions installed from elsewhere are only updated if the latest release has a file with the same id.

## Building

`npm run build:extensions` builds every folder in `extensions/` into
`release/extensions/<id>.kgext`. The release workflow attaches these files to each release.

## File format

A `.kgext` file is JSON:

```json
{
  "format": 1,
  "manifest": {
    "id": "cisco-ios",
    "name": "Cisco IOS",
    "version": "1.0.0",
    "apiVersion": 2,
    "description": "...",
    "author": "...",
    "menuLabel": "Cisco IOS",
    "commands": [
      { "id": "explain", "label": "What Am I Looking At?", "description": "...",
        "menu": "own", "accelerator": "CmdOrCtrl+Shift+X", "terminalMenu": true }
    ]
  },
  "script": "...bundled JavaScript...",
  "style": "...optional CSS...",
  "locales": { "ja": { "English text": "訳" } }
}
```

- `id`: lower-case letters, digits and dashes. The file is installed as `<id>.kgext`.
- `apiVersion`: the host API the extension was built for. The app refuses an extension that needs a newer API than it has. API 2 (app 1.0.13) added side-dock panels and `markLines`; an extension that uses them says 2. API 3 (app 1.0.20) added `onOutput`. API 4 (app 1.0.36) added `share`, `onShared` and `savedSessions`. API 5 (app 1.0.38) added `addNoteKind`.
- `commands[].menu`: `own` puts the command in a top-level menu named `menuLabel`. `edit`, `tools` and `help` put it at the end of that app menu. A shortcut the app already uses is dropped.
- `commands[].terminalMenu`: also lists the command on the terminal's right-click menu.
- `locales`: translations keyed by the English text. They cover the manifest's labels and descriptions and anything the script shows. They never replace the app's own translations.

## Host API

The script runs once when the window loads and registers itself:

```ts
window.keysGateExtensions?.register('my-id', (host) => {
  host.onCommand('explain', () => { /* ... */ });
});
```

`host` is described in [`src/shared/extensionApi.ts`](../src/shared/extensionApi.ts). Import its types and nothing else from the app:

- `tr(text)` translates interface text. `h(tag, attrs, ...children)` builds elements. `modal(build, cancelValue)` shows a dialog in the app's style. Text in the DOM is translated automatically, unless it is inside `pre`, an input or an element with `data-no-i18n`. In the style sheet, start monospace font lists with `var(--amp-mono, Consolas)`, so that "&" looks as it does in the rest of the app.
- `onCommand(id, fn)` handles a command from the manifest.
- `addHelpProvider({ heading, search(query) })` adds a section to Help > Search Help.
- `activeTerminal()` gives you the terminal tab in front. `onTerminalUpdate(fn)` calls you when that tab changes or its screen settles after output. A terminal view gives you `cursorLine()`, `selection()`, `screenLines()`, `send(text)`, `focus()`, `overlay()`, a layer at the top right of the terminal for small controls, and `markLines({ from, to })` (API 2), which highlights rows of the screen (row 0 is the first line of `screenLines()`; `null` removes it). `onOutput(fn)` (API 3) calls `fn` with the text the host sends as it arrives (decoded, with its escape sequences), until you call the function it returns; use it to read a command's whole output, which can be longer than the screen.
- `panel(title)` (API 2) gives you your extension's panel in the side dock, to the right of the terminals. Fill `body` with your own elements; `show()`, `hide()`, `toggle()`, `visible` and `onVisibilityChange(fn)` control it. The user can resize the dock and close the panel; when several extensions have a panel open, tabs at the top of the dock switch between them, and the panel that was open comes back the next time the app starts. Prefer a panel to `modal` for anything the user keeps next to their work: a modal blocks the window until it is closed. `extensions/shared/panel.ts` adds a row of views (such as *On Screen* and *Commands*) on top of a panel.
- `share(topic, value)` and `onShared(topic, fn)` (API 4) let extensions add to each other. A listener gets every value shared under the topic, also those shared before it started listening, so the order in which extensions load does not matter. Check the shape of what you get: it comes from another extension. Name a topic after the extension that reads it. The Linux extension reads two: `linux.help`, a pack `{ category, commands, tasks }` in the shape of its reference that it adds to its Commands view, and `linux.screen`, an object with `explainLine(line)` that returns `{ kind, tone, note }` or `null` and is asked first for each output line in its On Screen view. Text in them is English, translated through the sharing extension's catalog. An extension that only reads topics can keep a lower `apiVersion` and check `host.apiVersion >= 4` before calling `onShared`, so it still runs on older apps.
- `savedSessions()` (API 4) lists the saved sessions: name, protocol, host, port and user name, never passwords or keys.
- `addNoteKind({ id, label, description, template, actions })` (API 5) offers a kind of note in the Notes panel (File > Notes). The user links a note to it from the box above the note's text; the note then shows a button for each action, and a new or empty note starts with `template`. An action's `run(note)` gets the note's `title`, `text` and `readOnly`, and `setText(text)`, which refuses (returns false) while the user has the note set to read-only; mark actions that change the note with `writesNote: true` so their button is off then. Notes in a folder with a password are only there while it is unlocked. Show the lines before typing anything into a device. The note keeps the link as `<extension id>/<kind id>`, so don't change a kind's id. Like `onShared`, an extension can keep a lower `apiVersion` and check `host.apiVersion >= 5` first. The Cisco IOS extension offers *Cisco IOS configuration* (Apply to Running Config, Apply and Save to Startup Config, Save Running to Startup, Replace with Running Config) and *Cisco IOS commands* (Run on Device); Ansible offers *Ansible playbook* (Run Playbook, Check Syntax); Linux offers *Shell commands* (Run in Terminal).
- `storage.get(key, fallback)` / `storage.set(key, value)` keep small settings between runs.

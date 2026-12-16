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
| `cisco-ios.kgext` | Help for configuring Cisco IOS routers and switches. It adds a **Cisco IOS** menu. **What Am I Looking At?** (Ctrl+Shift+X, or right-click in a terminal) explains the mode you are in and colors and explains each line on the screen: prompts and commands, errors, log messages, interface, port and OSPF neighbor states, routes, and configuration listings. A badge at the top right of the terminal shows the current mode, and clicking it opens the same explanation. **Look Up IOS Command** (Ctrl+Shift+E) explains the command at the cursor, even when shortened. **IOS Command Help** is a reference of about 180 commands with 13 step-by-step tasks. In English and Japanese. |
| `linux.kgext` | Help for working at a Linux command line. It adds a **Linux** menu. **What Am I Looking At? (Linux)** (right-click in a terminal) shows who and where you are (user, computer, folder, root or not, or which editor or pager has the screen) and colors and explains each line: the command typed, error messages such as *command not found* and *Permission denied*, `ls -l` listings (with risky permissions flagged), `df` disks by how full they are, `free`, `systemctl status`, `ip addr`, routes, `ping`, `ss` ports, package-tool output and logs. A badge at the top right warns when you are root, in vim or nano, in a pager or at a password prompt. **Explain This Linux Command** breaks the line at the cursor into its parts: `sudo`, the program, and each option, bundled flags like `-lah` included. **Linux Command Help** covers about 150 commands with their common options and 14 step-by-step tasks. In English and Japanese. |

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
    "apiVersion": 1,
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
- `apiVersion`: the host API the extension was built for. The app refuses an extension that needs a newer API than it has.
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

- `tr(text)` translates interface text. `h(tag, attrs, ...children)` builds elements. `modal(build, cancelValue)` shows a dialog in the app's style. Text in the DOM is translated automatically, unless it is inside `pre`, an input or an element with `data-no-i18n`.
- `onCommand(id, fn)` handles a command from the manifest.
- `addHelpProvider({ heading, search(query) })` adds a section to Help > Search Help.
- `activeTerminal()` gives you the terminal tab in front. `onTerminalUpdate(fn)` calls you when that tab changes or its screen settles after output. A terminal view gives you `cursorLine()`, `selection()`, `screenLines()`, `send(text)`, `focus()` and `overlay()`, a layer at the top right of the terminal for small controls.
- `storage.get(key, fallback)` / `storage.set(key, value)` keep small settings between runs.

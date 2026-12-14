# Scripting

Key’s Gate runs JavaScript and Python scripts against a connected terminal session. Use them to log in to devices, run a series of commands, or collect output.

- **Run a script:** Tools > Run Script... (Alt+S) runs a `.js` or `.py` file in the active session.
- **Logon script:** in Session Properties > Advanced, set a script that runs every time the session connects.
- **Stop:** use the Stop button in the script panel, or Tools > Stop Script.
- **Button:** a button bar button can run a script file instead of sending text (Add Button > Action: Run a script).
- **Record:** Tools > Start or Stop Recording Script records what you type in a session. When you stop, it saves a script that waits for each prompt and sends the same lines. Answers typed at password prompts are not saved; the script asks for them when it runs.

Scripts run on your computer with your user's permissions: JavaScript in a separate worker thread, Python in your own Python interpreter. Only run scripts you trust.

## API

The script body runs as an `async` function, so you can use `await` at the top level. A global `kg` object is provided:

| Call | What it does |
| --- | --- |
| `await kg.send(text)` | Sends text as if typed. No Enter is added. |
| `await kg.sendLine(text)` | Sends text followed by Enter. |
| `await kg.waitFor(textOrRegex, timeoutMs?)` | Waits until the output contains the text or matches the regular expression, and returns the matched text. Output is compared with escape codes removed. Each match consumes the output up to its end, so the next `waitFor` only sees newer output. With a timeout (in ms), it throws if nothing matches in time. |
| `await kg.sleep(ms)` | Pauses. |
| `await kg.prompt(message, { secret })` | Asks you for a value and returns it, or `null` if you cancel. `secret: true` hides the typing. |
| `await kg.screen()` | Returns the last few KB of output as plain text. |
| `kg.log(...values)` | Writes a line to the script panel. `console.log` does the same. |
| `kg.session` | `{ id, name, host, protocol, username }` of the session the script was started in. |
| `kg.args` | The script's arguments, as an array of strings. Set them on a button (Arguments) or next to the logon script in Session Properties > Advanced. Quotes group words: `backup "Site A"` gives `['backup', 'Site A']`. |

### Dialogs

| Call | What it does |
| --- | --- |
| `await kg.messageBox(message, { title })` | Shows a message with an OK button and waits until it is closed. |
| `await kg.confirm(message, { title })` | Asks a yes/no question; returns `true` for Yes. |
| `await kg.chooseFile({ title, save, folder, defaultPath, extensions })` | Asks for a file to open (default), a file to save to (`save: true`) or a folder (`folder: true`). `extensions` such as `['txt', 'csv']` filter the list. Returns the path, or `null` if you cancel. |

### Other tabs

`send`, `sendLine`, `waitFor` and `screen` above work on the tab the script was started in. To work with several sessions at once:

| Call | What it does |
| --- | --- |
| `await kg.tabs()` | Lists the connected terminal tabs in this window: `[{ id, name, host, protocol, connected }]`. Each entry also has the tab calls below. |
| `kg.tab(id)` | The tab with that id. |
| `await kg.connect(target, { timeoutMs })` | Opens a new tab and resolves once it is connected. `target` is a saved session name or `user@host[:port]`, `ssh://...`, `telnet://...`, `telnets://...`, `raw://host:port`. Throws if it can't connect within `timeoutMs` (default 30000). |
| `tab.send(text)`, `tab.sendLine(text)`, `tab.waitFor(textOrRegex, timeoutMs?)`, `tab.screen()` | As above, for that tab. Output is collected for every tab in the window from the moment the script starts. |
| `await tab.disconnect()` / `await kg.disconnect()` | Disconnects that tab / the script's own tab. A `waitFor` on a tab that disconnects throws. |

### SFTP

For SSH2 sessions, `kg.sftp` (and `tab.sftp` for another tab) works with files on the server over the same connection. Paths on the server are absolute or relative to your home folder there.

| Call | What it does |
| --- | --- |
| `await kg.sftp.list(path)` | Lists a folder: `[{ name, type, size, modified, mode }]`, where `type` is `file`, `dir`, `link` or `other`. |
| `await kg.sftp.upload(localPath, remotePath)` | Copies a file from this computer to the server. |
| `await kg.sftp.download(remotePath, localPath)` | Copies a file from the server to this computer. |
| `await kg.sftp.mkdir(path)` / `remove(path)` / `rename(from, to)` | Makes a folder, deletes a file or folder (with what is inside), or renames. |
| `await kg.sftp.exists(path)` / `stat(path)` / `realpath(path)` | Checks a path, returns `{ size, modified, mode, isDirectory }`, or the absolute path. |

```js
// Back up a device's config file with the date in its name.
const day = new Date().toISOString().slice(0, 10);
await kg.sftp.download('/etc/app/config.yaml', `C:/backups/${kg.session.host}-${day}.yaml`);
```

### Clipboard and files

| Call | What it does |
| --- | --- |
| `await kg.clipboard.read()` | Returns the clipboard text. |
| `await kg.clipboard.write(text)` | Puts text on the clipboard. |
| `await kg.readFile(path)` | Returns a text file's contents (UTF-8). |
| `await kg.writeFile(path, text)` | Writes a text file, replacing it. |
| `await kg.appendFile(path, text)` | Adds text to the end of a file, creating it if needed. |
| `await kg.fileExists(path)` | `true` if the path exists. |

A script that throws, or a `waitFor` that times out, stops the script and shows the error in the script panel.

## Example

```js
// Wait for a shell prompt, run two commands and report the uptime.
await kg.waitFor(/[$#>] $/, 15000);
await kg.sendLine('uname -a');
await kg.waitFor(/[$#>] $/, 10000);
await kg.sendLine('uptime');
const line = await kg.waitFor(/up .*/, 10000);
kg.log(`${kg.session.name}: ${line}`);
```

More examples are in [`examples/scripts`](../examples/scripts).

## Python

A file ending in `.py` runs with Python 3 installed on your computer. Key’s Gate looks for `py` (Windows), `python3` and `python`, in that order; set the `KEYSGATE_PYTHON` environment variable to the full path of an interpreter to use a specific one, such as a virtual environment's. Python is not bundled.

Python scripts get a `kg` module, already imported, with the same calls as JavaScript. The calls block until they finish, so there is no `await`. Names use snake_case, and the camelCase names also work.

| Python | Same as |
| --- | --- |
| `kg.send(text)`, `kg.send_line(text)` | `send`, `sendLine` |
| `kg.wait_for(pattern, timeout_ms=0)` | `waitFor`. `pattern` is a string or a compiled `re` pattern; the `re.I`, `re.M` and `re.S` flags are kept. The pattern is matched by the app, so stick to syntax both languages share. |
| `kg.screen()`, `kg.log(*values)`, `kg.sleep(ms)` | `screen`, `log`, `sleep` |
| `kg.prompt(message, secret=False)` | `prompt` |
| `kg.session` | a `dict` with `name`, `host`, `protocol`, `username` and `id` |
| `kg.tabs()`, `kg.tab(id)`, `kg.connect(target, timeout_ms=30000)` | return `kg.Tab` objects with `send`, `send_line`, `wait_for`, `screen`, `disconnect` and `sftp` |
| `kg.sftp.list(path)` and the other SFTP calls | `kg.sftp` |
| `kg.clipboard.read()`, `kg.clipboard.write(text)` | `kg.clipboard` |
| `kg.args` | a `list` of strings |
| `kg.message_box(message, title=None)`, `kg.confirm(message, title=None)` | `messageBox`, `confirm` |
| `kg.choose_file(title=None, save=False, folder=False, default_path=None, extensions=None)` | `chooseFile` |

`print()` and anything written to `sys.stderr` go to the script panel. Use Python's own `open()` for files. Modules next to the script file can be imported. An error from the app, such as a `wait_for` timeout, raises `kg.KgError`, which you can catch; an uncaught exception stops the script and its traceback is shown in the script panel.

```python
import re
import kg

prompt = re.compile(r"[$#>] $")
kg.wait_for(prompt, 15000)
kg.send_line("uptime")
line = kg.wait_for(re.compile(r"up .*"), 10000)
print(kg.session["name"], line)
```

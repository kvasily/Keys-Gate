# Scripting

SecureKeyRT runs JavaScript and Python scripts against a connected terminal session. Use them to log in to devices, run a series of commands, or collect output.

- **Run a script:** Tools > Run Script... (Alt+S) runs a `.js` or `.py` file in the active session.
- **Logon script:** in Session Properties > Advanced, set a script that runs every time the session connects.
- **Stop:** use the Stop button in the script panel, or Tools > Stop Script.
- **Button:** a button bar button can run a script file instead of sending text (Add Button > Action: Run a script).
- **Record:** Tools > Start or Stop Recording Script records what you type in a session. When you stop, it saves a script that waits for each prompt and sends the same lines. Answers typed at password prompts are not saved; the script asks for them when it runs.

Scripts run on your computer with your user's permissions: JavaScript in a separate worker thread, Python in your own Python interpreter. Only run scripts you trust.

## API

The script body runs as an `async` function, so you can use `await` at the top level. A global `skrt` object is provided:

| Call | What it does |
| --- | --- |
| `await skrt.send(text)` | Sends text as if typed. No Enter is added. |
| `await skrt.sendLine(text)` | Sends text followed by Enter. |
| `await skrt.waitFor(textOrRegex, timeoutMs?)` | Waits until the output contains the text or matches the regular expression, and returns the matched text. Output is compared with escape codes removed. Each match consumes the output up to its end, so the next `waitFor` only sees newer output. With a timeout (in ms), it throws if nothing matches in time. |
| `await skrt.sleep(ms)` | Pauses. |
| `await skrt.prompt(message, { secret })` | Asks you for a value and returns it, or `null` if you cancel. `secret: true` hides the typing. |
| `await skrt.screen()` | Returns the last few KB of output as plain text. |
| `skrt.log(...values)` | Writes a line to the script panel. `console.log` does the same. |
| `skrt.session` | `{ id, name, host, protocol, username }` of the session the script was started in. |
| `skrt.args` | The script's arguments, as an array of strings. Set them on a button (Arguments) or next to the logon script in Session Properties > Advanced. Quotes group words: `backup "Site A"` gives `['backup', 'Site A']`. |

### Dialogs

| Call | What it does |
| --- | --- |
| `await skrt.messageBox(message, { title })` | Shows a message with an OK button and waits until it is closed. |
| `await skrt.confirm(message, { title })` | Asks a yes/no question; returns `true` for Yes. |
| `await skrt.chooseFile({ title, save, folder, defaultPath, extensions })` | Asks for a file to open (default), a file to save to (`save: true`) or a folder (`folder: true`). `extensions` such as `['txt', 'csv']` filter the list. Returns the path, or `null` if you cancel. |

### Other tabs

`send`, `sendLine`, `waitFor` and `screen` above work on the tab the script was started in. To work with several sessions at once:

| Call | What it does |
| --- | --- |
| `await skrt.tabs()` | Lists the connected terminal tabs in this window: `[{ id, name, host, protocol, connected }]`. Each entry also has the tab calls below. |
| `skrt.tab(id)` | The tab with that id. |
| `await skrt.connect(target, { timeoutMs })` | Opens a new tab and resolves once it is connected. `target` is a saved session name or `user@host[:port]`, `ssh://...`, `telnet://...`, `telnets://...`, `raw://host:port`. Throws if it can't connect within `timeoutMs` (default 30000). |
| `tab.send(text)`, `tab.sendLine(text)`, `tab.waitFor(textOrRegex, timeoutMs?)`, `tab.screen()` | As above, for that tab. Output is collected for every tab in the window from the moment the script starts. |
| `await tab.disconnect()` / `await skrt.disconnect()` | Disconnects that tab / the script's own tab. A `waitFor` on a tab that disconnects throws. |

### SFTP

For SSH2 sessions, `skrt.sftp` (and `tab.sftp` for another tab) works with files on the server over the same connection. Paths on the server are absolute or relative to your home folder there.

| Call | What it does |
| --- | --- |
| `await skrt.sftp.list(path)` | Lists a folder: `[{ name, type, size, modified, mode }]`, where `type` is `file`, `dir`, `link` or `other`. |
| `await skrt.sftp.upload(localPath, remotePath)` | Copies a file from this computer to the server. |
| `await skrt.sftp.download(remotePath, localPath)` | Copies a file from the server to this computer. |
| `await skrt.sftp.mkdir(path)` / `remove(path)` / `rename(from, to)` | Makes a folder, deletes a file or folder (with what is inside), or renames. |
| `await skrt.sftp.exists(path)` / `stat(path)` / `realpath(path)` | Checks a path, returns `{ size, modified, mode, isDirectory }`, or the absolute path. |

```js
// Back up a device's config file with the date in its name.
const day = new Date().toISOString().slice(0, 10);
await skrt.sftp.download('/etc/app/config.yaml', `C:/backups/${skrt.session.host}-${day}.yaml`);
```

### Clipboard and files

| Call | What it does |
| --- | --- |
| `await skrt.clipboard.read()` | Returns the clipboard text. |
| `await skrt.clipboard.write(text)` | Puts text on the clipboard. |
| `await skrt.readFile(path)` | Returns a text file's contents (UTF-8). |
| `await skrt.writeFile(path, text)` | Writes a text file, replacing it. |
| `await skrt.appendFile(path, text)` | Adds text to the end of a file, creating it if needed. |
| `await skrt.fileExists(path)` | `true` if the path exists. |

A script that throws, or a `waitFor` that times out, stops the script and shows the error in the script panel.

## Example

```js
// Wait for a shell prompt, run two commands and report the uptime.
await skrt.waitFor(/[$#>] $/, 15000);
await skrt.sendLine('uname -a');
await skrt.waitFor(/[$#>] $/, 10000);
await skrt.sendLine('uptime');
const line = await skrt.waitFor(/up .*/, 10000);
skrt.log(`${skrt.session.name}: ${line}`);
```

More examples are in [`examples/scripts`](../examples/scripts).

## Python

A file ending in `.py` runs with Python 3 installed on your computer. SecureKeyRT looks for `py` (Windows), `python3` and `python`, in that order; set the `SKRT_PYTHON` environment variable to the full path of an interpreter to use a specific one, such as a virtual environment's. Python is not bundled.

Python scripts get a `skrt` module, already imported, with the same calls as JavaScript. The calls block until they finish, so there is no `await`. Names use snake_case, and the camelCase names also work.

| Python | Same as |
| --- | --- |
| `skrt.send(text)`, `skrt.send_line(text)` | `send`, `sendLine` |
| `skrt.wait_for(pattern, timeout_ms=0)` | `waitFor`. `pattern` is a string or a compiled `re` pattern; the `re.I`, `re.M` and `re.S` flags are kept. The pattern is matched by the app, so stick to syntax both languages share. |
| `skrt.screen()`, `skrt.log(*values)`, `skrt.sleep(ms)` | `screen`, `log`, `sleep` |
| `skrt.prompt(message, secret=False)` | `prompt` |
| `skrt.session` | a `dict` with `name`, `host`, `protocol`, `username` and `id` |
| `skrt.tabs()`, `skrt.tab(id)`, `skrt.connect(target, timeout_ms=30000)` | return `skrt.Tab` objects with `send`, `send_line`, `wait_for`, `screen`, `disconnect` and `sftp` |
| `skrt.sftp.list(path)` and the other SFTP calls | `skrt.sftp` |
| `skrt.clipboard.read()`, `skrt.clipboard.write(text)` | `skrt.clipboard` |
| `skrt.args` | a `list` of strings |
| `skrt.message_box(message, title=None)`, `skrt.confirm(message, title=None)` | `messageBox`, `confirm` |
| `skrt.choose_file(title=None, save=False, folder=False, default_path=None, extensions=None)` | `chooseFile` |

`print()` and anything written to `sys.stderr` go to the script panel. Use Python's own `open()` for files. Modules next to the script file can be imported. An error from the app, such as a `wait_for` timeout, raises `skrt.SkrtError`, which you can catch; an uncaught exception stops the script and its traceback is shown in the script panel.

```python
import re
import skrt

prompt = re.compile(r"[$#>] $")
skrt.wait_for(prompt, 15000)
skrt.send_line("uptime")
line = skrt.wait_for(re.compile(r"up .*"), 10000)
print(skrt.session["name"], line)
```

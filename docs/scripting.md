# Scripting

SecureKeyRT runs JavaScript scripts against a connected terminal session. Use them to log in to devices, run a series of commands, or collect output.

- **Run a script:** Tools > Run Script... (Alt+S) runs a `.js` file in the active session.
- **Logon script:** in Session Properties > Advanced, set a script that runs every time the session connects.
- **Stop:** use the Stop button in the script panel, or Tools > Stop Script.

Scripts run on your computer with your user's permissions, in a separate worker thread. Only run scripts you trust.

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
| `skrt.session` | `{ name, host, protocol, username }` of the session. |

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

// CI smoke test for the command-line wrapper: lists a saved session through bin/keysgate(.cmd), so the
// packaged-console path (stdout from the app, exit status) is checked on each OS.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const data = mkdtempSync(join(tmpdir(), 'keysgate-cli-'));
const session = { id: 's1', name: 'Core switch', protocol: 'ssh2', host: 'switch.example', port: 22, username: 'ops', authMethods: ['password'], terminal: { type: 'xterm-256color', cols: 80, rows: 24, scrollback: 1000 } };
writeFileSync(join(data, 'sessions.json'), JSON.stringify({ version: 1, root: { type: 'folder', id: 'root', name: 'Sessions', children: [{ type: 'folder', id: 'f1', name: 'Lab', children: [{ type: 'session', id: 's1', session }] }] } }));
const win = process.platform === 'win32';
const run = (...args) => spawnSync(win ? 'bin\\keysgate.cmd' : 'bin/keysgate', [`--data-dir=${data}`, '--no-sandbox', ...args], { encoding: 'utf8', shell: win, timeout: 60000 });

const list = run('list', '--json');
const rows = (() => { try { return JSON.parse(list.stdout); } catch { return null; } })();
if (list.status !== 0 || !rows || rows[0]?.name !== 'Lab/Core switch' || rows[0]?.host !== 'switch.example') {
  console.error('list failed:', list.status, list.stdout, list.stderr);
  process.exit(1);
}
const bad = run('frobnicate');
if (bad.status !== 2 || !/Unknown command/.test(bad.stderr)) {
  console.error('unknown command should exit 2:', bad.status, bad.stdout, bad.stderr);
  process.exit(1);
}
console.log('CLI smoke test passed:', rows[0].name);

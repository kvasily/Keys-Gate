import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScriptRun, isPythonScript, pythonCandidates, type ScriptHost } from '../src/main/scriptRunner';

const python = pythonCandidates().find((p) => {
  try {
    execFileSync(p, p === 'py' ? ['-3', '--version'] : ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
});

function run(code: string, opts: { answers?: (string | null)[]; onSend?: (t: string, r: ScriptRun) => void; host?: Partial<ScriptHost>; path?: string } = {}) {
  const sent: string[] = [];
  const logs: string[] = [];
  const prompts: [string, boolean][] = [];
  let runRef: ScriptRun;
  const finished = new Promise<string | undefined>((resolve) => {
    const host: ScriptHost = {
      send: (t, cid) => { sent.push(cid ? `${cid}:${t}` : t); opts.onSend?.(t, runRef); return true; },
      prompt: async (m, secret) => { prompts.push([m, secret]); return (opts.answers ?? []).shift() ?? null; },
      log: (l) => logs.push(l),
      done: (e) => resolve(e),
      ...opts.host,
    };
    runRef = new ScriptRun('test.py', code, { name: 'web', host: 'h', protocol: 'ssh2', username: 'u' }, host, 'home', opts.path);
  });
  return { sent, logs, prompts, finished, get run() { return runRef; } };
}

const enc = (s: string) => new TextEncoder().encode(s);

describe('Python scripts', () => {
  it('picks the runtime from the file name and the interpreter from KEYSGATE_PYTHON', () => {
    expect(isPythonScript('a.py')).toBe(true);
    expect(isPythonScript('A.PYW')).toBe(true);
    expect(isPythonScript('a.js')).toBe(false);
    expect(pythonCandidates({ KEYSGATE_PYTHON: '/opt/py/bin/python3' }, 'linux')).toEqual(['/opt/py/bin/python3']);
    expect(pythonCandidates({}, 'win32')[0]).toBe('py');
    expect(pythonCandidates({}, 'linux')[0]).toBe('python3');
  });

  it.skipIf(!python)('sends, waits for text and regular expressions, and prints to the log', async () => {
    const r = run([
      'import re, kg',
      'print("hello", kg.session["name"], kg.session["id"])',
      'kg.wait_for("login:")',
      'kg.send_line("admin")',
      'm = kg.wait_for(re.compile(r"WELCOME.*\\$ $", re.I | re.S))',
      'kg.sendLine("uptime")',
      'kg.log("matched", m.split()[-1], {"n": 1})',
      'print("ünïcode ✓")',
    ].join('\n'), {
      onSend: (t, rr) => { if (t === 'admin\r') setTimeout(() => rr.feed(enc('\x1b[1mwelcome\x1b[0m\r\nuser$ ')), 5); },
    });
    setTimeout(() => r.run.feed(enc('Ubuntu\r\nlogin: ')), 50);
    expect(await r.finished).toBeUndefined();
    expect(r.sent).toEqual(['admin\r', 'uptime\r']);
    expect(r.logs).toEqual(['hello web home', 'matched user$ {"n": 1}', 'ünïcode ✓']);
  });

  it.skipIf(!python)('reports timeouts, exceptions and syntax errors with a traceback in the log', async () => {
    const r = run('import kg\nkg.wait_for("never", 50)');
    expect(await r.finished).toMatch(/Timed out after 50 ms waiting for "never"/);
    const r2 = run('raise ValueError("boom")');
    expect(await r2.finished).toBe('ValueError: boom');
    expect(r2.logs.join('\n')).toMatch(/Traceback[\s\S]*ValueError: boom/);
    const r3 = run('def oops(:');
    expect(await r3.finished).toMatch(/^SyntaxError/);
    const r4 = run('import sys\nsys.exit(3)');
    expect(await r4.finished).toBe('Exited with 3');
    const r5 = run('import sys\nsys.exit(0)');
    expect(await r5.finished).toBeUndefined();
  });

  it.skipIf(!python)('can catch errors from the app as kg.KgError', async () => {
    const r = run('import kg\ntry:\n  kg.wait_for("x", 20)\nexcept kg.KgError as e:\n  print("caught", e)');
    expect(await r.finished).toBeUndefined();
    expect(r.logs[0]).toMatch(/^caught Timed out/);
  });

  it.skipIf(!python)('asks the user, works with other tabs, SFTP and the clipboard, and can be stopped', async () => {
    let clip = 'from clipboard';
    const sftpCalls: unknown[] = [];
    const r = run([
      'import kg',
      'pw = kg.prompt("Password?", secret=True)',
      'kg.send(pw)',
      'for t in kg.tabs():',
      '    print(t.id, t.name, t.connected)',
      'other = kg.connect("me@db", timeout_ms=5000)',
      'other.send_line("ls")',
      'print("files", other.sftp.list("/tmp"))',
      'print("own", kg.sftp.exists("/x"))',
      'kg.clipboard.write(kg.clipboard.read().upper())',
      'other.disconnect()',
      'print("now sleeping")',
      'kg.sleep(10000)',
    ].join('\n'), {
      answers: ['s3cret'],
      host: {
        tabs: () => [{ id: 'home', name: 'web', host: 'h', protocol: 'ssh2', connected: true }],
        connect: async (target, ms) => { expect([target, ms]).toEqual(['me@db', 5000]); return 'db1'; },
        disconnect: (cid) => sftpCalls.push(['disconnect', cid]),
        sftp: async (op, args, cid) => { sftpCalls.push([op, args, cid]); return op === 'list' ? [{ name: 'a' }] : true; },
        clipboardRead: () => clip,
        clipboardWrite: (t) => { clip = t; },
      },
    });
    for (let i = 0; i < 100 && !r.logs.includes('now sleeping'); i++) await new Promise((res) => setTimeout(res, 50));
    expect(r.prompts).toEqual([['Password?', true]]);
    expect(r.sent).toEqual(['s3cret', 'db1:ls\r']);
    expect(r.logs.slice(0, 3)).toEqual(['home web True', 'files [{\'name\': \'a\'}]', 'own True']);
    expect(clip).toBe('FROM CLIPBOARD');
    expect(sftpCalls).toEqual([['list', ['/tmp'], 'db1'], ['exists', ['/x'], undefined], ['disconnect', 'db1']]);
    r.run.stop();
    expect(await r.finished).toBe('Stopped by user.');
  });

  it.skipIf(!python)('imports helper modules next to the script', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-py-'));
    writeFileSync(join(dir, 'helper_mod.py'), 'def greet(n):\n    return "hi " + n\n');
    const r = run('import helper_mod\nprint(helper_mod.greet("there"))', { path: join(dir, 'main.py') });
    expect(await r.finished).toBeUndefined();
    expect(r.logs).toEqual(['hi there']);
  });

  it('says when no interpreter is found', async () => {
    const saved = process.env.KEYSGATE_PYTHON;
    process.env.KEYSGATE_PYTHON = join(tmpdir(), 'no-such-python-here');
    try {
      const r = run('print(1)');
      expect(await r.finished).toMatch(/Python was not found/);
    } finally {
      if (saved === undefined) delete process.env.KEYSGATE_PYTHON; else process.env.KEYSGATE_PYTHON = saved;
    }
  });
});

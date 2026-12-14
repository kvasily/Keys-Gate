import { describe, expect, it } from 'vitest';
import { ScriptRun, type ScriptHost } from '../src/main/scriptRunner';

function run(code: string, opts: { answers?: (string | null)[]; onSend?: (t: string, r: ScriptRun) => void } = {}) {
  const sent: string[] = [];
  const logs: string[] = [];
  const prompts: string[] = [];
  let runRef: ScriptRun;
  const finished = new Promise<string | undefined>((resolve) => {
    const host: ScriptHost = {
      send: (t) => { sent.push(t); opts.onSend?.(t, runRef); return true; },
      prompt: async (m) => { prompts.push(m); return (opts.answers ?? []).shift() ?? null; },
      log: (l) => logs.push(l),
      done: (e) => resolve(e),
    };
    runRef = new ScriptRun('test.js', code, { name: 'web', host: 'h', protocol: 'ssh2', username: 'u' }, host);
  });
  return { sent, logs, prompts, finished, get run() { return runRef; } };
}

const enc = (s: string) => new TextEncoder().encode(s);

describe('ScriptRun', () => {
  it('sends, waits for output and logs', async () => {
    const r = run(`
      skrt.log('hello', skrt.session.name);
      await skrt.waitFor('login:');
      await skrt.sendLine('admin');
      const m = await skrt.waitFor(/\\$ $/);
      await skrt.sendLine('uptime');
      console.log('matched', m);
    `, {
      onSend: (t, run) => { if (t === 'admin\r') setTimeout(() => run.feed(enc('\x1b[1mwelcome\x1b[0m\r\nuser$ ')), 5); },
    });
    setTimeout(() => r.run.feed(enc('Ubuntu\r\nlogin: ')), 20);
    expect(await r.finished).toBeUndefined();
    expect(r.sent).toEqual(['admin\r', 'uptime\r']);
    expect(r.logs).toEqual(['hello web', 'matched $ ']);
  });

  it('times out, reports errors and syntax errors', async () => {
    const r = run(`await skrt.waitFor('never', 50);`);
    expect(await r.finished).toMatch(/Timed out after 50 ms waiting for "never"/);
    const r2 = run(`throw new Error('boom')`);
    expect(await r2.finished).toBe('boom');
    const r3 = run(`this is not javascript`);
    expect(await r3.finished).toMatch(/Syntax error/);
  });

  it('asks the user and can be stopped', async () => {
    const r = run(`const pw = await skrt.prompt('Password?', { secret: true }); await skrt.send(pw); await skrt.sleep(10000);`, { answers: ['s3cret'] });
    await new Promise((res) => setTimeout(res, 300));
    expect(r.prompts).toEqual(['Password?']);
    expect(r.sent).toEqual(['s3cret']);
    r.run.stop();
    expect(await r.finished).toBe('Stopped by user.');
  });

  it('only matches output that arrives after the previous match', async () => {
    const r = run(`await skrt.waitFor('#'); const second = await skrt.waitFor('#', 200); skrt.log(second);`);
    setTimeout(() => r.run.feed(enc('a# b')), 20);
    expect(await r.finished).toMatch(/Timed out/);
  });
});

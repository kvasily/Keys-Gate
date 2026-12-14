import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SspiContext } from '../src/main/sspi';

// A stand-in for the PowerShell helper that speaks the same JSON lines.
const FAKE = `
const rl = require('node:readline').createInterface({ input: process.stdin });
console.log('noise before the helper is ready');
console.log(JSON.stringify({ ready: true }));
rl.on('line', (l) => {
  const m = JSON.parse(l);
  const b = (s) => Buffer.from(s).toString('base64');
  if (m.op === 'init') console.log(JSON.stringify(m.target.endsWith('.bad') ? { error: 'Windows could not start Kerberos for ' + m.target + ' (0x80090303)' } : { value: 'C:' + b('ap-req for ' + m.target) }));
  else if (m.op === 'step') console.log(JSON.stringify({ value: 'D:' }));
  else if (m.op === 'mic') console.log(JSON.stringify({ value: b('mic over ' + Buffer.from(m.data, 'base64').toString()) }));
  else if (m.op === 'close') process.exit(0);
});
`;

function fake() {
  const dir = mkdtempSync(join(tmpdir(), 'skrt-sspi-'));
  const file = join(dir, 'fake.cjs');
  writeFileSync(file, FAKE);
  return { command: process.execPath, args: [file] };
}

describe('Windows SSPI helper protocol', () => {
  it('makes the first token up front, then steps and signs', async () => {
    const ctx = await SspiContext.start('host/srv.example.com', fake());
    expect((await ctx.step(null))?.toString()).toBe('ap-req for host/srv.example.com');
    expect(ctx.complete).toBe(false);
    expect(await ctx.step(Buffer.from('ap-rep'))).toBeNull();
    expect(ctx.complete).toBe(true);
    expect((await ctx.getMic(Buffer.from('data'))).toString()).toBe('mic over data');
    ctx.close();
  });

  it('reports a target Windows can not get a ticket for', async () => {
    await expect(SspiContext.start('host/x.bad', fake())).rejects.toThrow(/could not start Kerberos for host\/x\.bad/);
  });

  it('reports a missing PowerShell', async () => {
    await expect(SspiContext.start('host/x', { command: join(tmpdir(), 'no-such-powershell'), args: [] })).rejects.toThrow(/Could not start Windows PowerShell/);
  });

  // On a real Windows machine (CI runners are not in a domain) the helper compiles and calls
  // secur32.dll; without a domain ticket Windows refuses, which must come back as a clear error.
  it.skipIf(process.platform !== 'win32')('runs the real helper against secur32.dll', async () => {
    let ctx: SspiContext | null = null;
    try {
      ctx = await SspiContext.start('host/skrt-test.invalid');
      const tok = await ctx.step(null);
      // Joined to a domain after all: the first token is a GSS-API framed AP-REQ.
      expect(tok?.[0]).toBe(0x60);
    } catch (err) {
      const message = (err as Error).message;
      console.log('SSPI helper on this machine:', message);
      // Only errors raised by the compiled helper itself, never a launch or compile failure.
      expect(message).toMatch(/^(Windows could not start Kerberos for host\/skrt-test\.invalid|No Windows Kerberos credentials) \(0x[0-9A-F]{8}\)$/);
    } finally {
      ctx?.close();
    }
  }, 60000);
});

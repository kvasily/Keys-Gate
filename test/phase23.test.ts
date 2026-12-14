// Phase 23: TN3270. The 3270 screen model and data stream, keyboard, and a session against a
// small TN3270 host written for the test.
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { charToEbcdic, ebcdicToChar } from '../src/shared/ebcdic';
import { AID, Screen3270, decodeAddress, encodeAddress, modelInfo, parseKeys, terminalTypeFor } from '../src/shared/tn3270';
import { EOR, OPT_EOR, Tn3270Telnet } from '../src/shared/tn3270Telnet';
import { DO, IAC, SB, SE, WILL, OPT_BINARY, OPT_TTYPE } from '../src/shared/telnet';
import { Tn3270Connection } from '../src/main/tn3270Connection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus } from '../src/shared/types';
import { parseConnectTarget } from '../src/shared/sessionTools';

const e = (s: string) => Array.from(s, (c) => charToEbcdic(c)!);
const a12 = (addr: number) => encodeAddress(addr, 1920);
const SF = 0x1d, SBA = 0x11, IC = 0x13, RA = 0x3c, EUA = 0x12, SFE = 0x29, SA = 0x28, PT = 0x05;
const PROT = 0x60, UNPROT = 0x40, NUMERIC_UNPROT = 0x50, HIDDEN_UNPROT = 0x4c, PROT_BRIGHT = 0xe8;

/** A login screen: a title, a user field, a hidden password field. */
function loginScreen(): Uint8Array {
  return Uint8Array.from([
    0xf5, 0xc3, // Erase/Write, WCC: keyboard restore + reset MDT
    SBA, ...a12(0), SF, PROT_BRIGHT, ...e('SAMPLE SYSTEM'),
    SBA, ...a12(160), SF, PROT, ...e('USERID ==>'),
    SF, UNPROT, IC, SBA, ...a12(180), SF, PROT,
    SBA, ...a12(240), SF, PROT, ...e('PASSWORD ==>'),
    SF, HIDDEN_UNPROT, SBA, ...a12(270), SF, PROT,
  ]);
}

describe('3270 basics', () => {
  it('converts EBCDIC and buffer addresses', () => {
    expect(charToEbcdic('A')).toBe(0xc1);
    expect(ebcdicToChar(0x81)).toBe('a');
    expect(ebcdicToChar(0x4a)).toBe('¢');
    for (const n of [0, 1, 79, 80, 1919, 4095]) expect(decodeAddress(...encodeAddress(n, 1920))).toBe(n);
    expect(encodeAddress(0, 1920)).toEqual([0x40, 0x40]);
    expect(encodeAddress(80, 1920)).toEqual([0xc1, 0x50]);
    expect(decodeAddress(...encodeAddress(5000, 8000))).toBe(5000); // 14-bit
    expect(terminalTypeFor(5)).toBe('IBM-3278-5');
    expect(modelInfo(9)).toEqual({ model: 2, rows: 24, cols: 80 });
  });

  it('draws a formatted screen from Erase/Write orders', () => {
    const s = new Screen3270();
    expect(s.process(loginScreen())).toEqual({ bell: false });
    const rows = s.text();
    expect(rows[0]).toBe(' SAMPLE SYSTEM'.padEnd(80));
    expect(rows[2].startsWith(' USERID ==> ')).toBe(true);
    expect(s.cursor).toBe(172); // IC in the user field
    expect(s.locked).toBe(false);
    expect(s.status()).toMatch(/^4A\s+003\/013$/);
  });

  it('applies RA, EUA, PT, SFE and SA', () => {
    const s = new Screen3270();
    s.process(Uint8Array.from([0xf5, 0x42, RA, ...a12(10), ...e('*'), SBA, ...a12(80), SF, UNPROT, ...e('abc'), SF, PROT, SBA, ...a12(0), PT, ...e('X')]));
    expect(s.text()[0].slice(0, 11)).toBe('**********'.padEnd(11));
    expect(s.text()[1].slice(0, 5)).toBe(' Xbc ');
    s.process(Uint8Array.from([0xf1, 0x42, SBA, ...a12(81), EUA, ...a12(84)]));
    expect(s.text()[1].slice(0, 5)).toBe('     ');
    s.process(Uint8Array.from([0xf5, 0x42, SFE, 2, 0xc0, PROT, 0x42, 0xf2, ...e('red'), SA, 0x41, 0xf2, ...e('rev')]));
    const ansi = s.render(80, 25);
    expect(ansi).toContain('\x1b[0;91m red'); // red from the field's extended color (the attribute cell shows blank)
    expect(ansi).toContain('\x1b[0;91;7mrev'); // reverse from SA
  });

  it('types into unprotected fields only, and auto-skips', () => {
    const s = new Screen3270();
    s.process(loginScreen());
    for (const c of 'alice') s.type(c);
    expect(s.text()[2].slice(12, 17)).toBe('alice');
    s.cursor = 0;
    expect(s.type('x')).toEqual({ bell: true });
    expect(s.message).toBe('X PROT');
    s.key('home');
    expect(s.cursor).toBe(172);
    s.key('tab');
    expect(s.cursor).toBe(254);
    for (const c of 'secret') s.type(c);
    expect(s.text()[3]).not.toContain('secret'); // hidden field
    s.key('backtab');
    expect(s.cursor).toBe(254);
    s.key('backtab');
    expect(s.cursor).toBe(172);
  });

  it('sends only modified fields on Enter, locks the keyboard until the host restores it', () => {
    const s = new Screen3270();
    s.process(loginScreen());
    for (const c of 'bob') s.type(c);
    s.key('tab');
    for (const c of 'pw1') s.type(c);
    const r = s.key('enter');
    expect(Array.from(r.send!)).toEqual([AID.enter, ...a12(257), SBA, ...a12(172), ...e('bob'), SBA, ...a12(254), ...e('pw1')]);
    expect(s.locked).toBe(true);
    expect(s.type('z')).toEqual({ bell: true });
    expect(s.status()).toContain('X SYSTEM');
    s.process(Uint8Array.from([0xf1, 0xc2])); // Write with keyboard restore
    expect(s.locked).toBe(false);
    expect(Array.from(s.key('pa2').send!)).toEqual([AID.pa2]);
  });

  it('edits fields: insert, delete, backspace, erase EOF, numeric', () => {
    const s = new Screen3270();
    s.process(Uint8Array.from([0xf5, 0xc3, SF, UNPROT, IC, SBA, ...a12(6), SF, PROT, SF, NUMERIC_UNPROT, SBA, ...a12(12), SF, PROT]));
    for (const c of 'abde') s.type(c);
    s.cursor = 3;
    s.key('insert');
    s.type('c');
    expect(s.text()[0].slice(1, 6)).toBe('abcde');
    expect(s.type('f')).toEqual({ bell: true });
    expect(s.message).toBe('X OVERFLOW');
    s.key('insert');
    s.cursor = 2;
    s.key('delete');
    expect(s.text()[0].slice(1, 6)).toBe('acde ');
    s.cursor = 3;
    s.key('backspace');
    expect(s.text()[0].slice(1, 6)).toBe('ade  ');
    s.key('eraseeof');
    expect(s.text()[0].slice(1, 6)).toBe('a    ');
    s.key('tab');
    expect(s.type('x')).toEqual({ bell: true });
    expect(s.message).toBe('X NUM');
    expect(s.type('7')).toEqual({});
  });

  it('answers Read Buffer and query, and clears on Clear', () => {
    const s = new Screen3270(modelInfo(3));
    s.process(Uint8Array.from([0xf5, 0x42, SF, PROT, ...e('Hi')]));
    const rb = s.process(Uint8Array.of(0xf2)).reply!;
    expect(Array.from(rb.slice(0, 7))).toEqual([AID.none, 0x40, 0x40, SF, PROT, ...e('Hi')]);
    const q = s.process(Uint8Array.from([0xf3, 0x00, 0x05, 0x01, 0xff, 0x02])).reply!;
    expect(q[0]).toBe(0x88);
    expect(Array.from(q.slice(1, 5))).toEqual([0x00, 0x0b, 0x81, 0x80]); // summary first (7 codes, DDM included)
    const usable = Array.from(q).findIndex((b, i) => b === 0x81 && q[i + 1] === 0x81);
    expect(Array.from(q.slice(usable + 4, usable + 8))).toEqual([0x00, 80, 0x00, 32]); // model 3: 80x32
    // Erase/Write Alternate switches to the model's size.
    s.process(Uint8Array.from([0x7e, 0x42]));
    expect(s.rows).toBe(32);
    s.process(Uint8Array.from([0xf5, 0x42]));
    expect(s.rows).toBe(24);
    expect(Array.from(s.key('clear').send!)).toEqual([AID.clear]);
  });

  it('maps terminal keys to 3270 keys', () => {
    expect(parseKeys('ab\r')).toEqual([{ ch: 'a' }, { ch: 'b' }, { key: 'enter' }]);
    expect(parseKeys('\x1bOP\x1b[24~\x1b[1;2P\x1b[24;2~')).toEqual([{ key: 'pf1' }, { key: 'pf12' }, { key: 'pf13' }, { key: 'pf24' }]);
    expect(parseKeys('\t\x1b[Z\x1b[A\x1bOH\x1b[F\x1b[2~\x1b[3~\x7f')).toEqual([
      { key: 'tab' }, { key: 'backtab' }, { key: 'up' }, { key: 'home' }, { key: 'eraseeof' }, { key: 'insert' }, { key: 'delete' }, { key: 'backspace' },
    ]);
    expect(parseKeys('\x1b1\x1b2\x1b3\x1bc\x1b\x12')).toEqual([{ key: 'pa1' }, { key: 'pa2' }, { key: 'pa3' }, { key: 'clear' }, { key: 'reset' }, { key: 'reset' }]);
  });

  it('reads tn3270:// targets in the connect bar', () => {
    expect(parseConnectTarget('tn3270://mvs.example')).toMatchObject({ protocol: 'tn3270', host: 'mvs.example', port: 23 });
    expect(parseConnectTarget('tn3270s://mvs.example')).toMatchObject({ protocol: 'tn3270', port: 992, tls: { enabled: true } });
  });
});

describe('TN3270 telnet', () => {
  it('negotiates terminal type, binary and EOR, then splits records', () => {
    const t = new Tn3270Telnet('IBM-3278-2');
    const r1 = t.receive(Uint8Array.from([...Buffer.from('banner\r\n'), IAC, DO, OPT_TTYPE, IAC, SB, OPT_TTYPE, 1, IAC, SE]));
    expect(Buffer.from(r1.nvt).toString()).toBe('banner\r\n');
    expect(Array.from(t.takeOutgoing())).toEqual([IAC, WILL, OPT_TTYPE, IAC, SB, OPT_TTYPE, 0, ...Buffer.from('IBM-3278-2'), IAC, SE]);
    t.receive(Uint8Array.from([IAC, DO, OPT_EOR, IAC, WILL, OPT_EOR, IAC, DO, OPT_BINARY, IAC, WILL, OPT_BINARY, IAC, DO, 40]));
    expect(t.in3270).toBe(true);
    const out = Array.from(t.takeOutgoing());
    expect(out).toContain(40); // TN3270E: declined
    expect(out.slice(-3)).toEqual([IAC, 252, 40]);
    const r2 = t.receive(Uint8Array.from([0xf5, 0x42, IAC, IAC, 0xc1, IAC, EOR, 0xf1]));
    expect(r2.records.map((x) => Array.from(x))).toEqual([[0xf5, 0x42, 0xff, 0xc1]]);
    t.sendRecord(Uint8Array.from([0x7d, 0xff]));
    expect(Array.from(t.takeOutgoing())).toEqual([0x7d, 0xff, 0xff, IAC, EOR]);
  });
});

// ---------- a TN3270 session against a test host ----------

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

/** A tiny host: negotiates, shows the login screen, greets the user on Enter, answers PF3 by closing. */
function startHost(): Promise<{ port: number; got: number[][] }> {
  const got: number[][] = [];
  return new Promise((resolve) => {
    server = createServer((sock: Socket) => {
      sock.write(Uint8Array.from([IAC, DO, OPT_TTYPE, IAC, SB, OPT_TTYPE, 1, IAC, SE, IAC, DO, OPT_EOR, IAC, WILL, OPT_EOR, IAC, DO, OPT_BINARY, IAC, WILL, OPT_BINARY]));
      let negotiated = false;
      let rec: number[] = [];
      let iac = false;
      sock.on('data', (d: Buffer) => {
        if (!negotiated && d.includes(Buffer.from('IBM-3278-2'))) {
          negotiated = true;
          // A query first, as hosts with extended data streams do, then the screen.
          sock.write(Uint8Array.from([0xf3, 0x00, 0x05, 0x01, 0xff, 0xff, 0x02, IAC, EOR /* 0xff doubled */, ...loginScreen(), IAC, EOR]));
          return;
        }
        if (!negotiated) return;
        for (const b of d) {
          if (iac) { iac = false; if (b === EOR) { got.push(rec); onRecord(rec); rec = []; } else rec.push(b); continue; }
          if (b === IAC) iac = true; else rec.push(b);
        }
      });
      const onRecord = (r: number[]) => {
        if (r[0] === AID.enter) {
          const user = r.slice(6).filter((b) => b !== SBA).map((b) => ebcdicToChar(b)).join('').match(/^[a-z]+/)?.[0] ?? '?';
          sock.write(Uint8Array.from([0xf5, 0xc2, SBA, ...a12(0), SF, PROT, ...e(`WELCOME ${user.toUpperCase()}`), IAC, EOR]));
        } else if (r[0] === AID.pf[2]) sock.end();
      };
    }).listen(0, '127.0.0.1', () => resolve({ port: (server!.address() as AddressInfo).port, got }));
  });
}

describe('TN3270 sessions', () => {
  it('logs in to a host, shows its screens and sends keys as 3270 replies', async () => {
    const { port, got } = await startHost();
    let screen = '';
    const statuses: ConnectionStatus[] = [];
    const host = {
      onData: (_id: string, d: Uint8Array) => { screen += Buffer.from(d).toString(); },
      onStatus: (_id: string, s: ConnectionStatus) => statuses.push(s),
    } as unknown as ConnectionHost;
    const conn = new Tn3270Connection('t', newSession({ id: 's', protocol: 'tn3270', host: '127.0.0.1', port }), host, { cols: 100, rows: 30 });
    const until = async (pred: () => boolean) => { for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); expect(pred()).toBe(true); };
    conn.connect();
    await until(() => screen.includes('SAMPLE SYSTEM') && got.length > 0);
    expect(got[0][0]).toBe(0x88); // the query reply went first
    expect(screen).toContain('USERID ==>');
    expect(screen).toMatch(/\x1b\[25;1H\x1b\[90m4A/); // status line under the 24 rows
    conn.write('carol\tsecret\r');
    await until(() => screen.includes('WELCOME CAROL'));
    expect(got[1].slice(0, 3)).toEqual([AID.enter, ...a12(260)]); // cursor after 'secret'
    expect(conn.screen.locked).toBe(false);
    conn.write('\x1bOR'); // F3 = PF3: the host signs off
    await until(() => statuses.includes('disconnected'));
    expect(statuses[0]).toBe('connecting');
    expect(statuses).toContain('connected');
  });
});

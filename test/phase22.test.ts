// Phase 22: Wyse/TeleVideo/SCO ANSI emulations, double-size line styles and the modem dialer.
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { createEmulationFilter, emulationFor, translateKeys, type Emulation } from '../src/shared/emulation';
import { lineSizeStyle } from '../src/shared/lineSize';
import { DEFAULT_MODEM, ModemDialer, dialString, type ModemOptions } from '../src/shared/modem';
import { SerialConnection, setSerialModule } from '../src/main/serialConnection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession, type ConnectionStatus } from '../src/shared/types';

const bytes = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));
const text = (b: Uint8Array) => String.fromCharCode(...b);

function filterFor(kind: Emulation, cursor = { row: 0, col: 0 }) {
  const replies: string[] = [];
  const f = createEmulationFilter(kind, { reply: (t) => replies.push(t), cursor: () => cursor })!;
  return { run: (s: string) => text(f.filter(bytes(s))), replies };
}

describe('emulations', () => {
  it('picks the emulation from the terminal type', () => {
    expect(emulationFor('wy50')).toBe('wyse50');
    expect(emulationFor('wy60-25')).toBe('wyse60');
    expect(emulationFor('TVI925')).toBe('tvi925');
    expect(emulationFor('scoansi')).toBe('scoansi');
    expect(emulationFor('xterm-256color')).toBe('xterm');
    expect(createEmulationFilter('xterm', { reply: () => {}, cursor: () => ({ row: 0, col: 0 }) })).toBeNull();
  });

  it('translates Wyse 50 screen control', () => {
    const { run } = filterFor('wyse50');
    expect(run('\x1b= %Hi')).toBe('\x1b[1;6HHi'); // row 0, col 5
    expect(run('\x1b*')).toBe('\x1b[H\x1b[2J');
    expect(run('\x1a\x1e\x0b\x0c')).toBe('\x1b[H\x1b[2J\x1b[H\x1b[A\x1b[C');
    expect(run('\x1bT\x1bY\x1bE\x1bR\x1bQ\x1bW')).toBe('\x1b[K\x1b[J\x1b[L\x1b[M\x1b[@\x1b[P');
    expect(run('\x1bG4REV\x1bG0')).toBe('\x1b[0;7m REV\x1b[0m ');
    expect(run('\x1bG<')).toBe('\x1b[0;7;4m ');
    expect(run('\x1bGt')).toBe('\x1b[0;7;2m ');
    expect(run('\x1b`0\x1b`1')).toBe('\x1b[?25l\x1b[?25h');
    expect(run('\x1bFmessage text\rafter')).toBe('after');
    expect(run('a\x00b\x0ec')).toBe('abc');
  });

  it('keeps state across chunks and answers cursor reads', () => {
    const cur = { row: 4, col: 9 };
    const { run, replies } = filterFor('wyse50', cur);
    expect(run('x\x1b')).toBe('x');
    expect(run('=')).toBe('');
    expect(run('!')).toBe('');
    expect(run('"y')).toBe('\x1b[2;3Hy');
    run('\x1b?');
    expect(replies).toEqual(['$)\r']);
  });

  it('knows the Wyse 60 and TeleVideo 925 differences', () => {
    expect(filterFor('wyse60').run('\x1ba12R40Cz')).toBe('\x1b[12;40Hz');
    expect(filterFor('wyse50').run('\x1ba12R40Cz')).toBe('12R40Cz'); // not a Wyse 50 sequence
    expect(filterFor('tvi925').run('\x16')).toBe('\x1b[B');
    expect(filterFor('wyse50').run('\x16')).toBe('');
  });

  it('turns SCO color sequences into ANSI ones and passes the rest', () => {
    const { run } = filterFor('scoansi');
    expect(run('\x1b[=1F')).toBe('\x1b[34m'); // PC blue
    expect(run('\x1b[=12G')).toBe('\x1b[101m'); // bright red background
    expect(run('\x1b[=0;0C')).toBe('\x1b[?25l');
    expect(run('\x1b[2J\x1b[1;31mred')).toBe('\x1b[2J\x1b[1;31mred');
    expect(run('\x1b[=')).toBe('');
    expect(run('6F!')).toBe('\x1b[33m!'); // PC brown is ANSI yellow
  });

  it('translates keys', () => {
    expect(translateKeys('wyse50', '\x1b[A')).toBe('\x0b');
    expect(translateKeys('wyse50', '\x1bOB')).toBe('\x0a');
    expect(translateKeys('tvi925', '\x1b[B')).toBe('\x16');
    expect(translateKeys('wyse60', '\x1bOP')).toBe('\x01@\r');
    expect(translateKeys('wyse60', '\x1b[24~')).toBe('\x01K\r');
    expect(translateKeys('tvi910', '\x1b[1;2Q')).toBe('\x01a\r');
    expect(translateKeys('wyse50', '\x7f')).toBe('\x08');
    expect(translateKeys('wyse50', 'ls\r')).toBe('ls\r');
    expect(translateKeys('scoansi', '\x1bOP')).toBe('\x1b[M');
    expect(translateKeys('scoansi', '\x1b[24~')).toBe('\x1b[X');
    expect(translateKeys('scoansi', '\x1b[1;2P')).toBe('\x1b[Y');
    expect(translateKeys('scoansi', '\x1b[6~')).toBe('\x1b[G');
    expect(translateKeys('xterm', '\x1bOP')).toBe('\x1bOP');
  });
});

describe('double-size lines', () => {
  it('scales rows from the top left and keeps the half that lands in the row', () => {
    expect(lineSizeStyle('wide')).toEqual({ transform: 'scale(2, 1)', transformOrigin: '0 0', clipPath: 'inset(0 50% 0 0)' });
    expect(lineSizeStyle('top').clipPath).toBe('inset(0 50% 50% 0)');
    expect(lineSizeStyle('bottom').transform).toBe('translateY(-100%) scale(2, 2)');
    expect(lineSizeStyle(null).transform).toBe('');
  });
});

// ---------- modem dialer ----------

function fakeModem(opts: Partial<ModemOptions>) {
  const sent: string[] = [];
  const log: string[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let result: { ok: boolean; message: string } | null = null;
  const d = new ModemDialer({ ...DEFAULT_MODEM, phone: '555-0100', ...opts }, {
    send: (t) => sent.push(t),
    progress: (t) => log.push(t),
    done: (ok, message) => { result = { ok, message }; },
    later: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; },
  });
  const fire = () => { const t = timers.filter((x) => x.live).pop(); if (!t) throw new Error('no timer'); t.live = false; t.fn(); return t.ms; };
  return { d, sent, log, fire, result: () => result };
}

describe('modem dialer', () => {
  it('cleans up phone numbers', () => {
    expect(dialString('1 (555) 010-0100')).toBe('15550100100');
    expect(dialString('9,w555*70#')).toBe('9,W555*70#');
    expect(dialString('+44 20 7946 0000')).toBe('+442079460000');
    expect(dialString('555-0100; rm')).toBeNull();
  });

  it('inits, dials and connects, handing later data back', () => {
    const m = fakeModem({ init: 'AT&F E1' });
    m.d.start();
    expect(m.sent).toEqual(['AT&F E1\r']);
    expect(m.d.feed('AT&F E1\r\r\nOK\r\n')).toBeNull();
    expect(m.sent[1]).toBe('ATDT5550100\r');
    m.d.feed('\r\nCONNECT 336');
    expect(m.result()).toBeNull();
    expect(m.d.feed('00/ARQ\r\nWelcome')).toBe('Welcome');
    expect(m.result()).toEqual({ ok: true, message: 'CONNECT 33600/ARQ' });
    expect(m.d.feed('login: ')).toBe('login: ');
  });

  it('redials on BUSY and gives up after the set number of tries', () => {
    const m = fakeModem({ init: '', redials: 1, redialDelay: 5, dialMode: 'pulse' });
    m.d.start();
    expect(m.sent).toEqual(['ATDP5550100\r']);
    m.d.feed('BUSY\r\n');
    expect(m.log.at(-1)).toMatch(/BUSY\. Redialing in 5 seconds/);
    expect(m.fire()).toBe(5000);
    expect(m.sent).toHaveLength(2);
    m.d.feed('NO CARRIER\r\n');
    expect(m.result()).toEqual({ ok: false, message: 'NO CARRIER. Gave up after 2 attempts.' });
  });

  it('times out a call that never answers, and reports other failures', () => {
    const m = fakeModem({ init: '', redials: 0, connectTimeout: 45 });
    m.d.start();
    expect(m.fire()).toBe(45000);
    expect(m.sent.at(-1)).toBe('\r');
    expect(m.result()?.message).toMatch(/NO ANSWER \(timed out\)\. Gave up/);

    const n = fakeModem({ init: '' });
    n.d.start();
    n.d.feed('NO DIALTONE\r');
    expect(n.result()).toEqual({ ok: false, message: 'No dial tone. Check the phone line.' });

    const e = fakeModem({ init: 'ATBOGUS' });
    e.d.start();
    e.d.feed('ERROR\r\n');
    expect(e.result()?.message).toMatch(/rejected the init string/);

    const q = fakeModem({ init: 'ATZ' });
    q.d.start();
    expect(q.fire()).toBe(10000);
    expect(q.result()?.message).toMatch(/did not answer the init string/);

    const bad = fakeModem({ phone: 'call mom' });
    bad.d.start();
    expect(bad.result()?.ok).toBe(false);
  });

  it('can be cancelled mid-dial', () => {
    const m = fakeModem({ init: '' });
    m.d.start();
    m.d.cancel();
    expect(m.sent.at(-1)).toBe('\r');
    expect(m.result()).toEqual({ ok: false, message: 'Dialing cancelled.' });
  });
});

// ---------- serial port + modem ----------

class FakePort extends EventEmitter {
  static last: FakePort;
  isOpen = false;
  written: string[] = [];
  constructor(readonly opts: unknown) { super(); FakePort.last = this; }
  open(cb: (err?: Error | null) => void) { this.isOpen = true; setImmediate(() => cb(null)); }
  write(data: string | Buffer, cb?: () => void) {
    const s = data.toString();
    this.written.push(s);
    // A modem that answers its commands.
    if (s === 'ATZ\r') setImmediate(() => this.emit('data', Buffer.from('ATZ\r\r\nOK\r\n')));
    if (s.startsWith('ATDT')) setImmediate(() => this.emit('data', Buffer.from('\r\nCONNECT 9600\r\nWelcome to the BBS\r\n')));
    cb?.();
    return true;
  }
  close() { this.isOpen = false; setImmediate(() => this.emit('close')); }
  set(_o: unknown, cb?: (e: Error | null) => void) { cb?.(null); }
}

afterEach(() => setSerialModule(undefined));

describe('serial sessions through a modem', () => {
  it('dials before connecting, shows the host afterwards and hangs up on close', async () => {
    setSerialModule({ SerialPort: FakePort } as never);
    SerialConnection.guardMs = 10;
    const statuses: [ConnectionStatus, string | undefined][] = [];
    let screen = '';
    const host = {
      onData: (_id: string, d: Uint8Array) => { screen += Buffer.from(d).toString(); },
      onStatus: (_id: string, s: ConnectionStatus, m?: string) => statuses.push([s, m]),
    } as unknown as ConnectionHost;
    const session = newSession({ id: 's', name: 'BBS', protocol: 'serial', serial: { path: '/dev/ttyFAKE', baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'rtscts', modem: { ...DEFAULT_MODEM, phone: '555 0199', redials: 0 } } });
    const conn = new SerialConnection('c', session, host);
    conn.connect();
    await new Promise((r) => setTimeout(r, 50));
    const port = FakePort.last;
    expect(port.written.slice(0, 2)).toEqual(['ATZ\r', 'ATDT5550199\r']);
    expect(statuses.map(([s]) => s)).toEqual(['connecting', 'connecting', 'connected']);
    expect(statuses[2][1]).toBe('CONNECT 9600 on /dev/ttyFAKE (9600 8N1)');
    expect(screen).toContain('Modem: dialing 555 0199');
    expect(screen).not.toContain('CONNECT'); // modem chatter stays out of the session
    expect(screen).toContain('Welcome to the BBS');
    conn.close();
    await new Promise((r) => setTimeout(r, 400));
    expect(port.written.slice(2)).toEqual(['+++', 'ATH0\r']);
    expect(statuses.at(-1)?.[0]).toBe('disconnected');
  });

  it('reports an unplugged device as an error so the session can reconnect', async () => {
    setSerialModule({ SerialPort: FakePort } as never);
    const statuses: [ConnectionStatus, string | undefined][] = [];
    const host = { onData: () => {}, onStatus: (_id: string, s: ConnectionStatus, m?: string) => statuses.push([s, m]) } as unknown as ConnectionHost;
    const conn = new SerialConnection('c', newSession({ id: 's', protocol: 'serial', serial: { path: '/dev/ttyFAKE', baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none' } }), host);
    conn.connect();
    await new Promise((r) => setTimeout(r, 20));
    const port = FakePort.last;
    port.isOpen = false;
    port.emit('close', Object.assign(new Error('Port disconnected'), { disconnected: true }));
    expect(statuses.at(-1)).toEqual(['error', 'The serial device was disconnected.']);
  });
});

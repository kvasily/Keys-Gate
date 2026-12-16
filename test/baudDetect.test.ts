import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { BAUD_PROBE_ORDER, pickBaud, scoreSerialReply } from '../src/shared/baudDetect';
import { COMMON_BAUD_RATES } from '../src/shared/types';
import { findBaudRate, setSerialModule } from '../src/main/serialConnection';

const bytes = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0)));
// What a console at 9600 looks like when read at a much higher speed: nulls and high bytes.
const garbage = Uint8Array.from([0x00, 0xf8, 0x80, 0x00, 0xfe, 0x78, 0x00, 0xe0, 0x9c, 0x00]);

describe('baud rate scoring', () => {
  it('scores a prompt high and mis-framed bytes low', () => {
    expect(scoreSerialReply(bytes('\r\nRouter>'))).toBeGreaterThanOrEqual(0.9);
    expect(scoreSerialReply(bytes('\r\nSwitch(config)#'))).toBe(1);
    expect(scoreSerialReply(garbage)).toBeLessThan(0.6);
    expect(scoreSerialReply(new Uint8Array())).toBe(-1);
    // Blank lines only: maybe right, but not a clear answer.
    expect(scoreSerialReply(bytes('\r\n\r\n'))).toBeLessThan(0.9);
  });

  it('tries every common speed, most likely first, and picks the best readable one', () => {
    expect(BAUD_PROBE_ORDER.slice(0, 2)).toEqual([9600, 115200]);
    expect([...BAUD_PROBE_ORDER].sort((a, b) => a - b)).toEqual([...COMMON_BAUD_RATES].sort((a, b) => a - b));
    expect(pickBaud([{ baudRate: 9600, score: 0.3, bytes: 9, sample: '' }, { baudRate: 115200, score: 0.95, bytes: 9, sample: '' }])).toBe(115200);
    expect(pickBaud([{ baudRate: 9600, score: 0.3, bytes: 9, sample: '' }])).toBeNull();
  });
});

/** A port whose device talks at `speed`: at that speed a CR gets a prompt back, at others noise or silence. */
function fakeModule(speed: number, opts: { silent?: boolean; busy?: boolean } = {}) {
  const opened: number[] = [];
  class FakePort extends EventEmitter {
    isOpen = false;
    constructor(private o: { baudRate: number }) { super(); }
    open(cb: (err?: Error | null) => void) {
      if (opts.busy) return setImmediate(() => cb(new Error('Access denied')));
      opened.push(this.o.baudRate);
      this.isOpen = true;
      setImmediate(() => cb(null));
    }
    write(data: string) {
      if (opts.silent || data !== '\r') return;
      const reply = this.o.baudRate === speed ? Buffer.from('\r\nR1>') : this.o.baudRate > speed ? Buffer.from(garbage) : Buffer.from([0xff, 0x00]);
      setImmediate(() => this.emit('data', reply));
    }
    close(cb?: () => void) { this.isOpen = false; setImmediate(() => cb?.()); }
  }
  return { mod: { SerialPort: FakePort } as never, opened };
}

afterEach(() => setSerialModule(undefined));

describe('finding the baud rate on a port', () => {
  it('finds the speed the device answers at and stops there', async () => {
    const { mod, opened } = fakeModule(38400);
    setSerialModule(mod);
    const seen: number[] = [];
    const r = await findBaudRate('/dev/ttyFAKE', {}, { listenMs: 5, onTry: (b) => seen.push(b) });
    expect(r.baudRate).toBe(38400);
    expect(opened).toEqual([9600, 115200, 38400]);
    expect(seen).toEqual(opened);
    expect(r.tries.at(-1)?.sample).toBe('R1>');
  });

  it('reports no answer, and a port it cannot open', async () => {
    setSerialModule(fakeModule(9600, { silent: true }).mod);
    const quiet = await findBaudRate('/dev/ttyFAKE', {}, { listenMs: 1 });
    expect(quiet.baudRate).toBeNull();
    expect(quiet.tries).toHaveLength(BAUD_PROBE_ORDER.length);
    expect(quiet.tries.every((t) => t.bytes === 0)).toBe(true);

    setSerialModule(fakeModule(9600, { busy: true }).mod);
    const busy = await findBaudRate('/dev/ttyFAKE', {}, { listenMs: 1 });
    expect(busy).toMatchObject({ baudRate: null, error: 'Access denied' });

    expect((await findBaudRate('', {})).error).toBe('No serial port selected.');
  });
});

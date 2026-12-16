import type { SerialPort as SerialPortType } from 'serialport';
import { DEFAULT_SERIAL, translateNewline, type SerialOptions } from '../shared/types';
import { BAUD_PROBE_ORDER, CLEAR_SCORE, pickBaud, replySample, scoreSerialReply, type BaudSearch, type BaudTry } from '../shared/baudDetect';
import { BaseConnection } from './connection';
import { DEFAULT_MODEM, ModemDialer } from '../shared/modem';

type SerialModule = typeof import('serialport');
let serialModule: SerialModule | null | undefined;

/** Loads the native serial module lazily so the app still runs where it is unavailable. */
export function loadSerial(): SerialModule | null {
  if (serialModule === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      serialModule = require('serialport') as SerialModule;
    } catch {
      serialModule = null;
    }
  }
  return serialModule;
}

/** Tests use a stand-in for the native module. */
export function setSerialModule(mod: SerialModule | null | undefined): void {
  serialModule = mod;
}

export async function listSerialPorts(): Promise<{ path: string; description: string }[]> {
  const mod = loadSerial();
  if (!mod) return [];
  const ports = await mod.SerialPort.list();
  return ports.map((p) => ({
    path: p.path,
    description: [p.manufacturer, p.friendlyName ?? p.serialNumber].filter(Boolean).join(' '),
  }));
}

export class SerialConnection extends BaseConnection {
  private port: SerialPortType | null = null;
  /** Set while a modem is dialing. */
  private dialer: ModemDialer | null = null;
  /** The call went through a modem, so closing hangs up. */
  private viaModem = false;

  connect(): void {
    const opts = { ...DEFAULT_SERIAL, ...this.session.serial };
    const mod = loadSerial();
    if (!mod) return this.finish('Serial support is not available on this system.');
    if (!opts.path) return this.finish('No serial port selected.');
    this.connecting(`Opening ${opts.path} at ${opts.baudRate} baud...`);
    const port = new mod.SerialPort({
      path: opts.path,
      baudRate: opts.baudRate,
      dataBits: opts.dataBits,
      parity: opts.parity,
      stopBits: opts.stopBits,
      rtscts: opts.flowControl === 'rtscts',
      xon: opts.flowControl === 'xonxoff',
      xoff: opts.flowControl === 'xonxoff',
      autoOpen: false,
    });
    this.port = port;
    port.on('data', (chunk: Buffer) => {
      const dialer = this.dialer;
      if (!dialer) return this.data(chunk);
      const rest = dialer.feed(chunk.toString('latin1'));
      if (rest) this.data(Buffer.from(rest, 'latin1'));
    });
    port.on('error', (err: Error) => this.finish(err.message));
    // serialport passes an error with `disconnected` set when the device went away (unplugged
    // USB adapter): report it as an error so auto-reconnect can bring the session back.
    port.on('close', (err?: Error & { disconnected?: boolean }) => this.finish(err?.disconnected ? 'The serial device was disconnected.' : undefined));
    port.open((err) => {
      if (err) return this.finish(err.message);
      const settings = `${opts.baudRate} ${opts.dataBits}${opts.parity[0].toUpperCase()}${opts.stopBits}`;
      if (opts.modem?.phone) return this.dial(port, opts.path, settings);
      this.connected(`Connected to ${opts.path} (${settings})`);
    });
  }

  private dial(port: SerialPortType, path: string, settings: string): void {
    const modem = { ...DEFAULT_MODEM, ...this.session.serial!.modem };
    this.connecting(`Dialing ${modem.phone} through the modem on ${path}...`);
    this.dialer = new ModemDialer(modem, {
      send: (text) => { if (port.isOpen) port.write(text); },
      progress: (text) => this.progress(text),
      later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
      done: (ok, message) => {
        this.dialer = null;
        if (ok) {
          this.viaModem = true;
          this.connected(`${message} on ${path} (${settings})`);
        } else {
          this.finish(message);
          if (port.isOpen) port.close();
        }
      },
    });
    this.dialer.start();
  }

  write(data: string): void {
    if (!this.port?.isOpen || this.dialer) return;
    const opts = { ...DEFAULT_SERIAL, ...this.session.serial };
    const text = translateNewline(data, opts.newline);
    this.port.write(this.encodeText(text));
    // Local echo: show what was typed, with Enter as a new line.
    if (opts.localEcho) this.data(this.encodeText(data.replace(/\r\n?/g, '\r\n')));
  }

  writeBytes(data: Uint8Array): void {
    this.port?.write(Buffer.from(data));
  }

  /** Holds the line in the break state for a moment (250 ms). */
  sendBreak(): string | null {
    const port = this.port;
    if (!port?.isOpen) return 'Not connected.';
    port.set({ brk: true }, (err) => {
      if (err) return this.progress(`Could not send break: ${err.message}`);
      setTimeout(() => { if (port.isOpen) port.set({ brk: false }); }, 250);
    });
    return null;
  }

  close(): void {
    this.closedByUser = true;
    const port = this.port;
    if (this.dialer) { this.dialer.cancel(); return; }
    if (port?.isOpen && this.viaModem && this.session.serial?.modem?.hangup !== false) {
      // Hang up: a second of quiet, +++ to reach command mode, another second, then ATH0.
      this.viaModem = false;
      setTimeout(() => {
        if (!port.isOpen) return;
        port.write('+++');
        setTimeout(() => {
          if (!port.isOpen) return;
          port.write('ATH0\r', () => setTimeout(() => { if (port.isOpen) port.close(); else this.finish(); }, 300));
        }, SerialConnection.guardMs);
      }, SerialConnection.guardMs);
      return;
    }
    if (port?.isOpen) port.close();
    else this.finish();
  }

  /** The guard time around +++ (Hayes S12 default: one second). Shorter in tests. */
  static guardMs = 1100;
}

export interface FindBaudOptions {
  /** How long to listen at each speed, in ms. */
  listenMs?: number;
  /** Called before each speed is tried. */
  onTry?: (baudRate: number, index: number, total: number) => void;
}

/**
 * Tries each common speed on the port: opens it, sends a carriage return, listens, and scores the
 * reply. Stops at the first clear answer. The port must not be open in a session.
 */
export async function findBaudRate(path: string, settings: Partial<SerialOptions>, opts: FindBaudOptions = {}): Promise<BaudSearch> {
  const mod = loadSerial();
  if (!mod) return { baudRate: null, tries: [], error: 'Serial support is not available on this system.' };
  if (!path) return { baudRate: null, tries: [], error: 'No serial port selected.' };
  const base = { ...DEFAULT_SERIAL, ...settings };
  const listenMs = opts.listenMs ?? 700;
  const tries: BaudTry[] = [];
  for (const [i, baudRate] of BAUD_PROBE_ORDER.entries()) {
    opts.onTry?.(baudRate, i, BAUD_PROBE_ORDER.length);
    let reply: Uint8Array;
    try {
      reply = await probeOnce(mod, path, { ...base, baudRate }, listenMs);
    } catch (err) {
      return { baudRate: pickBaud(tries), tries, error: (err as Error).message };
    }
    const t = { baudRate, score: scoreSerialReply(reply), bytes: reply.length, sample: replySample(reply) };
    tries.push(t);
    if (t.score >= CLEAR_SCORE) break;
  }
  return { baudRate: pickBaud(tries), tries };
}

function probeOnce(mod: SerialModule, path: string, o: SerialOptions, listenMs: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const port = new mod.SerialPort({
      path, baudRate: o.baudRate, dataBits: o.dataBits, parity: o.parity, stopBits: o.stopBits,
      rtscts: o.flowControl === 'rtscts', xon: o.flowControl === 'xonxoff', xoff: o.flowControl === 'xonxoff', autoOpen: false,
    });
    const chunks: Buffer[] = [];
    port.on('data', (c: Buffer) => chunks.push(c));
    port.on('error', () => undefined);
    port.open((err) => {
      if (err) return reject(err);
      // Anything the device sent before we spoke (half a line from earlier) is noise for this test.
      setTimeout(() => {
        chunks.length = 0;
        port.write('\r');
        setTimeout(() => {
          const done = () => resolve(new Uint8Array(Buffer.concat(chunks)));
          if (port.isOpen) port.close(() => done()); else done();
        }, listenMs);
      }, 50);
    });
  });
}

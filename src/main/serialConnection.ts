import type { SerialPort as SerialPortType } from 'serialport';
import { DEFAULT_SERIAL } from '../shared/types';
import { BaseConnection } from './connection';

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
    port.on('data', (chunk: Buffer) => this.data(chunk));
    port.on('error', (err: Error) => this.finish(err.message));
    port.on('close', () => this.finish());
    port.open((err) => {
      if (err) return this.finish(err.message);
      const settings = `${opts.baudRate} ${opts.dataBits}${opts.parity[0].toUpperCase()}${opts.stopBits}`;
      this.connected(`Connected to ${opts.path} (${settings})`);
    });
  }

  write(data: string): void {
    this.port?.write(Buffer.from(data, 'utf8'));
  }

  close(): void {
    this.closedByUser = true;
    if (this.port?.isOpen) this.port.close();
    else this.finish();
  }
}

// A terminal on a device inside Cisco Packet Tracer. Packet Tracer runs the device's command
// line itself; this connection signs in to its IPC port as a paired application, types into the
// device's terminal line key by key (enterChar) and draws what the line writes back, using the
// outputWritten, cursorPositionChanged and directiveSent events. Electron-free.
import { BaseConnection, type ConnectionHost } from './connection';
import { PtmpClient, byte, int, keysToChars, lineOf, listDevices, qstr, renameDevice, type PtDevice, type PtEvent, type PtmpCredentials, type Step } from './ptmp';
import { openTransport, type Transport } from './transport';
import type { SessionConfig } from '../shared/types';

export const PT_DEFAULT_PORT = 39000;

/** Where a write lands, counted from the end of Packet Tracer's buffer; turned into cursor moves. */
export class LineRenderer {
  private fromEnd = 0;

  private moveTo(p: number): string {
    const d = p - this.fromEnd;
    this.fromEnd = p;
    return d > 0 ? `\x1b[${d}D` : d < 0 ? `\x1b[${-d}C` : '';
  }

  output(text: string, at: number): string {
    const t = text.replace(/\r?\n/g, '\r\n');
    if (at <= 0 || t.includes('\n')) return this.moveTo(0) + t;
    // Typed in the middle of the line: make room, then write.
    return this.moveTo(at) + `\x1b[${[...text].length}@` + t;
  }

  cursor(at: number): string { return this.moveTo(Math.max(0, at)); }

  backspace(at: number): string { return this.moveTo(Math.max(0, at)) + '\b\x1b[P'; }

  deleteLine(): string { this.fromEnd = 0; return '\x1b[2K\r'; }
}

export class PacketTracerConnection extends BaseConnection {
  private client: PtmpClient | null = null;
  private transport: Transport | null = null;
  private lineId = '';
  private line: Step[] = [];
  private typing: Promise<unknown> = Promise.resolve();
  private readonly render = new LineRenderer();

  constructor(id: string, session: SessionConfig, host: ConnectionHost, size: { cols: number; rows: number },
    private readonly credentials: () => PtmpCredentials | null) {
    super(id, session, host, size);
  }

  connect(): void {
    const device = this.session.packetTracer?.device?.trim();
    this.connecting(`Connecting to Packet Tracer${device ? ` device ${device}` : ''}...`);
    this.open(device).catch((err: Error) => this.finish(err.message));
  }

  private async open(device: string | undefined): Promise<void> {
    const cred = this.credentials();
    if (!cred) throw new Error('Key’s Gate is not paired with Packet Tracer yet. Use Tools > Packet Tracer > Pair with Packet Tracer, then connect again.');
    const t = await openTransport({ ...this.session, host: this.session.host || '127.0.0.1', port: this.session.port || PT_DEFAULT_PORT }, this.host, { progress: (m) => this.progress(m) })
      .catch((e: Error) => { throw new Error(/ECONNREFUSED/.test(e.message) ? 'Packet Tracer is not answering. Start it and open your network, then connect again.' : e.message); });
    if (this.closedByUser) { t.close(); return this.finish(); }
    this.transport = t;
    const c = new PtmpClient(t.sock);
    this.client = c;
    c.onClose = (reason) => { t.close(); this.finish(this.closedByUser ? undefined : reason === 'Disconnected.' ? undefined : reason); };
    const { version } = await c.signIn(cred);
    const devices = await listDevices(c);
    const names = devices.map((d) => d.name);
    if (!device) throw new Error(names.length ? `Pick a device. This network has: ${names.join(', ')}.` : 'The network open in Packet Tracer has no devices.');
    const savedId = this.session.packetTracer?.id;
    const dev = devices.find((d) => d.name === device) ?? devices.find((d) => d.name.toLowerCase() === device.toLowerCase())
      ?? (savedId ? devices.find((d) => d.id === savedId) : undefined); // renamed in Packet Tracer since
    if (!dev) throw new Error(`Packet Tracer has no device named “${device}”. This network has: ${names.join(', ') || 'no devices'}.`);
    const root: Step[] = ['network', { name: 'getDevice', args: [qstr(dev.name)] }].map((s) => (typeof s === 'string' ? { name: s } : s));
    this.line = [...root, { name: lineOf(dev.type) }];
    this.lineId = String(await c.call(...this.line, 'getObjectUuid'));
    c.onEvent = (e) => this.event(e);
    for (const ev of ['outputWritten', 'cursorPositionChanged', 'directiveSent']) c.subscribe('TerminalLine', this.lineId, ev, true);
    this.connected(`Connected to ${dev.name} (${dev.model}) in Packet Tracer${version ? ` ${version}` : ''}`);
    const [prompt, input] = await Promise.all([c.call(...this.line, 'getPrompt'), c.call(...this.line, 'getCommandInput')]);
    const shown = `${prompt ?? ''}${input ?? ''}`;
    this.data(Buffer.from(shown ? `\r\n${shown}` : '\r\n\x1b[90m(Press Enter if the device shows nothing.)\x1b[0m\r\n'));
  }

  private event(e: PtEvent): void {
    if (e.objectId !== this.lineId) return;
    let out = '';
    if (e.name === 'outputWritten') out = this.render.output(String(e.args[0] ?? ''), Number(e.args[2] ?? 0));
    else if (e.name === 'cursorPositionChanged') out = this.render.cursor(Number(e.args[0] ?? 0));
    else if (e.name === 'directiveSent') out = Number(e.args[0]) === 1 ? this.render.deleteLine() : this.render.backspace(Number(e.args[1] ?? 0));
    if (out) this.data(Buffer.from(out, 'utf8'));
  }

  write(data: string): void {
    const c = this.client;
    if (!c || !this.line.length) return;
    // Keys go one at a time, in order, as Packet Tracer's own console would get them.
    for (const [ascii, special] of keysToChars(data)) {
      const key = () => c.call(...this.line, { name: 'enterChar', args: [byte(ascii), int(special)] });
      // A refused key usually means the device was renamed in Packet Tracer: find it again, retry once.
      this.typing = this.typing.then(key).catch(() => this.relocate(c).then((found) => (found ? key() : undefined))).catch(() => undefined);
    }
  }

  /** Finds this tab's device again by its terminal line's id, after a rename in Packet Tracer. */
  private async relocate(c: PtmpClient): Promise<boolean> {
    const count = Number(await c.call('network', 'getDeviceCount'));
    for (let i = 0; i < count; i++) {
      const at: Step = { name: 'getDeviceAt', args: [int(i)] };
      try {
        const type = Number(await c.call('network', at, 'getType'));
        if (String(await c.call('network', at, lineOf(type), 'getObjectUuid')) !== this.lineId) continue;
        const name = String(await c.call('network', at, 'getName'));
        this.line = [{ name: 'network' }, { name: 'getDevice', args: [qstr(name)] }, { name: lineOf(type) }];
        return true;
      } catch { /* a device without a terminal line */ }
    }
    return false;
  }

  writeBytes(data: Uint8Array): void {
    this.write(Buffer.from(data).toString('latin1'));
  }

  sendBreak(): string | null {
    this.write('\x1e'); // Ctrl+Shift+6, the IOS escape sequence, is the nearest thing
    return null;
  }

  close(): void {
    this.closedByUser = true;
    const c = this.client;
    if (c && this.lineId) for (const ev of ['outputWritten', 'cursorPositionChanged', 'directiveSent']) c.subscribe('TerminalLine', this.lineId, ev, false);
    c?.close();
    this.transport?.close();
    this.finish();
  }
}

/** Signs in for one short job, such as listing or renaming devices. */
async function withPacketTracer<T>(session: SessionConfig, host: ConnectionHost, cred: PtmpCredentials, job: (c: PtmpClient) => Promise<T>): Promise<T> {
  const t = await openTransport({ ...session, host: session.host || '127.0.0.1', port: session.port || PT_DEFAULT_PORT }, host, { progress: () => undefined });
  const c = new PtmpClient(t.sock);
  try {
    await c.signIn(cred);
    return await job(c);
  } finally {
    c.close();
    t.close();
  }
}

/** Lists the devices of the network open in Packet Tracer (for the device panel and picker). */
export function packetTracerDevices(session: SessionConfig, host: ConnectionHost, cred: PtmpCredentials): Promise<PtDevice[]> {
  return withPacketTracer(session, host, cred, listDevices);
}

/** Renames a device in Packet Tracer; resolves with the name it has afterwards. */
export function packetTracerRename(session: SessionConfig, host: ConnectionHost, cred: PtmpCredentials, from: string, to: string): Promise<string> {
  return withPacketTracer(session, host, cred, async (c) => {
    const names = (await listDevices(c)).map((d) => d.name);
    if (!names.includes(from)) throw new Error(`Packet Tracer has no device named “${from}”.`);
    if (from !== to && names.includes(to)) throw new Error(`Packet Tracer already has a device named “${to}”.`);
    return renameDevice(c, from, to);
  });
}

// XMODEM (checksum, CRC and 1K blocks) and YMODEM batch transfers, sender and receiver.
// Written from the public protocol descriptions. Electron-free: the caller feeds bytes from the
// connection to `feed` and gives a `write` callback for the bytes going back.

export const SOH = 0x01, STX = 0x02, EOT = 0x04, ACK = 0x06, NAK = 0x15, CAN = 0x18, SUB = 0x1a, CRC_START = 0x43; // 'C'

export type XmodemProtocol = 'xmodem' | 'xmodem-1k' | 'ymodem';

/** CRC-16/XMODEM: polynomial 0x1021, initial value 0. */
export function crc16(data: Uint8Array, start = 0, end = data.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export function checksum8(data: Uint8Array, start = 0, end = data.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum = (sum + data[i]) & 0xff;
  return sum;
}

/** Builds one block: SOH/STX, number, complement, payload padded with `pad`, then CRC or checksum. */
export function buildBlock(num: number, payload: Uint8Array, size: 128 | 1024, crc: boolean, pad = SUB): Uint8Array {
  const out = new Uint8Array(3 + size + (crc ? 2 : 1));
  out[0] = size === 1024 ? STX : SOH;
  out[1] = num & 0xff;
  out[2] = 0xff - (num & 0xff);
  out.fill(pad, 3, 3 + size);
  out.set(payload.subarray(0, size), 3);
  if (crc) {
    const c = crc16(out, 3, 3 + size);
    out[3 + size] = c >> 8;
    out[4 + size] = c & 0xff;
  } else {
    out[3 + size] = checksum8(out, 3, 3 + size);
  }
  return out;
}

export interface YmodemHeader { name: string; size?: number; mtime?: number; mode?: number }

/** Block 0 payload: "name NUL size mtime(octal) mode(octal) NUL", or all zero to end a batch. */
export function encodeHeader(h: YmodemHeader | null): Uint8Array {
  const payload = new Uint8Array(128);
  if (!h) return payload;
  const name = Buffer.from(h.name.replace(/\\/g, '/').split('/').pop() ?? h.name, 'utf8');
  const meta = [h.size ?? '', h.mtime !== undefined ? Math.floor(h.mtime).toString(8) : '', h.mode !== undefined ? h.mode.toString(8) : '']
    .join(' ').trim();
  const bytes = Buffer.concat([name, Buffer.from([0]), Buffer.from(meta, 'ascii'), Buffer.from([0])]);
  if (bytes.length > 128) return Uint8Array.from(Buffer.concat([bytes, Buffer.alloc((1024 - bytes.length % 1024) % 1024)]));
  payload.set(bytes);
  return payload;
}

export function decodeHeader(payload: Uint8Array): YmodemHeader | null {
  const nul = payload.indexOf(0);
  if (nul <= 0) return null;
  const name = Buffer.from(payload.subarray(0, nul)).toString('utf8');
  const end = payload.indexOf(0, nul + 1);
  const fields = Buffer.from(payload.subarray(nul + 1, end < 0 ? payload.length : end)).toString('ascii').trim().split(/\s+/);
  const header: YmodemHeader = { name: safeName(name) };
  if (fields[0] && /^\d+$/.test(fields[0])) header.size = Number(fields[0]);
  if (fields[1] && /^[0-7]+$/.test(fields[1])) header.mtime = parseInt(fields[1], 8);
  if (fields[2] && /^[0-7]+$/.test(fields[2])) header.mode = parseInt(fields[2], 8);
  return header;
}

/** A remote-supplied file name, reduced to a plain name with no folders. */
export function safeName(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..').pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  return clean || 'received.bin';
}

export interface SourceFile {
  name: string;
  size: number;
  mtime?: number; // seconds since 1970
  read(offset: number, length: number): Uint8Array;
}

export interface SinkFile {
  write(bytes: Uint8Array): void;
  close(complete: boolean): void;
  readonly path: string;
}

export interface TransferProgress {
  file: string;
  bytes: number;
  total?: number;
}

export interface TransferResult {
  ok: boolean;
  files: string[];
  error?: string;
}

export interface TransferCallbacks {
  write(bytes: Uint8Array): void;
  progress?(p: TransferProgress): void;
  /** Called once with the outcome. */
  done(result: TransferResult): void;
}

export interface TransferTimings {
  /** How long to wait for a reply before retrying. */
  timeoutMs?: number;
  /** How many retries before giving up. */
  retries?: number;
}

/** A running transfer that owns the connection's incoming data until it ends. */
export interface ActiveTransfer {
  readonly protocol: string;
  feed(bytes: Uint8Array): void;
  cancel(reason?: string): void;
}

const CANCEL_SEQUENCE = Uint8Array.from([CAN, CAN, CAN, CAN, CAN, 8, 8, 8, 8, 8]);

abstract class Base implements ActiveTransfer {
  protected buf: number[] = [];
  protected timer: NodeJS.Timeout | null = null;
  protected tries = 0;
  protected finished = false;
  protected readonly files: string[] = [];
  protected readonly timeoutMs: number;
  protected readonly retries: number;

  constructor(readonly protocol: XmodemProtocol, protected readonly cb: TransferCallbacks, timings: TransferTimings = {}) {
    this.timeoutMs = timings.timeoutMs ?? 10_000;
    this.retries = timings.retries ?? 10;
  }

  feed(bytes: Uint8Array): void {
    if (this.finished) return;
    for (const b of bytes) this.buf.push(b);
    this.process();
  }

  cancel(reason = 'Cancelled.'): void {
    if (this.finished) return;
    this.cb.write(CANCEL_SEQUENCE);
    this.end(false, reason);
  }

  protected abstract process(): void;
  protected abstract onTimeout(): void;
  protected cleanup(_ok: boolean): void { /* subclasses close files */ }

  protected arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.finished) return;
      if (++this.tries > this.retries) return this.cancel('The other side stopped responding.');
      this.onTimeout();
    }, this.timeoutMs);
  }

  protected end(ok: boolean, error?: string): void {
    if (this.finished) return;
    this.finished = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.cleanup(ok);
    this.cb.done({ ok, files: [...this.files], ...(error ? { error } : {}) });
  }

  /** Two CANs in a row from the other side abort the transfer. Returns true if handled. */
  protected checkCancel(): boolean {
    if (this.buf[0] !== CAN) return false;
    if (this.buf.length < 2) return true;
    if (this.buf[1] === CAN) { this.end(false, 'The other side cancelled the transfer.'); return true; }
    this.buf.shift();
    return true;
  }
}

/** Sends files. XMODEM sends exactly one file; YMODEM sends a batch. */
export class XmodemSender extends Base {
  private state: 'start' | 'header-ack' | 'data-start' | 'data-ack' | 'eot-ack' | 'batch-start' | 'batch-end-ack' = 'start';
  private crc = true;
  private fileIndex = 0;
  private blockNum = 1;
  private offset = 0;
  private lastBlock: Uint8Array | null = null;
  private lastLen = 0;
  private eots = 0;

  constructor(protocol: XmodemProtocol, private readonly sources: SourceFile[], cb: TransferCallbacks, timings?: TransferTimings) {
    super(protocol, cb, timings);
    if (!sources.length) throw new Error('No file to send.');
    if (protocol !== 'ymodem' && sources.length > 1) throw new Error('XMODEM sends one file at a time.');
  }

  /** Waits for the receiver to ask for the first block. */
  start(): void {
    this.arm();
  }

  private get file(): SourceFile { return this.sources[this.fileIndex]; }
  private get blockSize(): 128 | 1024 { return this.protocol === 'xmodem' ? 128 : 1024; }

  protected onTimeout(): void {
    // Receivers drive the protocol; while waiting we resend whatever is outstanding.
    if (this.state === 'data-ack' || this.state === 'header-ack' || this.state === 'batch-end-ack') this.resend();
    else if (this.state === 'eot-ack') this.cb.write(Uint8Array.of(EOT));
    this.arm();
  }

  private resend(): void {
    if (this.lastBlock) this.cb.write(this.lastBlock);
  }

  protected process(): void {
    while (this.buf.length && !this.finished) {
      if (this.checkCancel()) { if (this.buf[0] === CAN && this.buf.length < 2) return; continue; }
      const b = this.buf.shift()!;
      this.handle(b);
    }
  }

  private handle(b: number): void {
    switch (this.state) {
      case 'start':
      case 'batch-start':
        if (b === CRC_START || (b === NAK && this.protocol !== 'ymodem')) {
          this.crc = b === CRC_START;
          this.tries = 0;
          if (this.protocol === 'ymodem') {
            if (this.state === 'batch-start' && this.fileIndex >= this.sources.length) return this.sendBlock(0, encodeHeader(null), 'batch-end-ack');
            const f = this.file;
            this.cb.progress?.({ file: f.name, bytes: 0, total: f.size });
            this.sendBlock(0, encodeHeader({ name: f.name, size: f.size, mtime: f.mtime, mode: 0o644 }), 'header-ack');
          } else {
            this.cb.progress?.({ file: this.file.name, bytes: 0, total: this.file.size });
            this.nextData();
          }
        }
        return;
      case 'header-ack':
        if (b === ACK) { this.tries = 0; this.state = 'data-start'; this.arm(); }
        else if (b === NAK) this.resend();
        return;
      case 'data-start':
        if (b === CRC_START || b === NAK) { this.tries = 0; this.nextData(); }
        return;
      case 'data-ack':
        if (b === ACK) {
          this.tries = 0;
          this.offset += this.lastLen;
          this.blockNum++;
          this.cb.progress?.({ file: this.file.name, bytes: this.offset, total: this.file.size });
          this.nextData();
        } else if (b === NAK || (b === CRC_START && this.blockNum === 1)) {
          if (++this.tries > this.retries) return this.cancel('Too many errors.');
          this.resend();
          this.arm();
        }
        return;
      case 'eot-ack':
        if (b === ACK) {
          this.tries = 0;
          this.files.push(this.file.name);
          if (this.protocol !== 'ymodem') return this.end(true);
          this.fileIndex++;
          this.blockNum = 1;
          this.offset = 0;
          this.eots = 0;
          this.state = 'batch-start';
          this.arm();
        } else if (b === NAK) {
          // YMODEM receivers NAK the first EOT on purpose.
          if (++this.eots > this.retries) return this.cancel('The receiver did not accept the end of file.');
          this.cb.write(Uint8Array.of(EOT));
          this.arm();
        }
        return;
      case 'batch-end-ack':
        if (b === ACK) this.end(true);
        else if (b === NAK) this.resend();
        return;
    }
  }

  private nextData(): void {
    const f = this.file;
    if (this.offset >= f.size) {
      this.lastBlock = null;
      this.state = 'eot-ack';
      this.cb.write(Uint8Array.of(EOT));
      this.arm();
      return;
    }
    const remaining = f.size - this.offset;
    // Use a short block for a small tail so less padding goes over slow links.
    const size: 128 | 1024 = this.blockSize === 1024 && remaining > 896 ? 1024 : 128;
    const chunk = f.read(this.offset, Math.min(size, remaining));
    this.lastLen = chunk.length;
    if (!chunk.length) return this.cancel(`Could not read ${f.name}.`);
    this.sendBlock(this.blockNum, chunk, 'data-ack', size);
  }

  private sendBlock(num: number, payload: Uint8Array, next: XmodemSender['state'], size?: 128 | 1024): void {
    const blockSize = size ?? (payload.length > 128 ? 1024 : 128);
    this.lastBlock = buildBlock(num, payload, blockSize, this.crc, num === 0 ? 0 : SUB);
    this.state = next;
    this.cb.write(this.lastBlock);
    this.arm();
  }
}

export type SinkFactory = (header: YmodemHeader) => SinkFile;

/** Receives files. For XMODEM the file name comes from the caller (it is not sent). */
export class XmodemReceiver extends Base {
  private crc = true;
  private expectHeader: boolean;
  private blockNum = 1;
  private sink: SinkFile | null = null;
  private header: YmodemHeader | null = null;
  private received = 0;
  private sawEot = false;
  private started = false;
  private startTries = 0;
  /** XMODEM pads the last block; we hold one block back so the padding can be trimmed at the end. */
  private held: Uint8Array | null = null;

  constructor(protocol: XmodemProtocol, private readonly openSink: SinkFactory, cb: TransferCallbacks, private readonly xmodemName = 'received.bin', timings?: TransferTimings) {
    super(protocol, cb, timings);
    this.expectHeader = protocol === 'ymodem';
  }

  start(): void {
    this.poke();
  }

  /** Asks the sender to start: 'C' for CRC mode, falling back to NAK (checksum) for old XMODEM senders. */
  private poke(): void {
    if (!this.started && this.protocol !== 'ymodem' && this.startTries >= 3) this.crc = false;
    this.startTries++;
    this.cb.write(Uint8Array.of(this.crc ? CRC_START : NAK));
    this.arm();
  }

  protected onTimeout(): void {
    if (!this.started || this.expectHeader) this.poke();
    else { this.cb.write(Uint8Array.of(NAK)); this.arm(); }
  }

  protected cleanup(ok: boolean): void {
    if (this.sink) {
      if (ok) this.flushHeld(true);
      this.sink.close(ok);
      this.sink = null;
    }
  }

  protected process(): void {
    while (this.buf.length && !this.finished) {
      const b = this.buf[0];
      if (b === CAN) {
        if (this.buf.length < 2) return;
        if (this.buf[1] === CAN) return this.end(false, 'The other side cancelled the transfer.');
        this.buf.shift();
        continue;
      }
      if (b === SOH || b === STX) {
        const size = b === STX ? 1024 : 128;
        const total = 3 + size + (this.crc ? 2 : 1);
        if (this.buf.length < total) return;
        const block = Uint8Array.from(this.buf.splice(0, total));
        this.block(block, size);
        continue;
      }
      this.buf.shift();
      if (b === EOT) this.eot();
      // Anything else is line noise between blocks.
    }
  }

  private block(block: Uint8Array, size: number): void {
    const num = block[1];
    const valid = num + block[2] === 0xff && (this.crc
      ? crc16(block, 3, 3 + size) === ((block[3 + size] << 8) | block[4 + size])
      : checksum8(block, 3, 3 + size) === block[3 + size]);
    if (!valid) {
      this.buf = []; // resynchronise on the resent block
      if (++this.tries > this.retries) return this.cancel('Too many errors.');
      this.cb.write(Uint8Array.of(NAK));
      return this.arm();
    }
    this.started = true;
    this.tries = 0;
    const payload = block.subarray(3, 3 + size);
    if (this.expectHeader) {
      if (num !== 0) { this.cb.write(Uint8Array.of(ACK)); return this.arm(); }
      const header = decodeHeader(payload);
      this.cb.write(Uint8Array.of(ACK));
      if (!header) return this.end(true); // empty header: end of batch
      try {
        this.sink = this.openSink(header);
      } catch (err) {
        return this.cancel(`Could not save ${header.name}: ${(err as Error).message}`);
      }
      this.header = header;
      this.expectHeader = false;
      this.blockNum = 1;
      this.received = 0;
      this.sawEot = false;
      this.cb.progress?.({ file: header.name, bytes: 0, total: header.size });
      this.cb.write(Uint8Array.of(CRC_START));
      return this.arm();
    }
    if (num === ((this.blockNum - 1) & 0xff)) { this.cb.write(Uint8Array.of(ACK)); return this.arm(); } // repeat of the last block
    if (num !== (this.blockNum & 0xff)) return this.cancel('Lost block synchronisation.');
    if (!this.sink) {
      try {
        this.header = { name: this.xmodemName };
        this.sink = this.openSink(this.header);
      } catch (err) {
        return this.cancel(`Could not save ${this.xmodemName}: ${(err as Error).message}`);
      }
      this.cb.progress?.({ file: this.header.name, bytes: 0 });
    }
    this.blockNum++;
    this.store(payload);
    this.cb.write(Uint8Array.of(ACK));
    this.arm();
  }

  private store(payload: Uint8Array): void {
    const size = this.header?.size;
    let data = payload;
    if (size !== undefined) data = payload.subarray(0, Math.max(0, Math.min(payload.length, size - this.received)));
    this.flushHeld(false);
    this.held = Uint8Array.from(data);
    this.received += data.length;
    this.cb.progress?.({ file: this.header!.name, bytes: this.received, total: size });
  }

  private flushHeld(last: boolean): void {
    if (!this.held || !this.sink) return;
    let data = this.held;
    if (last && this.header?.size === undefined) {
      let end = data.length;
      while (end > 0 && data[end - 1] === SUB) end--;
      data = data.subarray(0, end);
    }
    this.sink.write(data);
    this.held = null;
  }

  private eot(): void {
    if (!this.started) return;
    if (this.protocol === 'ymodem' && !this.sawEot) {
      this.sawEot = true;
      this.cb.write(Uint8Array.of(NAK));
      return this.arm();
    }
    this.cb.write(Uint8Array.of(ACK));
    if (this.sink) {
      this.flushHeld(true);
      this.sink.close(true);
      this.files.push(this.sink.path);
      this.sink = null;
    }
    if (this.protocol !== 'ymodem') return this.end(true);
    this.expectHeader = true;
    this.header = null;
    this.startTries = 0;
    this.poke();
  }
}

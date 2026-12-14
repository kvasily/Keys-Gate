// Kermit file transfer, sender and receiver, written from the published protocol description
// (packets, Send-Init negotiation, control/8th-bit/repeat prefixing, block checks 1-3, long
// packets and attribute packets). Stop-and-wait, no sliding windows. Electron-free: the caller
// feeds bytes from the connection to `feed` and gives a `write` callback for the replies.
import type { ActiveTransfer, SinkFile, SourceFile, TransferCallbacks, TransferTimings } from './xmodem';
import { safeName } from './xmodem';

const SOH = 0x01;
const CR = 0x0d;

export const tochar = (n: number): number => n + 32;
export const unchar = (c: number): number => c - 32;
const ctl = (c: number): number => c ^ 64;

/** Type 1: one character, a 6-bit folded sum. */
export function check1(bytes: Uint8Array): Uint8Array {
  let s = 0;
  for (const b of bytes) s += b;
  return Uint8Array.of(tochar((s + ((s & 192) >> 6)) & 63));
}

/** Type 2: two characters, a 12-bit sum. */
export function check2(bytes: Uint8Array): Uint8Array {
  let s = 0;
  for (const b of bytes) s += b;
  s &= 0xfff;
  return Uint8Array.of(tochar((s >> 6) & 63), tochar(s & 63));
}

/** Type 3: three characters, CRC-16/KERMIT (reflected 0x1021, initial value 0). */
export function crcKermit(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
  }
  return crc;
}

export function check3(bytes: Uint8Array): Uint8Array {
  const c = crcKermit(bytes);
  return Uint8Array.of(tochar((c >> 12) & 0x0f), tochar((c >> 6) & 63), tochar(c & 63));
}

function blockCheck(type: number, bytes: Uint8Array): Uint8Array {
  return type === 3 ? check3(bytes) : type === 2 ? check2(bytes) : check1(bytes);
}

export interface Packet { seq: number; type: string; data: Uint8Array }

/** Builds one packet, with an extended length field when the data doesn't fit a normal one. */
export function buildPacket(p: Packet, checkType: number, eol = CR): Uint8Array {
  const checkLen = checkType;
  const n = p.data.length + checkLen;
  let head: number[];
  if (n + 2 <= 94) {
    head = [tochar(n + 2), tochar(p.seq & 63), p.type.charCodeAt(0)];
  } else {
    const h = [tochar(0), tochar(p.seq & 63), p.type.charCodeAt(0), tochar(Math.floor(n / 95)), tochar(n % 95)];
    head = [...h, check1(Uint8Array.from(h))[0]];
  }
  const body = Uint8Array.from([...head, ...p.data]);
  return Uint8Array.from([SOH, ...body, ...blockCheck(checkType, body), eol]);
}

/** Finds packets in a byte stream. Bytes outside packets (echo, shell output) are skipped. */
export class PacketReader {
  private buf: number[] = [];
  checkType = 1;

  /** Returns the good packets found, and how many damaged ones were thrown away. */
  push(bytes: Uint8Array): { packets: Packet[]; bad: number } {
    for (const b of bytes) this.buf.push(b);
    const packets: Packet[] = [];
    let bad = 0;
    for (;;) {
      const start = this.buf.indexOf(SOH);
      if (start < 0) { this.buf = []; break; }
      if (start > 0) this.buf.splice(0, start);
      if (this.buf.length < 2) break;
      const len = unchar(this.buf[1]);
      let total: number; // bytes from MARK to the end of the block check
      let dataStart: number;
      if (len === 0) {
        if (this.buf.length < 7) break;
        const h = this.buf.slice(1, 6);
        if (check1(Uint8Array.from(h))[0] !== this.buf[6]) { this.buf.shift(); bad++; continue; }
        const lx = unchar(this.buf[4]) * 95 + unchar(this.buf[5]);
        total = 7 + lx;
        dataStart = 7;
      } else if (len >= 3 && len <= 94) {
        total = 2 + len;
        dataStart = 4;
      } else {
        this.buf.shift(); bad++; continue;
      }
      // A new MARK inside means this one was cut short.
      const nextMark = this.buf.indexOf(SOH, 1);
      if (nextMark > 0 && nextMark < total) { this.buf.splice(0, nextMark); bad++; continue; }
      if (this.buf.length < total) break;
      const raw = Uint8Array.from(this.buf.slice(0, total));
      this.buf.splice(0, total);
      const type = String.fromCharCode(raw[3]);
      // Send-Init, its ACK, Init and errors may arrive before the check type is agreed.
      const t = type === 'S' || type === 'I' ? 1 : this.checkType;
      const body = raw.subarray(1, total - t);
      const expect = blockCheck(t, body);
      const got = raw.subarray(total - t, total);
      if (total - t >= dataStart && expect.every((v, i) => v === got[i])) packets.push({ seq: unchar(raw[2]), type, data: raw.slice(dataStart, total - t) });
      else bad++;
    }
    return { packets, bad };
  }
}

export interface KermitParams {
  maxl: number; time: number; eol: number; qctl: number; qbin: number; chkt: number; rept: number;
  capas: number; maxlx: number;
}

const CAP_LONG = 2, CAP_ATTR = 8;

export const OUR_PARAMS: KermitParams = {
  maxl: 94, time: 7, eol: CR, qctl: 0x23 /* # */, qbin: 0x59 /* Y */, chkt: 3, rept: 0x7e /* ~ */,
  capas: CAP_LONG | CAP_ATTR, maxlx: 4000,
};

export function encodeParams(p: KermitParams): Uint8Array {
  return Uint8Array.of(
    tochar(p.maxl), tochar(p.time), tochar(0), ctl(0), tochar(p.eol), p.qctl, p.qbin, 0x30 + p.chkt, p.rept,
    tochar(p.capas), tochar(1), tochar(Math.floor(p.maxlx / 95)), tochar(p.maxlx % 95),
  );
}

export function decodeParams(d: Uint8Array): KermitParams {
  const at = (i: number, dflt: number) => (d.length > i && d[i] !== 0x20 ? d[i] : dflt);
  const p: KermitParams = {
    maxl: d.length > 0 ? unchar(d[0]) || 80 : 80,
    time: d.length > 1 ? unchar(d[1]) : 5,
    eol: d.length > 4 ? unchar(d[4]) || CR : CR,
    qctl: at(5, 0x23),
    qbin: at(6, 0x4e),
    chkt: d.length > 7 && d[7] >= 0x31 && d[7] <= 0x33 ? d[7] - 0x30 : 1,
    rept: at(8, 0x20),
    capas: 0,
    maxlx: 0,
  };
  // CAPAS can run over several bytes; the low bit says another follows.
  let i = 9;
  if (d.length > i) {
    p.capas = unchar(d[i]);
    while (d.length > i && unchar(d[i]) & 1) i++;
    i++;
    // WINDO, MAXLX1, MAXLX2 follow the last CAPAS byte.
    if (d.length > i + 2) p.maxlx = unchar(d[i + 1]) * 95 + unchar(d[i + 2]);
    if (!p.maxlx) p.maxlx = 500;
  }
  return p;
}

/** What both sides agreed on after the Send-Init exchange. */
export interface Agreed {
  checkType: number;
  /** Largest packet data field we may send. */
  maxData: number;
  qctl: number;
  qbin: number | null;
  rept: number | null;
  eol: number;
  attributes: boolean;
}

export function agree(ours: KermitParams, theirs: KermitParams): Agreed {
  const long = !!(ours.capas & CAP_LONG) && !!(theirs.capas & CAP_LONG);
  const checkType = ours.chkt === theirs.chkt ? ours.chkt : 1;
  const limit = long ? Math.min(theirs.maxlx || 500, 9024) : Math.min(theirs.maxl || 80, 94);
  // The length field covers SEQ and TYPE (normal packets) plus the block check.
  const maxData = long ? limit - checkType : limit - 2 - checkType;
  const isPrefix = (c: number) => (c >= 33 && c <= 62) || (c >= 96 && c <= 126);
  let qbin: number | null = null;
  if (isPrefix(theirs.qbin) && (ours.qbin === 0x59 || ours.qbin === theirs.qbin)) qbin = theirs.qbin;
  else if (isPrefix(ours.qbin) && theirs.qbin === 0x59) qbin = ours.qbin;
  const rept = ours.rept === theirs.rept && ours.rept !== 0x20 ? ours.rept : null;
  return {
    checkType, maxData: Math.max(20, maxData), qctl: theirs.qctl, qbin, rept, eol: theirs.eol,
    attributes: !!(ours.capas & CAP_ATTR) && !!(theirs.capas & CAP_ATTR),
  };
}

/** Prefix-encodes raw file bytes into packet data, filling at most `max` bytes. Returns the data and how many input bytes it holds. */
export function encodeData(src: Uint8Array, a: Pick<Agreed, 'qctl' | 'qbin' | 'rept'>, max: number): { data: Uint8Array; used: number } {
  const out: number[] = [];
  let i = 0;
  while (i < src.length) {
    const b = src[i];
    let run = 1;
    if (a.rept) while (i + run < src.length && src[i + run] === b && run < 94) run++;
    const piece: number[] = [];
    let c = b;
    if (a.qbin && c & 0x80) { piece.push(a.qbin); c &= 0x7f; }
    const low = c & 0x7f;
    if (low < 32 || low === 127) piece.push(a.qctl, ctl(c));
    else if (low === a.qctl || (a.qbin && low === a.qbin) || (a.rept && low === a.rept)) piece.push(a.qctl, c);
    else piece.push(c);
    let n = 1;
    if (a.rept && run >= 3) { piece.unshift(a.rept, tochar(run)); n = run; }
    if (out.length + piece.length > max) break;
    out.push(...piece);
    i += n;
  }
  return { data: Uint8Array.from(out), used: i };
}

export function decodeData(d: Uint8Array, a: Pick<Agreed, 'qctl' | 'qbin' | 'rept'>): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < d.length;) {
    let count = 1;
    if (a.rept && d[i] === a.rept && i + 1 < d.length) { count = unchar(d[i + 1]); i += 2; }
    let high = 0;
    if (a.qbin && d[i] === a.qbin) { high = 0x80; i++; }
    let c = d[i++];
    if (c === a.qctl) {
      c = d[i++];
      const low = c & 0x7f;
      if (low >= 63 && low <= 95) c = ctl(c); // a prefixed control character (or DEL)
    }
    c |= high;
    for (let k = 0; k < count; k++) out.push(c);
  }
  return Uint8Array.from(out);
}

const text = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'));
const str = (d: Uint8Array) => Buffer.from(d).toString('latin1');

abstract class KermitBase implements ActiveTransfer {
  readonly protocol = 'kermit';
  protected reader = new PacketReader();
  protected agreed: Agreed | null = null;
  protected seq = 0;
  protected last: Uint8Array | null = null;
  protected timer: NodeJS.Timeout | null = null;
  protected tries = 0;
  protected finished = false;
  protected readonly files: string[] = [];
  protected readonly timeoutMs: number;
  protected readonly retries: number;

  constructor(protected readonly cb: TransferCallbacks, timings: TransferTimings = {}) {
    this.timeoutMs = timings.timeoutMs ?? 10_000;
    this.retries = timings.retries ?? 10;
  }

  feed(bytes: Uint8Array): void {
    if (this.finished) return;
    const { packets } = this.reader.push(bytes);
    for (const p of packets) {
      if (this.finished) return;
      if (p.type === 'E') return this.end(false, `The other side stopped: ${str(this.agreed ? decodeData(p.data, this.agreed) : p.data)}`);
      this.handle(p);
    }
  }

  cancel(reason = 'Cancelled.'): void {
    if (this.finished) return;
    this.send({ seq: this.seq, type: 'E', data: text(reason) });
    this.end(false, reason);
  }

  protected abstract handle(p: Packet): void;
  protected abstract onTimeout(): void;
  protected cleanup(_ok: boolean): void { /* subclasses close files */ }

  protected get checkType(): number { return this.agreed?.checkType ?? 1; }

  protected send(p: Packet, remember = true, checkType = this.checkType): void {
    const bytes = buildPacket(p, checkType, this.agreed?.eol ?? CR);
    if (remember) this.last = bytes;
    this.cb.write(bytes);
  }

  protected arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.finished) return;
      if (++this.tries > this.retries) return this.cancel('The other side stopped responding.');
      this.onTimeout();
      this.arm();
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
}

/** Sends files: S, then F [A] D... Z for each file, then B. */
export class KermitSender extends KermitBase {
  private state: 'init' | 'file' | 'attr' | 'data' | 'eof' | 'break' = 'init';
  private index = 0;
  private offset = 0;
  private pendingUsed = 0;
  private skipFile = false;

  constructor(private readonly sources: SourceFile[], cb: TransferCallbacks, timings?: TransferTimings) {
    super(cb, timings);
    if (!sources.length) throw new Error('No file to send.');
  }

  start(): void {
    this.send({ seq: 0, type: 'S', data: encodeParams(OUR_PARAMS) }, true, 1);
    this.arm();
  }

  private get file(): SourceFile { return this.sources[this.index]; }

  protected onTimeout(): void {
    if (this.last) this.cb.write(this.last);
  }

  protected handle(p: Packet): void {
    const ackFor = (n: number) => (p.type === 'Y' && p.seq === n) || (p.type === 'N' && p.seq === ((n + 1) & 63));
    if (p.type === 'N' && p.seq === this.seq) { if (this.last) this.cb.write(this.last); return; }
    if (!ackFor(this.seq)) return;
    this.tries = 0;
    switch (this.state) {
      case 'init': {
        this.agreed = agree(OUR_PARAMS, decodeParams(p.type === 'Y' ? p.data : new Uint8Array()));
        this.reader.checkType = this.agreed.checkType;
        return this.sendFileHeader();
      }
      case 'file':
        if (this.agreed!.attributes) {
          this.state = 'attr';
          const size = String(this.file.size);
          return this.next('A', text(`1${String.fromCharCode(tochar(size.length))}${size}`));
        }
        return this.startData();
      case 'attr':
        // "N" in the ACK means the receiver refuses this file.
        if (p.data[0] === 0x4e) { this.skipFile = true; return this.sendEof(); }
        return this.startData();
      case 'data':
        // "X" asks to skip this file, "Z" to stop the whole batch.
        if (p.data[0] === 0x58 || p.data[0] === 0x5a) { this.skipFile = true; return this.sendEof(); }
        this.offset += this.pendingUsed;
        this.cb.progress?.({ file: this.file.name, bytes: this.offset, total: this.file.size });
        return this.sendData();
      case 'eof':
        if (!this.skipFile) this.files.push(this.file.name);
        this.index++;
        if (this.index < this.sources.length) return this.sendFileHeader();
        this.state = 'break';
        return this.next('B', new Uint8Array());
      case 'break':
        return this.end(true);
    }
  }

  private next(type: string, data: Uint8Array): void {
    this.seq = (this.seq + 1) & 63;
    this.send({ seq: this.seq, type, data });
    this.arm();
  }

  private sendFileHeader(): void {
    this.state = 'file';
    this.offset = 0;
    this.skipFile = false;
    this.cb.progress?.({ file: this.file.name, bytes: 0, total: this.file.size });
    this.next('F', encodeData(text(this.file.name), this.agreed!, this.agreed!.maxData).data);
  }

  private startData(): void {
    this.state = 'data';
    this.sendData();
  }

  private sendData(): void {
    const f = this.file;
    if (this.offset >= f.size) return this.sendEof();
    const chunk = f.read(this.offset, Math.min(this.agreed!.maxData, f.size - this.offset));
    if (!chunk.length) return this.cancel(`Could not read ${f.name}.`);
    const { data, used } = encodeData(chunk, this.agreed!, this.agreed!.maxData);
    this.pendingUsed = used;
    this.next('D', data);
  }

  private sendEof(): void {
    this.state = 'eof';
    this.next('Z', this.skipFile ? text('D') : new Uint8Array());
  }
}

/** Receives files. `openSink` is called with the sender's file name (already made safe). */
export class KermitReceiver extends KermitBase {
  private expected = 0;
  private sink: SinkFile | null = null;
  private name = '';
  private bytes = 0;
  private total: number | undefined;
  private started = false;

  constructor(private readonly openSink: (name: string) => SinkFile, cb: TransferCallbacks, timings?: TransferTimings) {
    super(cb, timings);
  }

  start(): void {
    this.arm();
  }

  protected onTimeout(): void {
    // Ask again for what we expect (before Send-Init arrives this nudges the sender).
    if (this.started && this.last) this.cb.write(this.last);
    else this.send({ seq: this.expected, type: 'N', data: new Uint8Array() }, false);
  }

  protected cleanup(ok: boolean): void {
    // A file still open at the end was not finished.
    this.sink?.close(false);
    this.sink = null;
  }

  private ack(seq: number, data: Uint8Array = new Uint8Array(), checkType = this.checkType): void {
    this.send({ seq, type: 'Y', data }, true, checkType);
    this.expected = (seq + 1) & 63;
    this.tries = 0;
    this.arm();
  }

  protected handle(p: Packet): void {
    // A repeat of the previous packet: our ACK was lost, send it again.
    if (p.seq === ((this.expected - 1) & 63) && this.started && p.seq !== this.expected) {
      if (this.last) this.cb.write(this.last);
      return;
    }
    if (p.type === 'S' || p.type === 'I') {
      const theirs = decodeParams(p.data);
      this.agreed = agree(OUR_PARAMS, theirs);
      this.started = true;
      this.seq = p.seq;
      this.ack(p.seq, encodeParams(OUR_PARAMS), 1);
      this.reader.checkType = this.agreed.checkType;
      return;
    }
    if (!this.started || p.seq !== this.expected) return;
    this.seq = p.seq;
    const a = this.agreed!;
    switch (p.type) {
      case 'F': {
        const name = safeName(str(decodeData(p.data, a)));
        try {
          this.sink = this.openSink(name);
        } catch (err) {
          return this.cancel(`Can't save ${name}: ${(err as Error).message}`);
        }
        this.name = name;
        this.bytes = 0;
        this.total = undefined;
        this.cb.progress?.({ file: name, bytes: 0 });
        return this.ack(p.seq, encodeData(text(name), a, a.maxData).data);
      }
      case 'A':
        this.total = attributeSize(p.data);
        this.cb.progress?.({ file: this.name, bytes: 0, total: this.total });
        return this.ack(p.seq, text('Y'));
      case 'D': {
        const bytes = decodeData(p.data, a);
        this.sink?.write(bytes);
        this.bytes += bytes.length;
        this.cb.progress?.({ file: this.name, bytes: this.bytes, total: this.total });
        return this.ack(p.seq);
      }
      case 'Z': {
        const discard = p.data.length > 0 && decodeData(p.data, a)[0] === 0x44;
        if (this.sink) {
          this.sink.close(!discard);
          if (!discard) this.files.push(this.sink.path);
          this.sink = null;
        }
        return this.ack(p.seq);
      }
      case 'B':
        this.ack(p.seq);
        return this.end(true);
      case 'X': // text to show; ignore the content but keep going
        return this.ack(p.seq);
      default:
        return this.ack(p.seq);
    }
  }
}

/** The file size from an attribute packet ("1" bytes, or "!" kilobytes), if present. */
export function attributeSize(d: Uint8Array): number | undefined {
  let kb: number | undefined;
  for (let i = 0; i + 1 < d.length;) {
    const tag = d[i];
    const len = unchar(d[i + 1]);
    const v = str(d.subarray(i + 2, i + 2 + len));
    if (tag === 0x31 && /^\d+$/.test(v)) return Number(v);
    if (tag === 0x21 && /^\d+$/.test(v)) kb = Number(v) * 1024;
    i += 2 + len;
  }
  return kb;
}

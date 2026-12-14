// IND$FILE file transfer for TN3270 in DFT mode (structured field 0xD0). The host program
// IND$FILE drives the transfer: it opens a data "file" on this side, then sends records to us
// (GET, host to PC) or asks for records (PUT, PC to host), closes it, and finally sends a short
// completion message the same way. This module is the PC side, pure so it can be tested; the
// connection supplies the local file through `IndFileIo`.
import { ebcdicToChar } from './ebcdic';

export type IndFileDirection = 'get' | 'put';
export type IndFileHost = 'tso' | 'cms' | 'cics';

export interface IndFileOptions {
  direction: IndFileDirection;
  host: IndFileHost;
  /** Data set (TSO), "fn ft fm" (CMS) or queue name (CICS). */
  hostFile: string;
  /** ASCII text with CR LF line ends translated by the host; off means binary. */
  ascii: boolean;
  /** Append to the destination instead of replacing it. */
  append?: boolean;
  /** Extra host options, such as RECFM(V) LRECL(132) on TSO or RECFM V LRECL 132 on CMS. */
  extra?: string;
}

export interface IndFileIo {
  /** Writes bytes received from the host (GET). */
  write(data: Uint8Array): void;
  /** Reads up to `max` bytes to send (PUT); an empty array at the end of the file. */
  read(max: number): Uint8Array;
}

export interface IndFileResult {
  ok: boolean;
  /** The host's completion or error message, such as "TRANS03 File transfer complete". */
  message: string;
  bytes: number;
}

/** Structured field id and request types (big-endian 16-bit). */
export const SF_TRANSFER = 0xd0;
export const TR = {
  OPEN_REQ: 0x0012, OPEN_REPLY: 0x0009,
  CLOSE_REQ: 0x4112, CLOSE_REPLY: 0x4109,
  SET_CUR_REQ: 0x4511, GET_REQ: 0x4611, GET_REPLY: 0x4605,
  INSERT_REQ: 0x4711, DATA_INSERT: 0x4704, NORMAL_REPLY: 0x4705,
  RECNUM_HDR: 0x6306, ERROR_HDR: 0x6904, NOT_COMPRESSED: 0xc080, BEGIN_DATA: 0x61,
  ERR_EOF: 0x2200, ERR_CMDFAIL: 0x0100,
} as const;
/** Largest structured field we take or send (also announced in the DDM query reply). */
export const DFT_BUFFER = 4096;

const AID_SF = 0x88;
const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];

/** The command typed on the host to start a transfer. */
export function indFileCommand(o: IndFileOptions): string {
  const opts = [o.ascii ? 'ASCII CRLF' : '', o.append ? 'APPEND' : '', (o.extra ?? '').trim()].filter(Boolean).join(' ');
  const verb = o.direction === 'get' ? 'GET' : 'PUT';
  const file = o.hostFile.trim();
  if (!opts) return `IND$FILE ${verb} ${file}`;
  if (o.host === 'tso') return `IND$FILE ${verb} ${file} ${opts}`;
  if (o.host === 'cms') return `IND$FILE ${verb} ${file} (${opts}`;
  return `IND$FILE ${verb} ${file} (${opts})`;
}

/** Checks the host file name for the chosen host system. Returns an error message or null. */
export function validateHostFile(host: IndFileHost, name: string): string | null {
  const n = name.trim();
  if (!n) return 'Enter the host file name.';
  if (host === 'cms' && n.split(/\s+/).length < 2) return 'On CMS, give the file name and type, such as PROFILE EXEC A.';
  if (host !== 'cms' && /\s/.test(n.replace(/^'.*'$/, ''))) return 'The host file name cannot contain spaces.';
  return null;
}

/** Converts text for an ASCII upload: bare LF becomes CR LF. Carries a trailing CR between chunks. */
export function toCrlf(data: Uint8Array, prevCr: boolean): { out: Uint8Array; lastCr: boolean } {
  const out: number[] = [];
  let cr = prevCr;
  for (const b of data) {
    if (b === 0x0a && !cr) out.push(0x0d);
    out.push(b);
    cr = b === 0x0d;
  }
  return { out: Uint8Array.from(out), lastCr: cr };
}

/** Converts received ASCII text to local line ends: CR LF becomes LF unless `keepCrlf`, and the ^Z end mark is dropped. */
export function fromCrlf(data: Uint8Array, keepCrlf: boolean, pendingCr: boolean): { out: Uint8Array; pendingCr: boolean } {
  const out: number[] = [];
  let cr = pendingCr;
  for (const b of data) {
    if (cr) { cr = false; if (b !== 0x0a || keepCrlf) out.push(0x0d); }
    if (b === 0x0d) { cr = true; continue; }
    if (b === 0x1a) continue;
    out.push(b);
  }
  return { out: Uint8Array.from(out), pendingCr: cr };
}

/**
 * One IND$FILE transfer. Feed it each 0xD0 structured field (without its length bytes, so
 * starting with 0xD0); it returns the inbound record to send, if any. `result` is set once the
 * host's completion message has arrived.
 */
export class IndFileTransfer {
  result: IndFileResult | null = null;
  /** True once the host has closed its completion message: nothing more will come. */
  finished = false;
  bytes = 0;
  private messageMode = false;
  private message = '';
  private recnum = 1;
  private eof = false;
  private lastCr = false;
  private pendingCr = false;

  constructor(
    readonly options: IndFileOptions,
    private readonly io: IndFileIo,
    private readonly keepCrlf = false,
    private readonly onProgress?: (bytes: number) => void,
  ) {}

  handle(sf: Uint8Array): Uint8Array | null {
    if (sf[0] !== SF_TRANSFER || sf.length < 3) return null;
    const type = (sf[1] << 8) | sf[2];
    switch (type) {
      case TR.OPEN_REQ: return this.open(sf);
      case TR.DATA_INSERT: return this.insert(sf);
      case TR.GET_REQ: return this.get();
      case TR.CLOSE_REQ: return this.close();
      case TR.SET_CUR_REQ: case TR.INSERT_REQ: return null; // positioning only; files are sequential
      default: return null;
    }
  }

  /** Stops the transfer from this side; the next host request gets an error reply. */
  abort(reason: string): void {
    if (!this.result) this.result = { ok: false, message: reason, bytes: this.bytes };
  }

  private open(sf: Uint8Array): Uint8Array {
    // The open names the stream: "FT:DATA" for the file, "FT:MSG " for the completion message.
    const ascii = String.fromCharCode(...sf.subarray(0, 64));
    this.messageMode = ascii.includes('FT:MSG');
    if (this.messageMode) this.message = '';
    else this.recnum = 1;
    return this.reply([SF_TRANSFER, ...be16(TR.OPEN_REPLY)]);
  }

  private insert(sf: Uint8Array): Uint8Array {
    if (sf[5] !== TR.BEGIN_DATA) return this.reply([SF_TRANSFER, 0x47, 0x08, ...be16(TR.ERROR_HDR), ...be16(TR.ERR_CMDFAIL)]);
    const len = Math.max(0, ((sf[6] << 8) | sf[7]) - 5);
    const data = sf.subarray(8, 8 + len);
    if (this.messageMode) this.message += decodeMessage(data);
    else if (!this.result) {
      let out = data;
      if (this.options.ascii) {
        const r = fromCrlf(data, this.keepCrlf, this.pendingCr);
        out = r.out;
        this.pendingCr = r.pendingCr;
      }
      this.io.write(out);
      this.bytes += data.length;
      this.onProgress?.(this.bytes);
    }
    const rec = this.recnum++;
    return this.reply([SF_TRANSFER, ...be16(TR.NORMAL_REPLY), ...be16(TR.RECNUM_HDR), ...be32(rec)]);
  }

  private get(): Uint8Array {
    if (!this.eof && !this.result) {
      // Room for the header: length, id, type, record number header, record number, compression, begin, data length.
      const room = DFT_BUFFER - 16 - 1;
      let chunk = this.io.read(this.options.ascii ? Math.floor(room / 2) : room);
      if (this.options.ascii) {
        const r = toCrlf(chunk, this.lastCr);
        chunk = r.out;
        this.lastCr = r.lastCr;
      }
      if (chunk.length) {
        this.bytes += chunk.length;
        this.onProgress?.(this.bytes);
        const rec = this.recnum++;
        return this.reply([SF_TRANSFER, ...be16(TR.GET_REPLY), ...be16(TR.RECNUM_HDR), ...be32(rec),
          ...be16(TR.NOT_COMPRESSED), TR.BEGIN_DATA, ...be16(chunk.length + 5), ...chunk]);
      }
    }
    // End of file (or cancelled): the host then closes the file.
    this.eof = true;
    return this.reply([SF_TRANSFER, 0x46, 0x08, ...be16(TR.ERROR_HDR), ...be16(this.result ? TR.ERR_CMDFAIL : TR.ERR_EOF)]);
  }

  private close(): Uint8Array {
    if (this.messageMode) {
      const message = this.message.replace(/\$$/, '').trim();
      // TRANS03 and TRANS04 mean the transfer finished (04: some records were split).
      if (!this.result) this.result = { ok: /^TRANS0[34]/.test(message), message, bytes: this.bytes };
      else if (message) this.result.message = `${this.result.message} (${message})`;
      this.finished = true;
    }
    return this.reply([SF_TRANSFER, ...be16(TR.CLOSE_REPLY)]);
  }

  /** Wraps a structured field in an inbound record (AID 0x88 and its length). */
  private reply(body: number[]): Uint8Array {
    return Uint8Array.from([AID_SF, ...be16(body.length + 2), ...body]);
  }
}

/** Host messages arrive in ASCII (the host translates them), but fall back to EBCDIC if they don't look it. */
function decodeMessage(data: Uint8Array): string {
  const ascii = String.fromCharCode(...data);
  if (/^[\x20-\x7e\r\n$]*$/.test(ascii)) return ascii;
  return Array.from(data, (b) => ebcdicToChar(b)).join('');
}

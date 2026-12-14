// Telnet for TN3270 (RFC 1576): terminal type IBM-3278-n, binary mode and end-of-record both ways,
// with 3270 data streams sent as records ending in IAC EOR. Display sessions decline TN3270E,
// which every TN3270E server accepts (it falls back to plain TN3270). Printer sessions need
// TN3270E (RFC 2355): they ask for an IBM-3287-1 device, optionally a named printer LU, and
// then every record starts with a 5-byte header. Pure, so testable.
import { DO, DONT, IAC, SB, SE, WILL, WONT, OPT_BINARY, OPT_TTYPE, describeOption } from './telnet';

export const OPT_EOR = 25, OPT_TN3270E = 40, EOR = 239;

/** TN3270E subnegotiation codes (RFC 2355). */
export const E = { ASSOCIATE: 0, CONNECT: 1, DEVICE_TYPE: 2, FUNCTIONS: 3, IS: 4, REASON: 5, REJECT: 6, REQUEST: 7, SEND: 8 } as const;
/** TN3270E functions we ask for on printer sessions. */
export const FN = { BIND_IMAGE: 0, DATA_STREAM_CTL: 1, RESPONSES: 2, SCS_CTL_CODES: 3, SYSREQ: 4 } as const;
/** TN3270E record data types. */
export const DT = { DATA_3270: 0, SCS: 1, RESPONSE: 2, BIND_IMAGE: 3, UNBIND: 4, NVT: 5, REQUEST: 6, SSCP_LU: 7, PRINT_EOJ: 8 } as const;

const REJECT_REASONS: Record<number, string> = {
  0: 'the connection was refused', 1: 'the device is in use', 2: 'the device does not exist', 3: 'the device type is not supported',
  4: 'the device type is invalid', 5: 'the request is invalid', 6: 'the device type is not supported', 7: 'the requested function is not supported',
};

export interface PrinterOptions {
  /** Printer LU name to connect to; empty lets the host pick one. */
  lu?: string;
}

export class Tn3270Telnet {
  private state: 'data' | 'iac' | 'cmd' | 'sb' | 'sb-iac' = 'data';
  private cmd = 0;
  private sb: number[] = [];
  private rec: number[] = [];
  private out: number[] = [];
  private nvt: number[] = [];
  private records: Uint8Array[] = [];
  private eorOn = false;
  private binaryOn = false;
  /** TN3270E is on: records carry a 5-byte header. */
  tn3270e = false;
  /** Set when the host has agreed the device type (and functions). */
  deviceReady = false;
  /** The printer LU the host connected us to. */
  connectedLu = '';
  /** The functions both sides agreed. */
  functions: number[] = [];
  /** Why the host refused the device, if it did. */
  rejected: string | null = null;

  constructor(private readonly terminalType: string, private readonly trace?: (line: string) => void, private readonly printer?: PrinterOptions) {}

  /** True once the host has agreed to 3270 records (binary and end-of-record, or TN3270E). */
  get in3270(): boolean {
    return (this.eorOn && this.binaryOn) || (this.tn3270e && this.deviceReady);
  }

  receive(chunk: Uint8Array): { records: Uint8Array[]; nvt: Uint8Array } {
    for (const b of chunk) {
      switch (this.state) {
        case 'data': if (b === IAC) this.state = 'iac'; else this.byte(b); break;
        case 'iac':
          if (b === IAC) { this.byte(IAC); this.state = 'data'; }
          else if (b === EOR) { this.records.push(Uint8Array.from(this.rec)); this.rec = []; this.state = 'data'; }
          else if (b === WILL || b === WONT || b === DO || b === DONT) { this.cmd = b; this.state = 'cmd'; }
          else if (b === SB) { this.sb = []; this.state = 'sb'; }
          else this.state = 'data';
          break;
        case 'cmd': this.negotiate(this.cmd, b); this.state = 'data'; break;
        case 'sb': if (b === IAC) this.state = 'sb-iac'; else this.sb.push(b); break;
        case 'sb-iac':
          if (b === SE) { this.subnegotiation(); this.state = 'data'; }
          else { this.sb.push(b); this.state = 'sb'; }
          break;
      }
    }
    const records = this.records;
    this.records = [];
    const nvt = Uint8Array.from(this.nvt);
    this.nvt = [];
    return { records, nvt };
  }

  private byte(b: number): void {
    if (this.in3270) this.rec.push(b);
    else this.nvt.push(b);
  }

  private reply(cmd: number, opt: number): void {
    this.trace?.(`sent ${describeOption(cmd, opt)}`);
    this.out.push(IAC, cmd, opt);
  }

  private negotiate(cmd: number, opt: number): void {
    this.trace?.(`received ${describeOption(cmd, opt)}`);
    if (cmd === DO && opt === OPT_TN3270E && this.printer) {
      this.reply(WILL, opt);
      this.tn3270e = true;
      return;
    }
    if (cmd === DO) {
      if (opt === OPT_TTYPE || opt === OPT_EOR || opt === OPT_BINARY) {
        this.reply(WILL, opt);
        if (opt === OPT_EOR) this.eorOn = true;
        if (opt === OPT_BINARY) this.binaryOn = true;
      } else this.reply(WONT, opt);
    } else if (cmd === WILL) {
      if (opt === OPT_EOR || opt === OPT_BINARY) this.reply(DO, opt);
      else this.reply(DONT, opt);
    } else if (cmd === DONT) {
      if (opt === OPT_EOR) this.eorOn = false;
      if (opt === OPT_BINARY) this.binaryOn = false;
      this.reply(WONT, opt);
    }
  }

  private sendE(...bytes: number[]): void {
    this.out.push(IAC, SB, OPT_TN3270E, ...bytes, IAC, SE);
  }

  private tn3270eSub(sb: number[]): void {
    const [kind, verb] = sb;
    if (kind === E.SEND && verb === E.DEVICE_TYPE) {
      const lu = this.printer?.lu?.trim();
      this.trace?.(`sent TN3270E device type IBM-3287-1${lu ? ` for ${lu}` : ''}`);
      this.sendE(E.DEVICE_TYPE, E.REQUEST, ...Buffer.from('IBM-3287-1', 'ascii'), ...(lu ? [E.CONNECT, ...Buffer.from(lu, 'ascii')] : []));
    } else if (kind === E.DEVICE_TYPE && verb === E.IS) {
      const rest = sb.slice(2);
      const c = rest.indexOf(E.CONNECT);
      this.connectedLu = c >= 0 ? Buffer.from(rest.slice(c + 1)).toString('ascii') : '';
      this.trace?.(`TN3270E device accepted${this.connectedLu ? ` as ${this.connectedLu}` : ''}`);
      this.sendE(E.FUNCTIONS, E.REQUEST, FN.BIND_IMAGE, FN.DATA_STREAM_CTL, FN.RESPONSES, FN.SCS_CTL_CODES);
    } else if (kind === E.DEVICE_TYPE && verb === E.REJECT) {
      const r = sb.indexOf(E.REASON);
      this.rejected = REJECT_REASONS[sb[r + 1]] ?? `reason ${sb[r + 1]}`;
      this.trace?.(`TN3270E device refused: ${this.rejected}`);
    } else if (kind === E.FUNCTIONS && verb === E.REQUEST) {
      // The host offers a (smaller) list: agree to it.
      const ours = [FN.BIND_IMAGE, FN.DATA_STREAM_CTL, FN.RESPONSES, FN.SCS_CTL_CODES] as number[];
      this.functions = sb.slice(2).filter((f) => ours.includes(f));
      this.sendE(E.FUNCTIONS, E.IS, ...this.functions);
      this.deviceReady = true;
    } else if (kind === E.FUNCTIONS && verb === E.IS) {
      this.functions = sb.slice(2);
      this.deviceReady = true;
    }
  }

  private subnegotiation(): void {
    if (this.sb[0] === OPT_TN3270E) { this.tn3270eSub(this.sb.slice(1)); return; }
    if (this.sb[0] === OPT_TTYPE && this.sb[1] === 1) {
      this.trace?.(`sent terminal type ${this.terminalType}`);
      this.out.push(IAC, SB, OPT_TTYPE, 0, ...Buffer.from(this.terminalType, 'ascii'), IAC, SE);
    }
  }

  /** Queues a 3270 record (IAC doubled, IAC EOR at the end). */
  sendRecord(rec: Uint8Array): void {
    for (const b of rec) { this.out.push(b); if (b === IAC) this.out.push(IAC); }
    this.out.push(IAC, EOR);
  }

  /** Text typed before 3270 mode starts (NVT). */
  sendText(text: Uint8Array): void {
    for (const b of text) { this.out.push(b); if (b === IAC) this.out.push(IAC); }
  }

  takeOutgoing(): Uint8Array {
    const o = Uint8Array.from(this.out);
    this.out = [];
    return o;
  }
}

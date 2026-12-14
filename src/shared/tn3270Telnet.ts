// Telnet for TN3270 (RFC 1576): terminal type IBM-3278-n, binary mode and end-of-record both ways,
// with 3270 data streams sent as records ending in IAC EOR. TN3270E is declined, which every
// TN3270E server accepts (it falls back to plain TN3270). Pure, so testable.
import { DO, DONT, IAC, SB, SE, WILL, WONT, OPT_BINARY, OPT_TTYPE, describeOption } from './telnet';

export const OPT_EOR = 25, OPT_TN3270E = 40, EOR = 239;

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

  constructor(private readonly terminalType: string, private readonly trace?: (line: string) => void) {}

  /** True once the host has agreed to 3270 records (binary and end-of-record). */
  get in3270(): boolean {
    return this.eorOn && this.binaryOn;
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

  private subnegotiation(): void {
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

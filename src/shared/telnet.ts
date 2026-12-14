// Telnet protocol (RFC 854) codec with option negotiation for ECHO, SGA, TTYPE (RFC 1091),
// NAWS (RFC 1073) and BINARY. Pure and transport-agnostic so it can be unit-tested.

export const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
export const NOP = 241, GA = 249, BRK = 243;
export const OPT_BINARY = 0, OPT_ECHO = 1, OPT_SGA = 3, OPT_TTYPE = 24, OPT_NAWS = 31;
const TTYPE_IS = 0, TTYPE_SEND = 1;

/** Options we agree to perform ourselves (answer DO with WILL). */
const LOCAL_OK = new Set([OPT_TTYPE, OPT_NAWS, OPT_BINARY, OPT_SGA]);
/** Options we want the server to perform (answer WILL with DO). */
const REMOTE_OK = new Set([OPT_ECHO, OPT_SGA, OPT_BINARY]);

export interface TelnetCodecOptions {
  terminalType: string;
  cols: number;
  rows: number;
  /** Called with a readable line for each option negotiated, e.g. "RCVD WILL ECHO". */
  trace?: (line: string) => void;
}

const COMMAND_NAMES: Record<number, string> = { [WILL]: 'WILL', [WONT]: 'WONT', [DO]: 'DO', [DONT]: 'DONT' };
const OPTION_NAMES: Record<number, string> = {
  0: 'BINARY', 1: 'ECHO', 3: 'SUPPRESS-GO-AHEAD', 5: 'STATUS', 6: 'TIMING-MARK', 24: 'TERMINAL-TYPE',
  31: 'NAWS', 32: 'TERMINAL-SPEED', 33: 'TOGGLE-FLOW-CONTROL', 34: 'LINEMODE', 35: 'X-DISPLAY-LOCATION',
  25: 'END-OF-RECORD', 36: 'OLD-ENVIRON', 37: 'AUTHENTICATION', 38: 'ENCRYPT', 39: 'NEW-ENVIRON', 40: 'TN3270E', 42: 'CHARSET', 46: 'START-TLS',
};

/** "DO ECHO", "WILL 200" and so on. */
export function describeOption(cmd: number, opt: number): string {
  return `${COMMAND_NAMES[cmd] ?? cmd} ${OPTION_NAMES[opt] ?? opt}`;
}

/**
 * Feed bytes from the network to `receive`; it returns the terminal data with telnet commands
 * stripped and queues any replies, which the caller sends with `takeOutgoing`.
 */
export class TelnetCodec {
  private state: 'data' | 'iac' | 'cmd' | 'sb' | 'sb-iac' = 'data';
  private cmd = 0;
  private sb: number[] = [];
  private out: number[] = [];
  private nawsEnabled = false;
  private localOn = new Set<number>();
  private remoteOn = new Set<number>();
  private cr = false;

  constructor(private opts: TelnetCodecOptions) {}

  /** Proactive offers sent right after connecting. */
  start(): void {
    this.send(WILL, OPT_TTYPE);
    this.send(WILL, OPT_NAWS);
    this.send(DO, OPT_SGA);
    this.send(DO, OPT_ECHO);
  }

  get serverEchoes(): boolean {
    return this.remoteOn.has(OPT_ECHO);
  }

  receive(chunk: Uint8Array): Uint8Array {
    const data: number[] = [];
    for (const b of chunk) {
      switch (this.state) {
        case 'data':
          if (b === IAC) this.state = 'iac';
          else if (this.cr && b === 0) this.cr = false; // CR NUL means bare CR
          else { this.cr = b === 13; data.push(b); }
          break;
        case 'iac':
          if (b === IAC) { data.push(IAC); this.state = 'data'; }
          else if (b === WILL || b === WONT || b === DO || b === DONT) { this.cmd = b; this.state = 'cmd'; }
          else if (b === SB) { this.sb = []; this.state = 'sb'; }
          else this.state = 'data'; // NOP, GA, AYT etc: ignore
          break;
        case 'cmd':
          this.negotiate(this.cmd, b);
          this.state = 'data';
          break;
        case 'sb':
          if (b === IAC) this.state = 'sb-iac';
          else this.sb.push(b);
          break;
        case 'sb-iac':
          if (b === SE) { this.subnegotiation(this.sb); this.state = 'data'; }
          else { if (b === IAC) this.sb.push(IAC); this.state = 'sb'; }
          break;
      }
    }
    return Uint8Array.from(data);
  }

  /** Encodes user input: escapes IAC, and sends Enter as CR NUL unless in binary mode. */
  encode(input: Uint8Array): Uint8Array {
    const out: number[] = [];
    const binary = this.localOn.has(OPT_BINARY);
    for (let i = 0; i < input.length; i++) {
      const b = input[i];
      if (b === IAC) out.push(IAC, IAC);
      else if (b === 13 && !binary && input[i + 1] !== 10) out.push(13, 0);
      else out.push(b);
    }
    return Uint8Array.from(out);
  }

  /** Encodes raw file-transfer bytes: escapes IAC and, outside binary mode, sends CR as CR NUL. */
  encodeBinary(input: Uint8Array): Uint8Array {
    const out: number[] = [];
    const binary = this.localOn.has(OPT_BINARY);
    for (const b of input) {
      if (b === IAC) out.push(IAC, IAC);
      else if (b === 13 && !binary) out.push(13, 0);
      else out.push(b);
    }
    return Uint8Array.from(out);
  }

  resize(cols: number, rows: number): void {
    this.opts = { ...this.opts, cols, rows };
    if (this.nawsEnabled) this.sendNaws();
  }

  takeOutgoing(): Uint8Array {
    const o = Uint8Array.from(this.out);
    this.out = [];
    return o;
  }

  private send(...bytes: number[]): void {
    this.opts.trace?.(`SENT ${describeOption(bytes[0], bytes[1])}`);
    this.out.push(IAC, ...bytes);
  }

  private negotiate(cmd: number, opt: number): void {
    this.opts.trace?.(`RCVD ${describeOption(cmd, opt)}`);
    if (cmd === DO) {
      if (LOCAL_OK.has(opt)) {
        if (!this.localOn.has(opt)) {
          this.localOn.add(opt);
          // We offered TTYPE and NAWS ourselves; only answer if this DO wasn't a reply to that.
          if (opt !== OPT_TTYPE && opt !== OPT_NAWS) this.send(WILL, opt);
        }
        if (opt === OPT_NAWS) { this.nawsEnabled = true; this.sendNaws(); }
      } else this.send(WONT, opt);
    } else if (cmd === DONT) {
      if (this.localOn.delete(opt) || opt === OPT_TTYPE || opt === OPT_NAWS) {
        if (opt === OPT_NAWS) this.nawsEnabled = false;
        this.send(WONT, opt);
      }
    } else if (cmd === WILL) {
      if (REMOTE_OK.has(opt)) {
        if (!this.remoteOn.has(opt)) {
          this.remoteOn.add(opt);
          if (opt !== OPT_SGA && opt !== OPT_ECHO) this.send(DO, opt);
        }
      } else this.send(DONT, opt);
    } else if (cmd === WONT) {
      if (this.remoteOn.delete(opt)) this.send(DONT, opt);
    }
  }

  private subnegotiation(sb: number[]): void {
    if (sb[0] === OPT_TTYPE && sb[1] === TTYPE_SEND) {
      this.opts.trace?.(`RCVD SB TERMINAL-TYPE SEND, SENT IS ${this.opts.terminalType.toUpperCase()}`);
      const name = [...new TextEncoder().encode(this.opts.terminalType.toUpperCase())];
      this.out.push(IAC, SB, OPT_TTYPE, TTYPE_IS, ...name, IAC, SE);
    }
  }

  private sendNaws(): void {
    this.opts.trace?.(`SENT SB NAWS ${this.opts.cols}x${this.opts.rows}`);
    const bytes = [this.opts.cols >> 8, this.opts.cols & 255, this.opts.rows >> 8, this.opts.rows & 255]
      .flatMap((b) => (b === IAC ? [IAC, IAC] : [b]));
    this.out.push(IAC, SB, OPT_NAWS, ...bytes, IAC, SE);
  }
}

/** RLogin (RFC 1282) handshake bytes. */
export function rloginHandshake(localUser: string, remoteUser: string, terminalType: string, speed = 38400): Uint8Array {
  const s = `\0${localUser}\0${remoteUser}\0${terminalType}/${speed}\0`;
  return new TextEncoder().encode(s);
}

/** RLogin window size message: magic FF FF 73 73 then rows, cols, xpixels, ypixels as uint16 BE. */
export function rloginWindowSize(cols: number, rows: number): Uint8Array {
  const b = new Uint8Array(12);
  b.set([0xff, 0xff, 0x73, 0x73]);
  const v = new DataView(b.buffer);
  v.setUint16(4, rows);
  v.setUint16(6, cols);
  return b;
}

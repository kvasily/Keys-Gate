// Dialing out through a Hayes-compatible (AT command) modem on a serial port: send the init
// string, dial, and wait for CONNECT, redialing on BUSY or NO ANSWER. Works on every platform,
// with no telephony API. Pure (timers come from the caller), so testable.

export interface ModemOptions {
  /** Number to dial. Digits, spaces, dashes and brackets, plus , (pause) W (wait for dial tone) * #. */
  phone: string;
  /** Sent first; empty skips it. */
  init: string;
  /** Tone or pulse dialing. */
  dialMode: 'tone' | 'pulse';
  /** Extra attempts after BUSY, NO ANSWER or NO CARRIER. */
  redials: number;
  /** Seconds between attempts. */
  redialDelay: number;
  /** Seconds to wait for the call to connect. */
  connectTimeout: number;
  /** Hang up (+++ then ATH0) when the session closes. */
  hangup: boolean;
}

export const DEFAULT_MODEM: ModemOptions = { phone: '', init: 'ATZ', dialMode: 'tone', redials: 3, redialDelay: 30, connectTimeout: 60, hangup: true };

/** The number as sent to the modem: spaces, dashes, dots and brackets dropped. Null if it holds anything else. */
export function dialString(phone: string): string | null {
  const s = phone.replace(/[\s\-().]/g, '');
  return /^\+?[0-9*#,WwPpTt!@]+$/.test(s) ? s.toUpperCase() : null;
}

export interface DialerIo {
  send(text: string): void;
  /** A line of progress for the terminal. */
  progress(text: string): void;
  /** The call connected (message is the CONNECT line), or dialing gave up. */
  done(ok: boolean, message: string): void;
  /** Runs fn after ms; returns a function that cancels it. */
  later(fn: () => void, ms: number): () => void;
}

type State = 'idle' | 'init' | 'dialing' | 'waiting' | 'done';

export class ModemDialer {
  private state: State = 'idle';
  private attempt = 0;
  private buf = '';
  private cancelTimer: (() => void) | null = null;
  private readonly number: string | null;

  constructor(private readonly opts: ModemOptions, private readonly io: DialerIo) {
    this.number = dialString(opts.phone);
  }

  get finished(): boolean {
    return this.state === 'done';
  }

  start(): void {
    if (!this.number) return this.finish(false, `Not a phone number: ${this.opts.phone}`);
    if (this.opts.init.trim()) {
      this.state = 'init';
      this.io.progress(`Modem: ${this.opts.init.trim()}`);
      this.io.send(`${this.opts.init.trim()}\r`);
      this.timeout(10_000, () => this.finish(false, 'The modem did not answer the init string. Check the port and baud rate.'));
    } else {
      this.dial();
    }
  }

  /**
   * Text from the modem. Returns null while dialing (the text was the modem's), or, once dialing
   * is over, what is left for the screen: the rest of the text after the CONNECT line.
   */
  feed(text: string): string | null {
    if (this.state === 'done' || this.state === 'idle') return text;
    this.buf += text;
    let i: number;
    while ((i = this.buf.search(/[\r\n]/)) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.line(line);
      if ((this.state as State) === 'done') {
        const rest = this.buf.replace(/^\n/, '');
        this.buf = '';
        return rest;
      }
    }
    if (this.buf.length > 256) this.buf = this.buf.slice(-256);
    return null;
  }

  cancel(): void {
    if (this.state === 'done') return;
    if (this.state === 'dialing') this.io.send('\r'); // any character aborts a dial in progress
    this.finish(false, 'Dialing cancelled.');
  }

  private line(line: string): void {
    const up = line.toUpperCase();
    if (this.state === 'init') {
      if (up === 'OK') return this.dial();
      if (up === 'ERROR') return this.finish(false, `The modem rejected the init string "${this.opts.init.trim()}".`);
      return; // the echo of the command
    }
    if (this.state !== 'dialing') return;
    if (up.startsWith('CONNECT')) return this.finish(true, line);
    if (up === 'BUSY' || up === 'NO ANSWER' || up === 'NO CARRIER') return this.retry(up);
    if (up === 'NO DIALTONE' || up === 'NO DIAL TONE') return this.finish(false, 'No dial tone. Check the phone line.');
    if (up === 'ERROR') return this.finish(false, 'The modem rejected the dial command.');
  }

  private dial(): void {
    this.attempt++;
    this.state = 'dialing';
    const cmd = `ATD${this.opts.dialMode === 'pulse' ? 'P' : 'T'}${this.number}`;
    this.io.progress(this.attempt > 1 ? `Modem: redialing ${this.opts.phone} (attempt ${this.attempt})...` : `Modem: dialing ${this.opts.phone}...`);
    this.io.send(`${cmd}\r`);
    this.timeout(Math.max(5, this.opts.connectTimeout) * 1000, () => { this.io.send('\r'); this.retry('NO ANSWER (timed out)'); });
  }

  private retry(reason: string): void {
    this.clearTimer();
    if (this.attempt > this.opts.redials) return this.finish(false, `${reason}. Gave up after ${this.attempt} attempt${this.attempt === 1 ? '' : 's'}.`);
    this.state = 'waiting';
    const secs = Math.max(1, this.opts.redialDelay);
    this.io.progress(`Modem: ${reason}. Redialing in ${secs} seconds...`);
    this.cancelTimer = this.io.later(() => this.dial(), secs * 1000);
  }

  private timeout(ms: number, fn: () => void): void {
    this.clearTimer();
    this.cancelTimer = this.io.later(fn, ms);
  }

  private clearTimer(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private finish(ok: boolean, message: string): void {
    this.clearTimer();
    this.state = 'done';
    this.io.done(ok, message);
  }
}

// Writes a session's output to a log file, raw or as plain text. Electron-free.
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { EscapeStripper, LinePrefixer, LineStamper, expandLogText, type LogOptions } from '../shared/productivity';

export interface LoggerOptions extends Pick<LogOptions, 'mode' | 'timestamps' | 'append' | 'header' | 'footer' | 'linePrefix' | 'newFileDaily'> {
  sessionName?: string;
  host?: string;
}

export class SessionLogger {
  private stream!: WriteStream;
  private decoder = new TextDecoder('utf-8');
  private stripper = new EscapeStripper();
  private prefixer: { push(text: string): string } | null;
  private failed: Error | null = null;
  private day: string;
  /** While paused, output is not written (logging stays on). */
  paused = false;
  /** The file currently written. Changes at midnight with newFileDaily. */
  path: string;

  /**
   * `pathFor` gives the file for a moment in time; it is called again at midnight when
   * newFileDaily is on. A plain string means one fixed file.
   */
  constructor(pathFor: string | ((now: Date) => string), private readonly opts: LoggerOptions, private readonly clock: () => Date = () => new Date()) {
    this.pathFor = typeof pathFor === 'string' ? () => pathFor : pathFor;
    const now = this.clock();
    this.day = dayKey(now);
    this.path = this.pathFor(now);
    const plain = opts.mode === 'plain';
    this.prefixer = !plain ? null
      : opts.linePrefix ? new LinePrefixer(() => this.expand(opts.linePrefix!))
      : opts.timestamps ? new LineStamper(this.clock) : null;
    this.open(opts.append === false ? 'w' : 'a');
  }

  private readonly pathFor: (now: Date) => string;

  get error(): Error | null {
    return this.failed;
  }

  write(data: Uint8Array): void {
    if (this.failed || this.paused) return;
    this.rollIfNewDay();
    if (this.opts.mode === 'raw') {
      this.stream.write(Buffer.from(data));
      return;
    }
    let text = this.stripper.push(this.decoder.decode(data, { stream: true }));
    if (this.prefixer) text = this.prefixer.push(text);
    if (text) this.stream.write(text);
  }

  close(): Promise<void> {
    this.writeFooter();
    return new Promise((resolve) => this.stream.end(resolve));
  }

  private expand(template: string): string {
    return expandLogText(template, this.opts.sessionName ?? '', this.opts.host ?? '', this.clock());
  }

  private open(flags: 'a' | 'w'): void {
    mkdirSync(dirname(this.path), { recursive: true });
    this.stream = createWriteStream(this.path, { flags, mode: 0o600 });
    this.stream.on('error', (err) => (this.failed = err));
    if (this.opts.header && this.opts.mode === 'plain') this.stream.write(this.expand(this.opts.header));
  }

  private writeFooter(): void {
    if (this.opts.footer && this.opts.mode === 'plain' && !this.failed) this.stream.write(this.expand(this.opts.footer));
  }

  private rollIfNewDay(): void {
    if (!this.opts.newFileDaily) return;
    const now = this.clock();
    const day = dayKey(now);
    if (day === this.day) return;
    this.day = day;
    const next = this.pathFor(now);
    if (next === this.path) return;
    this.writeFooter();
    this.stream.end();
    this.path = next;
    this.open('a');
  }
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

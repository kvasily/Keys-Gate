// Writes a session's output to a log file, raw or as plain text. Electron-free.
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { EscapeStripper, LineStamper, type LogOptions } from '../shared/productivity';

export class SessionLogger {
  private stream: WriteStream;
  private decoder = new TextDecoder('utf-8');
  private stripper = new EscapeStripper();
  private stamper: LineStamper | null;
  private failed: Error | null = null;

  constructor(readonly path: string, private readonly opts: Pick<LogOptions, 'mode' | 'timestamps'>, header?: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.stream = createWriteStream(path, { flags: 'a', mode: 0o600 });
    this.stream.on('error', (err) => (this.failed = err));
    this.stamper = opts.mode === 'plain' && opts.timestamps ? new LineStamper() : null;
    if (header) this.stream.write(header);
  }

  get error(): Error | null {
    return this.failed;
  }

  write(data: Uint8Array): void {
    if (this.failed) return;
    if (this.opts.mode === 'raw') {
      this.stream.write(Buffer.from(data));
      return;
    }
    let text = this.stripper.push(this.decoder.decode(data, { stream: true }));
    if (this.stamper) text = this.stamper.push(text);
    if (text) this.stream.write(text);
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.stream.end(resolve));
  }
}

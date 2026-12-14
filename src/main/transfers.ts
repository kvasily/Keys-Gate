// File transfers over the terminal connection: ZMODEM (detected automatically in the data stream),
// XMODEM and YMODEM (started from the menu). One TransferController sits between each connection
// and the terminal. While a transfer runs it owns the incoming data, and keyboard input is held
// back (Ctrl+C or Ctrl+X cancels). Electron-free so it can be tested in plain Node.
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import Zmodem from 'zmodem.js';
import { KermitReceiver, KermitSender } from './kermit';
import {
  XmodemReceiver, XmodemSender, safeName,
  type ActiveTransfer, type SinkFile, type SourceFile, type TransferProgress, type TransferResult, type XmodemProtocol,
} from './xmodem';

import type { TransferAction, TransferSummary } from '../shared/api';
export type { TransferAction };

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** dir/name, or dir/name (1).ext, (2)... if that already exists. */
export function uniquePath(dir: string, name: string, exists: (p: string) => boolean = existsSync): string {
  const clean = safeName(name);
  let candidate = join(dir, clean);
  const ext = extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  for (let i = 1; exists(candidate); i++) candidate = join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

/** A file on disk to send. Read lazily, block by block. */
export function diskSource(path: string): SourceFile & { dispose(): void } {
  const st = statSync(path);
  if (!st.isFile()) throw new Error(`${basename(path)} is not a file.`);
  let fd: number | null = null;
  return {
    name: basename(path),
    size: st.size,
    mtime: Math.floor(st.mtimeMs / 1000),
    read(offset, length) {
      fd ??= openSync(path, 'r');
      const buf = Buffer.alloc(length);
      const n = readSync(fd, buf, 0, length, offset);
      return buf.subarray(0, n);
    },
    dispose() { if (fd !== null) { closeSync(fd); fd = null; } },
  };
}

/** Writes a received file. An incomplete file is removed when the transfer fails. */
export function diskSink(path: string): SinkFile {
  const fd = openSync(path, 'wx');
  let closed = false;
  return {
    path,
    write(bytes) { writeSync(fd, bytes); },
    close(complete) {
      if (closed) return;
      closed = true;
      closeSync(fd);
      if (!complete) { try { unlinkSync(path); } catch { /* already gone */ } }
    },
  };
}

export interface TransferEndpoint {
  /** Shows bytes in the terminal. */
  toTerminal(bytes: Uint8Array): void;
  /** Sends bytes to the remote side. */
  write(bytes: Uint8Array): void;
}

export interface TransferOptions {
  /** Folder for received files (created when needed). */
  downloadDir(): string;
  /** Watch the data for ZMODEM start sequences. */
  zmodemAuto(): boolean;
  /** Asks which files to upload when the remote side starts receiving (rz). */
  pickUploads(): Promise<string[] | null>;
  /** Told when a transfer finishes, e.g. to offer to open the folder. */
  finished?(summary: TransferSummary): void;
}

const GREY = '\x1b[90m', RESET = '\x1b[0m';

export class TransferController {
  private active: ActiveTransfer | null = null;
  private zsession: Zmodem.Session | null = null;
  private sentry: Zmodem.Sentry | null = null;
  private queuedUploads: string[] | null = null;
  private picking = false;
  private detection: Zmodem.Detection | null = null;
  private lastDraw = 0;
  private status = '';

  constructor(private readonly io: TransferEndpoint, private readonly opts: TransferOptions) {}

  /** True while a transfer owns the connection. */
  get busy(): boolean {
    return !!this.active || !!this.zsession;
  }

  /** Bytes arriving from the remote side. */
  incoming(bytes: Uint8Array): void {
    if (this.active) return this.active.feed(bytes);
    if (this.zsession || this.opts.zmodemAuto()) {
      try {
        this.zmodemSentry().consume(bytes);
      } catch (err) {
        const message = String((err as Error)?.message ?? err);
        // Some senders (lrzsz on a terminal) skip the final "OO" and go straight back to the shell.
        // Every file is complete by then, so finish normally and show what followed.
        const trailing = /after ZFIN.*not: ([\d,]+)/.exec(message);
        if (trailing && this.zsession?.type === 'receive') return this.endReceive(Uint8Array.from(trailing[1].split(',').map(Number)));
        this.abortZmodem(`ZMODEM error: ${message}`, this.received);
      }
      return;
    }
    this.io.toTerminal(bytes);
  }

  /**
   * Keyboard input while a transfer runs is held back so it can't corrupt the transfer.
   * Ctrl+C or Ctrl+X cancels. Returns true if the input was consumed here.
   */
  userInput(text: string): boolean {
    if (!this.busy) return false;
    if (text.includes('\x03') || text.includes('\x18')) this.cancel();
    return true;
  }

  cancel(): boolean {
    if (this.active) { this.active.cancel('Cancelled.'); return true; }
    if (this.zsession) { this.abortZmodem('Cancelled.'); return true; }
    if (this.queuedUploads) { this.queuedUploads = null; this.line('ZMODEM upload cancelled.'); return true; }
    return false;
  }

  dispose(): void {
    if (this.active) this.active.cancel('The connection closed.');
    if (this.zsession) this.abortZmodem('The connection closed.');
  }

  /** Remembers files for the next ZMODEM receive request, and asks the remote side to start one. */
  zmodemUpload(paths: string[], command = 'rz\r'): void {
    if (this.busy) throw new Error('A transfer is already running.');
    for (const p of paths) diskSource(p).dispose(); // fail early on a missing file
    this.queuedUploads = paths;
    if (command) this.io.write(Buffer.from(command));
  }

  /** Starts an XMODEM or YMODEM transfer. `target` is the file(s) to send, or the file to save for XMODEM receive. */
  startXmodem(action: Exclude<TransferAction, 'zmodem-send' | 'kermit-send' | 'kermit-receive'>, target: string[], timings?: { timeoutMs?: number; retries?: number }): void {
    if (this.busy) throw new Error('A transfer is already running.');
    const protocol: XmodemProtocol = action.startsWith('ymodem') ? 'ymodem' : action === 'xmodem-1k-send' ? 'xmodem-1k' : 'xmodem';
    const label = protocol === 'ymodem' ? 'YMODEM' : protocol === 'xmodem-1k' ? 'XMODEM-1K' : 'XMODEM';
    const cleanup: (() => void)[] = [];
    const cb = {
      write: (b: Uint8Array) => this.io.write(b),
      progress: (p: TransferProgress) => this.progress(label, action.endsWith('send') ? 'sending' : 'receiving', p),
      done: (r: TransferResult) => {
        this.active = null;
        cleanup.forEach((f) => f());
        this.report(label, r);
      },
    };
    if (action.endsWith('send')) {
      const sources = target.map((p) => diskSource(p));
      cleanup.push(() => sources.forEach((s) => s.dispose()));
      const sender = new XmodemSender(protocol, sources, cb, timings);
      this.active = sender;
      this.line(`${label}: waiting for the receiver. Start it on the remote side if you have not (e.g. ${protocol === 'ymodem' ? 'rb' : 'rx <file>'}). Ctrl+C cancels.`);
      sender.start();
    } else {
      const dir = this.opts.downloadDir();
      const open = protocol === 'ymodem'
        ? (h: { name: string }) => { mkdirSync(dir, { recursive: true }); return diskSink(uniquePath(dir, h.name)); }
        : () => diskSink(target[0]);
      const receiver = new XmodemReceiver(protocol, open, cb, target[0] ? basename(target[0]) : 'received.bin', timings);
      this.active = receiver;
      this.line(`${label}: ready to receive. Start the sender on the remote side if you have not (e.g. ${protocol === 'ymodem' ? 'sb <files>' : 'sx <file>'}). Ctrl+C cancels.`);
      receiver.start();
    }
  }

  /** Starts a Kermit transfer: sends `files`, or receives into the download folder when none are given. */
  startKermit(files: string[], timings?: { timeoutMs?: number; retries?: number }): void {
    if (this.busy) throw new Error('A transfer is already running.');
    const sending = files.length > 0;
    const cleanup: (() => void)[] = [];
    const cb = {
      write: (b: Uint8Array) => this.io.write(b),
      progress: (p: TransferProgress) => this.progress('Kermit', sending ? 'sending' : 'receiving', p),
      done: (r: TransferResult) => {
        this.active = null;
        cleanup.forEach((f) => f());
        this.report('Kermit', r);
      },
    };
    if (sending) {
      const sources = files.map((p) => diskSource(p));
      cleanup.push(() => sources.forEach((s) => s.dispose()));
      const sender = new KermitSender(sources, cb, timings);
      this.active = sender;
      this.line('Kermit: sending. Start the receiver on the remote side if you have not (e.g. kermit -r or gkermit -r). Ctrl+C cancels.');
      sender.start();
    } else {
      const dir = this.opts.downloadDir();
      const receiver = new KermitReceiver((name) => { mkdirSync(dir, { recursive: true }); return diskSink(uniquePath(dir, name)); }, cb, timings);
      this.active = receiver;
      this.line('Kermit: ready to receive. Start the sender on the remote side if you have not (e.g. kermit -s <files> or gkermit -s <files>). Ctrl+C cancels.');
      receiver.start();
    }
  }

  // ---- ZMODEM -------------------------------------------------------------------------------

  private zmodemSentry(): Zmodem.Sentry {
    this.sentry ??= new Zmodem.Sentry({
      to_terminal: (octets) => { if (octets.length) this.io.toTerminal(Uint8Array.from(octets)); },
      sender: (octets) => this.io.write(Uint8Array.from(octets)),
      on_detect: (d) => this.onDetect(d),
      on_retract: () => { this.detection = null; },
    });
    return this.sentry;
  }

  private onDetect(d: Zmodem.Detection): void {
    this.detection = d;
    if (d.get_session_role() === 'receive') return this.zmodemReceive(d.confirm());
    // The remote side wants to receive (rz): send the queued files, or ask which to send.
    if (this.queuedUploads) {
      const files = this.queuedUploads;
      this.queuedUploads = null;
      return void this.zmodemSend(d.confirm(), files);
    }
    if (this.picking) return;
    this.picking = true;
    this.opts.pickUploads().then((files) => {
      this.picking = false;
      const det = this.detection;
      if (!det || !det.is_valid()) { if (files?.length) this.line('ZMODEM: the remote side stopped waiting. Run rz again.'); return; }
      if (!files?.length) { det.deny(); this.line('ZMODEM upload cancelled.'); return; }
      void this.zmodemSend(det.confirm(), files);
    }, () => { this.picking = false; });
  }

  /** Files completed in the current ZMODEM download. */
  private received: string[] = [];

  private endReceive(trailing?: Uint8Array): void {
    this.zsession = null;
    this.sentry = null;
    this.report('ZMODEM', { ok: true, files: this.received });
    if (trailing?.length) this.io.toTerminal(trailing);
  }

  private zmodemReceive(session: Zmodem.Session): void {
    this.zsession = session;
    const dir = this.opts.downloadDir();
    const files: string[] = [];
    this.received = files;
    let current: SinkFile | null = null;
    session.on('offer', (offer: Zmodem.Offer) => {
      const details = offer.get_details();
      let sink: SinkFile;
      try {
        mkdirSync(dir, { recursive: true });
        sink = diskSink(uniquePath(dir, details.name));
      } catch (err) {
        this.line(`ZMODEM: skipping ${details.name}: ${(err as Error).message}`);
        return offer.skip();
      }
      current = sink;
      let bytes = 0;
      this.progress('ZMODEM', 'receiving', { file: details.name, bytes, total: details.size });
      offer.on('input', (payload) => {
        sink.write(Uint8Array.from(payload));
        bytes += payload.length;
        this.progress('ZMODEM', 'receiving', { file: details.name, bytes, total: details.size });
      });
      offer.accept().then(() => {
        sink.close(true);
        current = null;
        files.push(sink.path);
      }, () => { sink.close(false); current = null; });
    });
    session.on('session_end', () => {
      if (this.zsession !== session) return;
      this.zsession = null;
      (current as SinkFile | null)?.close(false);
      this.report('ZMODEM', { ok: true, files });
    });
    session.start();
  }

  private async zmodemSend(session: Zmodem.Session, paths: string[]): Promise<void> {
    this.zsession = session;
    const sent: string[] = [];
    const sources: (SourceFile & { dispose(): void })[] = [];
    try {
      for (const p of paths) sources.push(diskSource(p));
      let bytesLeft = sources.reduce((n, s) => n + s.size, 0);
      for (let i = 0; i < sources.length; i++) {
        if (this.zsession !== session) return;
        const src = sources[i];
        const xfer = await session.send_offer({
          name: src.name, size: src.size, mtime: new Date((src.mtime ?? 0) * 1000), mode: 0o644,
          files_remaining: sources.length - i, bytes_remaining: bytesLeft,
        });
        bytesLeft -= src.size;
        if (!xfer) { this.line(`ZMODEM: the receiver skipped ${src.name}.`); continue; }
        const CHUNK = 64 * 1024;
        for (let off = 0; off < src.size; off += CHUNK) {
          if (this.zsession !== session) return;
          xfer.send(src.read(off, Math.min(CHUNK, src.size - off)));
          this.progress('ZMODEM', 'sending', { file: src.name, bytes: Math.min(src.size, off + CHUNK), total: src.size });
          await new Promise((r) => setImmediate(r)); // let acknowledgements in
        }
        await xfer.end();
        sent.push(src.name);
      }
      await session.close();
      if (this.zsession === session) {
        this.zsession = null;
        this.report('ZMODEM', { ok: true, files: sent });
      }
    } catch (err) {
      if (this.zsession === session) this.abortZmodem(`ZMODEM error: ${String((err as Error)?.message ?? err)}`, sent);
    } finally {
      sources.forEach((s) => s.dispose());
    }
  }

  private abortZmodem(reason: string, files: string[] = []): void {
    const session = this.zsession;
    this.zsession = null;
    this.sentry = null; // start fresh: the old sentry still points at the aborted session
    try { session?.abort(); } catch { /* already ended */ }
    if (session && session.type === 'send') this.io.write(Uint8Array.from([0x18, 0x18, 0x18, 0x18, 0x18, 8, 8, 8, 8, 8]));
    this.report('ZMODEM', { ok: false, files, error: reason });
  }

  // ---- progress display ---------------------------------------------------------------------

  private progress(label: string, verb: string, p: TransferProgress): void {
    const now = Date.now();
    const finished = p.total !== undefined && p.bytes >= p.total;
    if (!finished && p.bytes !== 0 && now - this.lastDraw < 150) return;
    this.lastDraw = now;
    const pct = p.total ? ` ${Math.floor((p.bytes / p.total) * 100)}%` : '';
    const size = p.total !== undefined ? `${formatBytes(p.bytes)} of ${formatBytes(p.total)}` : formatBytes(p.bytes);
    this.status = `${label}: ${verb} ${p.file}${pct} (${size})`;
    this.io.toTerminal(Buffer.from(`\r\x1b[K${GREY}${this.status}${RESET}`));
  }

  private line(text: string): void {
    this.io.toTerminal(Buffer.from(`${this.status ? '\r\x1b[K' : '\r\n'}${GREY}${text}${RESET}\r\n`));
    this.status = '';
  }

  private report(label: string, r: TransferResult): void {
    const names = r.files.map((f) => basename(f));
    const what = names.length ? `${names.length} file${names.length === 1 ? '' : 's'} (${names.join(', ')})` : 'no files';
    this.line(r.ok ? `${label}: done, ${what}.` : `${label}: stopped. ${r.error ?? ''}${names.length ? ` Completed: ${names.join(', ')}.` : ''}`);
    this.opts.finished?.({ protocol: label, ok: r.ok, files: r.files, error: r.error });
  }
}

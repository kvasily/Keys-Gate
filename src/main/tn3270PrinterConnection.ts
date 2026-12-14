// TN3270 printer sessions: the app acts as an IBM 3287 printer on a TN3270E connection, so
// mainframe applications can print to this computer. SCS (LU1) and 3270 data stream (LU3)
// jobs are turned into text pages and handed to the host (`onPrintJob`), which prints them
// or saves them. The tab shows a log of jobs. Electron-free.
import type { Duplex } from 'node:stream';
import { BaseConnection } from './connection';
import { wrapTls } from './tlsWrap';
import { describeRoute, openTransport, type Transport } from './transport';
import { CMD_WRITE_CODES, Screen3270, modelInfo } from '../shared/tn3270';
import { DT, FN, Tn3270Telnet } from '../shared/tn3270Telnet';
import { ScsPrinter } from '../shared/scs';

const RESPONSE_ALWAYS = 0x02;

export class Tn3270PrinterConnection extends BaseConnection {
  private socket: Duplex | null = null;
  private transport: Transport | null = null;
  private readonly opts = this.session.tn3270?.printer ?? { output: 'printer' as const };
  private readonly telnet = new Tn3270Telnet('IBM-3287-1', this.session.trace ? (l) => this.trace(l) : undefined, { lu: this.opts.lu });
  private readonly scs = new ScsPrinter();
  private readonly screen = new Screen3270(modelInfo(this.session.tn3270?.model));
  /** 3270 data stream jobs (LU3): printed buffers waiting for the end of the job. */
  private dsPages: string[] = [];
  private idle: NodeJS.Timeout | null = null;
  private jobs = 0;
  private announced = false;

  connect(): void {
    const { host, port } = this.session;
    this.connecting(`Connecting printer session to ${host}:${port}...`);
    this.open().catch((err: Error) => this.finish(err.message));
  }

  private async open(): Promise<void> {
    const progress = (m: string) => this.progress(m);
    let t = await openTransport(this.session, this.host, { progress });
    if (this.session.tls?.enabled) {
      if (this.closedByUser) { t.close(); return this.finish(); }
      t = (await wrapTls(t, this.session, this.host, progress)).transport;
    }
    if (this.closedByUser) { t.close(); return this.finish(); }
    this.transport = t;
    this.socket = t.sock;
    t.sock.on('data', (chunk: Buffer) => this.receive(chunk));
    t.sock.on('error', (err) => this.finish(err.message));
    t.sock.on('close', () => { t.close(); this.endJob(); this.finish(); });
    const via = describeRoute(this.session.proxy);
    this.connected(`Connected to ${this.session.host} (TN3270E printer)${via ? ' ' + via : ''}`);
  }

  private log(line: string): void {
    const time = new Date().toLocaleTimeString('en-GB');
    this.data(Buffer.from(`\x1b[90m${time}\x1b[0m ${line}\r\n`, 'utf8'));
  }

  private receive(chunk: Uint8Array): void {
    const { records, nvt } = this.telnet.receive(chunk);
    if (nvt.length) this.data(nvt);
    if (this.telnet.rejected) {
      this.flush();
      this.finish(`The host refused the printer session: ${this.telnet.rejected}.`);
      this.transport?.close();
      return;
    }
    if (this.telnet.deviceReady && !this.announced) {
      this.announced = true;
      this.log(`Printer ready${this.telnet.connectedLu ? ` as ${this.telnet.connectedLu}` : ''}. Waiting for print jobs.`);
    }
    for (const rec of records) this.record(rec);
    this.flush();
  }

  private record(rec: Uint8Array): void {
    if (!this.telnet.tn3270e) {
      // Plain TN3270 (the host didn't do TN3270E): treat records as a 3270 data stream.
      this.dataStream(rec);
      return;
    }
    if (rec.length < 5) return;
    const [type, , response, s1, s2] = rec;
    const body = rec.subarray(5);
    switch (type) {
      case DT.SCS: this.scs.feed(body); this.touch(); break;
      case DT.DATA_3270: this.dataStream(body); break;
      case DT.PRINT_EOJ: this.endJob(); break;
      case DT.UNBIND: this.endJob(); break;
      case DT.BIND_IMAGE: break;
      default: break;
    }
    // The host may want to hear that the data was printed.
    if (response === RESPONSE_ALWAYS && this.telnet.functions.includes(FN.RESPONSES)) {
      this.telnet.sendRecord(Uint8Array.of(DT.RESPONSE, 0x00, 0x00, s1, s2, 0x00)); // positive: device end
    }
  }

  /** A 3270 write to the printer buffer: when the WCC says "start printer", the buffer is printed. */
  private dataStream(rec: Uint8Array): void {
    if (!rec.length) return;
    this.screen.process(rec);
    const isWrite = CMD_WRITE_CODES.includes(rec[0]);
    if (isWrite && rec.length > 1 && (rec[1] & 0x08)) {
      const lines = this.screen.text().map((l) => l.replace(/\s+$/, ''));
      while (lines.length && !lines[lines.length - 1]) lines.pop();
      this.dsPages.push(lines.join('\n'));
    }
    this.touch();
  }

  /** Restarts the end-of-job timer (for hosts that don't send PRINT-EOJ). */
  private touch(): void {
    if (this.idle) clearTimeout(this.idle);
    const secs = this.opts.idleSeconds ?? 15;
    if (secs > 0) this.idle = setTimeout(() => this.endJob(), secs * 1000);
  }

  private endJob(): void {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const pages = [...this.dsPages, ...(this.scs.hasContent ? this.scs.take() : [])];
    this.dsPages = [];
    if (!pages.length || pages.every((p) => !p.trim())) return;
    const n = ++this.jobs;
    const title = `${this.session.name} job ${n}`;
    const lines = pages.reduce((a, p) => a + p.split('\n').length, 0);
    const what = `Job ${n}: ${pages.length} page${pages.length === 1 ? '' : 's'}, ${lines} line${lines === 1 ? '' : 's'}`;
    if (!this.host.onPrintJob) { this.log(`${what} (no printer available)`); return; }
    this.host.onPrintJob(this.id, { title, pages }).then(
      (where) => this.log(`${what}, ${where === 'printer' ? 'sent to the printer' : `saved to ${where}`}.`),
      (err: Error) => this.log(`\x1b[31m${what} could not be printed: ${err.message}\x1b[0m`),
    );
  }

  write(_data: string): void {
    // Nothing is typed into a printer session.
  }

  writeBytes(_data: Uint8Array): void {}

  close(): void {
    this.closedByUser = true;
    this.endJob();
    if (!this.socket) return this.finish();
    this.socket.end();
    setTimeout(() => this.transport?.close(), 2000).unref();
  }

  private flush(): void {
    const out = this.telnet.takeOutgoing();
    if (out.length && this.socket && !this.socket.destroyed) this.socket.write(out);
  }
}

// Phase 24: sign-in prompts in the terminal, line and letter spacing, and IND$FILE transfers
// for TN3270 (against a small host written for the test).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LineReader, promptText } from '../src/shared/linePrompt';
import { spacingValue } from '../src/shared/terminalPrefs';
import { IndFileTransfer, TR, fromCrlf, indFileCommand, toCrlf, validateHostFile, type IndFileOptions, type IndFileResult } from '../src/shared/indFile';
import { charToEbcdic, ebcdicToChar } from '../src/shared/ebcdic';
import { Screen3270, encodeAddress } from '../src/shared/tn3270';
import { EOR, OPT_EOR } from '../src/shared/tn3270Telnet';
import { DO, IAC, SB, SE, WILL, OPT_BINARY, OPT_TTYPE } from '../src/shared/telnet';
import { Tn3270Connection } from '../src/main/tn3270Connection';
import type { ConnectionHost } from '../src/main/connection';
import { newSession } from '../src/shared/types';

describe('sign-in prompts in the terminal', () => {
  it('echoes visible answers and edits them', () => {
    const r = new LineReader(true);
    expect(r.feed('abc').echo).toBe('abc');
    expect(r.feed('\x7f').echo).toBe('\b \b');
    expect(r.feed('\x1b[A').echo).toBe(''); // arrows are ignored
    const end = r.feed('d\r');
    expect(end.echo).toBe('d\r\n');
    expect(end.done).toEqual({ value: 'abd' });
  });

  it('echoes nothing for hidden answers, clears with Ctrl+U and cancels with Ctrl+C or Esc', () => {
    const r = new LineReader(false);
    expect(r.feed('secret').echo).toBe('');
    expect(r.feed('\x15').echo).toBe('');
    expect(r.value).toBe('');
    r.feed('\x1b[200~123456\x1b[201~'); // a pasted code
    expect(r.feed('\r').done).toEqual({ value: '123456' });
    expect(new LineReader(false).feed('\x03').done).toEqual({ value: null });
    expect(new LineReader(true).feed('\x1b').done).toEqual({ value: null });
  });

  it('keeps block characters (QR codes) and turns LF into CR LF', () => {
    const qr = '█▀▀▀█ ▄▄\n█ ▀ █ █▄\n';
    expect(promptText(qr)).toBe('█▀▀▀█ ▄▄\r\n█ ▀ █ █▄\r\n');
  });
});

describe('line and letter spacing', () => {
  it('clamps values and leaves the defaults unset', () => {
    expect(spacingValue('1.2', 1, 2, 1)).toBe(1.2);
    expect(spacingValue('1', 1, 2, 1)).toBeUndefined();
    expect(spacingValue('5', 1, 2, 1)).toBe(2);
    expect(spacingValue('0.5', 1, 2, 1)).toBeUndefined();
    expect(spacingValue('', 0, 10, 0)).toBeUndefined();
    expect(spacingValue('abc', 0, 10, 0)).toBeUndefined();
    expect(spacingValue('3', 0, 10, 0)).toBe(3);
  });
});

// ---------- IND$FILE ----------

const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const ascii = (s: string) => Array.from(Buffer.from(s, 'latin1'));
const sf = (...body: number[]) => [...be16(body.length + 2), ...body];
const openSf = (name: 'FT:DATA' | 'FT:MSG ') => sf(0xd0, ...be16(TR.OPEN_REQ), ...new Array(26).fill(0), ...ascii(name));
const insertSf = (data: number[]) => sf(0xd0, ...be16(TR.DATA_INSERT), 0xc0, 0x80, 0x61, ...be16(data.length + 5), ...data);
const getSf = () => sf(0xd0, ...be16(TR.GET_REQ));
const setCurSf = () => sf(0xd0, ...be16(TR.SET_CUR_REQ), 0x00, 0x00, 0x05, 0x31, 0x06, 0x00, 0x00, 0x00, 0x01);
const closeSf = () => sf(0xd0, ...be16(TR.CLOSE_REQ));
/** A structured field as the transfer sees it (no length bytes). */
const inner = (field: number[]) => Uint8Array.from(field.slice(2));

describe('IND$FILE', () => {
  it('builds host commands and checks host file names', () => {
    const base: IndFileOptions = { direction: 'get', host: 'tso', hostFile: "'USER.DATA'", ascii: true };
    expect(indFileCommand(base)).toBe("IND$FILE GET 'USER.DATA' ASCII CRLF");
    expect(indFileCommand({ ...base, direction: 'put', append: true, extra: 'RECFM(V) LRECL(132)' })).toBe("IND$FILE PUT 'USER.DATA' ASCII CRLF APPEND RECFM(V) LRECL(132)");
    expect(indFileCommand({ ...base, host: 'cms', hostFile: 'PROFILE EXEC A' })).toBe('IND$FILE GET PROFILE EXEC A (ASCII CRLF');
    expect(indFileCommand({ ...base, host: 'cics', hostFile: 'QUEUE1' })).toBe('IND$FILE GET QUEUE1 (ASCII CRLF)');
    expect(indFileCommand({ ...base, ascii: false })).toBe("IND$FILE GET 'USER.DATA'");
    expect(validateHostFile('tso', '')).toMatch(/Enter/);
    expect(validateHostFile('cms', 'PROFILE')).toMatch(/CMS/);
    expect(validateHostFile('cms', 'PROFILE EXEC A')).toBeNull();
    expect(validateHostFile('tso', 'MY DATA')).toMatch(/spaces/);
    expect(validateHostFile('tso', "'MY.DATA'")).toBeNull();
  });

  it('converts line ends across chunk boundaries', () => {
    const a = toCrlf(Uint8Array.from(ascii('one\ntwo\r')), false);
    expect(Buffer.from(a.out).toString()).toBe('one\r\ntwo\r');
    const b = toCrlf(Uint8Array.from(ascii('\nthree\n')), a.lastCr);
    expect(Buffer.from(b.out).toString()).toBe('\nthree\r\n');
    const c = fromCrlf(Uint8Array.from(ascii('one\r\ntwo\r')), false, false);
    const d = fromCrlf(Uint8Array.from(ascii('\nend\x1a')), false, c.pendingCr);
    expect(Buffer.from([...c.out, ...d.out]).toString()).toBe('one\ntwo\nend');
    expect(Buffer.from(fromCrlf(Uint8Array.from(ascii('a\r\n')), true, false).out).toString()).toBe('a\r\n');
  });

  it('receives a file (GET): acknowledges each record and reads the completion message', () => {
    const got: number[] = [];
    let result: IndFileResult | null = null;
    const t = new IndFileTransfer({ direction: 'get', host: 'tso', hostFile: 'X', ascii: true }, { write: (d) => got.push(...d), read: () => new Uint8Array() });
    expect(Array.from(t.handle(inner(openSf('FT:DATA')))!)).toEqual([0x88, 0x00, 0x05, 0xd0, 0x00, 0x09]);
    expect(Array.from(t.handle(inner(insertSf(ascii('line one\r'))))!)).toEqual([0x88, 0x00, 0x0b, 0xd0, 0x47, 0x05, 0x63, 0x06, 0, 0, 0, 1]);
    expect(Array.from(t.handle(inner(insertSf(ascii('\nline two\r\n'))))!).slice(-4)).toEqual([0, 0, 0, 2]);
    expect(Array.from(t.handle(inner(closeSf()))!)).toEqual([0x88, 0x00, 0x05, 0xd0, 0x41, 0x09]);
    expect(t.result).toBeNull();
    t.handle(inner(openSf('FT:MSG ')));
    t.handle(inner(insertSf(ascii('TRANS03 File transfer complete$'))));
    t.handle(inner(closeSf()));
    result = t.result;
    expect(result).toEqual({ ok: true, message: 'TRANS03 File transfer complete', bytes: 20 });
    expect(t.finished).toBe(true);
    expect(Buffer.from(got).toString()).toBe('line one\nline two\n');
  });

  it('sends a file (PUT) in records, then reports the end of the file', () => {
    const data = Buffer.alloc(5000, 0x41);
    let pos = 0;
    const t = new IndFileTransfer({ direction: 'put', host: 'cms', hostFile: 'A B C', ascii: false }, {
      write: () => undefined,
      read: (max) => { const c = data.subarray(pos, pos + max); pos += c.length; return c; },
    });
    t.handle(inner(openSf('FT:DATA')));
    expect(t.handle(inner(setCurSf()))).toBeNull();
    const r1 = t.handle(inner(getSf()))!;
    expect(Array.from(r1.subarray(0, 17))).toEqual([0x88, ...be16(r1.length - 1), 0xd0, 0x46, 0x05, 0x63, 0x06, 0, 0, 0, 1, 0xc0, 0x80, 0x61, ...be16(r1.length - 17 + 5)]);
    expect(r1.length).toBeLessThanOrEqual(4096 + 1);
    const r2 = t.handle(inner(getSf()))!;
    expect(r1.length - 17 + r2.length - 17).toBe(5000);
    const eof = t.handle(inner(getSf()))!;
    expect(Array.from(eof)).toEqual([0x88, 0x00, 0x09, 0xd0, 0x46, 0x08, 0x69, 0x04, 0x22, 0x00]);
    t.handle(inner(closeSf()));
    t.handle(inner(openSf('FT:MSG ')));
    t.handle(inner(insertSf(ascii('TRANS13 Error writing file to host: file transfer canceled$'))));
    t.handle(inner(closeSf()));
    expect(t.result?.ok).toBe(false);
    expect(t.result?.message).toMatch(/^TRANS13/);
  });

  it('announces file transfer support in the query reply and passes 0xD0 fields to the transfer', () => {
    const s = new Screen3270();
    const q = s.process(Uint8Array.from([0xf3, 0x00, 0x05, 0x01, 0xff, 0x02])).reply!;
    expect(Array.from(q.subarray(0, 12))).toContain(0x95);
    const i = Array.from(q).findIndex((b, k) => b === 0x81 && q[k + 1] === 0x95);
    expect(Array.from(q.subarray(i + 2, i + 10))).toEqual([0, 0, 0x10, 0x00, 0x10, 0x00, 0x01, 0x01]);
    const seen: number[][] = [];
    s.dft = (f) => { seen.push(Array.from(f.subarray(0, 3))); return Uint8Array.of(0x88); };
    const r = s.process(Uint8Array.from([0xf3, ...setCurSf(), ...getSf()]));
    expect(seen).toEqual([[0xd0, 0x45, 0x11], [0xd0, 0x46, 0x11]]);
    expect(Array.from(r.reply!)).toEqual([0x88]);
  });
});

// ---------- a whole transfer over a TN3270 connection ----------

const e = (s: string) => Array.from(s, (c) => charToEbcdic(c)!);
const SF = 0x1d, SBA = 0x11, IC = 0x13, PROT = 0x60, UNPROT = 0x40;
const a12 = (n: number) => encodeAddress(n, 1920);
const readyScreen = () => [0xf5, 0xc3, SBA, ...a12(0), SF, PROT, ...e('READY'), SBA, ...a12(80), SF, UNPROT, IC, SBA, ...a12(159), SF, PROT];

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

/** A host that runs IND$FILE: GET sends two text records; PUT reads until end of file. */
function startHost(): Promise<{ port: number; commands: string[]; uploaded: number[] }> {
  const commands: string[] = [];
  const uploaded: number[] = [];
  return new Promise((resolve) => {
    server = createServer((sock: Socket) => {
      const send = (rec: number[]) => {
        const out: number[] = [];
        for (const b of rec) { out.push(b); if (b === IAC) out.push(IAC); }
        sock.write(Uint8Array.from([...out, IAC, EOR]));
      };
      const wsf = (...fields: number[][]) => send([0xf3, ...fields.flat()]);
      sock.write(Uint8Array.from([IAC, DO, OPT_TTYPE, IAC, SB, OPT_TTYPE, 1, IAC, SE, IAC, DO, OPT_EOR, IAC, WILL, OPT_EOR, IAC, DO, OPT_BINARY, IAC, WILL, OPT_BINARY]));
      let negotiated = false;
      let rec: number[] = [];
      let iac = false;
      let steps: (() => void)[] = [];
      const message = (text: string) => [() => wsf(openSf('FT:MSG ')), () => wsf(insertSf(ascii(text))), () => wsf(closeSf()), () => send(readyScreen())];
      const onRecord = (r: number[]) => {
        if (r[0] === 0x7d) { // Enter: the typed command
          const text = r.slice(3).filter((b, i, all) => b !== SBA && all[i - 1] !== SBA && all[i - 2] !== SBA).map((b) => ebcdicToChar(b)).join('').trim();
          commands.push(text);
          if (/^IND\$FILE GET/.test(text)) {
            steps = [() => wsf(openSf('FT:DATA')), () => wsf(insertSf(ascii('HELLO\r\nFROM THE\r'))), () => wsf(insertSf(ascii('\nHOST\r\n'))), () => wsf(closeSf()),
              ...message('TRANS03 File transfer complete$')];
          } else if (/^IND\$FILE PUT/.test(text)) {
            steps = [() => wsf(openSf('FT:DATA')), () => wsf(setCurSf(), getSf())];
          }
          steps.shift()?.();
          return;
        }
        if (r[0] !== 0x88) return;
        const type = (r[4] << 8) | r[5];
        if (type === TR.GET_REPLY) { uploaded.push(...r.slice(17)); steps.push(() => wsf(setCurSf(), getSf())); }
        else if (type === 0x4608) steps.push(() => wsf(closeSf()), ...message('TRANS03 File transfer complete$'));
        steps.shift()?.();
      };
      sock.on('data', (d: Buffer) => {
        if (!negotiated) {
          if (d.includes(Buffer.from('IBM-3278'))) { negotiated = true; send(readyScreen()); }
          return;
        }
        for (const b of d) {
          if (iac) { iac = false; if (b === EOR) { onRecord(rec); rec = []; } else rec.push(b); continue; }
          if (b === IAC) iac = true; else rec.push(b);
        }
      });
    }).listen(0, '127.0.0.1', () => resolve({ port: (server!.address() as AddressInfo).port, commands, uploaded }));
  });
}

describe('IND$FILE over a TN3270 session', () => {
  it('receives and sends files through the host command line', async () => {
    const { port, commands, uploaded } = await startHost();
    let screen = '';
    const host = { onData: (_id: string, d: Uint8Array) => { screen += Buffer.from(d).toString(); }, onStatus: () => undefined } as unknown as ConnectionHost;
    const conn = new Tn3270Connection('t', newSession({ id: 's', protocol: 'tn3270', host: '127.0.0.1', port }), host, { cols: 80, rows: 25 });
    const until = async (pred: () => boolean) => { for (let i = 0; i < 250 && !pred(); i++) await new Promise((r) => setTimeout(r, 20)); expect(pred()).toBe(true); };
    conn.connect();
    await until(() => screen.includes('READY'));

    const dir = mkdtempSync(join(tmpdir(), 'skrt-ind-'));
    const results: IndFileResult[] = [];
    conn.startIndFile({ direction: 'get', host: 'tso', hostFile: 'MY.TEXT', ascii: true }, join(dir, 'my.txt'), (r) => results.push(r));
    expect(() => conn.startIndFile({ direction: 'get', host: 'tso', hostFile: 'X', ascii: true }, join(dir, 'x'), () => undefined)).toThrow(/already running/);
    await until(() => results.length === 1);
    expect(commands[0]).toBe('IND$FILE GET MY.TEXT ASCII CRLF');
    expect(results[0]).toEqual({ ok: true, message: 'TRANS03 File transfer complete', bytes: 23 });
    const nl = process.platform === 'win32' ? '\r\n' : '\n';
    expect(readFileSync(join(dir, 'my.txt'), 'utf8')).toBe(['HELLO', 'FROM THE', 'HOST', ''].join(nl));
    await until(() => conn.screen.note === 'Transfer complete' && !conn.screen.locked);

    const big = Buffer.from(Array.from({ length: 6000 }, (_, i) => i % 256));
    writeFileSync(join(dir, 'up.bin'), big);
    conn.startIndFile({ direction: 'put', host: 'tso', hostFile: 'UP.BIN', ascii: false }, join(dir, 'up.bin'), (r) => results.push(r));
    await until(() => results.length === 2);
    expect(commands[1]).toBe('IND$FILE PUT UP.BIN');
    expect(results[1].ok).toBe(true);
    expect(results[1].bytes).toBe(6000);
    expect(Buffer.from(uploaded).equals(big)).toBe(true);
    conn.close();
  });
});

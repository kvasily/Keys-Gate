import { createServer, type AddressInfo, type Server as NetServer, type Socket } from 'node:net';
import { Server, type ServerChannel } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { textDecoder, textEncoder } from '../src/main/encoding';
import { authenticateMessage, md4, negotiateMessage, ntlmv2Responses, ntowfv2, parseChallenge, splitNtlmUser } from '../src/main/ntlm';
import { httpConnect } from '../src/main/proxyClient';
import { ScriptRun, type ScriptHost } from '../src/main/scriptRunner';
import { SshConnection, type ConnectionHost } from '../src/main/sshConnection';
import { TelnetConnection } from '../src/main/telnetConnection';
import { isDefaultEncoding } from '../src/shared/encodings';
import { splitArgs } from '../src/shared/productivity';
import { TelnetCodec } from '../src/shared/telnet';
import { newSession, type ConnectionStatus } from '../src/shared/types';
import { keyPair } from './helpers/keys';
import { pythonCandidates } from '../src/main/scriptRunner';
import { execFileSync } from 'node:child_process';

const closers: (() => void)[] = [];
afterEach(() => { while (closers.length) closers.pop()!(); });

function makeHost() {
  let output = Buffer.alloc(0);
  const statuses: ConnectionStatus[] = [];
  const host: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'accept-once',
    askCredentials: async (p) => p.prompts.map(() => 'pw'),
    decryptPassword: () => 'proxy-pass',
    onData: (_id, d) => { output = Buffer.concat([output, Buffer.from(d)]); },
    onStatus: (_id, s) => { statuses.push(s); },
  };
  const until = async (pred: () => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`timeout; output=${JSON.stringify(output.toString('latin1'))}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { host, statuses, out: () => output, text: () => output.toString('utf8'), until };
}

describe('character encodings', () => {
  it('treats UTF-8 spellings as the default', () => {
    expect(isDefaultEncoding(undefined)).toBe(true);
    expect(isDefaultEncoding('UTF-8')).toBe(true);
    expect(isDefaultEncoding('utf8')).toBe(true);
    expect(isDefaultEncoding('iso-8859-1')).toBe(false);
    expect(textDecoder('utf-8')).toBeNull();
    expect(textDecoder('no-such-charset')).toBeNull();
  });

  it('converts Latin-1, KOI8-R and Shift JIS both ways, including characters split across chunks', () => {
    expect([...textEncoder('iso-8859-1')('café')]).toEqual([0x63, 0x61, 0x66, 0xe9]);
    expect(Buffer.from(textDecoder('iso-8859-1')!(Uint8Array.of(0x63, 0x61, 0x66, 0xe9))).toString()).toBe('café');
    expect(Buffer.from(textDecoder('koi8-r')!(textEncoder('koi8-r')('привет'))).toString()).toBe('привет');
    const sjis = textEncoder('shift_jis')('日本語テキスト');
    const dec = textDecoder('shift_jis')!;
    const parts = [sjis.subarray(0, 3), sjis.subarray(3, 7), sjis.subarray(7)];
    expect(parts.map((p) => Buffer.from(dec(p)).toString()).join('')).toBe('日本語テキスト');
    expect(textEncoder('iso-8859-1')('a✓b').toString('latin1')).toBe('a?b');
    expect(textEncoder(undefined)('é').length).toBe(2);
  });

  it('sends typed text in the session encoding over SSH', async () => {
    const received: Buffer[] = [];
    const server = sshServer((stream) => {
      stream.write(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0d, 0x0a]));
      stream.on('data', (d: Buffer) => received.push(d));
    });
    const port = await server.ready;
    const h = makeHost();
    const s = newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['password'] });
    s.terminal.encoding = 'iso-8859-1';
    const conn = new SshConnection('c', s, h.host);
    conn.connect();
    await h.until(() => h.statuses.includes('connected'));
    conn.write('né');
    await h.until(() => Buffer.concat(received).length >= 2);
    expect([...Buffer.concat(received)]).toEqual([0x6e, 0xe9]);
    // The connection passes the host's bytes on as they are; the app decodes them for display.
    await h.until(() => h.out().includes(0xe9));
    conn.close();
  });
});

function sshServer(onShell: (stream: ServerChannel) => void) {
  const server = new Server({ hostKeys: [keyPair('ed25519').private] }, (client) => {
    client.on('authentication', (ctx) => (ctx.method === 'password' ? ctx.accept() : ctx.reject(['password'])))
      .on('ready', () => client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acc) => acc?.());
        session.on('shell', (acc) => onShell(acc()));
      }))
      .on('error', () => {});
  });
  closers.push(() => server.close());
  const ready = new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  return { ready };
}

describe('connection trace', () => {
  it('shows the SSH handshake and login steps, then stops once the shell is open', async () => {
    const server = sshServer((stream) => { stream.write('READY\r\n'); stream.on('data', (d: Buffer) => stream.write(d)); });
    const port = await server.ready;
    const h = makeHost();
    const s = newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['password'] });
    s.trace = true;
    const conn = new SshConnection('c', s, h.host);
    conn.connect();
    await h.until(() => h.text().includes('READY'));
    const text = h.text();
    expect(text).toMatch(/\[trace\] .*Remote ident/);
    expect(text).toMatch(/\[trace\] .*KEXINIT/);
    expect(text).toMatch(/\[trace\] .*USERAUTH_REQUEST \(password\)/);
    expect(text).toContain('Shell open; trace ends here.');
    expect(text).not.toContain('pw'); // the password itself never appears
    const before = text.length;
    conn.write('hello');
    await h.until(() => h.text().includes('hello'));
    expect(h.text().slice(before)).not.toContain('[trace]');
    conn.close();
  });

  it('is off by default', async () => {
    const server = sshServer((stream) => stream.write('READY\r\n'));
    const port = await server.ready;
    const h = makeHost();
    const conn = new SshConnection('c', newSession({ id: 's', host: '127.0.0.1', port, username: 'u', authMethods: ['password'] }), h.host);
    conn.connect();
    await h.until(() => h.text().includes('READY'));
    expect(h.text()).not.toContain('[trace]');
    conn.close();
  });

  it('names Telnet option negotiation', async () => {
    const lines: string[] = [];
    const codec = new TelnetCodec({ terminalType: 'xterm', cols: 80, rows: 24, trace: (l) => lines.push(l) });
    codec.start();
    codec.receive(Uint8Array.of(255, 253, 31, 255, 251, 1, 255, 253, 99, 255, 250, 24, 1, 255, 240));
    expect(lines).toEqual([
      'SENT WILL TERMINAL-TYPE', 'SENT WILL NAWS', 'SENT DO SUPPRESS-GO-AHEAD', 'SENT DO ECHO',
      'RCVD DO NAWS', 'SENT SB NAWS 80x24', 'RCVD WILL ECHO', 'RCVD DO 99', 'SENT WONT 99',
      'RCVD SB TERMINAL-TYPE SEND, SENT IS XTERM',
    ]);
  });

  it('traces a real Telnet connection and sends text in its encoding', async () => {
    const got: Buffer[] = [];
    const srv = createServer((sock) => {
      sock.write(Buffer.from([255, 251, 1, 0x68, 0x69, 0xe9]));
      sock.on('data', (d: Buffer) => got.push(d));
    });
    closers.push(() => srv.close());
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const h = makeHost();
    const s = newSession({ id: 't', protocol: 'telnet', host: '127.0.0.1', port: (srv.address() as AddressInfo).port });
    s.trace = true;
    s.terminal.encoding = 'windows-1252';
    const conn = new TelnetConnection('t', s, h.host);
    conn.connect();
    await h.until(() => h.text().includes('RCVD WILL ECHO'));
    conn.write('€');
    await h.until(() => Buffer.concat(got).includes(0x80));
    conn.close();
  });
});

describe('script arguments', () => {
  it('splits arguments like a command line', () => {
    expect(splitArgs(undefined)).toEqual([]);
    expect(splitArgs('  a  b ')).toEqual(['a', 'b']);
    expect(splitArgs('backup "Site A" \'x y\' ""')).toEqual(['backup', 'Site A', 'x y', '']);
    expect(splitArgs('say "a \\"quoted\\" word"')).toEqual(['say', 'a "quoted" word']);
    expect(splitArgs('C:\\path\\file.txt')).toEqual(['C:\\path\\file.txt']);
  });
});

function runScript(name: string, code: string, extra: Partial<ScriptHost>, args: string[]) {
  const logs: string[] = [];
  const finished = new Promise<string | undefined>((resolve) => {
    new ScriptRun(name, code, { name: 'web', host: 'h', protocol: 'ssh2', username: 'u' }, {
      send: () => true, prompt: async () => null, log: (l) => logs.push(l), done: (e) => resolve(e), ...extra,
    }, 'home', undefined, args);
  });
  return { logs, finished };
}

const python = pythonCandidates().find((p) => { try { execFileSync(p, p === 'py' ? ['-3', '--version'] : ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } });

describe('script dialogs', () => {
  const dialogs = () => {
    const calls: unknown[] = [];
    const host: Partial<ScriptHost> = {
      messageBox: async (m, t) => { calls.push(['box', m, t]); },
      confirm: async (m, t) => { calls.push(['confirm', m, t]); return m.includes('yes'); },
      chooseFile: async (o) => { calls.push(['file', o]); return o.save ? '/tmp/out.txt' : null; },
    };
    return { calls, host };
  };

  it('gives JavaScript scripts arguments, message boxes, questions and file pickers', async () => {
    const d = dialogs();
    const r = runScript('t.js', `
      skrt.log(skrt.args.join('|'));
      await skrt.messageBox('Done', { title: 'Backup' });
      skrt.log(await skrt.confirm('say yes'), await skrt.confirm('nope'));
      skrt.log(await skrt.chooseFile({ save: true, extensions: ['.txt'], title: 'Save as' }));
      skrt.log(await skrt.chooseFile({ folder: true }));
    `, d.host, ['one', 'two words']);
    expect(await r.finished).toBeUndefined();
    expect(r.logs).toEqual(['one|two words', 'true false', '/tmp/out.txt', 'null']);
    expect(d.calls).toEqual([
      ['box', 'Done', 'Backup'], ['confirm', 'say yes', 't.js'], ['confirm', 'nope', 't.js'],
      ['file', { title: 'Save as', save: true, folder: false, defaultPath: undefined, extensions: ['txt'] }],
      ['file', { title: undefined, save: false, folder: true, defaultPath: undefined, extensions: undefined }],
    ]);
  });

  it.skipIf(!python)('gives Python scripts the same', async () => {
    const d = dialogs();
    const r = runScript('t.py', [
      'import skrt',
      'print("|".join(skrt.args))',
      'skrt.message_box("Done", title="Backup")',
      'print(skrt.confirm("say yes"), skrt.confirm("nope"))',
      'print(skrt.choose_file(save=True, extensions=["csv"]))',
      'print(skrt.chooseFile(folder=True))',
    ].join('\n'), d.host, ['a', 'b c']);
    expect(await r.finished).toBeUndefined();
    expect(r.logs).toEqual(['a|b c', 'True False', '/tmp/out.txt', 'None']);
    expect(d.calls[0]).toEqual(['box', 'Done', 'Backup']);
    expect(d.calls[3]).toEqual(['file', { title: undefined, save: true, folder: false, defaultPath: undefined, extensions: ['csv'] }]);
  });

  it('fails clearly where dialogs are not available', async () => {
    const r = runScript('t.js', `await skrt.confirm('x')`, {}, []);
    expect(await r.finished).toBe('Questions are not available here.');
  });
});

describe('NTLM', () => {
  // Test vectors from the published NTLM specification (MS-NLMP 4.2.4).
  it('matches the specification vectors', () => {
    expect(md4(Buffer.from('abc')).toString('hex')).toBe('a448017aaf21d8525fc10ae87aa6729d');
    expect(md4(Buffer.from('Password', 'utf16le')).toString('hex')).toBe('a4f49c406510bdcab6824ee7c30fd852');
    const key = ntowfv2('Password', 'User', 'Domain');
    expect(key.toString('hex')).toBe('0c868a403bfd7a93a3001ef22ef02e3f');
    const av = Buffer.concat([Buffer.from([2, 0, 12, 0]), Buffer.from('Domain', 'utf16le'), Buffer.from([1, 0, 12, 0]), Buffer.from('Server', 'utf16le'), Buffer.alloc(4)]);
    const r = ntlmv2Responses(key, { flags: 0, serverChallenge: Buffer.from('0123456789abcdef', 'hex'), targetInfo: av }, Buffer.alloc(8, 0xaa), Buffer.alloc(8));
    expect(r.nt.subarray(0, 16).toString('hex')).toBe('68cd0ab851e51c96aabc927bebef6a1c');
    expect(r.lm.toString('hex')).toBe('86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
    expect(splitNtlmUser('CORP\\alice')).toEqual({ domain: 'CORP', user: 'alice' });
    expect(splitNtlmUser('alice')).toEqual({ domain: '', user: 'alice' });
  });
});

/** A small HTTP proxy that asks for a login. mode: ntlm (keeps the connection), basic, or close (closes after the first 407). */
async function loginProxy(mode: 'ntlm' | 'negotiate' | 'basic' | 'close', target: number) {
  const seen: string[] = [];
  const challenge = Buffer.from('0123456789abcdef', 'hex');
  const ts = Buffer.from('0090d336b734c301', 'hex');
  const av = Buffer.concat([Buffer.from([2, 0, 8, 0]), Buffer.from('CORP', 'utf16le'), Buffer.from([7, 0, 8, 0]), ts, Buffer.alloc(4)]);
  const type2 = Buffer.alloc(48);
  Buffer.from('NTLMSSP\0', 'latin1').copy(type2);
  type2.writeUInt32LE(2, 8);
  type2.writeUInt32LE(0xa2898205, 20);
  challenge.copy(type2, 24);
  type2.writeUInt16LE(av.length, 40); type2.writeUInt16LE(av.length, 42); type2.writeUInt32LE(48, 44);
  const type2b64 = Buffer.concat([type2, av]).toString('base64');
  const scheme = mode === 'negotiate' ? 'Negotiate' : 'NTLM';
  const verify = (b64: string): boolean => {
    const m = Buffer.from(b64, 'base64');
    const field = (i: number) => { const at = 12 + i * 8; return m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at)); };
    const nt = field(1);
    const domain = field(2).toString('utf16le');
    const user = field(3).toString('utf16le');
    const key = ntowfv2('s3cret', user, domain);
    const blob = nt.subarray(16);
    const proof = ntlmv2Responses(key, { flags: 0, serverChallenge: challenge, targetInfo: av, timestamp: ts }, blob.subarray(16, 24), blob.subarray(8, 16));
    return user === 'alice' && domain === 'CORP' && proof.nt.equals(nt) && field(0).equals(Buffer.alloc(24));
  };
  const srv: NetServer = createServer((sock: Socket) => {
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString('latin1');
      let i: number;
      while ((i = buf.indexOf('\r\n\r\n')) >= 0) {
        const head = buf.slice(0, i);
        buf = buf.slice(i + 4);
        const auth = /Proxy-Authorization: (\S+) ?(\S*)/i.exec(head);
        seen.push(auth ? auth[1] : 'none');
        const deny = (h: string, close = false) => sock.write(`HTTP/1.1 407 Login\r\n${h}Content-Length: 5\r\n${close ? 'Connection: close\r\n' : ''}\r\ndeny!`, () => { if (close) sock.end(); });
        if (mode === 'basic' || mode === 'close') {
          if (!auth) { deny('Proxy-Authenticate: Basic realm="corp"\r\n', mode === 'close'); continue; }
          if (auth[1] === 'Basic' && Buffer.from(auth[2], 'base64').toString() === 'alice:s3cret') return tunnel(sock);
          deny('Proxy-Authenticate: Basic realm="corp"\r\n');
          continue;
        }
        if (!auth) { deny(`Proxy-Authenticate: ${scheme}\r\nProxy-Authenticate: Basic realm="corp"\r\n`); continue; }
        const msg = Buffer.from(auth[2], 'base64');
        if (auth[1] === scheme && msg.readUInt32LE(8) === 1) { deny(`Proxy-Authenticate: ${scheme} ${type2b64}\r\n`); continue; }
        if (auth[1] === scheme && msg.readUInt32LE(8) === 3 && verify(auth[2])) return tunnel(sock);
        deny(`Proxy-Authenticate: ${scheme}\r\n`);
      }
    };
    const tunnel = (s: Socket) => {
      s.off('data', onData);
      s.write('HTTP/1.1 200 Connection established\r\n\r\n');
      const up = createConnectionTo(target);
      s.pipe(up).pipe(s);
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  });
  closers.push(() => srv.close());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return { port: (srv.address() as AddressInfo).port, seen };
}

import { connect as netConnect } from 'node:net';
function createConnectionTo(port: number): Socket {
  return netConnect(port, '127.0.0.1');
}

async function echoServer(): Promise<number> {
  const srv = createServer((s) => s.pipe(s));
  closers.push(() => srv.close());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  return (srv.address() as AddressInfo).port;
}

async function throughProxy(mode: 'ntlm' | 'negotiate' | 'basic' | 'close', user: string, password: string) {
  const echo = await echoServer();
  const proxy = await loginProxy(mode, echo);
  const open = () => new Promise<Socket>((resolve, reject) => { const s = netConnect(proxy.port, '127.0.0.1', () => resolve(s)); s.on('error', reject); });
  const sock = await httpConnect(await open(), { host: '127.0.0.1', port: echo, username: user, password }, open);
  const reply = await new Promise<string>((resolve) => { sock.once('data', (d) => resolve(d.toString())); sock.write('ping'); });
  (sock as Socket).destroy();
  return { reply, seen: proxy.seen };
}

describe('HTTP proxy login', () => {
  it('logs in to an NTLM proxy without sending the password first', async () => {
    const r = await throughProxy('ntlm', 'CORP\\alice', 's3cret');
    expect(r.reply).toBe('ping');
    expect(r.seen).toEqual(['none', 'NTLM', 'NTLM']);
  });

  it('uses NTLM when the proxy offers Negotiate', async () => {
    const r = await throughProxy('negotiate', 'CORP\\alice', 's3cret');
    expect(r.reply).toBe('ping');
    expect(r.seen).toEqual(['none', 'Negotiate', 'Negotiate']);
  });

  it('reports a wrong NTLM password', async () => {
    await expect(throughProxy('ntlm', 'CORP\\alice', 'wrong')).rejects.toThrow(/rejected the username or password/);
  });

  it('uses Basic when that is all the proxy offers, reconnecting if it closed the connection', async () => {
    expect((await throughProxy('basic', 'alice', 's3cret')).seen).toEqual(['none', 'Basic']);
    expect((await throughProxy('close', 'alice', 's3cret')).reply).toBe('ping');
  });

  it('builds messages the proxy can parse', () => {
    const t1 = Buffer.from(negotiateMessage(), 'base64');
    expect(t1.subarray(0, 8).toString('latin1')).toBe('NTLMSSP\0');
    expect(t1.readUInt32LE(8)).toBe(1);
    expect(() => parseChallenge(Buffer.from('nonsense').toString('base64'))).toThrow(/invalid NTLM challenge/);
    const ch = Buffer.alloc(48);
    Buffer.from('NTLMSSP\0', 'latin1').copy(ch);
    ch.writeUInt32LE(2, 8);
    expect(Buffer.from(authenticateMessage(ch.toString('base64'), 'D\\u', 'p'), 'base64').readUInt32LE(8)).toBe(3);
  });
});

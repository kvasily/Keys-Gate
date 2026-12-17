// Packet Tracer connection: the PTMP client pieces, and a whole session against a fake
// Packet Tracer that speaks the protocol on a local port.
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectionHost } from '../src/main/connection';
import { createConnection } from '../src/main/connectionFactory';
import { Cursor, FrameReader, MSG, PtmpClient, T, authDigest, encodeFrame, keysToChars, versionField } from '../src/main/ptmp';
import { LineRenderer, packetTracerDevices, packetTracerRename } from '../src/main/packetTracerConnection';
import { PT_FOLDER_ID, cleanDeviceName, findRenames, groupDevices, syncPtFolder } from '../src/shared/packetTracer';
import { emptyTree, findNode, listSessions, moveNode, addFolder } from '../src/shared/tree';
import { PairingStore, findPacketTracer, installAt, manifestXml } from '../src/main/packetTracerPairing';
import { newSession, type ConnectionStatus } from '../src/shared/types';

const fields = (body: Buffer) => body.toString('utf8').split('\0').slice(0, -1);

describe('PTMP framing', () => {
  it('encodes length-prefixed NUL-terminated fields', () => {
    const f = encodeFrame([MSG.CALL, 1, 'network', true]);
    expect(f.toString('latin1')).toBe('19\x00100\x001\x00network\x00true\x00');
  });

  it('splits frames across and within chunks', () => {
    const r = new FrameReader();
    const a = encodeFrame(['6']);
    const b = encodeFrame(['102', '7', '9', 'R1']);
    const both = Buffer.concat([a, b]);
    expect(r.push(both.subarray(0, 3))).toEqual([]);
    const out = r.push(both.subarray(3));
    expect(out.map(fields)).toEqual([['6'], ['102', '7', '9', 'R1']]);
  });

  it('refuses garbage headers', () => {
    expect(() => new FrameReader().push(Buffer.from('SSH-2.0-OpenSSH\r\n'))).toThrow(/malformed/);
  });

  it('reads typed values, vectors and pairs', () => {
    const body = Buffer.from(['4', '42', '2', 'true', '15', '9', '2', 'a', 'b', '14', '9', 'x', '4', '5', '9', 'Router(config)#'].map((s) => s + '\0').join(''));
    const c = new Cursor(body);
    expect(c.value()).toBe(42);
    expect(c.value()).toBe(true);
    expect(c.value()).toEqual(['a', 'b']);
    expect(c.value()).toEqual(['x', 5]);
    expect(c.value()).toBe('Router(config)#');
    expect(c.done).toBe(true);
  });

  it('signs in with uppercase MD5 of challenge + key', () => {
    expect(authDigest('abc', 'def')).toBe('E80B5017098950FC58AAD83C8C14978E');
  });

  it('sends Packet Tracer 9.0.1 its own build in the negotiation', () => {
    expect(versionField()).toBe('');
    expect(versionField('9.0.1')).toBe(':PTVER9.0.1.0858');
    expect(versionField('8.2.2')).toBe(':PTVER8.2.2.0000');
  });
});

describe('keyboard and screen', () => {
  it('turns typed keys into enterChar arguments', () => {
    expect(keysToChars('sh\r')).toEqual([[115, 0], [104, 0], [13, 0]]);
    expect(keysToChars('\x1b[A\x1b[D\x1bOC')).toEqual([[0, 3], [0, 2], [0, 1]]);
    expect(keysToChars('\x7f\t\x1b[3~\x03é')).toEqual([[8, 0], [9, 0], [3, 0], [63, 0]]);
  });

  it('draws output, cursor moves and erases', () => {
    const r = new LineRenderer();
    expect(r.output('R1#', 0)).toBe('R1#');
    expect(r.cursor(2)).toBe('\x1b[2D');
    expect(r.output('x', 2)).toBe('\x1b[1@x');
    expect(r.backspace(2)).toBe('\b\x1b[P');
    expect(r.output('a\nb', 0)).toBe('\x1b[2Ca\r\nb');
    expect(r.deleteLine()).toBe('\x1b[2K\r');
  });
});

describe('pairing', () => {
  it('finds the newest Packet Tracer with its meta tool', () => {
    const dirs = ['Cisco Packet Tracer 8.2.2', 'Cisco Packet Tracer 9.0.1', 'Other'];
    const found = findPacketTracer({ ProgramFiles: 'C:\\Program Files' }, 'win32',
      (p) => /(9\.0\.1|8\.2\.2).bin.meta\.exe$/.test(String(p)), () => dirs);
    expect(found.map((f) => f.version)).toEqual(['9.0.1', '8.2.2']);
    expect(found[0].meta).toMatch(/9\.0\.1.bin.meta\.exe$/);
  });

  it('writes an app manifest with the key and the privileges the terminal needs', () => {
    const xml = manifestXml({ appId: 'net.keysgate.terminal', key: 'k<&>', ptVersion: '9.0.1', appVersion: '1.0.21', executable: 'C:\\KG\\Key’s Gate.exe' });
    expect(xml).toContain('<ID>net.keysgate.terminal</ID>');
    expect(xml).toContain('k&lt;&amp;&gt;');
    expect(xml).toMatch(/GET_NETWORK_INFO[\s\S]*CHANGE_NETWORK_INFO/);
  });

  it('keeps only the encrypted key on disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-pt-'));
    try {
      const store = new PairingStore(join(dir, 'pt.json'));
      store.save({ appId: 'a', encryptedKey: 'ENC', ptaPath: 'x.pta', ptVersion: '9.0.1', pairedAt: '2026-12-17' });
      expect(new PairingStore(join(dir, 'pt.json')).load()?.encryptedKey).toBe('ENC');
      expect(readFileSync(join(dir, 'pt.json'), 'utf8')).not.toContain('secret');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ---------- a fake Packet Tracer ----------

const KEY = 'pairing-key';
const LINE = '{line-r1}';

interface Fake { devices: { name: string; model: string; type: number; id: string; line: string }[]; port: number; typed: [number, number][]; subs: string[]; sock: () => Socket | null; send: (f: (string | number | boolean)[]) => void }

let server: Server | null = null;
afterEach(() => { server?.close(); server = null; });

function fakePacketTracer(opts: { acceptKey?: string; deviceIds?: boolean } = {}): Promise<Fake> {
  const typed: [number, number][] = [];
  const subs: string[] = [];
  let current: Socket | null = null;
  const devices = [{ name: 'R1', model: '2911', type: 0, id: '{dev-r1}', line: LINE }, { name: 'PC0', model: 'PC-PT', type: 8, id: '{dev-pc0}', line: '{line-pc0}' }];
  const send = (f: (string | number | boolean)[]) => current?.write(encodeFrame(f));
  return new Promise((resolve) => {
    server = createServer((s) => {
      current = s;
      const reader = new FrameReader();
      s.on('data', (chunk: Buffer) => {
        for (const body of reader.push(chunk)) {
          const f = fields(body);
          const type = Number(f[0]);
          if (type === MSG.NEGOTIATE) send([MSG.NEGOTIATED, 'PTMP', 1, '{server}', 1, 1, 1, 4, '20261217000000', 0, ':PTVER9.0.1.0858']);
          else if (type === MSG.AUTH_REQUEST) send(f[1] === 'net.keysgate.terminal' ? [MSG.AUTH_CHALLENGE, 'CHALLENGE'] : [MSG.DISCONNECT, 'unknown app']);
          else if (type === MSG.AUTH_RESPONSE) send([MSG.AUTH_STATUS, f[2] === authDigest('CHALLENGE', opts.acceptKey ?? KEY) ? 'true' : 'false']);
          else if (type === MSG.SUBSCRIBE) subs.push(`${f[2]} ${f[3]} ${f[4]}`);
          else if (type === MSG.CALL) {
            const id = f[1];
            const chain = f.slice(2);
            const names = chain.filter((x, i) => /^[a-z]/i.test(x) && (i === 0 || chain[i - 1] === '0'));
            const ret = (code: number, v: string | number) => send([MSG.CALL_RESULT, id, code, v]);
            const err = () => send([MSG.CALL_ERROR, id, 'no such method', names[names.length - 1] ?? '']);
            const last = names[names.length - 1];
            if (last === 'getDeviceCount') { ret(T.INT, devices.length); continue; }
            // network > getDeviceAt(i) | getDevice(name) > ...
            const d = names[1] === 'getDeviceAt' ? devices[Number(chain[4])] : names[1] === 'getDevice' ? devices.find((x) => x.name === chain[4]) : undefined;
            if (!d) { err(); continue; }
            const onLine = names.includes('getCommandLine') || names.includes('getCommandPrompt');
            if (last === 'getName') ret(T.QSTRING, d.name);
            else if (last === 'getModel') ret(T.QSTRING, d.model);
            else if (last === 'getType') ret(T.INT, d.type);
            else if (last === 'setName') { d.name = chain[chain.indexOf('setName') + 2]; ret(T.VOID, ''); }
            else if (last === 'getObjectUuid') { if (onLine) ret(T.UUID, d.line); else if (opts.deviceIds) ret(T.UUID, d.id); else err(); }
            else if (last === 'getPrompt') ret(T.QSTRING, `${d.name}>`);
            else if (last === 'getCommandInput') ret(T.QSTRING, '');
            else if (last === 'enterChar') {
              const i = chain.indexOf('enterChar');
              typed.push([Number(chain[i + 2]), Number(chain[i + 4])]);
              send([MSG.CALL_RESULT, id, T.VOID]);
              if (Number(chain[i + 2]) >= 32) send([MSG.EVENT, 'event', 'TerminalLine', d.line, 'outputWritten', T.QSTRING, String.fromCharCode(Number(chain[i + 2])), T.BOOL, 'false', T.INT, 0, T.VOID]);
            } else err();
          }
        }
      });
    }).listen(0, '127.0.0.1', () => resolve({ devices, port: (server!.address() as AddressInfo).port, typed, subs, sock: () => current, send }));
  });
}

function makeHost(key: string | null = KEY) {
  const statuses: ConnectionStatus[] = [];
  const messages: string[] = [];
  let output = '';
  const host: ConnectionHost = {
    knownHosts: () => ({}),
    trustHostKey: () => {},
    askHostKey: async () => 'reject',
    askCredentials: async () => null,
    decryptPassword: () => null,
    onData: (_id, d) => { output += Buffer.from(d).toString('utf8'); },
    onStatus: (_id, s, m) => { statuses.push(s); messages.push(m ?? ''); },
    packetTracerCredentials: () => (key ? { appId: 'net.keysgate.terminal', key, ptVersion: '9.0.1' } : null),
  };
  const until = (pred: () => boolean, what = '') =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => { clearInterval(i); reject(new Error(`timeout ${what}; statuses=${statuses} messages=${messages} output=${JSON.stringify(output)}`)); }, 3000);
      const i = setInterval(() => { if (pred()) { clearTimeout(t); clearInterval(i); resolve(); } }, 10);
    });
  return { host, statuses, messages, out: () => output, until };
}

const ptSession = (port: number, device = 'R1') => newSession({ id: 's', protocol: 'packettracer', host: '127.0.0.1', port, packetTracer: { device } });

describe('PacketTracerConnection against a fake Packet Tracer', () => {
  it('signs in, opens the device line, types and shows output', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    const conn = createConnection('c1', ptSession(pt.port), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.out().includes('R1>'), 'prompt');
    expect(h.statuses).toContain('connected');
    expect(h.messages.join('\n')).toMatch(/R1 \(2911\) in Packet Tracer 9\.0\.1/);
    expect(pt.subs).toEqual([`${LINE} outputWritten true`, `${LINE} cursorPositionChanged true`, `${LINE} directiveSent true`]);
    conn.write('en\r');
    await h.until(() => pt.typed.length === 3, 'keys');
    expect(pt.typed).toEqual([[101, 0], [110, 0], [13, 0]]);
    await h.until(() => h.out().endsWith('en'), 'echo');
    conn.close();
    await h.until(() => pt.subs.includes(`${LINE} outputWritten false`), 'unsubscribe');
  });

  it('ignores events for other lines', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    const conn = createConnection('c2', ptSession(pt.port), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.out().includes('R1>'), 'prompt');
    pt.send([MSG.EVENT, 'event', 'TerminalLine', '{other}', 'outputWritten', T.QSTRING, 'NOPE', T.BOOL, 'false', T.INT, 0, T.VOID]);
    pt.send([MSG.EVENT, 'event', 'TerminalLine', LINE, 'outputWritten', T.QSTRING, '\nok', T.BOOL, 'false', T.INT, 0, T.VOID]);
    await h.until(() => h.out().includes('ok'), 'event');
    expect(h.out()).not.toContain('NOPE');
    conn.close();
  });

  it('names the devices when the one asked for is missing', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    createConnection('c3', ptSession(pt.port, 'R9'), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => h.statuses.includes('disconnected') || h.statuses.includes('error'), 'failure');
    expect(h.messages.join('\n')).toMatch(/no device named “R9”.*PC0, R1/);
  });

  it('explains a refused sign-in and an unpaired app', async () => {
    const pt = await fakePacketTracer({ acceptKey: 'other' });
    const h = makeHost();
    createConnection('c4', ptSession(pt.port), h.host, { cols: 80, rows: 24 }).connect();
    await h.until(() => /turned down the sign-in/.test(h.messages.join('\n')), 'refused');
    const h2 = makeHost(null);
    createConnection('c5', ptSession(pt.port), h2.host, { cols: 80, rows: 24 }).connect();
    await h2.until(() => /not paired/.test(h2.messages.join('\n')), 'unpaired');
  });

  it('lists devices for the picker', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    const list = await packetTracerDevices(ptSession(pt.port), h.host, { appId: 'net.keysgate.terminal', key: KEY });
    // Without a device id, the terminal line's id stands in.
    expect(list).toEqual([{ name: 'PC0', model: 'PC-PT', type: 8, id: '{line-pc0}' }, { name: 'R1', model: '2911', type: 0, id: LINE }]);
    const pt2 = await fakePacketTracer({ deviceIds: true });
    expect((await packetTracerDevices(ptSession(pt2.port), h.host, { appId: 'net.keysgate.terminal', key: KEY })).map((d) => d.id)).toEqual(['{dev-pc0}', '{dev-r1}']);
  });

  it('answers keep-alives and rejects calls with the error text', async () => {
    const pt = await fakePacketTracer();
    const { createConnection: connect } = await import('node:net');
    const sock = connect(pt.port, '127.0.0.1');
    await new Promise((r) => sock.once('connect', r));
    const c = new PtmpClient(sock, 2000);
    await c.signIn({ appId: 'net.keysgate.terminal', key: KEY });
    await expect(c.call('network', 'bogus')).rejects.toThrow(/no such method: bogus/);
    const got = new Promise<string[]>((resolve) => pt.sock()!.once('data', (d: Buffer) => resolve(new FrameReader().push(d).map(fields)[0])));
    pt.send([MSG.KEEP_ALIVE]);
    expect(await got).toEqual(['6']);
    c.close();
  });

  it('renames a device and refuses names already taken', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    const cred = { appId: 'net.keysgate.terminal', key: KEY };
    expect(await packetTracerRename(ptSession(pt.port), h.host, cred, 'R1', 'Core1')).toBe('Core1');
    expect(pt.devices[0].name).toBe('Core1');
    await expect(packetTracerRename(ptSession(pt.port), h.host, cred, 'Core1', 'PC0')).rejects.toThrow(/already has a device named “PC0”/);
    await expect(packetTracerRename(ptSession(pt.port), h.host, cred, 'R9', 'X')).rejects.toThrow(/no device named “R9”/);
  });

  it('keeps typing into a device renamed in Packet Tracer', async () => {
    const pt = await fakePacketTracer();
    const h = makeHost();
    const conn = createConnection('c6', ptSession(pt.port), h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.out().includes('R1>'), 'prompt');
    pt.devices[0].name = 'Edge';
    conn.write('a');
    await h.until(() => pt.typed.length === 1, 'key after rename');
    expect(pt.typed).toEqual([[97, 0]]);
    conn.close();
  });

  it('finds a saved device by its id after a rename while closed', async () => {
    const pt = await fakePacketTracer({ deviceIds: true });
    pt.devices[0].name = 'Core1';
    const h = makeHost();
    const s = newSession({ id: 's', protocol: 'packettracer', host: '127.0.0.1', port: pt.port, packetTracer: { device: 'R1', id: '{dev-r1}' } });
    const conn = createConnection('c7', s, h.host, { cols: 80, rows: 24 });
    conn.connect();
    await h.until(() => h.out().includes('Core1>'), 'prompt by id');
    conn.close();
  });
});

describe('device list helpers', () => {
  const dev = (name: string, type = 0, id = '', model = '2911') => ({ name, model, type, id });

  it('groups devices by kind and leaves out those without a command line', () => {
    const g = groupDevices([dev('PC0', 8), dev('R1', 0), dev('SW1', 1, '', '2960'), dev('Cloud', 40)]);
    expect(g.map((x) => [x.label, x.devices.map((d) => d.name)])).toEqual([['Routers', ['R1']], ['Switches', ['SW1']], ['PCs and servers', ['PC0']]]);
  });

  it('spots renames by id', () => {
    expect(findRenames([dev('R1', 0, 'a'), dev('R2', 0, 'b')], [dev('Core', 0, 'a'), dev('R2', 0, 'b')])).toEqual([{ from: 'R1', to: 'Core', id: 'a' }]);
    expect(findRenames([dev('R1', 0, 'a')], [dev('R1', 0, 'a')])).toEqual([]);
  });

  it('spots a rename without ids only when it is unambiguous', () => {
    expect(findRenames([dev('R1'), dev('SW1', 1)], [dev('Edge'), dev('SW1', 1)])).toEqual([{ from: 'R1', to: 'Edge', id: '' }]);
    expect(findRenames([dev('R1'), dev('R2')], [dev('A'), dev('B')])).toEqual([]);
    expect(findRenames([dev('R1')], [dev('PC9', 8)])).toEqual([]);
  });

  it('cleans device names', () => {
    expect(cleanDeviceName('  Core 1\n')).toBe('Core 1');
    expect(cleanDeviceName('   ')).toBeNull();
    expect(cleanDeviceName('x'.repeat(65))).toBeNull();
  });
});

describe('the Packet Tracer folder in the session manager', () => {
  const dev = (name: string, type = 0, id = '') => ({ name, model: 'm', type, id });
  let n = 0;
  const make = (d: { name: string; id: string }) => newSession({ id: `s${++n}`, protocol: 'packettracer', name: d.name, host: '127.0.0.1', port: 39000, packetTracer: { device: d.name, id: d.id || undefined } });
  const names = (tree: ReturnType<typeof emptyTree>) => {
    const f = findNode(tree.root, PT_FOLDER_ID)?.node;
    return f && f.type === 'folder' ? listSessions(f).map((s) => s.name) : null;
  };

  it('creates the folder with a session per device that has a command line', () => {
    const tree = emptyTree();
    expect(syncPtFolder(tree, [dev('R1', 0, 'a'), dev('SW1', 1, 'b'), dev('Cloud0', 40, 'c')], make)).toEqual({ changed: true, created: true });
    expect(names(tree)).toEqual(['R1', 'SW1']);
    expect(syncPtFolder(tree, [dev('R1', 0, 'a'), dev('SW1', 1, 'b')], make)).toEqual({ changed: false, created: false });
  });

  it('follows renames, adds new devices and drops gone ones, keeping session settings', () => {
    const tree = emptyTree();
    syncPtFolder(tree, [dev('R1', 0, 'a'), dev('SW1', 1, 'b')], make);
    const r1 = listSessions(tree.root).find((s) => s.name === 'R1')!;
    r1.description = 'my notes';
    syncPtFolder(tree, [dev('Core', 0, 'a'), dev('PC0', 8, 'c')], make);
    expect(names(tree)).toEqual(['Core', 'PC0']);
    const core = listSessions(tree.root).find((s) => s.name === 'Core')!;
    expect(core.id).toBe(r1.id);
    expect(core.description).toBe('my notes');
    expect(core.packetTracer).toEqual({ device: 'Core', id: 'a' });
  });

  it('leaves sessions the user moved elsewhere alone, and finds the folder after a rename', () => {
    const tree = emptyTree();
    syncPtFolder(tree, [dev('R1', 0, 'a')], make);
    const mine = addFolder(tree, tree.root.id, 'f1', 'Mine');
    moveNode(tree, listSessions(tree.root)[0].id, mine.id);
    const folder = findNode(tree.root, PT_FOLDER_ID)!.node as { name: string };
    folder.name = 'Lab devices';
    syncPtFolder(tree, [dev('SW9', 1, 'z')], make);
    expect(listSessions(mine).map((s) => s.name)).toEqual(['R1']);
    expect(names(tree)).toEqual(['SW9']);
  });
});

describe('finding Packet Tracer on macOS', () => {
  // A tiny file tree: directories map to their entries, files are listed with null.
  const tree = (files: string[]) => {
    const dirs = new Map<string, Set<string>>();
    for (const f of files) {
      const parts = f.split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        const dir = '/' + parts.slice(0, i).join('/');
        if (!dirs.has(dir)) dirs.set(dir, new Set());
        dirs.get(dir)!.add(parts[i]);
      }
    }
    const norm = (p: string) => p.replace(/\/+$/, '') || '/';
    return {
      exists: (p: string) => files.includes(norm(String(p))) || dirs.has(norm(String(p))),
      list: (d: string) => { const e = dirs.get(norm(d)); if (!e) throw new Error('ENOTDIR'); return [...e]; },
    };
  };

  it('finds the app inside a versioned folder in /Applications', () => {
    const t = tree(['/Applications/Cisco Packet Tracer 9.0.1/Cisco Packet Tracer 9.0.app/Contents/MacOS/meta', '/Applications/Safari.app/Contents/MacOS/Safari']);
    const found = findPacketTracer({ HOME: '/Users/a' }, 'darwin', t.exists, t.list);
    expect(found).toHaveLength(1);
    expect(found[0].version).toBe('9.0.1');
    expect(found[0].meta).toBe('/Applications/Cisco Packet Tracer 9.0.1/Cisco Packet Tracer 9.0.app/Contents/MacOS/meta');
  });

  it('finds Contents/extensions/meta in a versioned app inside a versioned folder (Packet Tracer 9.0.1 on macOS)', () => {
    const app = '/Applications/Cisco Packet Tracer 9.0.1/Cisco Packet Tracer 9.0.1.app/Contents';
    const t = tree([`${app}/extensions/meta`, `${app}/Frameworks/QtQmlMeta.framework/QtQmlMeta`, `${app}/templates/Metal Sensor.ptd`, `${app}/MacOS/PacketTracer`]);
    const found = findPacketTracer({ HOME: '/Users/a' }, 'darwin', t.exists, t.list);
    expect(found.map((f) => [f.version, f.meta])).toEqual([['9.0.1', `${app}/extensions/meta`]]);
    expect(installAt('/Applications/Cisco Packet Tracer 9.0.1', 'darwin', t.exists, t.list)?.meta).toBe(`${app}/extensions/meta`);
  });

  it('finds Packet Tracer apps under any name, nested a level deeper, or only known to Spotlight', () => {
    const t = tree([
      '/Applications/Networking/PT/Packet Tracer Beta.app/Contents/Resources/x/y/z/meta',
      '/Volumes/Ext/Apps/Cisco Packet Tracer 8.2.2.app/Contents/extensions/meta',
      '/Applications/Other.app/Contents/extensions/meta',
    ]);
    const found = findPacketTracer({}, 'darwin', t.exists, t.list, null, () => ['/Volumes/Ext/Apps/Cisco Packet Tracer 8.2.2.app', '/Applications/Other.app']);
    expect(found.map((f) => f.meta).sort()).toEqual([
      '/Applications/Networking/PT/Packet Tracer Beta.app/Contents/Resources/x/y/z/meta',
      '/Volumes/Ext/Apps/Cisco Packet Tracer 8.2.2.app/Contents/extensions/meta',
    ]);
  });

  it('looks inside a folder named meta for the tool itself', () => {
    const t = tree(['/Applications/Packet Tracer.app/Contents/extensions/meta/meta']);
    expect(findPacketTracer({}, 'darwin', t.exists, t.list)[0]?.meta).toBe('/Applications/Packet Tracer.app/Contents/extensions/meta/meta');
    const empty = tree(['/Applications/Packet Tracer.app/Contents/extensions/meta/readme.txt']);
    expect(findPacketTracer({}, 'darwin', empty.exists, empty.list)).toEqual([]);
  });

  it('finds meta deeper inside the app bundle, and apps in ~/Applications', () => {
    const t = tree(['/Users/a/Applications/Cisco Packet Tracer 8.2.2.app/Contents/Resources/tools/bin/meta']);
    const found = findPacketTracer({ HOME: '/Users/a' }, 'darwin', t.exists, t.list);
    expect(found.map((f) => [f.version, f.meta])).toEqual([['8.2.2', '/Users/a/Applications/Cisco Packet Tracer 8.2.2.app/Contents/Resources/tools/bin/meta']]);
  });

  it('uses a place the user picked: the app, its folder, or meta itself', () => {
    const t = tree(['/Volumes/Apps/PT/Packet Tracer.app/Contents/MacOS/meta']);
    expect(findPacketTracer({}, 'darwin', t.exists, t.list)).toEqual([]);
    expect(installAt('/Volumes/Apps/PT', 'darwin', t.exists, t.list)?.meta).toBe('/Volumes/Apps/PT/Packet Tracer.app/Contents/MacOS/meta');
    expect(installAt('/Volumes/Apps/PT/Packet Tracer.app', 'darwin', t.exists, t.list)?.meta).toBe('/Volumes/Apps/PT/Packet Tracer.app/Contents/MacOS/meta');
    expect(installAt('/Volumes/Apps/PT/Packet Tracer.app/Contents/MacOS/meta', 'darwin', t.exists, t.list)?.meta).toBe('/Volumes/Apps/PT/Packet Tracer.app/Contents/MacOS/meta');
    expect(findPacketTracer({}, 'darwin', t.exists, t.list, '/Volumes/Apps/PT')).toHaveLength(1);
    expect(installAt('/Volumes/Apps', 'darwin', tree(['/Volumes/Apps/readme.txt']).exists, tree(['/Volumes/Apps/readme.txt']).list)).toBeNull();
  });
});

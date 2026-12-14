import { mkdtempSync } from 'node:fs';
import { keyPair } from './helpers/keys';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Server, utils, type ServerChannel } from 'ssh2';
import { afterEach, describe, expect, it } from 'vitest';
import { SshConnection } from '../src/main/sshConnection';
import type { ConnectionHost } from '../src/main/connection';
import { COOKIE_NAME, defaultDisplay, parseDisplay, parseXauthList, rewriteSetup } from '../src/main/x11';
import { newSession } from '../src/shared/types';

/** An X11 connection setup packet, as an X client would send it. */
function setup(name: string, data: Buffer, big = false, extra = Buffer.alloc(0)): Buffer {
  const pad = (n: number) => Buffer.alloc((4 - (n % 4)) % 4);
  const head = Buffer.alloc(12);
  head[0] = big ? 0x42 : 0x6c;
  const w = (v: number, o: number) => (big ? head.writeUInt16BE(v, o) : head.writeUInt16LE(v, o));
  w(11, 2); w(0, 4); w(name.length, 6); w(data.length, 8);
  return Buffer.concat([head, Buffer.from(name, 'latin1'), pad(name.length), data, pad(data.length), extra]);
}

describe('X11 helpers', () => {
  it('parses display names', () => {
    expect(parseDisplay(':0', 'linux')).toMatchObject({ path: '/tmp/.X11-unix/X0', screen: 0 });
    expect(parseDisplay('unix:1.2', 'linux')).toMatchObject({ path: '/tmp/.X11-unix/X1', screen: 2 });
    expect(parseDisplay('localhost:10.0', 'linux')).toMatchObject({ host: 'localhost', port: 6010 });
    expect(parseDisplay(':0', 'win32')).toMatchObject({ host: '127.0.0.1', port: 6000 });
    expect(parseDisplay('/private/tmp/launch-x/org.xquartz:0', 'darwin')).toMatchObject({ path: '/private/tmp/launch-x/org.xquartz:0' });
    expect(() => parseDisplay('nonsense')).toThrow();
    expect(defaultDisplay({}, 'win32')).toBe('localhost:0.0');
    expect(defaultDisplay({ DISPLAY: ':5' }, 'linux')).toBe(':5');
  });

  it('reads the cookie for a display from xauth output', () => {
    const out = 'box/unix:0  MIT-MAGIC-COOKIE-1  00112233445566778899aabbccddeeff\nbox/unix:1  MIT-MAGIC-COOKIE-1  ffff\n';
    expect(parseXauthList(out, 1)).toEqual({ name: COOKIE_NAME, data: Buffer.from('ffff', 'hex') });
    expect(parseXauthList(out, 7)).toBeNull();
  });

  it('swaps the fake cookie for the real one', () => {
    const fake = Buffer.alloc(16, 7);
    const real = { name: COOKIE_NAME, data: Buffer.alloc(16, 9) };
    for (const big of [false, true]) {
      const r = rewriteSetup(setup(COOKIE_NAME, fake, big, Buffer.from('rest')), fake, real);
      expect(r.state).toBe('ok');
      if (r.state !== 'ok') return;
      expect(r.packet.equals(setup(COOKIE_NAME, real.data, big))).toBe(true);
      expect(r.rest.toString()).toBe('rest');
    }
    const none = rewriteSetup(setup(COOKIE_NAME, fake), fake, null);
    expect(none.state === 'ok' && none.packet.equals(setup('', Buffer.alloc(0)))).toBe(true);
  });

  it('refuses a wrong cookie and waits for a whole setup', () => {
    const fake = Buffer.alloc(16, 7);
    expect(rewriteSetup(setup(COOKIE_NAME, Buffer.alloc(16, 1)), fake, null).state).toBe('rejected');
    expect(rewriteSetup(setup(COOKIE_NAME, fake).subarray(0, 20), fake, null).state).toBe('more');
    expect(rewriteSetup(Buffer.from('GET / HTTP/1.1\r\n\r\n'), fake, null).state).toBe('rejected');
  });
});

describe.skipIf(process.platform === 'win32')('X11 forwarding over SSH', () => {
  const closers: (() => void)[] = [];
  afterEach(() => { closers.splice(0).forEach((c) => c()); });

  it('bridges an X11 channel from the server to the local display', async () => {
    // A stand-in X server on a unix socket, named like a macOS launchd display.
    const dir = mkdtempSync(join(tmpdir(), 'x11-'));
    const display = `${join(dir, 'xserver')}:0`;
    const xReceived: Buffer[] = [];
    const xserver = createServer((s: Socket) => { s.on('data', (d: Buffer) => { xReceived.push(d); s.write('X-REPLY'); }); });
    await new Promise<void>((r) => xserver.listen(display, r));
    closers.push(() => xserver.close());

    let cookieHex = '';
    const reply = new Promise<string>((resolveReply) => {
      const sshServer = new Server({ hostKeys: [keyPair('ed25519').private] }, (client) => {
        client.on('authentication', (ctx) => ctx.accept()).on('ready', () => {
          client.on('session', (accept) => {
            const session = accept();
            session.on('pty', (acc) => acc?.());
            session.on('x11', (acc, _rej, info) => { cookieHex = info.cookie.toString(); acc?.(); });
            session.on('shell', (acc) => {
              const shell = acc();
              shell.write('ready\r\n');
              // An X program on the server connects: open an X11 channel back to the client.
              client.x11('127.0.0.1', 50000, (err: Error | undefined, chan: ServerChannel) => {
                if (err) return resolveReply(`error ${err.message}`);
                chan.write(setup(COOKIE_NAME, Buffer.from(cookieHex, 'hex')));
                chan.on('data', (d: Buffer) => resolveReply(d.toString()));
              });
            });
          });
        }).on('error', () => {});
      });
      sshServer.listen(0, '127.0.0.1', () => {
        closers.push(() => sshServer.close());
        const host: ConnectionHost = {
          knownHosts: () => ({}), trustHostKey: () => {}, askHostKey: async () => 'accept-once',
          askCredentials: async (p) => p.prompts.map(() => 'x'), decryptPassword: () => null,
          onData: () => {}, onStatus: () => {},
        };
        const session = newSession({ id: 's', host: '127.0.0.1', port: (sshServer.address() as AddressInfo).port, username: 'u', authMethods: ['password'] });
        const conn = new SshConnection('x', { ...session, x11: { enabled: true, display } }, host);
        conn.connect();
        closers.push(() => conn.close());
      });
    });

    expect(await reply).toBe('X-REPLY');
    expect(cookieHex).toMatch(/^[0-9a-f]{32}$/);
    // The local X server must never see the fake cookie: with no xauth entry it gets no authorisation.
    expect(Buffer.concat(xReceived).equals(setup('', Buffer.alloc(0)))).toBe(true);
  }, 15_000);
});

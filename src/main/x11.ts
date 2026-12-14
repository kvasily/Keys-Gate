// X11 forwarding: the server gets a random "fake" cookie. Each X client connection that comes back
// over SSH must present that cookie; we check it, swap in the real cookie for the local X server
// (from xauth, if there is one) and then pipe the connection to the local display.
// Electron-free so it can be tested in plain Node.
import { execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

export interface X11Options {
  enabled: boolean;
  /** Local display, e.g. ":0", "localhost:0.0". Empty: $DISPLAY, or localhost:0.0 on Windows. */
  display?: string;
}

export interface DisplayTarget {
  /** unix socket path, or TCP host and port */
  path?: string;
  host?: string;
  port?: number;
  displayNumber: number;
  screen: number;
}

export function defaultDisplay(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return env.DISPLAY || (platform === 'win32' ? 'localhost:0.0' : ':0');
}

/** Parses an X display name: ":0", "unix:0", "localhost:10.0", "/tmp/launch-x/org.xquartz:0". */
export function parseDisplay(display: string, platform: NodeJS.Platform = process.platform): DisplayTarget {
  const m = /^(.*):(\d+)(?:\.(\d+))?$/.exec(display.trim());
  if (!m) throw new Error(`Not an X display name: ${display}`);
  const [, hostPart, num, scr] = m;
  const displayNumber = Number(num);
  const screen = scr ? Number(scr) : 0;
  if (hostPart.startsWith('/')) return { path: `${hostPart}:${num}`, displayNumber, screen }; // macOS launchd socket
  if ((hostPart === '' || hostPart === 'unix') && platform !== 'win32') {
    return { path: `/tmp/.X11-unix/X${displayNumber}`, displayNumber, screen };
  }
  return { host: hostPart === '' || hostPart === 'unix' ? '127.0.0.1' : hostPart, port: 6000 + displayNumber, displayNumber, screen };
}

export interface X11Auth {
  name: string;
  data: Buffer;
}

export const COOKIE_NAME = 'MIT-MAGIC-COOKIE-1';

export function fakeCookie(): Buffer {
  return randomBytes(16);
}

const pad4 = (n: number) => (4 - (n % 4)) % 4;

export type SetupResult =
  | { state: 'more' }
  | { state: 'rejected'; reason: string }
  | { state: 'ok'; packet: Buffer; rest: Buffer };

/**
 * Looks at the X11 connection setup a client sent. When it carries the fake cookie, returns the
 * same setup with the real authorisation (or none), followed by any bytes after the setup.
 */
export function rewriteSetup(data: Buffer, fake: Buffer, real: X11Auth | null): SetupResult {
  if (data.length < 12) return { state: 'more' };
  const order = data[0];
  if (order !== 0x42 && order !== 0x6c) return { state: 'rejected', reason: 'not an X11 connection' };
  const big = order === 0x42;
  const u16 = (o: number) => (big ? data.readUInt16BE(o) : data.readUInt16LE(o));
  const nameLen = u16(6), dataLen = u16(8);
  const total = 12 + nameLen + pad4(nameLen) + dataLen + pad4(dataLen);
  if (data.length < total) return { state: 'more' };
  const name = data.subarray(12, 12 + nameLen).toString('latin1');
  const authStart = 12 + nameLen + pad4(nameLen);
  const auth = data.subarray(authStart, authStart + dataLen);
  if (name !== COOKIE_NAME || auth.length !== fake.length || !timingSafeEqual(auth, fake)) {
    return { state: 'rejected', reason: 'wrong X11 authorisation' };
  }
  const newName = Buffer.from(real?.name ?? '', 'latin1');
  const newData = real?.data ?? Buffer.alloc(0);
  const packet = Buffer.alloc(12 + newName.length + pad4(newName.length) + newData.length + pad4(newData.length));
  data.copy(packet, 0, 0, 6);
  const w16 = (v: number, o: number) => (big ? packet.writeUInt16BE(v, o) : packet.writeUInt16LE(v, o));
  w16(newName.length, 6);
  w16(newData.length, 8);
  newName.copy(packet, 12);
  newData.copy(packet, 12 + newName.length + pad4(newName.length));
  return { state: 'ok', packet, rest: data.subarray(total) };
}

/** Parses `xauth list` output for the entry matching a display number. */
export function parseXauthList(output: string, displayNumber: number): X11Auth | null {
  for (const line of output.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const [where, proto, hex] = parts;
    const m = /:(\d+)(?:\.\d+)?$/.exec(where);
    if (!m || Number(m[1]) !== displayNumber) continue;
    if (proto !== COOKIE_NAME || !/^[0-9a-f]+$/i.test(hex) || hex.length % 2) continue;
    return { name: proto, data: Buffer.from(hex, 'hex') };
  }
  return null;
}

/** The local X server's cookie, or null when xauth is missing or has none (e.g. a server run without access control). */
export function readLocalCookie(display: string): Promise<X11Auth | null> {
  return new Promise((resolve) => {
    let target: DisplayTarget;
    try { target = parseDisplay(display); } catch { return resolve(null); }
    execFile('xauth', ['list', display], { timeout: 3000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(parseXauthList(String(stdout), target.displayNumber));
    });
  });
}

export function connectDisplay(target: DisplayTarget): Socket {
  return target.path ? createConnection(target.path) : createConnection(target.port!, target.host!);
}

/**
 * Handles one forwarded X11 channel: reads the setup, checks the cookie, then joins the channel to
 * a new connection to the local X server.
 */
export function bridgeX11(
  channel: Duplex,
  opts: { fake: Buffer; real: X11Auth | null; target: DisplayTarget; connect?: (t: DisplayTarget) => Duplex; onError?: (message: string) => void },
): void {
  let pending = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    const r = rewriteSetup(pending, opts.fake, opts.real);
    if (r.state === 'more') {
      if (pending.length > 65_536) { channel.destroy(); opts.onError?.('X11 setup too long.'); }
      return;
    }
    channel.off('data', onData);
    if (r.state === 'rejected') {
      channel.destroy();
      opts.onError?.(`Refused an X11 connection: ${r.reason}.`);
      return;
    }
    channel.pause();
    const local = (opts.connect ?? connectDisplay)(opts.target);
    local.on('error', (err) => {
      opts.onError?.(`Could not reach the X server (${describeTarget(opts.target)}): ${err.message}`);
      channel.destroy();
    });
    local.write(r.packet);
    if (r.rest.length) local.write(r.rest);
    channel.pipe(local).pipe(channel);
    channel.resume();
    channel.on('close', () => local.destroy());
    local.on('close', () => channel.destroy());
  };
  channel.on('data', onData);
  channel.on('error', () => { /* the client went away */ });
}

export function describeTarget(t: DisplayTarget): string {
  return t.path ?? `${t.host}:${t.port}`;
}

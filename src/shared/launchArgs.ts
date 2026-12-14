// Command line and link launching: what to open when the app starts or is asked to by another
// launch (a second instance, or a clicked ssh:// / telnet:// link). Pure, so testable.
import { parseConnectTarget, type ConnectTarget } from './sessionTools';

export type LaunchRequest =
  | { kind: 'session'; name: string }
  /** From the tray menu: a saved session by id (names can repeat across folders). */
  | { kind: 'session-id'; id: string }
  | { kind: 'target'; target: ConnectTarget }
  | { kind: 'local' };

export interface LaunchParse {
  requests: LaunchRequest[];
  errors: string[];
}

export const LAUNCH_HELP = `Usage: securekeyrt [options] [target...]
  user@host[:port]        Connect with SSH2
  ssh://user@host:port    Connect with SSH2 (telnet:// and rlogin:// work too)
  -s, --session NAME      Open a saved session by name (repeatable)
  --ssh TARGET            Connect with SSH2, e.g. --ssh admin@10.0.0.1:2222
  --telnet HOST[:PORT]    Connect with Telnet
  -l, --user NAME         Username for the next target
  -p, --port PORT         Port for the next target
  --local                 Open a local shell tab`;

/**
 * Reads launch arguments. `args` must not include the executable (or, in development, the app
 * folder). Chromium and Electron switches such as --no-sandbox are ignored.
 */
export function parseLaunchArgs(args: string[]): LaunchParse {
  const requests: LaunchRequest[] = [];
  const errors: string[] = [];
  let user = '';
  let port: number | undefined;
  const target = (text: string, protocol?: 'ssh2' | 'telnet') => {
    const t = parseConnectTarget(protocol === 'telnet' && !/^[a-z]+:\/\//i.test(text) ? `telnet://${text}` : text);
    if (!t) { errors.push(`Not a host to connect to: ${text}`); return; }
    if (user && !t.username) t.username = user;
    if (port !== undefined) t.port = port;
    requests.push({ kind: 'target', target: t });
    user = '';
    port = undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => {
      const v = args[i + 1];
      if (v === undefined || v.startsWith('-')) { errors.push(`${a} needs a value.`); return null; }
      i++;
      return v;
    };
    const eq = /^(--[a-z-]+)=(.*)$/.exec(a);
    const flag = eq ? eq[1] : a;
    const inline = eq ? eq[2] : null;
    const value = () => (inline !== null ? inline : next());
    switch (flag) {
      case '-s': case '--session': { const v = value(); if (v) requests.push({ kind: 'session', name: v }); continue; }
      case '--ssh': { const v = value(); if (v) target(v, 'ssh2'); continue; }
      case '--telnet': { const v = value(); if (v) target(v, 'telnet'); continue; }
      case '-l': case '--user': { const v = value(); if (v) user = v; continue; }
      case '-p': case '--port': {
        const v = value();
        if (v && /^\d+$/.test(v) && Number(v) > 0 && Number(v) < 65536) port = Number(v);
        else if (v) errors.push(`Not a port number: ${v}`);
        continue;
      }
      case '--local': requests.push({ kind: 'local' }); continue;
    }
    if (a.startsWith('-')) continue; // an Electron or Chromium switch
    if (a === '.' || /[\\/]/.test(a) && !/^[a-z]+:\/\//i.test(a)) continue; // the app folder in development
    target(a);
  }
  return { requests, errors };
}

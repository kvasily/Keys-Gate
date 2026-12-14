// The headless command line: `keysgate --cli <command> ...` (or the `keysgate` wrapper). It uses the
// app's saved sessions, saved logins, keys, agent and trusted host keys, without opening a window.
// Pure, so testable.

export type CliCommand =
  | { cmd: 'help' }
  | { cmd: 'list'; json: boolean }
  | { cmd: 'exec'; target: string; command: string }
  | { cmd: 'run'; target: string; script: string; args: string[]; quiet: boolean; timeoutSec: number }
  | { cmd: 'get'; remote: string; local: string }
  | { cmd: 'put'; local: string; remote: string };

export interface CliOptions {
  /** Trust host keys the app has not seen yet (never a changed one). */
  acceptNew: boolean;
  user?: string;
  port?: number;
}

export type CliParse = { ok: true; command: CliCommand; options: CliOptions } | { ok: false; error: string };

export const CLI_HELP = `Usage: keysgate <command> [options]
       keysgate --cli <command> [options]

Commands:
  list [--json]                       List saved sessions
  exec SESSION COMMAND...             Run a command over SSH and print its output
  run SESSION SCRIPT [ARGS...]        Connect and run a script (.js or .py)
      --quiet                         Don't print the session's output
      --timeout SECONDS               Stop the script after this long (default: none)
  get SESSION:REMOTE [LOCAL]          Download a file over SFTP
  put LOCAL SESSION:REMOTE            Upload a file over SFTP

SESSION is a saved session's name, its folder path (Lab/Core switch), or user@host[:port].

Options:
  --accept-new                        Trust a host key not seen before (a changed key is always refused)
  -l, --user NAME                     Username, overriding the session's
  -p, --port PORT                     Port, overriding the session's
  -h, --help                          Show this help

Exit status: the remote command's status for exec; 0 on success, 1 on failure otherwise.`;

/** Takes the words after --cli (or the wrapper's own arguments). Unknown --switches are ignored (Electron adds some). */
export function parseCliArgs(argv: string[]): CliParse {
  const opts: CliOptions = { acceptNew: false };
  let json = false;
  let quiet = false;
  let timeoutSec = 0;
  const words: string[] = [];
  let rest = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (rest || !a.startsWith('-') || a === '-') { words.push(a); if (words.length >= 3 && (words[0] === 'exec' || words[0] === 'run')) rest = true; continue; }
    if (a === '--') { rest = true; continue; }
    const eq = /^(--[a-z-]+)=(.*)$/.exec(a);
    const flag = eq ? eq[1] : a;
    const value = (): string | null => {
      if (eq) return eq[2];
      const v = argv[i + 1];
      if (v === undefined) return null;
      i++;
      return v;
    };
    switch (flag) {
      case '-h': case '--help': return { ok: true, command: { cmd: 'help' }, options: opts };
      case '--json': json = true; break;
      case '--quiet': case '-q': quiet = true; break;
      case '--accept-new': opts.acceptNew = true; break;
      case '-l': case '--user': { const v = value(); if (!v) return { ok: false, error: `${flag} needs a name.` }; opts.user = v; break; }
      case '-p': case '--port': {
        const v = value();
        if (!v || !/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) return { ok: false, error: `Not a port number: ${v ?? ''}` };
        opts.port = Number(v);
        break;
      }
      case '--timeout': {
        const v = value();
        if (!v || !/^\d+(\.\d+)?$/.test(v)) return { ok: false, error: `Not a number of seconds: ${v ?? ''}` };
        timeoutSec = Number(v);
        break;
      }
      default: break; // an Electron or Chromium switch, such as --no-sandbox
    }
  }
  const [cmd, ...args] = words;
  const need = (n: number, usage: string): string | null => (args.length < n ? `Usage: keysgate ${usage}` : null);
  switch (cmd) {
    case undefined: case 'help': return { ok: true, command: { cmd: 'help' }, options: opts };
    case 'list': return { ok: true, command: { cmd: 'list', json }, options: opts };
    case 'exec': {
      const e = need(2, 'exec SESSION COMMAND...');
      return e ? { ok: false, error: e } : { ok: true, command: { cmd: 'exec', target: args[0], command: args.slice(1).join(' ') }, options: opts };
    }
    case 'run': {
      const e = need(2, 'run SESSION SCRIPT [ARGS...]');
      return e ? { ok: false, error: e } : { ok: true, command: { cmd: 'run', target: args[0], script: args[1], args: args.slice(2), quiet, timeoutSec }, options: opts };
    }
    case 'get': {
      const e = need(1, 'get SESSION:REMOTE [LOCAL]');
      if (e) return { ok: false, error: e };
      if (!args[0].includes(':')) return { ok: false, error: 'Give the remote file as SESSION:PATH.' };
      return { ok: true, command: { cmd: 'get', remote: args[0], local: args[1] ?? '.' }, options: opts };
    }
    case 'put': {
      const e = need(2, 'put LOCAL SESSION:REMOTE');
      if (e) return { ok: false, error: e };
      if (!args[1].includes(':')) return { ok: false, error: 'Give the remote file as SESSION:PATH.' };
      return { ok: true, command: { cmd: 'put', local: args[0], remote: args[1] }, options: opts };
    }
    default: return { ok: false, error: `Unknown command: ${cmd}. Try keysgate --help.` };
  }
}

/**
 * Splits SESSION:PATH. Session names can hold colons (and targets can have :port), so each colon is
 * tried from the left until `resolves` accepts the part before it.
 */
export function splitRemote(spec: string, resolves: (session: string) => boolean): { session: string; path: string } | null {
  for (let i = spec.indexOf(':'); i > 0; i = spec.indexOf(':', i + 1)) {
    const session = spec.slice(0, i);
    if (resolves(session)) return { session, path: spec.slice(i + 1) || '.' };
  }
  return null;
}

/** Finds a saved session by name or folder path (case-insensitive). Ambiguous names are reported. */
export function findSession<T extends { name: string }>(entries: { path: string[]; session: T }[], spec: string): { session?: T; error?: string } {
  const want = spec.split('/').map((p) => p.trim().toLowerCase()).filter(Boolean);
  const matches = entries.filter((e) => {
    const full = [...e.path, e.session.name].map((p) => p.toLowerCase());
    return full.length >= want.length && want.every((w, i) => full[full.length - want.length + i] === w);
  });
  if (matches.length === 1) return { session: matches[0].session };
  if (matches.length > 1) return { error: `"${spec}" matches ${matches.length} sessions: ${matches.slice(0, 4).map((m) => [...m.path, m.session.name].join('/')).join(', ')}. Use the folder path.` };
  return {};
}

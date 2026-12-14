// LARP mode: made-up "hacker movie" output for fun. Everything here is invented and nothing is
// sent anywhere: host names use the reserved example.net domain, addresses come from the
// documentation ranges (RFC 5737), and no command is ever run.
//
// The screen opens with a short scripted intro (LARP_INTRO), then LarpFeed generates lines
// forever: it strings together "operations", each with its own generated name, target and
// mix of log lines, scans, progress bars, hex dumps and alerts, all assembled from parts.

export type LarpKind = 'intro' | 'header' | 'log' | 'progress' | 'hex' | 'table' | 'alert' | 'ok';

export interface LarpLine {
  kind: LarpKind;
  text: string;
}

export type LarpSpeed = 'slow' | 'normal' | 'fast';
export const LARP_SPEEDS: LarpSpeed[] = ['slow', 'normal', 'fast'];

export interface LarpTiming {
  /** Most lines added at once. */
  burst: number;
  /** Pause between bursts: base plus up to jitter, in ms. */
  lineDelay: number;
  lineJitter: number;
  /** Pause between typed characters of the intro, in ms. */
  charDelay: number;
  charJitter: number;
}

const TIMINGS: Record<LarpSpeed, LarpTiming> = {
  slow: { burst: 1, lineDelay: 350, lineJitter: 450, charDelay: 30, charJitter: 30 },
  normal: { burst: 3, lineDelay: 30, lineJitter: 120, charDelay: 12, charJitter: 25 },
  fast: { burst: 6, lineDelay: 10, lineJitter: 30, charDelay: 4, charJitter: 8 },
};

export function larpSpeed(value: unknown): LarpSpeed {
  return LARP_SPEEDS.includes(value as LarpSpeed) ? (value as LarpSpeed) : 'normal';
}

/** How fast the screen moves at a speed; an unknown value means normal. */
export function larpTiming(speed: unknown): LarpTiming {
  return TIMINGS[larpSpeed(speed)];
}

/** Typed out one character at a time before the generated feed starts. */
export const LARP_INTRO: string[] = [
  'LARP-OS v4.2 (simulated)  booting...',
  'loading modules ......... [crypt] [net] [trace] [ghost] [rain]',
  'mounting /dev/imagination ............................. OK',
  'establishing uplink to grid-0.example.net ............. OK',
  'identity: GUEST    clearance: MAXIMUM (just pretend)',
  '',
  '>>> ACCESS GRANTED <<<',
  '',
];

/** Small seeded random generator, so tests can check the output. */
export function larpRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAGS = ['NET', 'AUTH', 'CRYPT', 'KERNEL', 'PROXY', 'SCAN', 'TRACE', 'SYNC', 'DAEMON', 'UPLINK', 'GHOST', 'VAULT', 'RELAY', 'SHELL'];
const NODES = ['orion', 'nebula', 'kestrel', 'ghost', 'cobalt', 'vector', 'onyx', 'zephyr', 'helix', 'quasar', 'raven', 'cipher', 'atlas', 'nova', 'pulse', 'specter'];
const ADJECTIVES = ['SILENT', 'CRIMSON', 'HOLLOW', 'NEON', 'FROZEN', 'BROKEN', 'DIGITAL', 'PHANTOM', 'IRON', 'MIDNIGHT', 'SHATTERED', 'ELECTRIC', 'VELVET', 'ROGUE'];
const NOUNS = ['KESTREL', 'LATTICE', 'MIRROR', 'ORACLE', 'COMET', 'SERPENT', 'BEACON', 'CIRCUIT', 'HORIZON', 'GLACIER', 'LANTERN', 'MATRIX', 'PRISM', 'TEMPEST'];
const ACTIONS = [
  'handshake complete with {host}', 'rerouting traffic through {host}', 'negotiating {cipher} with {host}',
  'mapping open ports on {host}', 'syncing shard 0x{hex4} from {host}', 'tunnel established to {host} via {host}',
  'rotating session keys for {user}@{host}', 'tracing packet path {host} -> {host}', 'injecting heartbeat into pid {pid}',
  'compiling payload {file} for {host}', 'spoofing beacon from {host}', 'unpacking {file} ({kb} KB)',
  'cracking hash {hex8}... {pct}%', 'escalating {user} to uid 0 on {host}', 'decoding {cipher} stream on port {port}',
  'wiping logs on {host} (pretend)', 'pinging satellite {sat} ... {ms} ms', 'reassembling fragment {n}/{m}',
  'spawned worker {pid} on core {core}', 'cache hit for {file}', 'quantum entangling socket {port}',
];
const CIPHERS = ['AES-256-GCM', 'ChaCha20', 'ROT13 (military grade)', 'XTEA-9000', 'Blowfish-NG', 'Enigma-II'];
const USERS = ['root', 'admin', 'operator', 'sysop', 'zero', 'neo', 'acid', 'glitch', 'daemon'];
const FILES = ['payload.bin', 'core.dump', 'secrets.tar.gz', 'mainframe.img', 'sat-uplink.cfg', 'blackbox.log', 'shadow.bak', 'firmware.rom'];
const TASKS = ['Decrypting payload', 'Bypassing firewall', 'Compiling exploit kit', 'Downloading mainframe', 'Brute-forcing cipher',
  'Uploading to the mothership', 'Reticulating splines', 'Enhancing image', 'Rerouting the power grid', 'Defragmenting reality'];
const ALERTS = ['INTRUSION COUNTERMEASURES DETECTED', 'FIREWALL REBOOTING', 'TRACE IN PROGRESS', 'PACKET STORM INCOMING', 'HONEYPOT SUSPECTED', 'ICE WALL AHEAD'];
const OKS = ['ACCESS GRANTED', 'ROOT SHELL OBTAINED', 'MAINFRAME ONLINE', 'ENCRYPTION CRACKED', 'UPLINK STABLE', 'GHOST PROTOCOL ENGAGED'];
const SERVICES = ['ssh', 'http', 'https', 'telnet', 'smtp', 'dns', 'ftp', 'imap', 'snmp', 'gopher', 'finger', 'irc'];

/** How an operation leans: each favors some kinds of line, so the feed changes character. */
const STYLES: { name: string; weights: Partial<Record<LarpKind, number>> }[] = [
  { name: 'recon', weights: { log: 5, table: 4, hex: 1, progress: 1 } },
  { name: 'breach', weights: { log: 5, progress: 3, hex: 2, alert: 1 } },
  { name: 'exfil', weights: { log: 3, progress: 4, hex: 4 } },
  { name: 'cover', weights: { log: 6, hex: 2, alert: 1 } },
];

export class LarpFeed {
  private readonly rnd: () => number;
  private clock: number;
  private left = 0;
  private target = '';
  private style = STYLES[0];
  private pendingEnd: LarpLine | null = null;

  constructor(seed = Date.now(), start = 13 * 3600_000 + 37 * 60_000) {
    this.rnd = larpRandom(seed);
    this.clock = start;
  }

  private int(lo: number, hi: number): number {
    return lo + Math.floor(this.rnd() * (hi - lo + 1));
  }

  private pick<T>(list: T[]): T {
    return list[Math.floor(this.rnd() * list.length)];
  }

  private hex(n: number): string {
    let s = '';
    for (let i = 0; i < n; i++) s += Math.floor(this.rnd() * 16).toString(16);
    return s;
  }

  private stamp(): string {
    this.clock += this.int(1, 900);
    const t = new Date(this.clock);
    const p = (v: number, n = 2) => String(v).padStart(n, '0');
    return `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}.${p(t.getUTCMilliseconds(), 3)}`;
  }

  private host(): string {
    if (this.target && this.rnd() < 0.3) return this.target;
    return this.rnd() < 0.5
      ? `${this.pick(NODES)}-${this.hex(4)}.example.net`
      : `${this.pick(['192.0.2', '198.51.100', '203.0.113'])}.${this.int(1, 254)}`;
  }

  /** Fills a template's {slots} with generated parts. */
  private fill(template: string): string {
    return template.replace(/\{(\w+)\}/g, (_m, slot: string) => {
      switch (slot) {
        case 'host': return this.host();
        case 'hex4': return this.hex(4);
        case 'hex8': return this.hex(8);
        case 'cipher': return this.pick(CIPHERS);
        case 'user': return this.pick(USERS);
        case 'pid': return String(this.int(100, 65535));
        case 'file': return this.pick(FILES);
        case 'kb': return String(this.int(4, 99999));
        case 'pct': return String(this.int(1, 100));
        case 'port': return String(this.pick([22, 23, 25, 53, 80, 443, 1337, 3389, 8080, 31337]));
        case 'sat': return `${this.pick(NODES).toUpperCase()}-${this.int(1, 9)}`;
        case 'ms': return String(this.int(3, 999));
        case 'n': { const m = this.int(2, 64); return `${this.int(1, m)}`; }
        case 'm': return String(this.int(64, 512));
        case 'core': return String(this.int(0, 63));
        default: return slot;
      }
    });
  }

  private weighted(): LarpKind {
    const entries = Object.entries(this.style.weights) as [LarpKind, number][];
    let r = this.rnd() * entries.reduce((s, [, w]) => s + w, 0);
    for (const [k, w] of entries) { r -= w; if (r < 0) return k; }
    return 'log';
  }

  private startOperation(): LarpLine {
    this.style = this.pick(STYLES);
    this.left = this.int(25, 70);
    this.target = `${this.pick(NODES)}-${this.hex(4)}.example.net`;
    this.pendingEnd = { kind: 'ok', text: `>>> ${this.pick(OKS)} <<<` };
    const name = `${this.pick(ADJECTIVES)} ${this.pick(NOUNS)}`;
    return { kind: 'header', text: `=== OPERATION ${name} [${this.style.name}] target ${this.target} ===` };
  }

  /** The next generated line. Never ends; operations follow one another. */
  next(): LarpLine {
    if (this.left <= 0) {
      if (this.pendingEnd) { const end = this.pendingEnd; this.pendingEnd = null; return end; }
      return this.startOperation();
    }
    this.left--;
    if (this.rnd() < 0.02) return { kind: 'alert', text: `!!! ${this.pick(ALERTS)} !!!` };
    switch (this.weighted()) {
      case 'progress': {
        const pct = this.int(0, 100);
        const filled = Math.round(pct / 5);
        return { kind: 'progress', text: `${this.pick(TASKS).padEnd(34)} [${'#'.repeat(filled)}${'.'.repeat(20 - filled)}] ${String(pct).padStart(3)}%` };
      }
      case 'hex': {
        const bytes = Array.from({ length: 16 }, () => this.hex(2));
        const ascii = bytes.map((b) => { const c = parseInt(b, 16); return c >= 0x21 && c < 0x7f ? String.fromCharCode(c) : '.'; }).join('');
        return { kind: 'hex', text: `${this.hex(8)}  ${bytes.slice(0, 8).join(' ')}  ${bytes.slice(8).join(' ')}  |${ascii}|` };
      }
      case 'table': {
        const port = String(this.int(1, 65535)).padStart(5);
        const state = this.pick(['open', 'open', 'filtered', 'closed']);
        return { kind: 'table', text: `${this.host().padEnd(26)} ${port}/tcp  ${state.padEnd(8)} ${this.pick(SERVICES)}` };
      }
      case 'alert':
        return { kind: 'alert', text: `!!! ${this.pick(ALERTS)} !!!` };
      default:
        return { kind: 'log', text: `[${this.stamp()}] [${this.pick(TAGS).padEnd(6)}] ${this.fill(this.pick(ACTIONS))}` };
    }
  }
}

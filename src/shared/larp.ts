// LARP mode: made-up "hacker movie" output for fun. Everything here is invented and nothing is
// sent anywhere: host names use the reserved example.net domain, addresses come from the
// documentation ranges (RFC 5737), and no command is ever run.

export type LarpKind = 'log' | 'progress' | 'hex' | 'alert' | 'ok';

export interface LarpLine {
  kind: LarpKind;
  text: string;
}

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

const TAGS = ['NET', 'AUTH', 'CRYPT', 'KERNEL', 'PROXY', 'SCAN', 'TRACE', 'SYNC', 'DAEMON', 'UPLINK'];
const NODES = ['orion', 'nebula', 'kestrel', 'ghost', 'cobalt', 'vector', 'onyx', 'zephyr', 'helix', 'quasar'];
const VERBS = [
  'handshake complete with', 'rerouting traffic through', 'negotiating cipher with', 'mapping open ports on',
  'syncing shard 0x{hex} from', 'tunnel established to', 'rotating session keys for', 'tracing packet path via',
  'injecting heartbeat into', 'compiling payload for', 'spoofing beacon from', 'unpacking archive from',
];
const TASKS = ['Decrypting payload', 'Bypassing firewall', 'Compiling exploit kit', 'Downloading mainframe', 'Brute-forcing cipher', 'Uploading virus to the mothership', 'Reticulating splines', 'Enhancing image'];
const ALERTS = ['INTRUSION COUNTERMEASURES DETECTED', 'FIREWALL REBOOTING', 'TRACE IN PROGRESS', 'PACKET STORM INCOMING'];
const OKS = ['ACCESS GRANTED', 'ROOT SHELL OBTAINED', 'MAINFRAME ONLINE', 'ENCRYPTION CRACKED'];

export class LarpFeed {
  private readonly rnd: () => number;
  private clock: number;

  constructor(seed = Date.now(), start = 13 * 3600_000 + 37 * 60_000) {
    this.rnd = larpRandom(seed);
    this.clock = start;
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
    this.clock += Math.floor(this.rnd() * 900);
    const t = new Date(this.clock);
    const p = (v: number, n = 2) => String(v).padStart(n, '0');
    return `${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}.${p(t.getUTCMilliseconds(), 3)}`;
  }

  private host(): string {
    return this.rnd() < 0.5
      ? `${this.pick(NODES)}-${this.hex(4)}.example.net`
      : `${this.pick(['192.0.2', '198.51.100', '203.0.113'])}.${1 + Math.floor(this.rnd() * 254)}`;
  }

  /** The next line of the feed. */
  next(): LarpLine {
    const r = this.rnd();
    if (r < 0.04) return { kind: 'alert', text: `!!! ${this.pick(ALERTS)} !!!` };
    if (r < 0.08) return { kind: 'ok', text: `>>> ${this.pick(OKS)} <<<` };
    if (r < 0.2) {
      const pct = Math.floor(this.rnd() * 101);
      const filled = Math.round(pct / 5);
      return { kind: 'progress', text: `${this.pick(TASKS).padEnd(34)} [${'#'.repeat(filled)}${'.'.repeat(20 - filled)}] ${String(pct).padStart(3)}%` };
    }
    if (r < 0.35) {
      const offset = this.hex(8);
      const bytes = Array.from({ length: 16 }, () => this.hex(2));
      const ascii = bytes.map((b) => { const c = parseInt(b, 16); return c >= 0x21 && c < 0x7f ? String.fromCharCode(c) : '.'; }).join('');
      return { kind: 'hex', text: `${offset}  ${bytes.slice(0, 8).join(' ')}  ${bytes.slice(8).join(' ')}  |${ascii}|` };
    }
    const verb = this.pick(VERBS).replace('{hex}', this.hex(4));
    return { kind: 'log', text: `[${this.stamp()}] [${this.pick(TAGS).padEnd(6)}] ${verb} ${this.host()}` };
  }
}

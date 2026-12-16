// Reading "show running-config" for the Running Config view: turns the terminal output back into
// lines, follows "--More--" pages, then groups the configuration into sections and drops the
// filler (separators, defaults, certificate dumps) so the parts that matter stand out.
// No DOM here, so it can be unit-tested. English texts are translated by the view.
import { modeFromPrompt } from './iosHelp';

// ---------- terminal output to lines ----------

/** Removes escape sequences and applies carriage returns, backspaces and tabs, as a terminal would. */
export function terminalLines(raw: string): string[] {
  const plain = raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC (window titles)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // CSI (colors, cursor moves)
    .replace(/\x1b[()][0-9A-Za-z]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
  return plain.split('\n').map((seg) => {
    const cells: string[] = [];
    let col = 0;
    for (const ch of seg) {
      if (ch === '\r') col = 0;
      else if (ch === '\b') col = Math.max(0, col - 1);
      else if (ch === '\t') { do cells[col++] = ' '; while (col % 8); }
      else if (ch >= ' ' && ch !== '\x7f') cells[col++] = ch;
    }
    return Array.from(cells, (c) => c ?? ' ').join('').replace(/\s*--More--\s*/, '').replace(/\s+$/, '');
  });
}

/** Whether a line is the command that asks for the configuration (its echo, with or without a prompt). */
const isShowRun = (line: string) => /(?:^|[>#]\s*)(?:do\s+)?sh(?:o|ow)?\s+run/i.test(line);
const isPrompt = (line: string) => !!modeFromPrompt(line.trim());

/**
 * Collects the output of "show running-config" as it arrives. `add` says when to press Space for
 * the next "--More--" page and when the device is back at its prompt.
 */
export class RunConfigCapture {
  private raw = '';
  private moreFrom = 0;

  add(text: string): { more: boolean; done: boolean } {
    this.raw += text;
    let more = false;
    const at = this.raw.indexOf('--More--', this.moreFrom);
    if (at >= 0) { more = true; this.moreFrom = at + 8; }
    return { more, done: !more && this.done() };
  }

  /** Done once the device shows its prompt again after the command. */
  done(): boolean {
    const lines = this.lines();
    const echo = lines.findIndex(isShowRun);
    if (echo < 0) return false;
    let last = lines.length - 1;
    while (last > echo && !lines[last].trim()) last--;
    return last > echo && isPrompt(lines[last]);
  }

  lines(): string[] { return terminalLines(this.raw); }
  get size(): number { return this.raw.length; }
}

// ---------- the configuration ----------

export interface ConfigBlock {
  /** The top-level line, such as "interface GigabitEthernet0/1". */
  head: string;
  /** Its indented lines (and a banner's text). */
  body: string[];
}

export interface ReadConfig {
  blocks: ConfigBlock[];
  /** An error the device printed instead of a configuration, such as "% Invalid input". */
  error?: string;
  /** The "end" line was seen: the whole configuration arrived. */
  complete: boolean;
}

/** Splits the captured lines into top-level blocks, from after the command to "end". */
export function readConfig(lines: string[]): ReadConfig {
  const echo = lines.findIndex(isShowRun);
  const blocks: ConfigBlock[] = [];
  let cur: ConfigBlock | null = null;
  let banner: string | null = null; // the delimiter that ends the banner being read
  let complete = false;
  for (const line of lines.slice(echo + 1)) {
    if (banner !== null) {
      const end = line.indexOf(banner);
      const text = end >= 0 ? line.slice(0, end) : line;
      if (text.trim() || end < 0) cur!.body.push(text);
      if (end >= 0) { banner = null; cur = null; }
      continue;
    }
    if (/^end\s*$/.test(line)) { complete = true; break; }
    if (!blocks.length && /^\s*\^\s*$/.test(line)) continue; // the marker under a mistyped command
    if (!blocks.length && /^\s*%/.test(line)) return { blocks, error: line.trim(), complete: false };
    if (!line.trim() || /^Building configuration/i.test(line) || /^Current configuration\s*:/i.test(line)) continue;
    if (isPrompt(line)) break;
    if (/^\s*!/.test(line)) { if (!/^\s/.test(line)) cur = null; continue; }
    if (/^\s/.test(line) && cur) { cur.body.push(line); continue; }
    cur = { head: line.trim(), body: [] };
    blocks.push(cur);
    const b = /^banner\s+\S+\s+(\^C|\S)(.*)$/.exec(cur.head);
    if (b) {
      const close = b[2].indexOf(b[1]);
      if (close < 0) { banner = b[1]; if (b[2].trim()) cur.body.push(b[2]); }
      else if (b[2].slice(0, close).trim()) cur.body.push(b[2].slice(0, close));
      cur.head = cur.head.slice(0, cur.head.length - b[1].length - b[2].length).trim();
    }
  }
  return { blocks, complete };
}

// ---------- grouping and filler ----------

export type SectionId = 'device' | 'interfaces' | 'vlans' | 'routing' | 'security' | 'lines' | 'services' | 'other';

export const SECTIONS: { id: SectionId; title: string }[] = [
  { id: 'device', title: 'Device' },
  { id: 'interfaces', title: 'Interfaces' },
  { id: 'vlans', title: 'VLANs and switching' },
  { id: 'routing', title: 'Routing' },
  { id: 'security', title: 'Passwords and access' },
  { id: 'lines', title: 'Console and remote access' },
  { id: 'services', title: 'Services' },
  { id: 'other', title: 'Other settings' },
];

/** Lines that are defaults or bookkeeping: hidden, but still shown under "Hidden" for anyone who wants them. */
const FILLER: RegExp[] = [
  /^version /, /^service timestamps /, /^boot-(start|end)-marker$/, /^no aaa new-model$/, /^(no )?ipv?6? ?cef$/, /^no ipv6 cef$/,
  /^multilink bundle-name/, /^license /, /^memory-size /, /^diagnostic bootup/, /^no service pad$/, /^no ip http (secure-)?server$/,
  /^spanning-tree extend system-id$/, /^login on-success log$/, /^subscriber templating$/, /^platform /, /^no platform /,
  /^ip forward-protocol nd$/, /^redundancy$/, /^control-plane$/, /^crypto pki (trustpoint|certificate)/, /^archive$/,
  /^ip audit /, /^no ip icmp rate-limit/, /^ip tcp synwait-time/, /^no logging console$/, /^vtp (domain|mode) /,
  /^call-home$/, /^service config$/, /^no ip domain[- ]lookup$/, /^ip ssh bulk-mode/, /^ip http (authentication|timeout|max-connections|client) /,
];

/** Interface lines that mean nothing has been set up on it. */
const IDLE_IF_LINE = /^(no ip address|shutdown|negotiation auto|duplex auto|speed auto|no mop (enabled|sysid)|media-type .*|no shutdown|no switchport|switchport)$/;

export interface Fact {
  /** English label, translated by the view. */
  label: string;
  /** From the configuration: never translated. */
  value: string;
  tone?: 'good' | 'warn' | 'bad' | 'muted';
  /** The value is interface text (such as "On"), so the view translates it too. */
  text?: boolean;
}

export interface ConfigItem {
  /** The block's top-level line (or interface text, when titleText is set). */
  title: string;
  titleText?: boolean;
  facts: Fact[];
  /** The block as configured, for showing in full. */
  lines: string[];
}

export interface ConfigSection { id: SectionId; title: string; items: ConfigItem[] }

export interface ConfigCheck { text: string; tone: 'warn' | 'bad'; detail: string }

export interface ConfigOverview {
  hostname?: string;
  version?: string;
  sections: ConfigSection[];
  /** Interfaces with nothing set up, by name; listed together instead of one by one. */
  idleInterfaces: { name: string; shutdown: boolean }[];
  /** Things worth a look, such as Telnet allowed on the remote lines. */
  checks: ConfigCheck[];
  /** The filler that was left out, as configured. */
  hidden: string[];
  complete: boolean;
}

/** "255.255.255.0" to 24; undefined for anything that isn't a contiguous mask. */
export function maskBits(mask: string): number | undefined {
  const p = mask.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !(n >= 0 && n <= 255))) return undefined;
  const bits = p.map((n) => n.toString(2).padStart(8, '0')).join('');
  return /^1*0*$/.test(bits) ? bits.indexOf('0') < 0 ? 32 : bits.indexOf('0') : undefined;
}

const withPrefix = (addr: string, mask: string) => { const b = maskBits(mask); return b === undefined ? `${addr} ${mask}` : `${addr}/${b}`; };

/** Short interface names, as IOS writes them in show commands: GigabitEthernet0/1 to Gi0/1. */
export function shortInterface(name: string): string {
  const m = /^(GigabitEthernet|FastEthernet|TenGigabitEthernet|TwentyFiveGigE|FortyGigabitEthernet|HundredGigE|Ethernet|Serial|Loopback|Port-channel|Vlan|Tunnel)(\S+)$/i.exec(name);
  if (!m) return name;
  const short: Record<string, string> = { gigabitethernet: 'Gi', fastethernet: 'Fa', tengigabitethernet: 'Te', twentyfivegige: 'Twe', fortygigabitethernet: 'Fo', hundredgige: 'Hu', ethernet: 'Et', serial: 'Se', loopback: 'Lo', 'port-channel': 'Po', vlan: 'Vl', tunnel: 'Tu' };
  return short[m[1].toLowerCase()] + m[2];
}

function interfaceFacts(body: string[]): Fact[] {
  const facts: Fact[] = [];
  const t = body.map((l) => l.trim());
  const has = (re: RegExp) => t.find((l) => re.test(l));
  const desc = has(/^description /);
  if (desc) facts.push({ label: 'Description', value: desc.slice(12) });
  facts.push(t.includes('shutdown') ? { label: 'State', value: 'Shut down', tone: 'warn', text: true } : { label: 'State', value: 'Enabled', tone: 'good', text: true });
  const enc = /^encapsulation dot1Q (\d+)( native)?/i.exec(has(/^encapsulation dot1Q /i) ?? '');
  if (enc) facts.push({ label: enc[2] ? 'Native VLAN' : 'VLAN tag', value: enc[1] });
  for (const l of t.filter((x) => /^ip address /.test(x))) {
    const m = /^ip address (\S+) (\S+)( secondary)?/.exec(l);
    if (m) facts.push({ label: m[3] ? 'Secondary IP' : 'IP address', value: withPrefix(m[1], m[2]) });
    else if (/^ip address dhcp/.test(l)) facts.push({ label: 'IP address', value: 'DHCP' });
  }
  for (const l of t.filter((x) => /^ipv6 address /.test(x))) facts.push({ label: 'IPv6 address', value: l.slice(13) });
  const mode = /^switchport mode (\S+)/.exec(has(/^switchport mode /) ?? '');
  if (mode) facts.push({ label: 'Switch port', value: mode[1] });
  const access = /^switchport access vlan (\S+)/.exec(has(/^switchport access vlan /) ?? '');
  if (access) facts.push({ label: 'Access VLAN', value: access[1] });
  const voice = /^switchport voice vlan (\S+)/.exec(has(/^switchport voice vlan /) ?? '');
  if (voice) facts.push({ label: 'Voice VLAN', value: voice[1] });
  const allowed = /^switchport trunk allowed vlan (.+)/.exec(has(/^switchport trunk allowed vlan /) ?? '');
  if (allowed) facts.push({ label: 'Allowed VLANs', value: allowed[1] });
  const native = /^switchport trunk native vlan (\S+)/.exec(has(/^switchport trunk native vlan /) ?? '');
  if (native) facts.push({ label: 'Native VLAN', value: native[1] });
  const ch = /^channel-group (\S+) mode (\S+)/.exec(has(/^channel-group /) ?? '');
  if (ch) facts.push({ label: 'EtherChannel', value: `${ch[1]} (${ch[2]})` });
  for (const l of t.filter((x) => /^ip access-group /.test(x))) facts.push({ label: 'Access list', value: l.slice(16) });
  const nat = /^ip nat (inside|outside)/.exec(has(/^ip nat (inside|outside)/) ?? '');
  if (nat) facts.push({ label: 'NAT', value: nat[1] });
  for (const l of t.filter((x) => /^ip helper-address /.test(x))) facts.push({ label: 'DHCP relay to', value: l.slice(18) });
  const stby = has(/^standby \d+ ip /);
  if (stby) facts.push({ label: 'HSRP virtual IP', value: stby.split(' ').pop()! });
  const vrrp = has(/^vrrp \d+ ip /);
  if (vrrp) facts.push({ label: 'VRRP virtual IP', value: vrrp.split(' ').pop()! });
  if (has(/^spanning-tree portfast/)) facts.push({ label: 'PortFast', value: 'On', text: true });
  if (has(/^switchport port-security$/)) facts.push({ label: 'Port security', value: 'On', text: true });
  return facts;
}

const lineFacts = (body: string[]): Fact[] => {
  const t = body.map((l) => l.trim());
  const facts: Fact[] = [];
  const transport = t.find((l) => /^transport input /.test(l));
  if (transport) {
    const v = transport.slice(16);
    facts.push({ label: 'Allows', value: v, tone: /telnet|all/.test(v) ? 'warn' : 'good' });
  }
  const login = t.find((l) => /^login( |$)/.test(l) || l === 'no login');
  if (login) facts.push({ label: 'Sign-in', value: login, tone: login === 'no login' ? 'bad' : undefined });
  if (t.some((l) => /^password /.test(l))) facts.push({ label: 'Password', value: 'Set', text: true });
  const timeout = t.find((l) => /^exec-timeout /.test(l));
  if (timeout) facts.push({ label: 'Idle timeout', value: timeout.slice(13), tone: timeout === 'exec-timeout 0 0' ? 'warn' : undefined });
  const acl = t.find((l) => /^access-class /.test(l));
  if (acl) facts.push({ label: 'Access list', value: acl.slice(13) });
  if (t.includes('logging synchronous')) facts.push({ label: 'Logging synchronous', value: 'On', text: true });
  return facts;
};


/** Which section a top-level line belongs in, or 'filler'. */
export function sectionOf(head: string, body: string[]): SectionId | 'filler' {
  if (FILLER.some((re) => re.test(head))) return 'filler';
  if (/^(hostname|ip domain[- ]name|ip name-server|clock |boot system|ip default-gateway)/.test(head)) return /^ip default-gateway/.test(head) ? 'routing' : 'device';
  if (/^interface /.test(head)) return 'interfaces';
  if (/^(vlan |vtp |spanning-tree |errdisable |udld |port-channel )/.test(head)) return 'vlans';
  if (/^(router |ip route |ipv6 route |ip routing|ipv6 unicast-routing|route-map |ip prefix-list |ipv6 router |key chain )/.test(head)) return 'routing';
  if (/^(enable |username |aaa |service password-encryption|ip ssh |crypto key |access-list |ip access-list |ipv6 access-list |ip http server|ip http secure-server|login block-for|security passwords|tacacs|radius)/.test(head)) return 'security';
  if (/^line /.test(head)) return 'lines';
  if (/^(ip dhcp |ip nat |ntp |logging |snmp-server |banner |cdp |lldp |ip sla |track |ip ftp |ip tftp |monitor session |mac address-table |ip igmp |event manager |kron )/.test(head)) return 'services';
  if (/^(redundancy|control-plane)$/.test(head) && !body.length) return 'filler';
  return 'other';
}

const stored = (hashed: boolean): Fact => (hashed
  ? { label: 'Stored as', value: 'Hashed secret', tone: 'good', text: true }
  : { label: 'Stored as', value: 'Password, weak or no encryption', tone: 'warn', text: true });

function itemFor(id: SectionId, b: ConfigBlock): ConfigItem {
  const lines = [b.head, ...b.body];
  let title = b.head;
  let facts: Fact[] = [];
  const h = b.head;
  if (id === 'interfaces') { title = h.slice(10); facts = interfaceFacts(b.body); }
  else if (id === 'lines') facts = lineFacts(b.body);
  else if (/^vlan \S+$/.test(h)) {
    const name = b.body.map((l) => l.trim()).find((l) => /^name /.test(l));
    if (name) facts.push({ label: 'Name', value: name.slice(5) });
  } else if (/^router (ospf|eigrp|bgp|rip)/.test(h)) {
    const t = b.body.map((l) => l.trim());
    const rid = t.find((l) => /^(router-id|bgp router-id|eigrp router-id) /.test(l));
    if (rid) facts.push({ label: 'Router ID', value: rid.split(' ').pop()! });
    const nets = t.filter((l) => /^network /.test(l)).map((l) => l.slice(8));
    if (nets.length) facts.push({ label: 'Networks', value: nets.join(', ') });
    const nbr = t.filter((l) => /^neighbor \S+ remote-as /.test(l)).map((l) => l.split(' ')[1]);
    if (nbr.length) facts.push({ label: 'Neighbors', value: nbr.join(', ') });
    const pas = t.filter((l) => /^passive-interface /.test(l)).map((l) => l.slice(18));
    if (pas.length) facts.push({ label: 'Passive', value: pas.join(', ') });
  } else if (/^ip route /.test(h)) {
    const m = /^ip route (?:vrf \S+ )?(\S+) (\S+) (.+)$/.exec(h);
    if (m) { title = withPrefix(m[1], m[2]); if (title === '0.0.0.0/0') title = 'Default route'; facts.push({ label: 'Via', value: m[3] }); }
  } else if (/^username /.test(h)) {
    const m = /^username (\S+)(?: privilege (\d+))?.*?(secret|password)/.exec(h);
    title = `username ${h.split(' ')[1]}`;
    if (m?.[2]) facts.push({ label: 'Privilege', value: m[2] });
    if (m) facts.push(stored(m[3] === 'secret'));
  } else if (/^enable (secret|password)/.test(h)) {
    title = h.split(' ').slice(0, 2).join(' ');
    facts.push(stored(/^enable secret/.test(h)));
  } else if (/^ip dhcp pool /.test(h)) {
    const t = b.body.map((l) => l.trim());
    const net = /^network (\S+) (\S+)/.exec(t.find((l) => /^network /.test(l)) ?? '');
    if (net) facts.push({ label: 'Network', value: withPrefix(net[1], net[2]) });
    const gw = t.find((l) => /^default-router /.test(l));
    if (gw) facts.push({ label: 'Gateway', value: gw.slice(15) });
    const dns = t.find((l) => /^dns-server /.test(l));
    if (dns) facts.push({ label: 'DNS', value: dns.slice(11) });
  } else if (/^banner /.test(h)) {
    facts.push({ label: 'Text', value: b.body.map((l) => l.trim()).filter(Boolean).join(' ').slice(0, 80) });
  } else if (/^(ip access-list|ipv6 access-list) /.test(h)) {
    facts.push({ label: 'Rules', value: String(b.body.filter((l) => l.trim() && !/^\s*remark /.test(l)).length) });
  }
  return { title, facts, lines, titleText: title === 'Default route' };
}

/** Numbered access lists are one line per rule: show each list once, with its rules. */
function mergeAccessLists(blocks: ConfigBlock[]): ConfigBlock[] {
  const out: ConfigBlock[] = [];
  const byNumber = new Map<string, ConfigBlock>();
  for (const b of blocks) {
    const m = /^access-list (\S+) (.+)$/.exec(b.head);
    if (!m) { out.push(b); continue; }
    let list = byNumber.get(m[1]);
    if (!list) { list = { head: `access-list ${m[1]}`, body: [] }; byNumber.set(m[1], list); out.push(list); }
    list.body.push(` ${m[2]}`);
  }
  return out;
}

export function overview(read: ReadConfig): ConfigOverview {
  const sections = new Map<SectionId, ConfigSection>(SECTIONS.map((s) => [s.id, { ...s, items: [] }]));
  const ov: ConfigOverview = { sections: [], idleInterfaces: [], checks: [], hidden: [], complete: read.complete };
  for (const b of mergeAccessLists(read.blocks)) {
    if (/^hostname /.test(b.head)) ov.hostname = b.head.slice(9);
    if (/^version /.test(b.head)) ov.version = b.head.slice(8);
    const id = sectionOf(b.head, b.body);
    if (id === 'filler') { ov.hidden.push(b.head, ...b.body); continue; }
    if (id === 'interfaces' && b.body.every((l) => IDLE_IF_LINE.test(l.trim()))) {
      ov.idleInterfaces.push({ name: b.head.slice(10), shutdown: b.body.some((l) => l.trim() === 'shutdown') });
      continue;
    }
    if (/^access-list /.test(b.head)) {
      sections.get(id as SectionId)!.items.push({ title: b.head, facts: [{ label: 'Rules', value: String(b.body.filter((l) => !/^\s*remark /.test(l)).length) }], lines: b.body.map((l) => `${b.head} ${l.trim()}`) });
      continue;
    }
    sections.get(id as SectionId)!.items.push(itemFor(id as SectionId, b));
  }
  // Things worth a look: few and clear, so they aren't noise themselves.
  const heads = read.blocks.map((b) => b.head);
  if (heads.some((h) => /^enable password/.test(h)) && !heads.some((h) => /^enable secret/.test(h))) {
    ov.checks.push({ text: 'The enable password is stored with weak or no encryption.', tone: 'warn', detail: 'enable password' });
  }
  for (const b of read.blocks.filter((x) => /^line vty/.test(x.head))) {
    const t = b.body.map((l) => l.trim());
    const tr = t.find((l) => /^transport input /.test(l));
    if (tr && /telnet|all/.test(tr)) ov.checks.push({ text: 'Telnet is allowed on the remote access lines; it sends passwords as plain text.', tone: 'warn', detail: `${b.head}: ${tr}` });
    if (t.includes('no login')) ov.checks.push({ text: 'Remote access lines let anyone in without signing in.', tone: 'bad', detail: `${b.head}: no login` });
  }
  ov.sections = [...sections.values()].filter((s) => s.items.length);
  return ov;
}

/** All English texts this file hands to the view, for the translation test. */
export function runConfigTexts(): string[] {
  const labels = ['Description', 'State', 'Native VLAN', 'VLAN tag', 'Secondary IP', 'IP address', 'IPv6 address', 'Switch port', 'Access VLAN', 'Voice VLAN',
    'Allowed VLANs', 'EtherChannel', 'Access list', 'NAT', 'DHCP relay to', 'HSRP virtual IP', 'VRRP virtual IP', 'PortFast', 'Port security', 'Allows', 'Sign-in',
    'Password', 'Idle timeout', 'Logging synchronous', 'Name', 'Router ID', 'Networks', 'Neighbors', 'Passive', 'Via', 'Privilege', 'Stored as', 'Network',
    'Gateway', 'DNS', 'Text', 'Rules', 'Default route', 'Shut down', 'Enabled', 'On', 'Set', 'Hashed secret', 'Password, weak or no encryption'];
  return [...SECTIONS.map((s) => s.title), ...labels,
    'The enable password is stored with weak or no encryption.',
    'Telnet is allowed on the remote access lines; it sends passwords as plain text.',
    'Remote access lines let anyone in without signing in.'];
}

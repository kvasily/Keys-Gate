// Machine-wide admin policy: settings an administrator can lock for everyone on a computer.
// Read from a JSON file or (on Windows) the registry under Software\Policies\KeysGate, which the
// ADMX template in policy/ edits. Pure, so testable; loading lives in src/main/policy.ts.
import type { Protocol, SessionConfig, SessionTree, TreeNode } from './types';
import { stripSecrets } from './terminalPrefs';

export const PROTOCOLS: Protocol[] = ['ssh2', 'telnet', 'rlogin', 'raw', 'serial', 'local', 'rdp', 'tn3270', 'ftp', 'packettracer'];

export interface Policy {
  /** Passwords can't be saved in sessions or saved logins. */
  disableSavedPasswords?: boolean;
  /** The app never looks for updates. */
  disableUpdateCheck?: boolean;
  /** Only host keys already in the trusted list are accepted; new or changed keys are refused. */
  strictHostKeys?: boolean;
  /** A changed host key is refused instead of offering to accept it. */
  blockChangedHostKeys?: boolean;
  /** Scripts can't run (buttons, logon scripts, the Script menu and the command line). */
  disableScripts?: boolean;
  /** Local shell tabs can't be opened. */
  disableLocalShell?: boolean;
  /** Port forwarding is turned off for every session. */
  disablePortForwarding?: boolean;
  /** Agent forwarding is turned off for every session. */
  disableAgentForwarding?: boolean;
  /** Only these protocols can connect. Empty or missing: all. */
  allowedProtocols?: Protocol[];
  /** Always start in kiosk mode. */
  kiosk?: boolean;
  /** Extensions can't be installed, and installed ones don't load. */
  disableExtensions?: boolean;
}

export const POLICY_KEYS: { key: keyof Policy; registry: string; label: string }[] = [
  { key: 'disableSavedPasswords', registry: 'DisableSavedPasswords', label: 'Saving passwords is turned off' },
  { key: 'disableUpdateCheck', registry: 'DisableUpdateCheck', label: 'Update checks are turned off' },
  { key: 'strictHostKeys', registry: 'StrictHostKeys', label: 'Only trusted host keys are accepted' },
  { key: 'blockChangedHostKeys', registry: 'BlockChangedHostKeys', label: 'Changed host keys are refused' },
  { key: 'disableScripts', registry: 'DisableScripts', label: 'Scripts are turned off' },
  { key: 'disableLocalShell', registry: 'DisableLocalShell', label: 'Local shells are turned off' },
  { key: 'disablePortForwarding', registry: 'DisablePortForwarding', label: 'Port forwarding is turned off' },
  { key: 'disableAgentForwarding', registry: 'DisableAgentForwarding', label: 'Agent forwarding is turned off' },
  { key: 'allowedProtocols', registry: 'AllowedProtocols', label: 'Only some protocols are allowed' },
  { key: 'kiosk', registry: 'Kiosk', label: 'Kiosk mode' },
  { key: 'disableExtensions', registry: 'DisableExtensions', label: 'Extensions are turned off' },
];

function protocolList(v: unknown): Protocol[] | undefined {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\s]+/) : [];
  const out = items.map((p) => String(p).trim().toLowerCase().replace(/^ssh$/, 'ssh2')).filter((p): p is Protocol => (PROTOCOLS as string[]).includes(p));
  return out.length ? [...new Set(out)] : undefined;
}

/** Keeps the known keys with sensible types. Booleans also accept 1/0 and "true"/"false". */
export function normalisePolicy(raw: unknown): Policy {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Policy = {};
  for (const { key } of POLICY_KEYS) {
    const v = r[key];
    if (v === undefined || v === null) continue;
    if (key === 'allowedProtocols') {
      const list = protocolList(v);
      if (list) out.allowedProtocols = list;
    } else {
      const on = v === true || v === 1 || v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true');
      if (on) out[key] = true;
    }
  }
  return out;
}

/** Later sources win for allowedProtocols; a setting turned on anywhere stays on. */
export function mergePolicies(...list: Policy[]): Policy {
  const out: Policy = {};
  for (const p of list) {
    for (const { key } of POLICY_KEYS) {
      if (key === 'allowedProtocols') { if (p.allowedProtocols) out.allowedProtocols = p.allowedProtocols; } else if (p[key]) out[key] = true;
    }
  }
  return out;
}

/**
 * Reads the output of `reg query HKLM\Software\Policies\KeysGate`. Lines look like
 * `    DisableScripts    REG_DWORD    0x1` or `    AllowedProtocols    REG_SZ    ssh2,telnet`.
 */
export function policyFromRegistry(output: string): Policy {
  const raw: Record<string, unknown> = {};
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s+(\S+)\s+(REG_DWORD|REG_SZ|REG_EXPAND_SZ|REG_MULTI_SZ)\s*(.*)$/.exec(line);
    if (!m) continue;
    const entry = POLICY_KEYS.find((k) => k.registry.toLowerCase() === m[1].toLowerCase());
    if (!entry) continue;
    raw[entry.key] = m[2] === 'REG_DWORD' ? (parseInt(m[3], 16) ? 1 : 0) : m[3].replace(/\\0/g, ',').trim();
  }
  return normalisePolicy(raw);
}

export function isPolicyEmpty(p: Policy): boolean {
  return Object.keys(p).length === 0;
}

/** Why the policy blocks this session, or null. */
export function sessionBlocked(s: Pick<SessionConfig, 'protocol'>, p: Policy): string | null {
  if (p.disableLocalShell && s.protocol === 'local') return 'Local shells are turned off by your administrator.';
  if (p.allowedProtocols?.length && !p.allowedProtocols.includes(s.protocol)) return `Your administrator does not allow ${s.protocol === 'ssh2' ? 'SSH2' : s.protocol} connections.`;
  return null;
}

/** The session with whatever the policy turns off removed. */
export function applySessionPolicy(s: SessionConfig, p: Policy): SessionConfig {
  let out = s;
  if (p.disablePortForwarding && s.forwards?.length) out = { ...out, forwards: [] };
  if (p.disableAgentForwarding && s.agentForwarding) out = { ...out, agentForwarding: false };
  if (p.disableScripts && (s.logonScript || s.logonScriptArgs)) out = { ...out, logonScript: undefined, logonScriptArgs: undefined };
  return out;
}

/** Drops saved passwords from every session in a tree (used when the policy turns them off). */
export function stripTreePasswords(tree: SessionTree): SessionTree {
  const walk = (n: TreeNode): TreeNode => (n.type === 'session' ? { ...n, session: stripSecrets(n.session) } : { ...n, children: n.children.map(walk) });
  return { ...tree, root: walk(tree.root) as SessionTree['root'] };
}

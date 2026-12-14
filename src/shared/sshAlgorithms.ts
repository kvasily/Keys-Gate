// Per-session SSH algorithm choices: which key exchange, host key, cipher and MAC algorithms to
// offer, in what order, and whether to ask for compression. Pure, so testable.

export type AlgoKind = 'kex' | 'serverHostKey' | 'cipher' | 'hmac';

export const ALGO_KINDS: AlgoKind[] = ['kex', 'serverHostKey', 'cipher', 'hmac'];

export const ALGO_LABELS: Record<AlgoKind, string> = {
  kex: 'Key exchange',
  serverHostKey: 'Host key',
  cipher: 'Cipher',
  hmac: 'MAC',
};

/** What a session saves. A missing list means "the built-in defaults". */
export interface SshAlgorithmPrefs {
  kex?: string[];
  serverHostKey?: string[];
  cipher?: string[];
  hmac?: string[];
  /** Ask the server for zlib compression (useful on slow links). */
  compression?: boolean;
}

/** What the SSH library can do: its default lists, and everything it supports. */
export type AlgorithmCatalog = Record<AlgoKind, { defaults: string[]; supported: string[] }>;

/** The algorithms option for the SSH library, or undefined to leave every default alone. */
export interface ResolvedAlgorithms {
  kex?: string[];
  serverHostKey?: string[];
  cipher?: string[];
  hmac?: string[];
  compress?: string[];
}

/** Old algorithms that are off by default because they are weak; shown with a warning. */
export function isLegacy(catalog: AlgorithmCatalog, kind: AlgoKind, name: string): boolean {
  return !catalog[kind].defaults.includes(name);
}

/** Cleans a saved list: known names only, no repeats. An empty result means "use defaults". */
export function cleanList(catalog: AlgorithmCatalog, kind: AlgoKind, list: unknown): string[] | undefined {
  if (!Array.isArray(list)) return undefined;
  const supported = new Set(catalog[kind].supported);
  const out: string[] = [];
  for (const name of list) if (typeof name === 'string' && supported.has(name) && !out.includes(name)) out.push(name);
  return out.length ? out : undefined;
}

export function resolveAlgorithms(prefs: SshAlgorithmPrefs | undefined, catalog: AlgorithmCatalog): ResolvedAlgorithms | undefined {
  if (!prefs) return undefined;
  const out: ResolvedAlgorithms = {};
  for (const kind of ALGO_KINDS) {
    const list = cleanList(catalog, kind, prefs[kind]);
    if (list && !sameList(list, catalog[kind].defaults)) out[kind] = list;
  }
  // Preferring zlib@openssh.com starts compression after login, which is what OpenSSH does.
  if (prefs.compression) out.compress = ['zlib@openssh.com', 'zlib', 'none'];
  return Object.keys(out).length ? out : undefined;
}

/** Every supported algorithm, defaults first: for old devices that only speak legacy ones. */
export function legacyPrefs(catalog: AlgorithmCatalog, compression?: boolean): SshAlgorithmPrefs {
  const all = (k: AlgoKind) => [...catalog[k].defaults, ...catalog[k].supported.filter((n) => !catalog[k].defaults.includes(n))];
  return { kex: all('kex'), serverHostKey: all('serverHostKey'), cipher: all('cipher'), hmac: all('hmac'), ...(compression ? { compression } : {}) };
}

/** A one-line summary for lists and tooltips, such as "Custom ciphers, compression". */
export function describeAlgorithms(prefs: SshAlgorithmPrefs | undefined, catalog: AlgorithmCatalog): string {
  const r = resolveAlgorithms(prefs, catalog);
  if (!r) return 'Defaults';
  const parts = ALGO_KINDS.filter((k) => r[k]).map((k) => ALGO_LABELS[k].toLowerCase());
  const legacy = ALGO_KINDS.some((k) => r[k]?.some((n) => isLegacy(catalog, k, n)));
  return [parts.length ? `Custom ${parts.join(', ')}` : '', legacy ? 'legacy allowed' : '', r.compress ? 'compression' : ''].filter(Boolean).join('; ');
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * Reads an OpenSSH config algorithm list ("Ciphers", "MACs", ...): a plain list replaces the
 * defaults, "+a,b" adds to them, "-a" removes and "^a" puts first. Wildcards match like OpenSSH.
 */
export function fromOpenSshList(spec: string, catalog: AlgorithmCatalog, kind: AlgoKind): string[] | undefined {
  const v = spec.trim();
  if (!v) return undefined;
  const op = /^[+\-^]/.test(v) ? v[0] : '';
  const names = (op ? v.slice(1) : v).split(',').map((x) => x.trim()).filter(Boolean);
  const matchAll = (pattern: string) => {
    const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    return catalog[kind].supported.filter((n) => re.test(n));
  };
  const listed = names.flatMap(matchAll);
  const d = catalog[kind].defaults;
  let out: string[];
  if (op === '+') out = [...d, ...listed.filter((n) => !d.includes(n))];
  else if (op === '-') out = d.filter((n) => !listed.includes(n));
  else if (op === '^') out = [...listed, ...d.filter((n) => !listed.includes(n))];
  else out = listed;
  return cleanList(catalog, kind, out);
}

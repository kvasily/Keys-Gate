// Kerberos single sign-on for SSH ("gssapi-with-mic", RFC 4462), written from RFC 4120 (Kerberos),
// RFC 4121 (the Kerberos GSS-API mechanism) and the MIT credential cache file format.
//
// Tickets come from the user's credential cache (after `kinit`, or a domain login that writes a
// FILE: cache). When there is no usable ticket, the caller can ask for the Kerberos password and
// we get one from the KDC ourselves; that ticket stays in memory only. Electron-free.
import { randomInt } from 'node:crypto';
import { resolveSrv } from 'node:dns/promises';
import { createSocket } from 'node:dgram';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { userInfo } from 'node:os';
import { app, bitString, children, ctx, field, gstring, int, octets, parseTime, read, req, seq, time, tlv, toInt, toStr, type Node } from './der';
import { checksum, checksumTypeFor, decrypt, encrypt, isSupported, randomKey, stringToKey, SUPPORTED_ETYPES, type Key } from './krbCrypto';

export const KRB5_MECH_OID = Buffer.from('06092a864886f712010202', 'hex');
const NT_PRINCIPAL = 1, NT_SRV_HST = 3, NT_SRV_INST = 2;

// Key usage numbers (RFC 4120 7.5.1, RFC 4121 2).
const KU_AS_REQ_PA_ENC_TS = 1, KU_AS_REP_ENC = 3, KU_TGS_REQ_CKSUM = 6, KU_TGS_REQ_AUTH = 7, KU_TGS_REP_ENC = 8;
const KU_AP_REQ_AUTH = 11, KU_AP_REP_ENC = 12, KU_INITIATOR_SIGN = 25;

export interface Principal { type: number; realm: string; names: string[] }
export const principalString = (p: Principal) => `${p.names.join('/')}@${p.realm}`;

export interface Credential {
  client: Principal;
  server: Principal;
  key: Key;
  endtime: Date;
  /** The DER Ticket. */
  ticket: Buffer;
}

// ---------- configuration ----------

export interface KrbConfig {
  defaultRealm?: string;
  kdcs: Record<string, string[]>;
  domainRealm: [string, string][];
}

export function configPath(env = process.env, platform = process.platform): string | null {
  const candidates = [
    ...(env.KRB5_CONFIG ? env.KRB5_CONFIG.split(':') : []),
    ...(platform === 'win32' ? ['C:\\ProgramData\\MIT\\Kerberos5\\krb5.ini', 'C:\\Windows\\krb5.ini'] : ['/etc/krb5.conf']),
    ...(platform === 'darwin' ? ['/Library/Preferences/edu.mit.Kerberos'] : []),
  ];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

/** Reads the parts of krb5.conf we need: default realm, KDCs per realm, domain to realm mapping. */
export function parseKrb5Conf(text: string): KrbConfig {
  const cfg: KrbConfig = { kdcs: {}, domainRealm: [] };
  let section = '';
  let realm: string | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    if (!line) continue;
    const sec = /^\[(\w+)\]$/.exec(line);
    if (sec) { section = sec[1].toLowerCase(); realm = null; continue; }
    if (section === 'realms') {
      const open = /^([^=\s]+)\s*=\s*\{$/.exec(line);
      if (open) { realm = open[1]; continue; }
      if (line === '}') { realm = null; continue; }
      const kv = /^(\w+)\s*=\s*(.+)$/.exec(line);
      if (realm && kv && kv[1] === 'kdc') (cfg.kdcs[realm] ??= []).push(kv[2].trim());
      continue;
    }
    const kv = /^([^=\s]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    if (section === 'libdefaults' && kv[1] === 'default_realm') cfg.defaultRealm = kv[2].trim();
    if (section === 'domain_realm') cfg.domainRealm.push([kv[1].toLowerCase(), kv[2].trim()]);
  }
  return cfg;
}

export function loadConfig(): KrbConfig {
  const p = configPath();
  return p ? parseKrb5Conf(readFileSync(p, 'utf8')) : { kdcs: {}, domainRealm: [] };
}

/** The realm a host belongs to: [domain_realm] mapping, else `fallback` (the user's realm). */
export function realmForHost(cfg: KrbConfig, host: string, fallback: string): string {
  const h = host.toLowerCase();
  let best: [string, string] | null = null;
  for (const [dom, r] of cfg.domainRealm) {
    const match = dom.startsWith('.') ? h.endsWith(dom) || h === dom.slice(1) : h === dom;
    if (match && (!best || dom.length > best[0].length)) best = [dom, r];
  }
  return best?.[1] ?? fallback;
}

// ---------- credential cache (MIT "FILE:" format, versions 3 and 4) ----------

export function defaultCachePath(env = process.env): string | null {
  const name = env.KRB5CCNAME;
  if (name) {
    if (name.startsWith('FILE:')) return name.slice(5);
    if (/^[A-Z]+:/.test(name) && !/^[A-Za-z]:[\\/]/.test(name)) return null; // KCM:, KEYRING:, API:, MSLSA: ...
    return name;
  }
  if (process.platform === 'win32') return null;
  try { return `/tmp/krb5cc_${userInfo().uid}`; } catch { return null; }
}

class CacheReader {
  p = 0;
  constructor(readonly b: Buffer) {}
  u8() { return this.b[this.p++]; }
  u16() { const v = this.b.readUInt16BE(this.p); this.p += 2; return v; }
  u32() { const v = this.b.readUInt32BE(this.p); this.p += 4; return v; }
  data() { const n = this.u32(); const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  principal(v: number): Principal {
    const type = v === 0x0501 ? NT_PRINCIPAL : this.u32();
    let count = this.u32();
    if (v === 0x0501) count--;
    const realm = this.data().toString('utf8');
    const names: string[] = [];
    for (let i = 0; i < count; i++) names.push(this.data().toString('utf8'));
    return { type, realm, names };
  }
}

export function readCache(buf: Buffer): { principal: Principal; creds: Credential[] } {
  const r = new CacheReader(buf);
  const v = r.u16();
  if (v !== 0x0503 && v !== 0x0504) throw new Error('This credential cache version is not supported.');
  if (v === 0x0504) { const hl = r.u16(); r.p += hl; }
  const principal = r.principal(v);
  const creds: Credential[] = [];
  while (r.p < buf.length) {
    const client = r.principal(v);
    const server = r.principal(v);
    const etype = r.u16();
    const keyValue = r.data();
    r.u32(); r.u32(); // authtime, starttime
    const endtime = new Date(r.u32() * 1000);
    r.u32(); // renew till
    r.u8(); // is_skey
    r.u32(); // flags
    for (let n = r.u32(); n > 0; n--) { r.u16(); r.data(); } // addresses
    for (let n = r.u32(); n > 0; n--) { r.u16(); r.data(); } // authdata
    const ticket = r.data();
    r.data(); // second ticket
    if (server.realm === 'X-CACHECONF:') continue;
    creds.push({ client, server, key: { etype, value: Buffer.from(keyValue) }, endtime, ticket: Buffer.from(ticket) });
  }
  return { principal, creds };
}

// ---------- messages ----------

const principalDer = (p: { type: number; names: string[] }) => seq(ctx(0, int(p.type)), ctx(1, seq(...p.names.map(gstring))));

function parsePrincipal(n: Node, realm: string): Principal {
  return { type: toInt(req(n, 0, 'name type')), realm, names: children(req(n, 1, 'name')).map(toStr) };
}

const encData = (etype: number, cipher: Buffer) => seq(ctx(0, int(etype)), ctx(2, octets(cipher)));

function openEncData(n: Node, key: Key, usage: number): Buffer {
  const etype = toInt(req(n, 0, 'etype'));
  if (etype !== key.etype) throw new Error(`Kerberos: reply encrypted with type ${etype}, expected ${key.etype}.`);
  return decrypt(key, usage, req(n, 2, 'cipher').value);
}

const ERRORS: Record<number, string> = {
  6: 'the user is not known to the Kerberos server',
  7: 'the server is not registered in Kerberos (check the host name, or ask for a host/ principal)',
  14: 'no common encryption type with the Kerberos server',
  18: 'the account is disabled or locked',
  23: 'the password has expired',
  24: 'wrong password',
  32: 'the ticket has expired; run kinit again',
  37: 'the clocks of this computer and the Kerberos server differ too much',
  41: 'the server could not check the ticket (its keytab may be out of date)',
};

export class KerberosError extends Error {
  constructor(readonly code: number, readonly eData: Buffer | null, text?: string) {
    super(`Kerberos: ${ERRORS[code] ?? text ?? `error ${code}`}.`);
  }
}

function checkError(n: Node): void {
  if (n.tag !== 0x7e) return; // [APPLICATION 30] KRB-ERROR
  const code = toInt(req(n, 6, 'error code'));
  const text = field(n, 11);
  throw new KerberosError(code, field(n, 12)?.value ?? null, text ? toStr(text) : undefined);
}

function authenticator(cname: Principal, extra: { cksum?: Buffer; subkey?: Key; seq?: number }): Buffer {
  const now = new Date();
  return app(2, seq(
    ctx(0, int(5)),
    ctx(1, gstring(cname.realm)),
    ctx(2, principalDer(cname)),
    extra.cksum ? ctx(3, extra.cksum) : null,
    ctx(4, int(now.getUTCMilliseconds() * 1000)),
    ctx(5, time(now)),
    extra.subkey ? ctx(6, seq(ctx(0, int(extra.subkey.etype)), ctx(1, octets(extra.subkey.value)))) : null,
    extra.seq !== undefined ? ctx(7, int(extra.seq)) : null,
  ));
}

function apReq(cred: Credential, auth: Buffer, usage: number, mutual: boolean): Buffer {
  return app(14, seq(
    ctx(0, int(5)), ctx(1, int(14)),
    ctx(2, bitString(Buffer.from([mutual ? 0x20 : 0, 0, 0, 0]))),
    ctx(3, cred.ticket),
    ctx(4, encData(cred.key.etype, encrypt(cred.key, usage, auth))),
  ));
}

// ---------- talking to the KDC ----------

export type KdcSend = (realm: string, message: Buffer) => Promise<Buffer>;

function hostPort(s: string): [string, number] {
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (v6) return [v6[1], Number(v6[2] ?? 88)];
  const m = /^([^:]+)(?::(\d+))?$/.exec(s.replace(/^(tcp|udp|kkdcp):\/?\/?/, ''));
  return m ? [m[1], Number(m[2] ?? 88)] : [s, 88];
}

async function kdcAddresses(cfg: KrbConfig, realm: string): Promise<[string, number][]> {
  const listed = cfg.kdcs[realm] ?? Object.entries(cfg.kdcs).find(([r]) => r.toUpperCase() === realm.toUpperCase())?.[1];
  if (listed?.length) return listed.map(hostPort);
  try {
    const srv = await resolveSrv(`_kerberos._tcp.${realm.toLowerCase()}`);
    if (srv.length) return srv.sort((a, b) => a.priority - b.priority).map((s) => [s.name, s.port]);
  } catch { /* no SRV records */ }
  return [[realm.toLowerCase(), 88]];
}

function sendTcp(host: string, port: number, msg: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`The Kerberos server ${host}:${port} did not answer.`)); }, 10000);
    sock.on('error', (e) => { clearTimeout(timer); reject(e); });
    sock.on('connect', () => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(msg.length);
      sock.write(Buffer.concat([len, msg]));
    });
    sock.on('data', (d: Buffer) => {
      chunks.push(d);
      const all = Buffer.concat(chunks);
      if (all.length >= 4 && all.length >= 4 + all.readUInt32BE(0)) {
        clearTimeout(timer);
        sock.destroy();
        resolve(all.subarray(4, 4 + all.readUInt32BE(0)));
      }
    });
  });
}

function sendUdp(host: string, port: number, msg: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const s = createSocket(host.includes(':') ? 'udp6' : 'udp4');
    const timer = setTimeout(() => { s.close(); reject(new Error(`The Kerberos server ${host}:${port} did not answer.`)); }, 5000);
    s.on('message', (m) => { clearTimeout(timer); s.close(); resolve(m); });
    s.on('error', (e) => { clearTimeout(timer); s.close(); reject(e); });
    s.send(msg, port, host);
  });
}

export function kdcSender(cfg: KrbConfig): KdcSend {
  return async (realm, msg) => {
    let last: Error = new Error(`No Kerberos server found for ${realm}.`);
    for (const [host, port] of await kdcAddresses(cfg, realm)) {
      try { return await sendTcp(host, port, msg); } catch (e) { last = e as Error; }
      try {
        const reply = await sendUdp(host, port, msg);
        const n = read(reply);
        // KRB_ERR_RESPONSE_TOO_BIG: try the next server over TCP.
        if (n.tag === 0x7e && toInt(req(n, 6, 'code')) === 52) continue;
        return reply;
      } catch (e) { last = e as Error; }
    }
    throw new Error(`Could not reach a Kerberos server for ${realm}: ${last.message}`);
  };
}

function reqBody(cname: Principal | null, realm: string, sname: { type: number; names: string[] }, nonce: number, etypes: number[]): Buffer {
  const till = new Date(Date.now() + 24 * 3600 * 1000);
  return seq(
    ctx(0, bitString(Buffer.from([0x40, 0x81, 0, 0x10]))), // forwardable, renewable-ok, canonicalize
    cname ? ctx(1, principalDer(cname)) : null,
    ctx(2, gstring(realm)),
    ctx(3, principalDer(sname)),
    ctx(5, time(till)),
    ctx(7, int(nonce)),
    ctx(8, seq(...etypes.map(int))),
  );
}

function readKdcRep(reply: Buffer, key: Key, usage: number, nonce: number, expectTag: number): Credential {
  const n = read(reply);
  checkError(n);
  if (n.tag !== expectTag) throw new Error('Kerberos: unexpected reply from the server.');
  const crealm = toStr(req(n, 3, 'client realm'));
  const client = parsePrincipal(req(n, 4, 'client name'), crealm);
  const ticket = req(n, 5, 'ticket').raw;
  let enc: Node;
  try {
    enc = read(openEncData(req(n, 6, 'encrypted part'), key, usage));
  } catch (err) {
    if (usage === KU_AS_REP_ENC) throw new KerberosError(24, null);
    throw err;
  }
  const k = req(enc, 0, 'session key');
  if (toInt(req(enc, 2, 'nonce')) !== nonce) throw new Error('Kerberos: reply does not match the request.');
  const srealm = toStr(req(enc, 9, 'server realm'));
  return {
    client, server: parsePrincipal(req(enc, 10, 'server name'), srealm),
    key: { etype: toInt(req(k, 0, 'key type')), value: Buffer.from(req(k, 1, 'key').value) },
    endtime: parseTime(req(enc, 7, 'end time')),
    ticket: Buffer.from(ticket),
  };
}

/** Gets a ticket-granting ticket with a password (AS exchange with encrypted-timestamp pre-authentication). */
export async function getTgtWithPassword(user: Principal, password: string, send: KdcSend, etypes = SUPPORTED_ETYPES): Promise<Credential> {
  const krbtgt = { type: NT_SRV_INST, names: ['krbtgt', user.realm] };
  const asReq = (padata: Buffer | null, nonce: number) => app(10, seq(
    ctx(1, int(5)), ctx(2, int(10)),
    padata ? ctx(3, seq(padata)) : null,
    ctx(4, reqBody(user, user.realm, krbtgt, nonce, etypes)),
  ));
  // First ask without pre-authentication to learn the salt and encryption type.
  let info: { etype: number; salt: string; params?: Buffer } | null = null;
  let nonce = randomInt(1, 0x7fffffff);
  let reply = await send(user.realm, asReq(null, nonce));
  try {
    checkError(read(reply));
  } catch (err) {
    if (!(err instanceof KerberosError) || err.code !== 25 || !err.eData) throw err;
    info = etypeInfo(err.eData, user, etypes);
  }
  if (!info) {
    // No pre-authentication required: the reply is already the ticket, encrypted with the
    // password key. Its salt comes with it (or is the default one).
    const n = read(reply);
    if (n.tag !== 0x6b) throw new Error('Kerberos: unexpected reply from the server.');
    const etype = toInt(req(req(n, 6, 'encrypted part'), 0, 'etype'));
    const pad = field(n, 2);
    const hint = pad ? (() => { try { return etypeInfo(tlv(0x30, pad.value), user, [etype]); } catch { return null; } })() : null;
    const key = stringToKey(etype, password, hint?.salt ?? user.realm + user.names.join(''), hint?.params);
    return readKdcRep(reply, key, KU_AS_REP_ENC, nonce, 0x6b);
  }
  const key = stringToKey(info.etype, password, info.salt, info.params);
  const now = new Date();
  const ts = seq(ctx(0, time(now)), ctx(1, int(now.getUTCMilliseconds() * 1000)));
  const pa = seq(ctx(1, int(2)), ctx(2, octets(encData(key.etype, encrypt(key, KU_AS_REQ_PA_ENC_TS, ts)))));
  nonce = randomInt(1, 0x7fffffff);
  reply = await send(user.realm, asReq(pa, nonce));
  return readKdcRep(reply, key, KU_AS_REP_ENC, nonce, 0x6b);
}

function etypeInfo(eData: Buffer, user: Principal, etypes: number[]): { etype: number; salt: string; params?: Buffer } {
  const defaultSalt = user.realm + user.names.join('');
  const found: { etype: number; salt: string; params?: Buffer }[] = [];
  for (const pa of children(read(eData))) {
    const type = toInt(req(pa, 1, 'padata type'));
    if (type !== 19) continue; // PA-ETYPE-INFO2
    for (const e of children(read(req(pa, 2, 'padata value').value))) {
      const etype = toInt(req(e, 0, 'etype'));
      const salt = field(e, 1);
      found.push({ etype, salt: salt ? toStr(salt) : defaultSalt, params: field(e, 2)?.value });
    }
  }
  const pick = etypes.map((t) => found.find((f) => f.etype === t)).find(Boolean);
  if (!pick) throw new KerberosError(14, null);
  return pick;
}

/** Gets a service ticket with the TGT (TGS exchange). */
export async function getServiceTicket(tgt: Credential, service: { names: string[]; realm: string }, send: KdcSend, etypes = SUPPORTED_ETYPES): Promise<Credential> {
  const nonce = randomInt(1, 0x7fffffff);
  const body = reqBody(null, service.realm, { type: NT_SRV_HST, names: service.names }, nonce, etypes);
  const cksum = seq(ctx(0, int(checksumTypeFor(tgt.key.etype))), ctx(1, octets(checksum(tgt.key, KU_TGS_REQ_CKSUM, body))));
  const ap = apReq(tgt, authenticator(tgt.client, { cksum }), KU_TGS_REQ_AUTH, false);
  const tgsReq = app(12, seq(
    ctx(1, int(5)), ctx(2, int(12)),
    ctx(3, seq(seq(ctx(1, int(1)), ctx(2, octets(ap))))),
    ctx(4, body),
  ));
  // The TGT's own realm runs the KDC that can use it.
  return readKdcRep(await send(tgt.server.realm, tgsReq), tgt.key, KU_TGS_REP_ENC, nonce, 0x6d);
}

// ---------- GSS-API context (initiator side) ----------

const GSS_C_MUTUAL = 2, GSS_C_INTEG = 32;

function gssWrap(tokId: number, inner: Buffer): Buffer {
  return tlv(0x60, Buffer.concat([KRB5_MECH_OID, Buffer.from([tokId >> 8, tokId & 0xff]), inner]));
}

function gssUnwrap(token: Buffer): { tokId: number; inner: Buffer } {
  const n = read(token);
  if (n.tag !== 0x60) throw new Error('Kerberos: not a GSS-API token.');
  const oid = read(n.value);
  if (!oid.raw.equals(KRB5_MECH_OID)) throw new Error('Kerberos: the server answered with another mechanism.');
  const rest = n.value.subarray(oid.end);
  return { tokId: rest.readUInt16BE(0), inner: rest.subarray(2) };
}

/** One SSH login's Kerberos context: makes the AP-REQ token, checks the AP-REP, signs the MIC. */
export class KerberosContext {
  readonly mechOid = KRB5_MECH_OID;
  complete = false;
  private subkey: Key;
  private acceptorSubkey: Key | null = null;
  private readonly seqNumber = randomInt(0, 0x3fffffff);

  constructor(private readonly cred: Credential) {
    this.subkey = randomKey(cred.key.etype);
  }

  /** null starts the exchange; afterwards the server's token. Returns the token to send, if any. */
  step(token: Buffer | null): Buffer | null {
    if (!token) {
      // RFC 4121 4.1.1: checksum type 0x8003 carries the channel binding (none) and flags.
      const c = Buffer.alloc(24);
      c.writeUInt32LE(16, 0);
      c.writeUInt32LE(GSS_C_MUTUAL | GSS_C_INTEG, 20);
      const cksum = seq(ctx(0, int(0x8003)), ctx(1, octets(c)));
      const auth = authenticator(this.cred.client, { cksum, subkey: this.subkey, seq: this.seqNumber });
      return gssWrap(0x0100, apReq(this.cred, auth, KU_AP_REQ_AUTH, true));
    }
    const { tokId, inner } = gssUnwrap(token);
    const n = read(inner);
    if (tokId === 0x0300) checkError(n);
    if (tokId !== 0x0200 || n.tag !== 0x6f) throw new Error('Kerberos: unexpected reply from the SSH server.');
    const enc = read(openEncData(req(n, 2, 'encrypted part'), this.cred.key, KU_AP_REP_ENC));
    const sk = field(enc, 2);
    if (sk) this.acceptorSubkey = { etype: toInt(req(sk, 0, 'key type')), value: Buffer.from(req(sk, 1, 'key').value) };
    this.complete = true;
    return null;
  }

  /** RFC 4121 4.2.6.1 MIC token over `data`. */
  getMic(data: Buffer): Buffer {
    if (!this.complete) throw new Error('Kerberos: the context is not complete.');
    const key = this.acceptorSubkey ?? this.subkey;
    const header = Buffer.alloc(16, 0xff);
    header[0] = 0x04; header[1] = 0x04;
    header[2] = this.acceptorSubkey ? 0x04 : 0x00;
    header.writeUInt32BE(0, 8);
    header.writeUInt32BE(this.seqNumber >>> 0, 12);
    return Buffer.concat([header, checksum(key, KU_INITIATOR_SIGN, Buffer.concat([data, header]))]);
  }
}

// ---------- putting it together ----------

export interface TicketSource {
  /** Where the tickets came from, for messages. */
  describe: string;
  client: Principal;
  find(service: Principal): Credential | undefined;
  tgt(realm: string): Credential | undefined;
}

export function cacheSource(path: string): TicketSource {
  const { principal, creds } = readCache(readFileSync(path));
  const valid = creds.filter((c) => c.endtime.getTime() > Date.now() + 30000 && isSupported(c.key.etype));
  const same = (a: Principal, b: Principal) => a.realm.toUpperCase() === b.realm.toUpperCase() && a.names.join('/').toLowerCase() === b.names.join('/').toLowerCase();
  return {
    describe: `the credential cache ${path}`,
    client: principal,
    find: (service) => valid.find((c) => same(c.server, service)),
    tgt: (realm) => valid.find((c) => c.server.names[0] === 'krbtgt' && c.server.names[1]?.toUpperCase() === realm.toUpperCase()),
  };
}

/** Tickets obtained in this run of the app (from a password), kept in memory only. */
const memoryTgts = new Map<string, Credential>();

export function rememberTgt(cred: Credential): void {
  memoryTgts.set(principalString(cred.client).toLowerCase(), cred);
}

export function memoryTgt(user: string): Credential | undefined {
  const c = memoryTgts.get(user.toLowerCase());
  return c && c.endtime.getTime() > Date.now() + 30000 ? c : undefined;
}

export function forgetTgts(): void {
  memoryTgts.clear();
}

/**
 * Finds or fetches a service ticket for host/<host>. `tgt` is a ticket-granting ticket to use
 * when the cache has none for that service.
 */
export async function serviceCredential(opts: {
  host: string;
  servicePrincipal?: string;
  source?: TicketSource;
  tgt?: Credential;
  cfg: KrbConfig;
  send: KdcSend;
}): Promise<Credential> {
  const client = opts.tgt?.client ?? opts.source?.client;
  if (!client) throw new Error('Kerberos: no ticket available.');
  let names = ['host', opts.host.toLowerCase()];
  let realm = realmForHost(opts.cfg, opts.host, client.realm);
  if (opts.servicePrincipal?.trim()) {
    const [n, r] = opts.servicePrincipal.trim().split('@');
    names = n.split('/');
    if (r) realm = r;
  }
  const service: Principal = { type: NT_SRV_HST, realm, names };
  const cached = opts.source?.find(service);
  if (cached) return cached;
  const tgt = opts.tgt ?? opts.source?.tgt(client.realm);
  if (!tgt) throw new Error(`Kerberos: no valid ticket-granting ticket for ${client.realm}. Run kinit, or let the app ask for your Kerberos password.`);
  return getServiceTicket(tgt, { names, realm }, opts.send);
}

export function parsePrincipalName(text: string, defaultRealm: string): Principal {
  const [n, r] = text.split('@');
  return { type: NT_PRINCIPAL, realm: r || defaultRealm, names: n.split('/') };
}


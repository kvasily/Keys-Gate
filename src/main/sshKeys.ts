// Key types the SSH library can't use on its own: OpenSSH certificates (from a file or an agent)
// and FIDO security keys (sk-..., through an agent). Electron-free.
//
// The library takes any object that behaves like its parsed keys. We derive ours from a real parsed
// key so the library accepts them, and return the full signature blob ({ sshSignatureBlob }) that
// our small patch to the library (patches/ssh2+*.patch) sends as is.
import { utils, type ParsedKey } from 'ssh2';

export interface SignatureBlob {
  sshSignatureBlob: Buffer;
}

/** Reads SSH wire-format strings and integers. */
export class WireReader {
  private pos = 0;
  constructor(private readonly buf: Buffer) {}
  string(): Buffer {
    if (this.pos + 4 > this.buf.length) throw new Error('Truncated data');
    const len = this.buf.readUInt32BE(this.pos);
    const start = this.pos + 4;
    if (start + len > this.buf.length) throw new Error('Truncated data');
    this.pos = start + len;
    return this.buf.subarray(start, start + len);
  }
  text(): string {
    return this.string().toString('utf8');
  }
  uint32(): number {
    if (this.pos + 4 > this.buf.length) throw new Error('Truncated data');
    const v = this.buf.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  uint64(): bigint {
    if (this.pos + 8 > this.buf.length) throw new Error('Truncated data');
    const v = this.buf.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }
  byte(): number {
    if (this.pos >= this.buf.length) throw new Error('Truncated data');
    return this.buf[this.pos++];
  }
  get done(): boolean {
    return this.pos >= this.buf.length;
  }
}

export function wireString(data: Buffer | string): Buffer {
  const b = typeof data === 'string' ? Buffer.from(data) : data;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return Buffer.concat([len, b]);
}

function mpint(raw: Buffer): Buffer {
  let i = 0;
  while (i < raw.length - 1 && raw[i] === 0) i++;
  let v = raw.subarray(i);
  if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
  return wireString(v);
}

/** ECDSA signatures come out of Node as DER; SSH wants two mpints. */
export function derToSshEcdsa(der: Buffer): Buffer {
  // SEQUENCE { INTEGER r, INTEGER s }
  let p = 0;
  if (der[p++] !== 0x30) throw new Error('Bad ECDSA signature');
  let len = der[p++];
  if (len & 0x80) p += len & 0x7f;
  const int = () => {
    if (der[p++] !== 0x02) throw new Error('Bad ECDSA signature');
    len = der[p++];
    const v = der.subarray(p, p + len);
    p += len;
    return v;
  };
  const r = int();
  const s = int();
  return Buffer.concat([mpint(r), mpint(s)]);
}

// ---------- certificates ----------

export interface CertificateInfo {
  /** e.g. ssh-ed25519-cert-v01@openssh.com */
  type: string;
  /** The key algorithm inside, e.g. ssh-ed25519 */
  baseType: string;
  blob: Buffer;
  comment: string;
  serial: bigint;
  /** 1 user, 2 host */
  certType: number;
  keyId: string;
  principals: string[];
  /** Seconds since 1970; 0 and 2^64-1 mean "always". */
  validAfter: bigint;
  validBefore: bigint;
  /** The certified public key in plain form (type + key fields), to match against a private key. */
  publicKey: Buffer;
}

const CERT_SUFFIX = '-cert-v01@openssh.com';

export function isCertType(type: string): boolean {
  return type.endsWith(CERT_SUFFIX);
}

export function isSkType(type: string): boolean {
  return /^sk-/.test(type);
}

/** Reads a certificate from its blob (the base64 part of an id_*-cert.pub line, decoded). */
export function parseCertificate(blob: Buffer, comment = ''): CertificateInfo {
  const r = new WireReader(blob);
  const type = r.text();
  if (!isCertType(type)) throw new Error(`Not an OpenSSH certificate (${type}).`);
  const baseType = type.slice(0, -CERT_SUFFIX.length);
  r.string(); // nonce
  // The key-specific public fields, which follow the nonce.
  const fields: Buffer[] = [];
  const count: Record<string, number> = {
    'ssh-ed25519': 1, 'ssh-rsa': 2, 'ssh-dss': 4,
    'ecdsa-sha2-nistp256': 2, 'ecdsa-sha2-nistp384': 2, 'ecdsa-sha2-nistp521': 2,
    'sk-ssh-ed25519@openssh.com': 2, 'sk-ecdsa-sha2-nistp256@openssh.com': 3,
  };
  const n = count[baseType];
  if (!n) throw new Error(`Unsupported certificate key type: ${baseType}`);
  for (let i = 0; i < n; i++) fields.push(r.string());
  const serial = r.uint64();
  const certType = r.uint32();
  const keyId = r.text();
  const principalsReader = new WireReader(r.string());
  const principals: string[] = [];
  while (!principalsReader.done) principals.push(principalsReader.text());
  const validAfter = r.uint64();
  const validBefore = r.uint64();
  // RSA certificates store e then n, the same order as the plain public key.
  const publicKey = Buffer.concat([wireString(baseType), ...fields.map(wireString)]);
  return { type, baseType, blob, comment, serial, certType, keyId, principals, validAfter, validBefore, publicKey };
}

/** Reads an "id_ed25519-cert.pub" style line. */
export function parseCertificateLine(text: string): CertificateInfo {
  const m = /^\s*(\S+)\s+([A-Za-z0-9+/=]+)\s*(.*)$/.exec(text.trim());
  if (!m) throw new Error('The certificate file is not in OpenSSH format.');
  const cert = parseCertificate(Buffer.from(m[2], 'base64'), m[3]);
  if (cert.type !== m[1]) throw new Error('The certificate file is damaged (its type does not match).');
  return cert;
}

const FOREVER = 0xffffffffffffffffn;

/** Is the certificate valid at `now`? Returns a problem to show, or null. */
export function certificateProblem(cert: CertificateInfo, now = new Date()): string | null {
  const t = BigInt(Math.floor(now.getTime() / 1000));
  if (cert.certType !== 1) return 'This is a host certificate, not a user certificate.';
  if (cert.validAfter > t) return `The certificate is not valid until ${formatCertTime(cert.validAfter)}.`;
  if (cert.validBefore !== FOREVER && cert.validBefore <= t) return `The certificate expired on ${formatCertTime(cert.validBefore)}.`;
  return null;
}

export function formatCertTime(t: bigint): string {
  if (t === 0n || t === FOREVER) return 'forever';
  return new Date(Number(t) * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

/** RSA certificates are offered with SHA-2 signatures; servers refuse SHA-1 ones. */
function certAlgorithm(cert: CertificateInfo): { outer: string; inner: string; hash?: string } {
  if (cert.baseType === 'ssh-rsa') return { outer: `rsa-sha2-512${CERT_SUFFIX}`, inner: 'rsa-sha2-512', hash: 'sha512' };
  return { outer: cert.type, inner: cert.baseType };
}

/** Wraps a private key so the SSH library logs in with its certificate. */
export function certifiedKey(privateKey: ParsedKey, cert: CertificateInfo): ParsedKey {
  if (!privateKey.getPublicSSH().equals(cert.publicKey)) throw new Error('The certificate is for a different key.');
  const { outer, inner, hash } = certAlgorithm(cert);
  const key = Object.create(privateKey) as ParsedKey & { sign: (data: Buffer) => SignatureBlob | Error };
  Object.defineProperties(key, {
    type: { value: outer },
    comment: { value: cert.comment || privateKey.comment },
    getPublicSSH: { value: () => cert.blob },
    sign: {
      value: (data: Buffer) => {
        const sig = privateKey.sign(data, hash);
        if (sig instanceof Error) return sig;
        const raw = inner.startsWith('ecdsa-') ? derToSshEcdsa(sig) : sig;
        return { sshSignatureBlob: Buffer.concat([wireString(inner), wireString(raw)]) };
      },
    },
  });
  return key;
}

// ---------- keys held by an agent ----------

// Any parsed key will do as the base for keys the library can't parse itself.
let baseKey: ParsedKey | null = null;
function base(): ParsedKey {
  if (!baseKey) {
    const k = utils.parseKey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMhgsL2+oj6CuOwGVW3c0Ru5hOW8s7Z+D+zmM10zCdh9 base');
    if (k instanceof Error || Array.isArray(k)) throw new Error('Could not set up agent keys.');
    baseKey = k;
  }
  return baseKey;
}

export interface AgentKeyInfo {
  type: string;
  blob: Buffer;
  comment: string;
}

/**
 * A key the agent holds that the library can't parse: a certificate or a FIDO key. The agent does
 * the signing (for FIDO keys, by asking you to touch the key), so only the public parts are here.
 */
export function agentOnlyKey(info: AgentKeyInfo): ParsedKey & { agentBlob: Buffer; agentType: string } {
  let type = info.type;
  if (isCertType(type) && type.startsWith('ssh-rsa-')) type = `rsa-sha2-512${CERT_SUFFIX}`;
  const key = Object.create(base());
  Object.defineProperties(key, {
    type: { value: type },
    agentType: { value: info.type },
    agentBlob: { value: info.blob },
    comment: { value: info.comment },
    getPublicSSH: { value: () => info.blob },
    isPrivateKey: { value: () => false },
    sign: { value: () => new Error('Signed by the agent') },
    equals: { value: (other: unknown) => !!other && typeof (other as ParsedKey).getPublicSSH === 'function' && (other as ParsedKey).getPublicSSH().equals(info.blob) },
  });
  return key;
}

/** Key types the library handles natively; anything else from the agent goes through agentOnlyKey. */
export function libraryParses(type: string): boolean {
  return !isCertType(type) && !isSkType(type);
}

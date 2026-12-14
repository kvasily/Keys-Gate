// A client for OpenSSH-compatible agents (SSH_AUTH_SOCK, or a named pipe on Windows) that, unlike
// the SSH library's own, also offers certificates and FIDO security keys (sk-...) the agent holds.
// Electron-free.
import { connect } from 'node:net';
import { BaseAgent, utils, type ParsedKey } from 'ssh2';
import { WireReader, agentOnlyKey, isCertType, libraryParses, wireString, type AgentKeyInfo, type SignatureBlob } from './sshKeys';

const REQUEST_IDENTITIES = 11;
const IDENTITIES_ANSWER = 12;
const SIGN_REQUEST = 13;
const SIGN_RESPONSE = 14;
const FAILURE = 5;
const RSA_SHA2_256 = 2;
const RSA_SHA2_512 = 4;

/** Sends one request and returns the reply payload (type byte first). */
export function agentRequest(socketPath: string, type: number, body: Buffer, timeoutMs = 60000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const sock = connect(socketPath);
    const chunks: Buffer[] = [];
    let got = 0;
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('The SSH agent did not answer.')); }, timeoutMs);
    const done = (err: Error | null, value?: Buffer) => {
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err); else resolve(value!);
    };
    sock.on('error', (e) => done(new Error(`Cannot reach the SSH agent: ${e.message}`)));
    sock.on('connect', () => {
      const head = Buffer.alloc(5);
      head.writeUInt32BE(body.length + 1);
      head[4] = type;
      sock.write(Buffer.concat([head, body]));
    });
    sock.on('data', (d: Buffer) => {
      chunks.push(d);
      got += d.length;
      const all = Buffer.concat(chunks, got);
      if (all.length >= 4 && all.length >= 4 + all.readUInt32BE(0)) done(null, all.subarray(4, 4 + all.readUInt32BE(0)));
    });
    sock.on('end', () => done(new Error('The SSH agent closed the connection.')));
  });
}

export async function listAgentKeys(socketPath: string): Promise<AgentKeyInfo[]> {
  const reply = await agentRequest(socketPath, REQUEST_IDENTITIES, Buffer.alloc(0));
  if (reply[0] !== IDENTITIES_ANSWER) throw new Error('The SSH agent refused to list keys.');
  const r = new WireReader(reply.subarray(1));
  const n = r.uint32();
  const keys: AgentKeyInfo[] = [];
  for (let i = 0; i < n; i++) {
    const blob = Buffer.from(r.string());
    const comment = r.text();
    keys.push({ type: new WireReader(blob).text(), blob, comment });
  }
  return keys;
}

/** Asks the agent to sign; returns the full SSH signature blob. */
export async function agentSign(socketPath: string, blob: Buffer, data: Buffer, flags: number): Promise<Buffer> {
  const f = Buffer.alloc(4);
  f.writeUInt32BE(flags);
  // Signing with a security key waits for a touch, so allow time for it.
  const reply = await agentRequest(socketPath, SIGN_REQUEST, Buffer.concat([wireString(blob), wireString(data), f]), 120000);
  if (reply[0] === FAILURE) throw new Error('The SSH agent refused to sign (for a security key: was it touched, and is its PIN set?).');
  if (reply[0] !== SIGN_RESPONSE) throw new Error('Unexpected reply from the SSH agent.');
  return Buffer.from(new WireReader(reply.subarray(1)).string());
}

type AgentKey = ParsedKey & { agentBlob?: Buffer; agentType?: string };

export class FullAgent extends BaseAgent<ParsedKey> {
  constructor(private readonly socketPath: string) {
    super();
  }

  getIdentities(cb: (err: Error | undefined, keys?: ParsedKey[]) => void): void {
    listAgentKeys(this.socketPath).then((list) => {
      const keys: ParsedKey[] = [];
      for (const info of list) {
        if (!libraryParses(info.type)) { keys.push(agentOnlyKey(info)); continue; }
        const k = utils.parseKey(info.blob);
        if (k instanceof Error) continue; // a type the library doesn't know
        const one = Array.isArray(k) ? k[0] : k;
        one.comment = one.comment || info.comment;
        keys.push(one);
      }
      cb(undefined, keys);
    }, (err: Error) => cb(err));
  }

  sign(pubKey: ParsedKey, data: Buffer, options: { hash?: string } | ((err: Error | undefined, sig?: Buffer) => void), cb?: (err: Error | undefined, sig?: Buffer) => void): boolean {
    if (typeof options === 'function') { cb = options; options = {}; }
    const done = cb ?? (() => {});
    const key = pubKey as AgentKey;
    const special = !!key.agentBlob;
    const blob = key.agentBlob ?? key.getPublicSSH();
    let flags = 0;
    if (special && key.agentType && isCertType(key.agentType) && key.agentType.startsWith('ssh-rsa-')) flags = RSA_SHA2_512;
    else if (!special && key.type === 'ssh-rsa') flags = options?.hash === 'sha512' ? RSA_SHA2_512 : options?.hash === 'sha256' ? RSA_SHA2_256 : 0;
    agentSign(this.socketPath, blob, data, flags).then((full) => {
      // Certificates and security keys: send the agent's signature exactly as it is.
      if (special) return done(undefined, { sshSignatureBlob: full } satisfies SignatureBlob as unknown as Buffer);
      const r = new WireReader(full);
      r.string();
      done(undefined, Buffer.from(r.string()));
    }, (err: Error) => done(err));
    return true;
  }
}

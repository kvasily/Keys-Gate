// ssh2's generateKeyPairSync drops a leading zero byte from Ed25519 public keys, so about 1 in
// 256 keys it makes cannot be parsed back. Tests use this wrapper, which retries until the key parses.
import { utils } from 'ssh2';

type Opts = { comment?: string; passphrase?: string; cipher?: string; rounds?: number; bits?: number };

export function keyPair(type: 'ed25519' | 'rsa' | 'ecdsa' = 'ed25519', opts: Opts = {}): { private: string; public: string } {
  const gen = utils.generateKeyPairSync as unknown as (t: string, o: Opts) => { private: string; public: string };
  for (let i = 0; i < 20; i++) {
    const pair = gen(type, opts);
    if (!(utils.parseKey(pair.private, opts.passphrase) instanceof Error)) return pair;
  }
  throw new Error('Could not generate a usable test key.');
}

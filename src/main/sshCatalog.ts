// The algorithms the SSH library offers by default and can support, for the session settings.
import type { AlgorithmCatalog } from '../shared/sshAlgorithms';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const c = require('ssh2/lib/protocol/constants.js') as Record<string, string[]>;

export function sshCatalog(): AlgorithmCatalog {
  const pick = (name: string) => ({ defaults: [...c[`DEFAULT_${name}`]], supported: [...c[`SUPPORTED_${name}`]] });
  return { kex: pick('KEX'), serverHostKey: pick('SERVER_HOST_KEY'), cipher: pick('CIPHER'), hmac: pick('MAC') };
}

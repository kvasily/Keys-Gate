import { extname } from 'node:path';
import type { PgpRunRequest } from '../shared/types';

/** Suggested output name: adds .gpg / .asc / .sig, or takes .gpg / .pgp / .asc off when decrypting. */
export function pgpOutputName(input: string, op: PgpRunRequest['op'], armor: boolean, mode?: string): string {
  if (op === 'decrypt' || op === 'verify') {
    const ext = extname(input).toLowerCase();
    return ['.gpg', '.pgp', '.asc'].includes(ext) ? input.slice(0, -ext.length) : `${input}.out`;
  }
  if (op === 'sign' && mode === 'detached') return `${input}.${armor ? 'asc' : 'sig'}`;
  return `${input}.${armor ? 'asc' : 'gpg'}`;
}

// Converts between a session's character encoding and the UTF-8 the terminal uses.
// Raw byte paths (file transfers) bypass this. Electron-free.
import iconv from 'iconv-lite';
import { isDefaultEncoding } from '../shared/encodings';

function usable(encoding: string | undefined): string | null {
  if (isDefaultEncoding(encoding)) return null;
  return iconv.encodingExists(encoding!) ? encoding! : null;
}

/** Text typed by the user to bytes in the host's encoding. Characters it lacks become '?'. */
export function textEncoder(encoding: string | undefined): (text: string) => Buffer {
  const enc = usable(encoding);
  return enc ? (text) => iconv.encode(text, enc) : (text) => Buffer.from(text, 'utf8');
}

/**
 * Bytes from the host in its encoding to UTF-8 bytes, keeping state for characters split across
 * chunks. Null for UTF-8 (or an unknown name), where bytes pass through untouched.
 */
export function textDecoder(encoding: string | undefined): ((data: Uint8Array) => Uint8Array) | null {
  const enc = usable(encoding);
  if (!enc) return null;
  const decoder = iconv.getDecoder(enc);
  return (data) => Buffer.from(decoder.write(Buffer.from(data)), 'utf8');
}

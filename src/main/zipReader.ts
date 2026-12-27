// Reads a .zip into memory, for files that may come from anyone: every size is checked before it
// is used, and there are limits on the number of files and on what they unpack to.
import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipFile {
  /** Path in the zip, with "/" between folders; ends with "/" for a folder. */
  path: string;
  data: Buffer;
  /** ms since 1970, or 0. */
  modified: number;
}

const MAX_ENTRIES = 20_000;
export const MAX_UNPACKED = 200 * 1024 * 1024;

const damaged = () => new Error('That zip file is damaged.');

export function readZip(zip: Buffer, limit = MAX_UNPACKED): ZipFile[] {
  let end = -1;
  // The end record is last, before a comment of at most 64 KB.
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('That is not a zip file.');
  const count = zip.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new Error('That zip file is too large to import.');
  const out: ZipFile[] = [];
  let at = zip.readUInt32LE(end + 16);
  let left = limit;
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const [time, date] = [zip.readUInt16LE(at + 12), zip.readUInt16LE(at + 14)];
    const [crc, packed, size] = [zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)];
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    // Some Windows tools write "\" between folders.
    const path = zip.toString('utf8', at + 46, at + 46 + nameLength).replace(/\\/g, '/');
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (path.endsWith('/')) { out.push({ path, data: Buffer.alloc(0), modified: 0 }); continue; }
    if (flags & 1) throw new Error('That zip file has its own password. Unpack it first.');
    if (size > left) throw new Error('That zip file is too large to import.');
    left -= size;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw damaged();
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (from + packed > zip.length) throw damaged();
    const raw = zip.subarray(from, from + packed);
    let data: Buffer;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = size ? inflateRawSync(raw, { maxOutputLength: size }) : Buffer.alloc(0); } catch { throw damaged(); }
    } else throw new Error('That zip file is packed in a way that can’t be read here. Unpack it first.');
    if (data.length !== size || crc32(data) !== crc) throw damaged();
    const when = new Date(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2);
    out.push({ path, data, modified: when.getTime() || 0 });
  }
  return out;
}

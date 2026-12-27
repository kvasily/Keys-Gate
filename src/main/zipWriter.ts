// Writes a small .zip in memory: UTF-8 names, deflate, no ZIP64 (so under 65,535 entries and 4 GB).
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntry {
  /** Path in the zip with "/" between folders; ends with "/" for a folder. */
  path: string;
  data: Buffer;
  /** ms since 1970. */
  modified: number;
}

const UTF8_NAMES = 0x0800;

/** Zip keeps local time in 2-second steps, from 1980 on. */
function dosTime(ms: number): { time: number; date: number } {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 1980 || d.getFullYear() > 2107) return { time: 0, date: 0x21 };
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function writeZip(entries: ZipEntry[]): Buffer {
  if (entries.length > 0xfffe) throw new Error('That is too many notes for one zip file.');
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.path, 'utf8');
    const isDir = e.path.endsWith('/');
    const packed = isDir ? Buffer.alloc(0) : deflateRawSync(e.data);
    const { time, date } = dosTime(e.modified);
    // The fields both headers share, from "version needed" to the extra field's length.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(isDir ? 0 : 8, 4);
    common.writeUInt16LE(time, 6);
    common.writeUInt16LE(date, 8);
    common.writeUInt32LE(isDir ? 0 : crc32(e.data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(isDir ? 0 : e.data.length, 18);
    common.writeUInt16LE(name.length, 22);
    local.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, packed);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(isDir ? 0x10 : 0, 6); // the DOS folder attribute
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, name);
    offset += 4 + common.length + name.length + packed.length;
  }
  const directory = Buffer.concat(central);
  if (offset + directory.length > 0xffffffff) throw new Error('Those notes are too large for one zip file.');
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

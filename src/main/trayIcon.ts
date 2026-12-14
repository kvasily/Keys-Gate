// Draws the tray icon (a small terminal window with a prompt) as PNG bytes, so no image file is
// needed. Electron-free.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Encodes RGBA pixels (size x size) as a PNG. */
export function encodePng(size: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) Buffer.from(rgba.subarray(y * size * 4, (y + 1) * size * 4)).copy(raw, y * (size * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The icon at 16, 32 or another size: a rounded dark window, a teal ">" and an underscore cursor. */
export function trayIconPng(size = 32): Buffer {
  const px = new Uint8Array(size * size * 4);
  const set = (x: number, y: number, [r, g, b, a]: number[]) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    px.set([r, g, b, a], (y * size + x) * 4);
  };
  const s = size / 16;
  const bg = [0x1f, 0x26, 0x30, 255];
  const edge = [0x5b, 0x6b, 0x7d, 255];
  const teal = [0x2b, 0xc2, 0xa5, 255];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const corner = (x < s && y < s) || (x >= size - s && y < s) || (x < s && y >= size - s) || (x >= size - s && y >= size - s);
      if (corner) continue;
      const border = x < s || y < s || x >= size - s || y >= size - s;
      set(x, y, border ? edge : bg);
    }
  }
  // ">" from (4,5) to (7,8) and back to (4,11), two units thick.
  const line = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
    const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * s * 2);
    for (let i = 0; i <= steps; i++) {
      const x = (x0 + ((x1 - x0) * i) / steps) * s;
      const y = (y0 + ((y1 - y0) * i) / steps) * s;
      for (let dx = 0; dx < Math.max(1, 1.5 * s); dx++) for (let dy = 0; dy < Math.max(1, 1.5 * s); dy++) set(Math.floor(x + dx), Math.floor(y + dy), c);
    }
  };
  line(4, 4.5, 7.5, 7.5, teal);
  line(7.5, 7.5, 4, 10.5, teal);
  line(9, 11, 12.5, 11, teal);
  return encodePng(size, px);
}

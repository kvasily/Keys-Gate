// Hex dump of the raw bytes a terminal received, for the hex view panel.

/** Keeps the most recent `capacity` bytes, and counts every byte ever added. */
export class ByteRing {
  private buf: Uint8Array;
  private start = 0;
  private length = 0;
  /** Total bytes ever added; the offset of the oldest kept byte is total - length. */
  total = 0;

  constructor(readonly capacity = 64 * 1024) {
    this.buf = new Uint8Array(capacity);
  }

  push(data: Uint8Array): void {
    this.total += data.length;
    if (data.length >= this.capacity) {
      this.buf.set(data.subarray(data.length - this.capacity));
      this.start = 0;
      this.length = this.capacity;
      return;
    }
    for (const b of data) {
      const end = (this.start + this.length) % this.capacity;
      this.buf[end] = b;
      if (this.length < this.capacity) this.length++;
      else this.start = (this.start + 1) % this.capacity;
    }
  }

  /** The last `n` kept bytes (all of them by default), with the offset of the first. */
  tail(n = this.length): { offset: number; bytes: Uint8Array } {
    const count = Math.min(n, this.length);
    const out = new Uint8Array(count);
    const from = this.length - count;
    for (let i = 0; i < count; i++) out[i] = this.buf[(this.start + from + i) % this.capacity];
    return { offset: this.total - count, bytes: out };
  }

  clear(): void {
    this.start = 0;
    this.length = 0;
  }
}

/** Lines like "00000010  1b 5b 33 31 6d 68 69 ...  .[31mhi". Offsets are aligned to 16. */
export function hexDump(bytes: Uint8Array, offset = 0, width = 16): string[] {
  const lines: string[] = [];
  // Start at an aligned offset so columns stay put as more data arrives.
  const skip = offset % width;
  for (let i = -skip; i < bytes.length; i += width) {
    const hex: string[] = [];
    let ascii = '';
    for (let j = 0; j < width; j++) {
      const k = i + j;
      if (k < 0 || k >= bytes.length) { hex.push('  '); ascii += ' '; continue; }
      const b = bytes[k];
      hex.push(b.toString(16).padStart(2, '0'));
      ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
    }
    const half = width / 2;
    lines.push(`${(offset + i).toString(16).padStart(8, '0')}  ${hex.slice(0, half).join(' ')}  ${hex.slice(half).join(' ')}  ${ascii.trimEnd()}`);
  }
  return lines;
}

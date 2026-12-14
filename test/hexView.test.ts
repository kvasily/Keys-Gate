import { describe, expect, it } from 'vitest';
import { ByteRing, hexDump } from '../src/shared/hexView';
import { translateNewline } from '../src/shared/types';

describe('hex view', () => {
  it('dumps bytes as offset, hex and text', () => {
    const lines = hexDump(Buffer.from('\x1b[31mhello world, this is a test'));
    expect(lines[0]).toBe('00000000  1b 5b 33 31 6d 68 65 6c  6c 6f 20 77 6f 72 6c 64  .[31mhello world');
    expect(lines[1].startsWith('00000010  2c 20 74 68')).toBe(true);
  });
  it('keeps columns aligned when the data starts mid-line', () => {
    const lines = hexDump(Buffer.from('AB'), 0x13);
    expect(lines).toEqual(['00000010           41 42                                       AB']);
  });
  it('keeps only the newest bytes', () => {
    const ring = new ByteRing(8);
    ring.push(Buffer.from('abcdef'));
    ring.push(Buffer.from('ghij'));
    expect(Buffer.from(ring.tail().bytes).toString()).toBe('cdefghij');
    expect(ring.tail(3)).toEqual({ offset: 7, bytes: Uint8Array.from(Buffer.from('hij')) });
    ring.push(Buffer.from('0123456789'));
    expect(Buffer.from(ring.tail().bytes).toString()).toBe('23456789');
    expect(ring.total).toBe(20);
  });
});

describe('serial newline', () => {
  it('translates Enter', () => {
    expect(translateNewline('ls\r', 'cr')).toBe('ls\r');
    expect(translateNewline('ls\r', 'lf')).toBe('ls\n');
    expect(translateNewline('a\rb\r\n', 'crlf')).toBe('a\r\nb\r\n');
  });
});

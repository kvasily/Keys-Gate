import { describe, expect, it } from 'vitest';
import { checkHostKey, hostId, keyTypeFromBlob } from '../src/shared/knownHosts';

describe('known hosts', () => {
  it('formats host ids like OpenSSH', () => {
    expect(hostId('Example.com', 22)).toBe('example.com');
    expect(hostId('example.com', 2222)).toBe('[example.com]:2222');
  });

  it('classifies unknown, trusted and changed keys', () => {
    const known = { 'h': { keyType: 'ssh-ed25519', fingerprint: 'SHA256:a', addedAt: '' } };
    expect(checkHostKey(known, 'x', 22, 'ssh-ed25519', 'SHA256:a').kind).toBe('unknown');
    expect(checkHostKey(known, 'h', 22, 'ssh-ed25519', 'SHA256:a').kind).toBe('trusted');
    expect(checkHostKey(known, 'h', 22, 'ssh-ed25519', 'SHA256:b').kind).toBe('changed');
  });

  it('reads the key type from a wire blob', () => {
    const name = new TextEncoder().encode('ssh-ed25519');
    const blob = new Uint8Array([0, 0, 0, name.length, ...name, 0, 0, 0, 0]);
    expect(keyTypeFromBlob(blob)).toBe('ssh-ed25519');
    expect(keyTypeFromBlob(new Uint8Array([255, 255, 255, 255]))).toBe('unknown');
  });
});

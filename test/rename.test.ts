import { describe, expect, it } from 'vitest';
import { adoptLegacyDataDir } from '../src/shared/portable';
import { parseExport } from '../src/shared/importExport';

function fakeFs(existing: string[], failRename = false) {
  const dirs = new Set(existing);
  const calls: string[] = [];
  return {
    calls,
    dirs,
    fs: {
      exists: (p: string) => dirs.has(p),
      rename: (a: string, b: string) => { if (failRename) throw new Error('busy'); calls.push(`rename ${a} ${b}`); dirs.delete(a); dirs.add(b); },
      copy: (a: string, b: string) => { calls.push(`copy ${a} ${b}`); dirs.add(b); },
    },
  };
}

describe('settings from before the rename', () => {
  it('moves the old settings folder into place once', () => {
    const f = fakeFs(['/data/SecureKeyRT']);
    expect(adoptLegacyDataDir('/data/SecureKeyRT', '/data/KeysGate', f.fs)).toBe('/data/KeysGate');
    expect(f.calls).toEqual(['rename /data/SecureKeyRT /data/KeysGate']);
  });

  it('leaves an existing new folder alone', () => {
    const f = fakeFs(['/data/SecureKeyRT', '/data/KeysGate']);
    adoptLegacyDataDir('/data/SecureKeyRT', '/data/KeysGate', f.fs);
    expect(f.calls).toEqual([]);
  });

  it('copies when the folder cannot be moved', () => {
    const f = fakeFs(['/data/SecureKeyRT'], true);
    adoptLegacyDataDir('/data/SecureKeyRT', '/data/KeysGate', f.fs);
    expect(f.calls).toEqual(['copy /data/SecureKeyRT /data/KeysGate']);
  });

  it('does nothing on a fresh install', () => {
    const f = fakeFs([]);
    expect(adoptLegacyDataDir('/data/SecureKeyRT', '/data/KeysGate', f.fs)).toBe('/data/KeysGate');
    expect(f.calls).toEqual([]);
  });

  it('still imports export files made before the rename', () => {
    const tree = { version: 1, root: { id: 'root', type: 'folder', name: '', children: [] } };
    const f = parseExport({ format: 'securekeyrt-export', version: 1, sessions: tree, settings: {}, logins: [] });
    expect(f.format).toBe('keysgate-export');
  });
});

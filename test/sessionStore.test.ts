import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SessionStore } from '../src/main/sessionStore';

describe('SessionStore', () => {
  it('keeps one copy of an unreadable session file, however often it is loaded', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-store-'));
    const file = join(dir, 'sessions.json');
    writeFileSync(file, '{ not json');
    const store = new SessionStore(file);
    for (let i = 0; i < 5; i++) expect(store.load().root.children).toEqual([]);
    expect(readdirSync(dir).filter((f) => f.includes('.corrupt-'))).toHaveLength(1);
  });
});

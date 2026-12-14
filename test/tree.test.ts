import { describe, expect, it } from 'vitest';
import {
  addFolder, emptyTree, filterTree, findNode, listSessions, moveNode, parseTree, removeNode, renameNode, upsertSession,
} from '../src/shared/tree';
import { newSession } from '../src/shared/types';

function sample() {
  const t = emptyTree();
  addFolder(t, 'root', 'f-prod', 'Production');
  addFolder(t, 'f-prod', 'f-db', 'Databases');
  upsertSession(t, 'f-prod', newSession({ id: 's-web', name: 'web01', host: 'web01.example.com', username: 'ops' }));
  upsertSession(t, 'f-db', newSession({ id: 's-db', name: 'db01', host: '10.0.0.5', username: 'postgres' }));
  upsertSession(t, 'root', newSession({ id: 's-lab', name: 'lab', host: 'lab.local', username: 'me' }));
  return t;
}

describe('session tree', () => {
  it('sorts folders before sessions, then by name', () => {
    const t = sample();
    expect(t.root.children.map((c) => c.id)).toEqual(['f-prod', 's-lab']);
    const prod = findNode(t.root, 'f-prod')!.node;
    expect(prod.type === 'folder' && prod.children.map((c) => c.id)).toEqual(['f-db', 's-web']);
  });

  it('updates an existing session in place', () => {
    const t = sample();
    upsertSession(t, 'root', newSession({ id: 's-web', name: 'web-renamed', host: 'x' }));
    expect(findNode(t.root, 's-web')!.parent!.id).toBe('f-prod');
    expect(listSessions(t.root)).toHaveLength(3);
  });

  it('renames, moves and removes nodes', () => {
    const t = sample();
    renameNode(t, 'f-db', 'DB');
    moveNode(t, 's-lab', 'f-db');
    expect(findNode(t.root, 's-lab')!.parent!.name).toBe('DB');
    removeNode(t, 'f-prod');
    expect(listSessions(t.root)).toHaveLength(0);
  });

  it('refuses to move a folder into its own subtree', () => {
    const t = sample();
    expect(() => moveNode(t, 'f-prod', 'f-db')).toThrow();
    expect(() => removeNode(t, 'root')).toThrow();
  });

  it('filters by name, host and user', () => {
    const t = sample();
    expect(listSessions(filterTree(t.root, 'postgres')).map((s) => s.id)).toEqual(['s-db']);
    expect(listSessions(filterTree(t.root, 'EXAMPLE')).map((s) => s.id)).toEqual(['s-web']);
    expect(listSessions(filterTree(t.root, '')).length).toBe(3);
  });

  it('round-trips through JSON and rejects junk', () => {
    const t = sample();
    expect(parseTree(JSON.parse(JSON.stringify(t)))).toEqual(t);
    expect(() => parseTree({ foo: 1 })).toThrow();
  });
});

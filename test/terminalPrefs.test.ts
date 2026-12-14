import { describe, expect, it } from 'vitest';
import { DEFAULT_BEHAVIOR, findMapping, groupColor, GROUP_COLORS, keyCombo, normaliseBehavior, parseWorkspaces, resolveTargets, stripSecrets, workspaceSession } from '../src/shared/terminalPrefs';
import { normaliseSettings } from '../src/shared/productivity';
import { newSession } from '../src/shared/types';

const ev = (key: string, code: string, mods: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) =>
  ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

describe('key combos', () => {
  it('names keys by physical key with modifiers in a fixed order', () => {
    expect(keyCombo(ev('K', 'KeyK', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl+Shift+K');
    expect(keyCombo(ev('!', 'Digit1', { shiftKey: true }))).toBe('Shift+1');
    expect(keyCombo(ev('F5', 'F5', { altKey: true }))).toBe('Alt+F5');
    expect(keyCombo(ev(' ', 'Space', { ctrlKey: true }))).toBe('Ctrl+Space');
    expect(keyCombo(ev('Control', 'ControlLeft', { ctrlKey: true }))).toBeNull();
    // A different layout gives a different key but the same physical code.
    expect(keyCombo(ev('й', 'KeyQ', { ctrlKey: true }))).toBe('Ctrl+Q');
  });
  it('finds a mapping for an event', () => {
    const maps = [{ id: '1', key: 'Ctrl+Shift+K', kind: 'send' as const, text: 'x' }];
    expect(findMapping(maps, ev('K', 'KeyK', { ctrlKey: true, shiftKey: true }))?.id).toBe('1');
    expect(findMapping(maps, ev('k', 'KeyK', { ctrlKey: true }))).toBeUndefined();
  });
});

describe('send targets', () => {
  const tabs = [
    { id: 'a', connected: true, active: true, visible: true, group: 'core' },
    { id: 'b', connected: true, active: false, visible: true, group: 'edge' },
    { id: 'c', connected: false, active: false, visible: false, group: 'core' },
    { id: 'd', connected: true, active: false, visible: false, group: 'core' },
  ];
  it('picks the right tabs and skips disconnected ones', () => {
    expect(resolveTargets(tabs, 'current')).toEqual(['a']);
    expect(resolveTargets(tabs, 'all')).toEqual(['a', 'b', 'd']);
    expect(resolveTargets(tabs, 'visible')).toEqual(['a', 'b']);
    expect(resolveTargets(tabs, 'group:core')).toEqual(['a', 'd']);
    expect(resolveTargets(tabs, 'group:none')).toEqual([]);
  });
  it('gives each group a stable color', () => {
    expect(groupColor('edge', ['core', 'edge'])).toBe(GROUP_COLORS[1]);
  });
});

describe('settings', () => {
  it('fills in behaviour defaults and rejects bad values', () => {
    expect(normaliseBehavior(null)).toEqual(DEFAULT_BEHAVIOR);
    expect(normaliseBehavior({ bell: 'loud', copyOnSelect: true, rightClick: 'menu' })).toMatchObject({ bell: DEFAULT_BEHAVIOR.bell, copyOnSelect: true, rightClick: 'menu' });
  });
  it('carries the old "send to all" choice over to the command window target', () => {
    expect(normaliseSettings({ commandSendToAll: true }).commandTarget).toBe('all');
    expect(normaliseSettings({}).commandTarget).toBe('current');
    expect(normaliseSettings({ keymap: [{ key: 'F1', kind: 'send', text: 'x' }, { key: 3 }] }).keymap).toHaveLength(1);
  });
});

describe('workspaces', () => {
  it('prefers the saved session and falls back to the stored copy', () => {
    const saved = newSession({ id: 's1', name: 'current' });
    expect(workspaceSession({ kind: 'terminal', sessionId: 's1', session: newSession({ id: 's1', name: 'old' }) }, [saved])?.name).toBe('current');
    expect(workspaceSession({ kind: 'terminal', sessionId: 'gone', session: newSession({ id: 'x', name: 'copy' }) }, [saved])?.name).toBe('copy');
    expect(workspaceSession({ kind: 'terminal', sessionId: 'gone' }, [saved])).toBeUndefined();
  });
  it('never keeps secrets in a stored copy', () => {
    const s = stripSecrets(newSession({ id: 'q', encryptedPassword: 'x', proxy: { type: 'socks5', encryptedPassword: 'y' } }));
    expect(s.encryptedPassword).toBeUndefined();
    expect(s.proxy?.encryptedPassword).toBeUndefined();
    expect(parseWorkspaces([{ id: 'w', name: 'n', tabs: [] }, { id: 1 }])).toHaveLength(1);
  });
});

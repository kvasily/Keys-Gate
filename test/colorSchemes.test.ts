import { describe, expect, it } from 'vitest';
import { SCHEMES, allSchemes, copyScheme, isLightColor, joinAlpha, normaliseSchemes, schemeById, setCustomSchemes, splitAlpha, toXtermTheme } from '../src/shared/themes';
import { normaliseSettings } from '../src/shared/productivity';
import { mergeSchemes, mergeSettings, remapSchemes } from '../src/shared/importExport';
import { newSession, type TreeNode } from '../src/shared/types';
import { hasTranslation } from '../src/shared/i18n';

const mine = copyScheme(SCHEMES[0], 'Mine', SCHEMES.map((s) => s.id));

describe('custom color schemes', () => {
  it('copies a scheme under a free id', () => {
    expect(mine.id).toBe('custom-1');
    expect(copyScheme(mine, 'Again', ['custom-1']).id).toBe('custom-2');
    expect(mine.ansi).not.toBe(SCHEMES[0].ansi);
  });

  it('finds custom schemes by id and falls back to the default', () => {
    setCustomSchemes([{ ...mine, background: '#123456' }]);
    expect(schemeById('custom-1').background).toBe('#123456');
    expect(allSchemes().map((s) => s.id)).toContain('custom-1');
    setCustomSchemes([]);
    expect(schemeById('custom-1').id).toBe('slate');
  });

  it('never lets a custom scheme replace a built-in one', () => {
    setCustomSchemes([{ ...mine, id: 'slate', background: '#ff0000' }]);
    expect(schemeById('slate').background).toBe(SCHEMES[0].background);
    setCustomSchemes([]);
  });

  it('drops malformed schemes from settings', () => {
    const ok = { ...mine };
    const list = normaliseSchemes([ok, { ...mine, id: 'custom-2', ansi: ['#fff'] }, { ...mine, id: 'custom-3', background: 'red' }, { ...mine, id: 'slate' }, { ...mine }, null]);
    expect(list.map((s) => s.id)).toEqual(['custom-1']);
    expect(normaliseSettings({ customSchemes: [ok] }).customSchemes).toHaveLength(1);
    expect(normaliseSettings({}).customSchemes).toEqual([]);
  });

  it('keeps selection opacity in the color', () => {
    expect(splitAlpha('#2bb3a355')).toEqual({ rgb: '#2bb3a3', alpha: 0x55 / 255 });
    expect(joinAlpha('#2BB3A3', 0x55 / 255)).toBe('#2bb3a355');
    expect(joinAlpha('#2bb3a3', 1)).toBe('#2bb3a3');
    expect(isLightColor('#fbfaf7')).toBe(true);
    expect(isLightColor('#1b1f24')).toBe(false);
  });

  it('maps all 16 colors to the terminal theme', () => {
    const t = toXtermTheme({ ...mine, ansi: mine.ansi.map((_, i) => `#0000${i.toString(16).padStart(2, '0')}`) });
    expect(t.red).toBe('#000001');
    expect(t.brightWhite).toBe('#00000f');
  });

  it('adds imported schemes without duplicates or id clashes', () => {
    const current = normaliseSettings({ customSchemes: [mine] });
    const other = { ...mine, name: 'Theirs', ansi: [...mine.ansi.slice(0, 15), '#000000'] };
    const merged = mergeSettings(current, normaliseSettings({ customSchemes: [other] }));
    expect(merged.customSchemes.map((s) => [s.id, s.name])).toEqual([['custom-1', 'Mine'], ['custom-1-2', 'Theirs']]);
  });

  it('points imported sessions at the imported scheme, not a local one with the same id', () => {
    const current = normaliseSettings({ customSchemes: [mine] });
    const theirs = { ...mine, name: 'Theirs', ansi: [...mine.ansi.slice(0, 15), '#000000'] };
    const copyOfMine = { ...mine, id: 'custom-7' };
    const { ids } = mergeSchemes(current, normaliseSettings({ customSchemes: [theirs, copyOfMine] }));
    const session = (id: string, scheme?: string): TreeNode => ({ type: 'session', id, session: { ...newSession({ id }), terminal: { ...newSession({ id }).terminal, scheme } } });
    const nodes: TreeNode[] = [session('a', 'custom-1'), { type: 'folder', id: 'f', name: 'F', children: [session('b', 'custom-7'), session('c', 'slate'), session('d')] }];
    remapSchemes(nodes, ids);
    const schemes = (ns: TreeNode[]): (string | undefined)[] => ns.flatMap((n) => (n.type === 'folder' ? schemes(n.children) : [n.session.terminal.scheme]));
    expect(schemes(nodes)).toEqual(['custom-1-2', 'custom-1', 'slate', undefined]);
  });

  it('has Japanese text for the editor', () => {
    const texts = ['New Scheme', 'Customize a Copy', 'Edit Color Scheme', 'New Color Scheme', 'Delete Color Scheme', 'Text', 'Background', 'Cursor', 'Selection',
      'Normal colors', 'Bright colors', 'Preview', 'Bright red', 'Black', 'White'];
    expect(texts.filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });
});

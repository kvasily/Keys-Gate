import { describe, expect, it } from 'vitest';
import { SplitView, dropSide } from '../src/shared/splitView';

describe('split view', () => {
  it('shows a split only while one of its tabs is in front', () => {
    const s = new SplitView<string>();
    expect(s.shown('a')).toBe(false);
    s.set('tile-h', ['a', 'b']);
    expect(s.shown('a')).toBe(true);
    // A tab opened later has the window to itself.
    expect(s.shown('new')).toBe(false);
    expect(s.layout).toBe('tile-h');
    expect(s.shown(null)).toBe(false);
  });

  it('ends when one tab is left', () => {
    const s = new SplitView<string>();
    s.set('grid', ['a', 'b', 'c']);
    s.remove('c');
    expect(s.shown('a')).toBe(true);
    s.remove('b');
    expect(s.layout).toBe('tabs');
    expect(s.shown('a')).toBe(false);
  });

  it('needs two tabs, and a tab joins only a split that exists', () => {
    const s = new SplitView<string>();
    s.set('tile-v', ['a']);
    expect(s.layout).toBe('tabs');
    s.add('b');
    expect(s.has('b')).toBe(false);
    s.set('tile-v', ['a', 'b']);
    s.add('c');
    expect(s.has('c')).toBe(true);
    s.set('tabs', ['a', 'b']);
    expect(s.has('a')).toBe(false);
  });
});

describe('dropSide', () => {
  const box = { left: 100, top: 100, width: 200, height: 100 };
  it('uses the nearest edge when there is no split', () => {
    expect(dropSide(box, 200, 190, 'tabs')).toBe('bottom');
    expect(dropSide(box, 200, 105, 'tabs')).toBe('top');
    expect(dropSide(box, 105, 150, 'tabs')).toBe('left');
    expect(dropSide(box, 295, 150, 'tabs')).toBe('right');
  });
  it('follows the direction of the split', () => {
    expect(dropSide(box, 105, 190, 'tile-h')).toBe('bottom');
    expect(dropSide(box, 105, 190, 'tile-v')).toBe('left');
    expect(dropSide(box, 290, 105, 'grid')).toBe('right');
  });
});

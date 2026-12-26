import { describe, expect, it } from 'vitest';
import { SplitView, dropSide } from '../src/shared/splitView';

describe('split view', () => {
  it('shows a split only while one of its tabs is in front', () => {
    const s = new SplitView<string>();
    expect(s.shown('a')).toBe(false);
    s.set('tile-h', [['a'], ['b']]);
    expect(s.shown('a')).toBe(true);
    // A tab opened later has the window to itself.
    expect(s.shown('new')).toBe(false);
    expect(s.layout).toBe('tile-h');
    expect(s.shown(null)).toBe(false);
  });

  it('ends when one tab is left', () => {
    const s = new SplitView<string>();
    s.set('grid', [['a'], ['b'], ['c']]);
    s.remove('c');
    expect(s.shown('a')).toBe(true);
    s.remove('b');
    expect(s.layout).toBe('tabs');
    expect(s.shown('a')).toBe(false);
  });

  it('needs two tabs, and a tab joins only a split that exists', () => {
    const s = new SplitView<string>();
    s.set('tile-v', [['a']]);
    expect(s.layout).toBe('tabs');
    s.addPane(['b']);
    expect(s.has('b')).toBe(false);
    s.set('tile-v', [['a'], ['b']]);
    s.addPane(['c']);
    expect(s.has('c')).toBe(true);
    s.set('tabs', [['a'], ['b']]);
    expect(s.has('a')).toBe(false);
  });
});

describe('panes that hold several tabs', () => {
  const make = () => {
    const s = new SplitView<string>();
    s.set('tile-v', [['term'], ['n1']]);
    s.join(['n2', 'n3'], 'n1');
    return s;
  };

  it('shows one of its tabs, and switches between them', () => {
    const s = make();
    expect(s.size).toBe(2);
    expect(s.together('n1', 'n3')).toBe(true);
    expect(s.together('n1', 'term')).toBe(false);
    expect(['term', 'n1', 'n2', 'n3'].filter((t) => s.visible(t))).toEqual(['term', 'n1']);
    s.show('n2');
    expect(['term', 'n1', 'n2', 'n3'].filter((t) => s.visible(t))).toEqual(['term', 'n2']);
  });

  it('shows another of its tabs when the one in front leaves', () => {
    const s = make();
    s.remove('n1');
    expect(s.size).toBe(2);
    expect(s.visible('n2')).toBe(true);
  });

  it('gives a tab dragged out of a pane its own, and moves a tab between panes', () => {
    const s = make();
    s.addPane(['n3']);
    expect(s.size).toBe(3);
    expect(s.visible('n3')).toBe(true);
    s.join(['n3'], 'term');
    expect(s.size).toBe(2);
    expect(s.together('n3', 'term')).toBe(true);
  });

  it('moves a whole pane without ending the split, and ends it when all tabs share one', () => {
    const s = make();
    s.addPane(['term']);
    expect(s.layout).toBe('tile-v');
    expect(s.size).toBe(2);
    s.join(['term'], 'n1');
    expect(s.layout).toBe('tabs');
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

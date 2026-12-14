// Row styles for double-width and double-height lines (see renderer/lineSize.ts). Pure, so testable.
export type LineSize = 'wide' | 'top' | 'bottom';

/**
 * CSS for a terminal row. The row is scaled from its top-left corner; the clip, in the row's own
 * coordinates, keeps the half that lands back inside the row: the left half of the columns, and for
 * double height the top or bottom half of the glyphs.
 */
export function lineSizeStyle(size: LineSize | null): { transform: string; transformOrigin: string; clipPath: string } {
  switch (size) {
    case 'wide': return { transform: 'scale(2, 1)', transformOrigin: '0 0', clipPath: 'inset(0 50% 0 0)' };
    case 'top': return { transform: 'scale(2, 2)', transformOrigin: '0 0', clipPath: 'inset(0 50% 50% 0)' };
    case 'bottom': return { transform: 'translateY(-100%) scale(2, 2)', transformOrigin: '0 0', clipPath: 'inset(50% 50% 0 0)' };
    default: return { transform: '', transformOrigin: '', clipPath: '' };
  }
}

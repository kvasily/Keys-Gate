// Finding text in a note. No DOM, so testable.

export interface TextMatch { start: number; end: number }

/** Every place `query` is in `text`, upper and lower case alike. The query is plain text, not a pattern. */
export function findMatches(text: string, query: string): TextMatch[] {
  if (!query) return [];
  // A pattern rather than toLowerCase(), which can change a text's length and so the positions.
  const re = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'giu');
  return Array.from(text.matchAll(re), (m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** Index of the first match at or after `pos`, going round to the first one; -1 when there are none. */
export function matchFrom(matches: TextMatch[], pos: number): number {
  if (!matches.length) return -1;
  return Math.max(0, matches.findIndex((m) => m.start >= pos));
}

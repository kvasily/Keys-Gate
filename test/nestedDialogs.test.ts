// Dialogs are shown one at a time (src/renderer/dialogs.ts queues them), so a dialog that opens
// another dialog while it is still on screen never shows the second one until the first is closed.
// This guards against that: no dialog-opening call may appear inside the build function of a modal.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIRS = ['src/renderer', ...readdirSync(join(ROOT, 'extensions')).map((d) => `extensions/${d}/src`).filter((d) => existsSync(join(ROOT, d)))];
const OPENER = /\b(\w+Dialog|askUnlock|ensurePassword|unlockForSession|unlockVaultForSession|installKeyFlow)\s*\(/g;

/** Blanks out comments and string text (keeping line breaks and code inside `${}`), so names in them don't count. */
function codeOnly(src: string): string {
  const out = src.split('');
  const blank = (a: number, b: number) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  const quoted = (i: number, q: string): number => {
    let k = i + 1;
    for (; k < src.length && src[k] !== q; k++) {
      if (src[k] === '\\') { k++; continue; }
      if (q === '`' && src[k] === '$' && src[k + 1] === '{') {
        blank(i + 1, k);
        k = code(k + 2, '}');
        i = k;
      }
    }
    blank(i + 1, k);
    return k;
  };
  // Walks code from i until the closing character `end` (or the end), returning its index.
  const code = (start: number, end?: string): number => {
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); blank(i, e < 0 ? src.length : e); i = e < 0 ? src.length : e; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i) + 2; blank(i, e); i = e - 1; continue; }
      if (c === '"' || c === "'" || c === '`') { i = quoted(i, c); continue; }
      if (end && c === '{') depth++;
      else if (end && c === end && depth-- === 0) return i;
    }
    return src.length;
  };
  code(0);
  return out.join('');
}

/** Index just past the parenthesis that closes the one at `open`. */
function closeParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return i + 1;
  }
  return src.length;
}

/** Dialog-opening calls written inside a modal's build function, as "file:line name". */
export function nestedDialogCalls(file: string, text: string): string[] {
  const out: string[] = [];
  const src = codeOnly(text);
  for (const m of src.matchAll(/\bmodal\s*(<[^(]*>)?\s*\(/g)) {
    const start = (m.index ?? 0) + m[0].length - 1;
    const body = src.slice(start, closeParen(src, start));
    for (const c of body.matchAll(OPENER)) {
      const line = src.slice(0, start + (c.index ?? 0)).split('\n').length;
      out.push(`${file}:${line} ${c[1]}`);
    }
  }
  return out;
}

describe('dialogs never open another dialog while they are on screen', () => {
  it('finds the old Extensions install bug', () => {
    const old = `modal<void>((done) => { btn.addEventListener('click', async () => { if (!(await confirmDialog('a', 'b'))) return; }); return []; }, undefined);`;
    expect(nestedDialogCalls('x.ts', old)).toEqual(['x.ts:1 confirmDialog']);
  });
  it('ignores dialog names in strings and comments', () => {
    expect(nestedDialogCalls('x.ts', "modal((done) => { // alertDialog(\n h('p', {}, 'confirmDialog(') ; return []; }, null)")).toEqual([]);
  });
  for (const dir of DIRS) {
    it(dir, () => {
      const found = readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.ts'))
        .flatMap((f) => nestedDialogCalls(`${dir}/${f}`, readFileSync(join(ROOT, dir, f), 'utf8')));
      expect(found).toEqual([]);
    });
  }
});

// Every button an extension's view makes must do something when clicked: a button built with no
// click handler looks fine and silently does nothing (Read Running Config once shipped like that).
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', 'extensions');
const sources = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())
  .flatMap((d) => {
    const dir = join(root, d.name, 'src');
    try { return readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f)); } catch { return []; }
  });

describe('extension buttons', () => {
  it('wires a click handler to every named button', () => {
    const dead: string[] = [];
    for (const file of sources) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/const (\w+) = h\('button', \{([^}]*)\}/g)) {
        const [, name, attrs] = m;
        if (/onclick:/.test(attrs)) continue;
        const wired = new RegExp(`\\b${name}\\.(addEventListener\\('click'|onclick\\s*=)`).test(src);
        if (!wired) dead.push(`${file.slice(root.length + 1)}: ${name}`);
      }
    }
    expect(dead).toEqual([]);
  });
});

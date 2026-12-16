import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasTranslation } from '../src/shared/i18n';

// welcomeTour.ts touches the DOM when it loads, so its steps are read from the source here.
const src = readFileSync(join(__dirname, '../src/renderer/welcomeTour.ts'), 'utf8');
const html = readFileSync(join(__dirname, '../src/renderer/index.html'), 'utf8');
const renderer = readFileSync(join(__dirname, '../src/renderer/renderer.ts'), 'utf8');
const texts = [...src.matchAll(/(?:title|text): '((?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"));
const targets = [...src.matchAll(/target: '([^']+)'/g)].map((m) => m[1]);

describe('welcome tour', () => {
  it('has steps, each translated into Japanese', () => {
    expect(texts.length).toBeGreaterThan(20);
    for (const t of [...texts, 'Back', 'Next', 'Finish', 'Start Tour', 'Skip Step', 'Skip Tour', 'Welcome Tour']) expect(hasTranslation('ja', t), t).toBe(true);
  });

  it('points only at parts of the window that exist', () => {
    for (const t of targets) {
      const id = /^#([\w-]+)/.exec(t)?.[1];
      if (id === 'quick-highlight') { expect(readFileSync(join(__dirname, '../src/renderer/quickHighlight.ts'), 'utf8')).toContain("id: 'quick-highlight'"); continue; }
      expect(html, t).toContain(`id="${id}"`);
      const key = /data-tour="([\w-]+)"/.exec(t)?.[1];
      if (key) expect(renderer, t).toMatch(new RegExp(`btn\\('${key}'`));
    }
  });

  it('is on the Help menu and starts by itself only for new users', () => {
    expect(readFileSync(join(__dirname, '../src/main/main.ts'), 'utf8')).toContain("{ label: 'Welcome Tour', click: act('welcome-tour') }");
    expect(renderer).toContain("case 'welcome-tour': return startWelcomeTour();");
    expect(renderer).toMatch(/!kiosk && shouldOfferTour\(\)\) startWelcomeTour\(\)/);
  });
});

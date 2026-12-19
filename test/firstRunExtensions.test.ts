import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasTranslation } from '../src/shared/i18n';

// firstRunExtensions.ts needs the DOM, so it is checked from its source here.
const src = readFileSync(join(__dirname, '../src/renderer/firstRunExtensions.ts'), 'utf8');
const renderer = readFileSync(join(__dirname, '../src/renderer/renderer.ts'), 'utf8').replace(/\r\n/g, '\n'); // Windows checkouts have CRLF

describe('first-run extension offer', () => {
  it('starts every extension switched off', () => {
    expect(src).toContain("h('input', { type: 'checkbox', class: 'switch' })");
    expect(src).toContain('box.checked = false;');
    expect(src).not.toMatch(/checked: true/);
    // Install stays disabled until something is turned on.
    expect(src).toContain("installBtn.disabled = !boxes.some((b) => b.box.checked)");
  });

  it('is shown once, to new users, before the tour, and never in kiosk mode or when blocked', () => {
    const offer = renderer.indexOf('await firstRunExtensionsDialog(onExtensionInstalled)');
    const tour = renderer.indexOf('if (!kiosk && shouldOfferTour()) startWelcomeTour();');
    expect(offer).toBeGreaterThan(0);
    expect(offer).toBeLessThan(tour);
    expect(renderer).toContain('if (!kiosk && !policy.disableExtensions && shouldOfferExtensions(isFirstRun())) {\n    await firstRunExtensionsDialog');
  });

  it('has its text in Japanese', () => {
    const texts = [...src.matchAll(/(?:'|tr\(')([A-Z][^'\n]*[.?…:]|Install Selected|Not Now)'/g)].map((m) => m[1]);
    expect(texts.length).toBeGreaterThan(6);
    for (const t of [...texts, 'Close']) expect(hasTranslation('ja', t), t).toBe(true);
  });
});

describe('Tools > Extensions', () => {
  const ui = readFileSync(join(__dirname, '../src/renderer/extensionsUi.ts'), 'utf8');
  it('lists the same downloadable extensions, with Install or Update per row', () => {
    expect(ui).toContain('api.extensionCatalog()');
    expect(ui).toContain("current ? 'Installed' : have ? 'Update' : 'Install'");
    for (const t of ['Available', 'All available extensions are installed.', 'No extensions are available right now.', 'Looking for extensions…', 'Installing…']) expect(hasTranslation('ja', t), t).toBe(true);
  });
});

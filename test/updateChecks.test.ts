import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasTranslation } from '../src/shared/i18n';

// The dialogs need the DOM and the updater needs Electron, so they are checked from their source.
const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const offer = read('src/renderer/updateOffer.ts');
const updater = read('src/main/updater.ts');
const renderer = read('src/renderer/renderer.ts');
const nsh = read('build/installer.nsh');
const pkg = JSON.parse(read('package.json')) as { build: { nsis: { include?: string } } };

describe('new version question', () => {
  it('asks the question with current → new underneath, No at the bottom left and Yes at the bottom right', () => {
    expect(offer).toContain("'There is a new version available, do you want to upgrade?'");
    expect(offer).toContain("offer.current), ' → ', h('strong', {}, offer.next)");
    const no = offer.indexOf("h('button', { class: 'btn left', onclick: () => done(false) }, 'No')");
    const yes = offer.indexOf("h('button', { class: 'btn primary', autofocus: true, onclick: () => done(true) }, 'Yes')");
    expect(no).toBeGreaterThan(0);
    expect(yes).toBeGreaterThan(no);
    // Escape means No.
    expect(offer).toMatch(/\], false\);\r?\n\}/);
  });

  it('is what the updater asks before downloading', () => {
    expect(updater).toContain('await opts.offer(app.getVersion(), next)');
    expect(renderer).toContain('api.onUpdateOffer((offer) => updateOfferDialog(offer));');
  });
});

describe('automatic checks', () => {
  it('stay silent offline and on errors', () => {
    expect(updater).toContain('if (opts.quiet && !net.isOnline()) return;');
    expect(updater).toContain("updater.on('error', () => {});");
    // Errors from the check are only shown when the user asked.
    expect(updater).toContain("else if (!opts.quiet && !ext.offered) await show('Could not check for updates.'");
  });

  it('are offered on the first start (switched on) when no installer asked, and only then', () => {
    expect(offer).toContain("h('input', { type: 'checkbox', class: 'switch', checked: true })");
    expect(renderer).toContain('if (!kiosk && isFirstRun() && !productivity.checkUpdatesChosen) await productivity.setCheckUpdates(await firstRunUpdatesDialog());');
    expect(renderer.indexOf('firstRunUpdatesDialog()')).toBeLessThan(renderer.indexOf('if (productivity.checkUpdates) void api.checkUpdates(true);'));
  });

  it('have a page in the Windows installer, ticked by default, that the app reads', () => {
    expect(pkg.build.nsis.include).toBe('build/installer.nsh');
    expect(nsh).toContain('!macro customPageAfterChangeDir');
    expect(nsh).toMatch(/\$\{if\} \$kgCheckUpdates != "0"\s+\$\{NSD_Check\} \$kgUpdatesBox/);
    expect(nsh).toContain('WriteRegDWORD HKCU "Software\\KeysGate" "CheckUpdates" $kgCheckUpdates');
    expect(updater).toContain("['query', 'HKCU\\\\Software\\\\KeysGate', '/v', 'CheckUpdates']");
  });

  it('have their text in Japanese', () => {
    for (const t of ['There is a new version available, do you want to upgrade?', 'Check for updates automatically when the app starts',
      'Nothing is downloaded without asking. Without an internet connection the check is skipped quietly. You can change this later in Tools > Terminal Options.',
      'Updates', 'Yes', 'No', 'Continue']) expect(hasTranslation('ja', t), t).toBe(true);
  });
});

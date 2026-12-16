// Builds each extension in extensions/<id>/ into release/extensions/<id>.kgext: a JSON file with
// the manifest, the bundled script, the style sheet and the translations. See docs/extensions.md.
import * as esbuild from 'esbuild';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'release/extensions';
mkdirSync(outDir, { recursive: true });

for (const id of readdirSync('extensions')) {
  const dir = join('extensions', id);
  if (!existsSync(join(dir, 'manifest.json'))) continue;
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (manifest.id !== id) throw new Error(`${dir}: manifest id must be "${id}"`);
  const bundle = await esbuild.build({ entryPoints: [join(dir, 'src/index.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', minify: true, legalComments: 'none' });
  // Translations: src/locales.ts exports { ja: {...} } built from the extension's catalogs.
  const loc = await esbuild.build({ entryPoints: [join(dir, 'src/locales.ts')], bundle: true, write: false, format: 'cjs', platform: 'node' });
  const mod = { exports: {} };
  new Function('module', 'exports', loc.outputFiles[0].text)(mod, mod.exports);
  const style = existsSync(join(dir, 'style.css')) ? readFileSync(join(dir, 'style.css'), 'utf8') : undefined;
  const pkg = { format: 1, manifest, script: bundle.outputFiles[0].text, style, locales: mod.exports.locales ?? {} };
  const file = join(outDir, `${id}.kgext`);
  writeFileSync(file, JSON.stringify(pkg));
  console.log(`${file}  ${manifest.name} ${manifest.version}  ${(JSON.stringify(pkg).length / 1024).toFixed(0)} KB`);
}

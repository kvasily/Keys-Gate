import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELP_SEP, MENU_HELP, OPTION_HELP, findHelp, helpKey, menuHelp } from '../src/shared/optionHelp';
import { hasTranslation, translate, untranslate } from '../src/shared/i18n';
import { searchHelp } from '../src/shared/helpSearch';

const root = join(__dirname, '..');
const source = ['src/renderer', 'src/shared'].flatMap((d) => readdirSync(join(root, d)).filter((f) => f.endsWith('.ts') && f !== 'optionHelp.ts').map((f) => readFileSync(join(root, d, f), 'utf8'))).join('\n');
const quoted = (s: string) => [`'${s.replace(/'/g, "\\'")}`, `' ${s}`, `'${s}`, `"${s}`, `\`${s}`].some((q) => source.includes(q));

describe('hover help', () => {
  it('has a Japanese translation for every description', () => {
    const all = [...Object.values(OPTION_HELP), ...Object.values(MENU_HELP)];
    expect(all.filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });

  it('only describes text the app really shows', () => {
    // Each part of a key ("Context › Text") is interface text, unless it is a data-help name.
    const dataHelp = new Set([...source.matchAll(/'data-help': '([^']+)'|row\([^)]*?, '([^']+)'\)/g)].map((m) => m[1] ?? m[2]));
    const missing = Object.keys(OPTION_HELP).filter((k) => !dataHelp.has(k))
      .flatMap((k) => k.split(HELP_SEP)).filter((t) => !quoted(t) && !quoted(`${t}...`));
    expect(missing).toEqual([]);
  });

  it('describes every command in the menus', () => {
    const main = readFileSync(join(root, 'src/main/main.ts'), 'utf8');
    const menu = main.slice(main.indexOf('function buildMenu'), main.indexOf('const customItems'));
    const labels = [...menu.matchAll(/\{ label: '([^']+)',[^}\n]*click:/g)].map((m) => helpKey(m[1]));
    expect(labels.length).toBeGreaterThan(80);
    expect(labels.filter((l) => !menuHelp(l))).toEqual([]);
  });

  it('prefers the description for the place the word is used', () => {
    expect(findHelp('Format')).toMatch(/log/i);
    expect(findHelp('Format', ['Encrypt / Decrypt'])).toMatch(/signature/);
    expect(findHelp('Format', ['Mainframe File Transfer'])).toMatch(/converted/);
    expect(findHelp('RSA 4096', ['Generate PGP Key', undefined])).toMatch(/PGP/);
    expect(findHelp('RSA 4096', ['Generate Key'])).toMatch(/server/);
    expect(findHelp('none', [undefined, 'Flow control'])).toMatch(/console/);
    expect(findHelp('Import File...', ['PGP Keys'])).toBeDefined();
    expect(findHelp('Nothing like this')).toBeUndefined();
  });

  it('matches labels however they end', () => {
    expect(helpKey('&Hostname:')).toBe('Hostname');
    expect(helpKey('  Add a key to the agent when it is used to log in ')).toBe('Add a key to the agent when it is used to log in');
    expect(menuHelp('PGP Keys...')).toBe(MENU_HELP['PGP Keys']);
  });

  it('finds the English for text the window already translated', () => {
    expect(untranslate('ja', translate('ja', 'Flow control'))).toBe('Flow control');
    expect(untranslate('ja', translate('ja', 'Hostname:'))).toBe('Hostname:');
    expect(untranslate('ja', 'まだ翻訳されていない')).toBe('まだ翻訳されていない');
    expect(untranslate('en', 'Port')).toBe('Port');
  });

  it('lets Search Help find a command by what it does', () => {
    const r = searchHelp('firmware', [{ id: '0', label: 'TFTP Server', path: ['Tools'], description: MENU_HELP['TFTP Server'] }]);
    expect(r.some((x) => x.kind === 'command' && x.command.label === 'TFTP Server')).toBe(true);
  });
});

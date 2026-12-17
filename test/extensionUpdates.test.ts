import { describe, expect, it } from 'vitest';
import { findExtensionUpdates, releaseExtensionFiles } from '../src/main/extensionUpdates';
import { EXTENSION_API_VERSION, parseExtension, type ExtensionPackage } from '../src/shared/extensions';
import { hasTranslation } from '../src/shared/i18n';

const pkg = (id: string, version: string, apiVersion = 1) => ({
  format: 1,
  manifest: { id, name: `Ext ${id}`, version, apiVersion, commands: [{ id: 'go', label: 'Go' }] },
  script: 'void 0', locales: {},
});
const installed = (id: string, version: string): ExtensionPackage => {
  const r = parseExtension(JSON.stringify(pkg(id, version)));
  if (!r.ok) throw new Error(r.error);
  return r.pkg;
};

function server(files: Record<string, unknown>) {
  const asked: string[] = [];
  const fetchText = async (url: string) => {
    asked.push(url);
    if (url.endsWith('/releases/latest')) {
      return JSON.stringify({ assets: Object.keys(files).map((name) => ({ name, browser_download_url: `https://dl/${name}` })) });
    }
    const name = url.slice('https://dl/'.length);
    if (!(name in files)) throw new Error('HTTP 404');
    return typeof files[name] === 'string' ? (files[name] as string) : JSON.stringify(files[name]);
  };
  return { fetchText, asked };
}

const repo = { owner: 'o', repo: 'r' };

describe('extension updates from the latest release', () => {
  it('offers newer versions of installed extensions only', async () => {
    const s = server({ 'a.kgext': pkg('a', '1.1.0'), 'b.kgext': pkg('b', '1.0.0'), 'c.kgext': pkg('c', '2.0.0'), 'notes.txt': 'x' });
    const r = await findExtensionUpdates([installed('a', '1.0.0'), installed('b', '1.0.0'), installed('mine', '0.1.0')], s.fetchText, repo);
    expect(r.updates.map((u) => [u.id, u.installed, u.available])).toEqual([['a', '1.0.0', '1.1.0']]);
    expect(r.updates[0].pkg.manifest.version).toBe('1.1.0');
    expect(r.needApp).toEqual([]);
    // Extensions that are not installed are not downloaded.
    expect(s.asked.some((u) => u.endsWith('c.kgext'))).toBe(false);
  });

  it('compares versions as numbers, not text', async () => {
    const s = server({ 'a.kgext': pkg('a', '1.10.0') });
    expect((await findExtensionUpdates([installed('a', '1.9.0')], s.fetchText, repo)).updates).toHaveLength(1);
    const older = server({ 'a.kgext': pkg('a', '1.9.0') });
    expect((await findExtensionUpdates([installed('a', '1.10.0')], older.fetchText, repo)).updates).toHaveLength(0);
  });

  it('holds back versions that need a newer app, and skips broken or mismatched files', async () => {
    const s = server({
      'a.kgext': pkg('a', '2.0.0', EXTENSION_API_VERSION + 1),
      'b.kgext': 'not json',
      'c.kgext': pkg('other', '9.0.0'),
    });
    const r = await findExtensionUpdates([installed('a', '1.0.0'), installed('b', '1.0.0'), installed('c', '1.0.0')], s.fetchText, repo);
    expect(r.updates).toEqual([]);
    expect(r.needApp).toEqual(['Ext a']);
  });

  it('asks nothing when no extension is installed', async () => {
    const s = server({});
    expect(await findExtensionUpdates([], s.fetchText, repo)).toEqual({ updates: [], needApp: [] });
    expect(s.asked).toEqual([]);
  });

  it('has Japanese for the update question', () => {
    for (const t of ['Extension Updates', 'Warning: one or more of your extensions are out of date. Update them as well?',
      'Warning: one or more of your extensions are out of date. Update them?', 'Yes, Update', 'Select all',
      'These need the new version of the app and are offered after it is installed:', 'Updated extensions start the next time the app starts.']) {
      expect(hasTranslation('ja', t), t).toBe(true);
    }
  });
});

describe('first-run extension offer', () => {
  it('downloads every .kgext of the latest release and skips the rest', async () => {
    const s = server({ 'a.kgext': pkg('a', '1.0.0'), 'b.kgext': pkg('b', '2.0.0'), 'KeysGate-Setup.exe': 'x' });
    const files = await releaseExtensionFiles(s.fetchText, repo);
    expect(files.map((f) => f.file)).toEqual(['a.kgext', 'b.kgext']);
    expect(files.every((f) => parseExtension(f.text).ok)).toBe(true);
    expect(s.asked).not.toContain('https://dl/KeysGate-Setup.exe');
  });

  it('skips a file that fails to download', async () => {
    const base = server({ 'a.kgext': pkg('a', '1.0.0') });
    const fetchText = async (url: string) => {
      if (url.endsWith('/releases/latest')) return JSON.stringify({ assets: [{ name: 'a.kgext', browser_download_url: 'https://dl/a.kgext' }, { name: 'bad.kgext', browser_download_url: 'https://dl/bad.kgext' }] });
      return base.fetchText(url);
    };
    expect((await releaseExtensionFiles(fetchText, repo)).map((f) => f.file)).toEqual(['a.kgext']);
  });

  it('throws when the release can not be reached, so the window can say so', async () => {
    await expect(releaseExtensionFiles(async () => { throw new Error('offline'); }, repo)).rejects.toThrow('offline');
  });
});

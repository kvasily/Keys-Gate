import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXTENSION_API_VERSION, compareVersions, extensionCommandKey, mergeStaged, parseExtension } from '../src/shared/extensions';
import { ExtensionStore } from '../src/main/extensionStore';
import { addTranslations, translate } from '../src/shared/i18n';
import { POLICY_KEYS, normalisePolicy } from '../src/shared/policy';

const good = (over: Record<string, unknown> = {}, manifest: Record<string, unknown> = {}) => JSON.stringify({
  format: 1, script: 'window.keysGateExtensions?.register("demo", () => {})',
  manifest: { id: 'demo', name: 'Demo', version: '1.2.3', apiVersion: 1, description: 'Does things.', commands: [{ id: 'go', label: 'Go', accelerator: 'CmdOrCtrl+Shift+Y', menu: 'tools', terminalMenu: true }], ...manifest },
  ...over,
});

describe('extension files', () => {
  it('reads a valid file', () => {
    const r = parseExtension(good());
    expect(r.ok && r.pkg.manifest).toMatchObject({ id: 'demo', version: '1.2.3', commands: [{ id: 'go', menu: 'tools', accelerator: 'CmdOrCtrl+Shift+Y', terminalMenu: true }] });
  });

  it('refuses broken or unsafe files with a reason', () => {
    expect(parseExtension('not json')).toMatchObject({ ok: false });
    expect(parseExtension(good({ format: 2 }))).toMatchObject({ ok: false });
    expect(parseExtension(good({}, { id: '../evil' }))).toMatchObject({ ok: false });
    expect(parseExtension(good({}, { version: 'one' }))).toMatchObject({ ok: false });
    expect(parseExtension(good({ script: '' }))).toMatchObject({ ok: false, error: expect.stringMatching(/script/) });
    expect(parseExtension(good({}, { apiVersion: EXTENSION_API_VERSION + 1 }))).toMatchObject({ ok: false, error: expect.stringMatching(/newer version/) });
    expect(parseExtension(good({}, { commands: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }))).toMatchObject({ ok: false });
  });

  it('drops a bad shortcut or menu instead of refusing the file', () => {
    const r = parseExtension(good({}, { commands: [{ id: 'go', label: 'Go', accelerator: 'Hyper+Q', menu: 'nowhere' }] }));
    expect(r.ok && r.pkg.manifest.commands[0]).toMatchObject({ accelerator: undefined, menu: 'own' });
  });

  it('keys commands and compares versions', () => {
    expect(extensionCommandKey('demo', 'go')).toBe('demo/go');
    expect(compareVersions('1.2.10', '1.2.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
  });
});

describe('installed extensions', () => {
  it('installs, replaces, lists and removes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kg-ext-'));
    const store = new ExtensionStore(dir);
    expect(store.list()).toEqual([]);
    const v1 = parseExtension(good());
    const v2 = parseExtension(good({}, { version: '1.3.0' }));
    if (!v1.ok || !v2.ok) throw new Error('bad fixture');
    expect(store.install(v1.pkg).replaced).toBeUndefined();
    expect(store.install(v2.pkg).replaced?.version).toBe('1.2.3');
    expect(store.list().map((p) => p.manifest.version)).toEqual(['1.3.0']);
    // A file that does not match its name, or doesn't parse, is ignored.
    writeFileSync(join(dir, 'other.kgext'), readFileSync(join(dir, 'demo.kgext')));
    writeFileSync(join(dir, 'broken.kgext'), '{');
    expect(store.list().map((p) => p.manifest.id)).toEqual(['demo']);
    expect(store.remove('demo')).toBe(true);
    expect(store.remove('demo')).toBe(false);
  });
});

describe('extension translations and policy', () => {
  it('adds translations without changing the app\'s own', () => {
    addTranslations('ja', { 'Extension only text': '拡張のテキスト', Close: '別の訳' });
    expect(translate('ja', 'Extension only text')).toBe('拡張のテキスト');
    expect(translate('ja', 'Close')).toBe('閉じる');
  });

  it('has an admin policy that turns extensions off, also in the ADMX template', () => {
    expect(normalisePolicy({ disableExtensions: 1 })).toEqual({ disableExtensions: true });
    const reg = POLICY_KEYS.find((k) => k.key === 'disableExtensions')!.registry;
    expect(readFileSync(join(__dirname, '../policy/KeysGate.admx'), 'utf8')).toContain(`valueName="${reg}"`);
    expect(readFileSync(join(__dirname, '../policy/en-US/KeysGate.adml'), 'utf8')).toContain(`id="${reg}"`);
  });
});

describe('files waiting to be installed', () => {
  const m = (id: string, version: string) => ({ id, name: id, version, apiVersion: 1 } as never);
  it('lists several files and lets a newer pick of the same extension replace the older', () => {
    let r = mergeStaged([], [{ file: 'a.kgext', token: 't1', manifest: m('a', '1.0.0') }, { file: 'b.kgext', token: 't2', manifest: m('b', '1.0.0') }]);
    expect(r.list.map((x) => x.file)).toEqual(['a.kgext', 'b.kgext']);
    r = mergeStaged(r.list, [{ file: 'a-2.kgext', token: 't3', manifest: m('a', '2.0.0') }, { file: 'junk.kgext', error: 'This is not an extension file.' }]);
    expect(r.list.map((x) => x.token ?? x.file)).toEqual(['t3', 't2', 'junk.kgext']);
    expect(r.dropped).toEqual(['t1']);
    r = mergeStaged(r.list, [{ file: 'junk.kgext', error: 'This is not an extension file.' }]);
    expect(r.list).toHaveLength(3);
  });
});

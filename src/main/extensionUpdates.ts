// Finds newer versions of installed extensions among the files attached to the latest release
// (release.yml uploads each <id>.kgext). Free of Electron so it can be unit-tested: the caller
// passes the function that downloads text.
import { EXTENSION_API_VERSION, EXTENSION_FILE_EXT, compareVersions, parseExtension, type ExtensionPackage } from '../shared/extensions';

export interface ExtensionUpdate {
  id: string;
  name: string;
  installed: string;
  available: string;
  pkg: ExtensionPackage;
}

export interface ExtensionUpdateCheck {
  updates: ExtensionUpdate[];
  /** Extensions whose newer version needs a newer version of the app (by name). */
  needApp: string[];
}

/** Downloads a URL as text; throws on a failed request. */
export type FetchText = (url: string, accept?: string) => Promise<string>;

interface ReleaseAsset { name: string; browser_download_url: string }

export async function findExtensionUpdates(installed: ExtensionPackage[], fetchText: FetchText, repo: { owner: string; repo: string }): Promise<ExtensionUpdateCheck> {
  const out: ExtensionUpdateCheck = { updates: [], needApp: [] };
  if (!installed.length) return out;
  const release = JSON.parse(await fetchText(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`, 'application/vnd.github+json')) as { assets?: ReleaseAsset[] };
  const assets = new Map((release.assets ?? []).map((a) => [a.name, a.browser_download_url]));
  for (const mine of installed) {
    const url = assets.get(`${mine.manifest.id}.${EXTENSION_FILE_EXT}`);
    if (!url) continue; // not one of the project's extensions
    let text: string;
    try { text = await fetchText(url); } catch { continue; }
    // Read the version first: a package for a newer app is refused by parseExtension.
    let raw: { manifest?: { id?: unknown; version?: unknown; apiVersion?: unknown } };
    try { raw = JSON.parse(text); } catch { continue; }
    const version = typeof raw.manifest?.version === 'string' ? raw.manifest.version : '';
    if (raw.manifest?.id !== mine.manifest.id || !version || compareVersions(version, mine.manifest.version) <= 0) continue;
    if (typeof raw.manifest.apiVersion === 'number' && raw.manifest.apiVersion > EXTENSION_API_VERSION) {
      out.needApp.push(mine.manifest.name);
      continue;
    }
    const parsed = parseExtension(text);
    if (!parsed.ok) continue;
    out.updates.push({ id: mine.manifest.id, name: mine.manifest.name, installed: mine.manifest.version, available: version, pkg: parsed.pkg });
  }
  return out;
}

/** The extension files (<id>.kgext) attached to the latest release, downloaded, for the first-run offer. */
export async function releaseExtensionFiles(fetchText: FetchText, repo: { owner: string; repo: string }): Promise<{ file: string; text: string }[]> {
  const release = JSON.parse(await fetchText(`https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`, 'application/vnd.github+json')) as { assets?: ReleaseAsset[] };
  const out: { file: string; text: string }[] = [];
  for (const a of release.assets ?? []) {
    if (!a.name.endsWith(`.${EXTENSION_FILE_EXT}`)) continue;
    try { out.push({ file: a.name, text: await fetchText(a.browser_download_url) }); } catch { /* skip the ones that fail */ }
  }
  return out;
}

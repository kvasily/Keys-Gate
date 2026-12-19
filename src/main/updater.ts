// Checking for and installing new releases from GitHub (electron-updater), only when asked or
// when "check at start-up" is on. Loaded lazily so a missing module never stops the app.
import { spawnSync } from 'node:child_process';
import { app, dialog, net, type BrowserWindow } from 'electron';

type Updater = typeof import('electron-updater').autoUpdater;
let updater: Updater | null | undefined;
let busy = false;

function load(): Updater | null {
  if (updater !== undefined) return updater;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    updater = (require('electron-updater') as typeof import('electron-updater')).autoUpdater;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    // Failures are handled where checkForUpdates is awaited; without a listener an 'error' event
    // would be thrown again (an offline start-up check must stay silent).
    updater.on('error', () => {});
  } catch {
    updater = null;
  }
  return updater;
}

let macSigned: boolean | undefined;
/**
 * Whether this Mac app is signed with a Developer ID. macOS only installs an update over a signed
 * app, and release builds are signed only when the release workflow has the Apple certificate.
 */
function signedMacApp(): boolean {
  if (macSigned !== undefined) return macSigned;
  const bundle = process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '');
  // codesign prints the signing details on stderr.
  const r = spawnSync('/usr/bin/codesign', ['-dvv', bundle], { encoding: 'utf8', timeout: 5000 });
  macSigned = r.status === 0 && /Authority=Developer ID Application/.test(`${r.stderr ?? ''}${r.stdout ?? ''}`);
  return macSigned;
}

/** Why updates can't be installed in this copy, or null if they can. */
export function updateBlocker(portable: boolean): string | null {
  if (!app.isPackaged) return 'Updates are only installed in a packaged copy of the app. Run git pull and npm install instead.';
  if (portable) return 'This is a portable copy. Download the new version from the project page and replace the program files; your settings in the data folder are kept.';
  // macOS refuses to install an update over an unsigned app, so the download would only fail at
  // the end. Signed release builds update like on Windows.
  if (process.platform === 'darwin' && !signedMacApp()) return 'Updates can’t be installed automatically on macOS yet. Download the new version from the project page and replace the app; your settings are kept.';
  if (process.platform === 'linux' && !process.env.APPIMAGE) return 'Updates are installed automatically only for the AppImage. Use your package manager or the project page.';
  if (!load()) return 'The updater could not be loaded.';
  return null;
}

/**
 * The choice made on the Windows installer's Updates page, or undefined when there was none (not
 * Windows, a portable copy, or a silent update). The installer writes it for the current user.
 */
export function installerUpdateChoice(): boolean | undefined {
  if (process.platform !== 'win32' || !app.isPackaged) return undefined;
  const r = spawnSync('reg', ['query', 'HKCU\\Software\\KeysGate', '/v', 'CheckUpdates'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  const m = r.status === 0 ? /CheckUpdates\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.stdout ?? '') : null;
  return m ? parseInt(m[1], 16) !== 0 : undefined;
}

/** Asks whether to upgrade from `current` to `next`; true for Yes. */
export type UpdateOffer = (current: string, next: string) => Promise<boolean>;

/** What the extension step did: whether it offered updates, and how many it installed. */
export interface ExtensionStepResult { offered: boolean; installed: number }

/**
 * Offers updates for installed extensions (see extensionUpdates.ts). appOffered: a new version of
 * the app was offered in the same check, so the question says "as well".
 */
export type ExtensionStep = (appOffered: boolean, quiet: boolean) => Promise<ExtensionStepResult>;

/**
 * Checks GitHub for a newer release, and newer versions of installed extensions. quiet: at
 * start-up, say nothing unless there is something new. Asks before downloading and again before
 * restarting. Extensions update even where the app can't update itself (portable, macOS, source).
 */
export async function checkForUpdates(win: BrowserWindow | null, opts: { quiet: boolean; portable: boolean; extensions?: ExtensionStep; offer?: UpdateOffer }): Promise<void> {
  const show = (message: string, detail?: string) => (win ? dialog.showMessageBox(win, { type: 'info', message, detail }) : dialog.showMessageBox({ type: 'info', message, detail }));
  const ask = (message: string, detail: string, buttons: string[]) =>
    dialog.showMessageBox(win ?? undefined as never, { type: 'question', buttons, defaultId: 0, cancelId: 1, message, detail });
  const extensionStep = async (appOffered: boolean): Promise<ExtensionStepResult> => {
    if (!opts.extensions) return { offered: false, installed: 0 };
    try { return await opts.extensions(appOffered, opts.quiet); } catch { return { offered: false, installed: 0 }; }
  };
  /** After extensions were updated without a new app: they load after a restart. */
  const restartForExtensions = async (n: number) => {
    const r = await ask(n === 1 ? 'The extension is updated.' : 'The extensions are updated.', 'Restart the app to use the new versions. Open sessions will be closed.', ['Restart Now', 'Later']);
    if (r.response === 0) { app.relaunch(); app.quit(); }
  };
  if (busy) return;
  // The start-up check says nothing at all when there is no network.
  if (opts.quiet && !net.isOnline()) return;
  busy = true;
  try {
    const blocker = updateBlocker(opts.portable);
    if (blocker) {
      const ext = await extensionStep(false);
      if (ext.installed) await restartForExtensions(ext.installed);
      else if (!opts.quiet && !ext.offered) await show('Check for Updates', blocker);
      return;
    }
    const u = load()!;
    let next: string | undefined;
    try {
      const result = await u.checkForUpdates();
      next = result?.isUpdateAvailable && result.updateInfo.version !== app.getVersion() ? result.updateInfo.version : undefined;
    } catch (err) {
      // The extensions can still be checked; say what went wrong only when asked.
      const ext = await extensionStep(false);
      if (ext.installed) await restartForExtensions(ext.installed);
      else if (!opts.quiet && !ext.offered) await show('Could not check for updates.', (err as Error).message);
      return;
    }
    if (!next) {
      const ext = await extensionStep(false);
      if (ext.installed) await restartForExtensions(ext.installed);
      else if (!opts.quiet && !ext.offered) await show('You have the latest version.', `Version ${app.getVersion()}.`);
      return;
    }
    const yes = opts.offer
      ? await opts.offer(app.getVersion(), next).catch(() => false)
      : (await ask('There is a new version available. Do you want to upgrade?', `${app.getVersion()} → ${next}`, ['Yes', 'No'])).response === 0;
    if (!yes) {
      const ext = await extensionStep(true);
      if (ext.installed) await restartForExtensions(ext.installed);
      return;
    }
    try {
      await u.downloadUpdate();
    } catch (err) {
      // The user said Yes, so a failed download is reported even after a quiet check.
      await show('Could not download the update.', (err as Error).message);
      return;
    }
    const ext = await extensionStep(true);
    const restart = await ask(`Version ${next} is ready.`,
      ext.installed
        ? 'Restart now to install it and use the updated extensions, or it installs when you next quit. Open sessions will be closed.'
        : 'Restart now to install it, or it installs when you next quit. Open sessions will be closed.',
      ['Restart Now', 'Later']);
    if (restart.response === 0) u.quitAndInstall();
  } catch (err) {
    if (!opts.quiet) await show('Could not check for updates.', (err as Error).message);
  } finally {
    busy = false;
  }
}

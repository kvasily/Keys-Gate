// Checking for and installing new releases from GitHub (electron-updater), only when asked or
// when "check at start-up" is on. Loaded lazily so a missing module never stops the app.
import { app, dialog, type BrowserWindow } from 'electron';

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
  } catch {
    updater = null;
  }
  return updater;
}

/** Why updates can't be installed in this copy, or null if they can. */
export function updateBlocker(portable: boolean): string | null {
  if (!app.isPackaged) return 'Updates are only installed in a packaged copy of the app. Run git pull and npm install instead.';
  if (portable) return 'This is a portable copy. Download the new version from the project page and replace the program files; your settings in the data folder are kept.';
  // Release builds are not code-signed, and macOS refuses to install an unsigned update, so the
  // download would only fail at the end.
  if (process.platform === 'darwin') return 'Updates can’t be installed automatically on macOS yet. Download the new version from the project page and replace the app; your settings are kept.';
  if (process.platform === 'linux' && !process.env.APPIMAGE) return 'Updates are installed automatically only for the AppImage. Use your package manager or the project page.';
  if (!load()) return 'The updater could not be loaded.';
  return null;
}

/**
 * Checks GitHub for a newer release. quiet: at start-up, say nothing unless there is one.
 * Asks before downloading and again before restarting.
 */
export async function checkForUpdates(win: BrowserWindow | null, opts: { quiet: boolean; portable: boolean }): Promise<void> {
  const show = (message: string, detail?: string) => (win ? dialog.showMessageBox(win, { type: 'info', message, detail }) : dialog.showMessageBox({ type: 'info', message, detail }));
  const blocker = updateBlocker(opts.portable);
  if (blocker) { if (!opts.quiet) await show('Check for Updates', blocker); return; }
  if (busy) return;
  busy = true;
  const u = load()!;
  try {
    const result = await u.checkForUpdates();
    const next = result?.updateInfo.version;
    if (!result || !next || next === app.getVersion() || !result.isUpdateAvailable) {
      if (!opts.quiet) await show('You have the latest version.', `Version ${app.getVersion()}.`);
      return;
    }
    const ask = await dialog.showMessageBox(win ?? undefined as never, {
      type: 'question', buttons: ['Download', 'Not Now'], defaultId: 0, cancelId: 1,
      message: `Version ${next} is available.`, detail: `You have ${app.getVersion()}. Release notes are on the project page.`,
    });
    if (ask.response !== 0) return;
    await u.downloadUpdate();
    const restart = await dialog.showMessageBox(win ?? undefined as never, {
      type: 'question', buttons: ['Restart Now', 'Later'], defaultId: 0, cancelId: 1,
      message: `Version ${next} is ready.`, detail: 'Restart now to install it, or it installs when you next quit. Open sessions will be closed.',
    });
    if (restart.response === 0) u.quitAndInstall();
  } catch (err) {
    if (!opts.quiet) await show('Could not check for updates.', (err as Error).message);
  } finally {
    busy = false;
  }
}

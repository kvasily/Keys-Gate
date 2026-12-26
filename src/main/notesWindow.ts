// The separate window that notes are shown in while they are hidden from screen sharing. The main
// window opens it (window.open) and draws in it; here it is kept out of screen captures before it
// is ever shown. Only a whole window can be left out of a capture, not a part of one, which is
// why private notes have a window of their own.
import { release } from 'node:os';
import { BrowserWindow, ipcMain, screen, type BrowserWindowConstructorOptions, type IpcMainInvokeEvent } from 'electron';
import { NOTES_WINDOW, captureHiding, onScreen, type CaptureHiding } from '../shared/notesPrivacy';

let main: BrowserWindow | null = null;
let notes: BrowserWindow | null = null;
let quitting = false;

/** The app's main window (never the notes window). */
export function mainWindow(): BrowserWindow | null {
  return main && !main.isDestroyed() ? main : null;
}

/** The focused window; the main window when the notes window has the focus. */
export function focusedAppWindow(): BrowserWindow | null {
  const f = BrowserWindow.getFocusedWindow();
  return f && f === notes ? mainWindow() : f;
}

export function notesWindowFocused(): boolean {
  return !!notes && BrowserWindow.getFocusedWindow() === notes;
}

export function setQuitting(): void {
  quitting = true;
}

/** Options for the notes window when `frameName` asks for it, or null for any other window. */
export function notesWindowOptions(frameName: string, url: string, title: string): BrowserWindowConstructorOptions | null {
  if (frameName !== NOTES_WINDOW || url !== 'about:blank') return null;
  return {
    show: false, // shown once it is protected and drawn
    title,
    minWidth: 360,
    minHeight: 240,
    backgroundColor: '#1b1f24',
    skipTaskbar: true, // the taskbar is part of a shared screen
    minimizable: false, // without a taskbar button it could not be found again
    fullscreenable: false,
  };
}

function protect(win: BrowserWindow): void {
  win.setContentProtection(true);
}

/** Lets `win` (the main window) have a notes window. */
export function attachNotesWindow(win: BrowserWindow): void {
  main = win;
  win.webContents.on('did-create-window', (child, { frameName }) => {
    if (frameName !== NOTES_WINDOW) return;
    notes = child;
    protect(child);
    child.on('show', () => protect(child)); // hiding and showing a window can drop the protection
    child.setMenuBarVisibility(false);
    if (!onScreen(child.getBounds(), screen.getAllDisplays().map((d) => d.workArea))) child.center();
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.on('close', (e) => {
      // The main window takes its notes back first, then closes this one.
      if (quitting || !mainWindow()) return;
      e.preventDefault();
      win.webContents.send('notes-window:close-request');
    });
    child.on('closed', () => { if (notes === child) notes = null; });
  });
  win.on('closed', () => {
    if (main === win) main = null;
    if (notes && !notes.isDestroyed()) notes.destroy();
  });
}

export function registerNotesWindowIpc(): void {
  const ours = (e: IpcMainInvokeEvent) => (notes && !notes.isDestroyed() && e.sender === mainWindow()?.webContents ? notes : null);
  ipcMain.handle('notes-window:show', (e, opts: { focus: boolean; pinned: boolean }): CaptureHiding => {
    const win = ours(e);
    if (win) {
      win.setAlwaysOnTop(!!opts.pinned);
      if (opts.focus) win.show(); else win.showInactive();
    }
    return captureHiding(process.platform, release());
  });
  ipcMain.handle('notes-window:pin', (e, on: boolean) => { ours(e)?.setAlwaysOnTop(!!on); });
  ipcMain.handle('notes-window:close', (e) => { ours(e)?.destroy(); });
}

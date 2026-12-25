// How well this computer can keep a window out of screen sharing (Zoom and the like) when the
// whole screen is shared. No Electron imports, so testable and usable from both processes.

/**
 * 'hidden': the window is left out of the picture, which shows what is behind it.
 * 'black': a black box is seen where the window is.
 * 'visible': the window may be seen, so only sharing a single window is safe.
 */
export type CaptureHiding = 'hidden' | 'black' | 'visible';

/** First Windows build with WDA_EXCLUDEFROMCAPTURE (Windows 10 version 2004). */
const WINDOWS_2004 = 19041;

/** `release` is os.release(), such as "10.0.22631" on Windows. */
export function captureHiding(platform: string, release: string): CaptureHiding {
  // macOS 15 and later show protected windows to apps using ScreenCaptureKit, and on earlier
  // versions it depends on the sharing app's capture mode. Linux has nothing of the kind.
  if (platform !== 'win32') return 'visible';
  const build = Number(release.split('.')[2]);
  return build >= WINDOWS_2004 ? 'hidden' : 'black';
}

export interface Rect { x: number; y: number; width: number; height: number }

/** Whether enough of a remembered window position is on one of the screens to grab it. */
export function onScreen(r: Rect, screens: Rect[]): boolean {
  return screens.some((s) => Math.min(r.x + r.width, s.x + s.width) - Math.max(r.x, s.x) >= 120 && r.y >= s.y - 10 && r.y <= s.y + s.height - 60);
}

/** Name the window opens the notes window with, so main knows it apart. */
export const NOTES_WINDOW = 'kg-notes';

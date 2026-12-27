// Key’s Ampersand (Tools > Appearance): draws "&" as the app's own mark outside terminals, with the
// KeysGate Ampersand fonts in styles.css. Off, no font list of the app uses them.

let fitted = false;

/** Turns the mark on or off. Notes in their own window follow (notesWindow.ts). */
export function showKeysAmpersand(on: boolean): void {
  if (on && !fitted) fit();
  document.documentElement.classList.toggle('keys-ampersand', on);
}

/** Reads what the mark has to fit in with on this computer. */
function fit(): void {
  fitted = true;
  const style = document.documentElement.style;
  // Fields without a font of their own keep the one the browser gives them.
  const field = document.createElement('input');
  field.style.all = 'revert';
  document.body.append(field);
  style.setProperty('--field-font', getComputedStyle(field).fontFamily);
  field.remove();
  // In monospace text the mark is as wide as the letters, and Consolas (Windows) is narrower than the rest.
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return;
  ctx.font = '100px Consolas, "DejaVu Sans Mono", Menlo, monospace';
  if (ctx.measureText('0').width < 57.5) style.setProperty('--amp-fit', "'KeysGate Ampersand Narrow'");
}

// The app draws "&" its own way (the KeysGate Ampersand fonts in styles.css). In monospace text that
// "&" has to be as wide as the other characters, and Consolas (Windows) is narrower than the rest.

/** Picks the "&" that is as wide as this computer's monospace letters. Notes in their own window copy it. */
export function fitAmpersand(): void {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return;
  ctx.font = '100px Consolas, "DejaVu Sans Mono", Menlo, monospace';
  if (ctx.measureText('0').width < 57.5) document.documentElement.style.setProperty('--amp-mono', "'KeysGate Ampersand Narrow'");
}

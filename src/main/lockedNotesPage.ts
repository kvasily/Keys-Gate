// A locked notes folder as one web page. It holds the folder's encrypted box as it is in
// notes.json, and the code to open it: the reader types the folder's password and the page shows
// the notes, in any current browser and without a network. Nothing in it is readable before that
// except the folder's name. Folders inside that have their own password ask for it in turn.
import { NOTE_LOOK, NOTE_PAGE_CSS, noteHtml } from '../shared/noteFormat';
import { isBox, type SealedBox } from './notesStore';

/**
 * Opens a box in the browser: scrypt (RFC 7914, r=8 p=1; browsers have PBKDF2 but not scrypt),
 * then AES-256-GCM. The counterpart of derive() and open() in notesStore.ts.
 */
export const UNLOCK_JS = String.raw`
function bytes(b64) { return Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); }); }

function romix(block, N) {
  var X = new Uint32Array(block), V = new Uint32Array(N * 256), Y = new Uint32Array(256), S = new Uint32Array(16), x = new Uint32Array(16);
  function rot(a, b) { return (a << b) | (a >>> (32 - b)); }
  function quarter(a, b, c, d) {
    x[b] ^= rot(x[a] + x[d] | 0, 7);
    x[c] ^= rot(x[b] + x[a] | 0, 9);
    x[d] ^= rot(x[c] + x[b] | 0, 13);
    x[a] ^= rot(x[d] + x[c] | 0, 18);
  }
  function mix() {
    var i, j, r;
    S.set(X.subarray(240, 256));
    for (i = 0; i < 16; i++) {
      for (j = 0; j < 16; j++) S[j] ^= X[i * 16 + j];
      x.set(S);
      for (r = 0; r < 4; r++) {
        quarter(0, 4, 8, 12); quarter(5, 9, 13, 1); quarter(10, 14, 2, 6); quarter(15, 3, 7, 11);
        quarter(0, 1, 2, 3); quarter(5, 6, 7, 4); quarter(10, 11, 8, 9); quarter(15, 12, 13, 14);
      }
      for (j = 0; j < 16; j++) S[j] = S[j] + x[j];
      Y.set(S, (i >> 1) * 16 + (i & 1) * 128);
    }
    X.set(Y);
  }
  var n, k, at;
  for (n = 0; n < N; n++) { V.set(X, n * 256); mix(); }
  for (n = 0; n < N; n++) {
    at = (X[240] & (N - 1)) * 256;
    for (k = 0; k < 256; k++) X[k] ^= V[at + k];
    mix();
  }
  return X.buffer;
}

async function openBox(box, password) {
  var subtle = crypto.subtle;
  var pw = await subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  function pbkdf2(salt, bits) { return subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt, iterations: 1 }, pw, bits); }
  var mixed = romix(await pbkdf2(bytes(box.salt), 8192), box.N);
  var key = await subtle.importKey('raw', await pbkdf2(mixed, 256), 'AES-GCM', false, ['decrypt']);
  var data = bytes(box.data), tag = bytes(box.tag), sealed = new Uint8Array(data.length + tag.length);
  sealed.set(data); sealed.set(tag, data.length);
  var plain;
  try { plain = await subtle.decrypt({ name: 'AES-GCM', iv: bytes(box.iv) }, key, sealed); } catch (e) { return null; }
  return JSON.parse(new TextDecoder().decode(plain));
}
`;

const PAGE_JS = String.raw`
var page = JSON.parse(document.getElementById('box').textContent), words = page.words;

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function lockedFolder(box, into, focus) {
  var form = el('form'), label = el('label', '', words.password), input = el('input'), button = el('button', '', words.unlock), error = el('p', 'error');
  input.type = 'password'; input.autocomplete = 'off';
  error.setAttribute('role', 'alert');
  label.append(input);
  form.append(el('p', '', words.ask), label, button, error);
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!input.value) return;
    button.disabled = true; button.textContent = words.wait; error.textContent = '';
    setTimeout(function () {
      openBox(box, input.value).then(function (nodes) {
        if (nodes) { into.replaceChildren(); show(nodes, into); return; }
        error.textContent = words.wrong; input.select();
      }, function () { error.textContent = words.failed; }).then(function () { button.disabled = false; button.textContent = words.unlock; });
    }, 30);
  });
  into.append(form);
  if (focus) input.focus();
}

function show(nodes, into) {
  if (!nodes.length) into.append(el('p', 'empty', words.empty));
  nodes.forEach(function (n) {
    var d = el('details', n.type), inside = el('div', 'inside');
    d.append(el('summary', '', n.type === 'folder' ? n.name : n.title), inside);
    if (n.type === 'folder') {
      if (n.lock) { d.classList.add('locked'); lockedFolder(n.lock, inside, false); } else { d.open = true; show(n.children, inside); }
    } else {
      var copy = el('button', '', words.copy);
      copy.addEventListener('click', function () {
        navigator.clipboard.writeText(n.text).then(function () { copy.textContent = words.copied; setTimeout(function () { copy.textContent = words.copy; }, 1500); });
      });
      var body = el(n.format ? 'div' : 'pre', n.format ? 'rich' : '', n.text);
      if (n.format) try { body.innerHTML = noteHtml(n.text, n.format, noteLook, false); } catch (e) { /* the plain text stays */ }
      inside.append(copy, body);
      if (nodes.length === 1) d.open = true;
    }
    into.append(d);
  });
}

if (window.crypto && crypto.subtle) lockedFolder(page.box, document.getElementById('notes'), true);
else document.getElementById('notes').append(el('p', 'error', words.old));
`;

const CSS = `
:root { color-scheme: light dark; --line: #8884; --accent: #2563eb; --danger: #c0262d; }
@media (prefers-color-scheme: dark) { :root { --accent: #7aa7ff; --danger: #ff8a8a; } }
body { font: 15px/1.5 system-ui, sans-serif; max-width: 860px; margin: 40px auto; padding: 0 20px; }
h1 { font-size: 22px; overflow-wrap: anywhere; }
form { max-width: 420px; }
label { display: block; }
input { display: block; box-sizing: border-box; width: 100%; font: inherit; padding: 8px 10px; margin: 4px 0 10px; border: 1px solid var(--line); border-radius: 6px; }
button { font: inherit; padding: 5px 14px; border: 1px solid var(--accent); border-radius: 6px; background: none; color: var(--accent); cursor: pointer; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.error { color: var(--danger); }
.empty { opacity: .7; }
details { border: 1px solid var(--line); border-radius: 8px; margin: 10px 0; }
summary { padding: 8px 12px; cursor: pointer; overflow-wrap: anywhere; }
.folder > summary { font-weight: 600; }
.locked > summary::after { content: ' \\1F512'; }
.inside { padding: 0 12px 12px; }
pre { font: 13px/1.5 Consolas, "DejaVu Sans Mono", Menlo, monospace; white-space: pre-wrap; overflow-wrap: anywhere; margin: 10px 0 0; }
`;

/** Draws formatted notes, with the same code as exported pages and the clipboard. */
const RICH_JS = `var noteLook = ${JSON.stringify(NOTE_LOOK)}, noteHtml = ${noteHtml.toString()};\n`;

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const DATA_TAG = '<script type="application/json" id="box">';

export interface LockedNotes {
  /** The folder's name and, so that its password can be found in the vault, its id. */
  name: string;
  id?: string;
  box: SealedBox;
}

/** The locked folder in a page made here, or null for any other page. */
export function readLockedNotesPage(html: string): LockedNotes | null {
  const from = html.indexOf(DATA_TAG);
  const to = from < 0 ? -1 : html.indexOf('</script>', from);
  if (to < 0) return null;
  try {
    const o = JSON.parse(html.slice(from + DATA_TAG.length, to)) as Record<string, unknown> | null;
    if (!o || !isBox(o.box)) return null;
    const out: LockedNotes = { name: typeof o.name === 'string' ? o.name.slice(0, 200) : '', box: o.box };
    if (typeof o.id === 'string' && /^[\w-]{1,80}$/.test(o.id)) out.id = o.id;
    return out;
  } catch {
    return null;
  }
}

export function lockedNotesPage(folder: LockedNotes, tr: (text: string) => string, lang: string): string {
  const words = {
    ask: tr('These notes are locked. Type the password of this folder to read them.'),
    password: tr('Password'),
    unlock: tr('Unlock'),
    wait: tr('Unlocking...'),
    wrong: tr('That password is not right.'),
    failed: tr('The notes could not be opened in this browser.'),
    empty: tr('This folder is empty.'),
    copy: tr('Copy'),
    copied: tr('Copied'),
    old: tr('This browser can’t open locked notes. Try a current version of Chrome, Edge, Firefox or Safari.'),
  };
  const data = JSON.stringify({ name: folder.name, id: folder.id, box: folder.box, words }).replace(/</g, '\\u003c'); // can't end the script element
  const name = escapeHtml(folder.name);
  // The policy keeps the page from loading or sending anything, whatever a note contains.
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>${CSS}${NOTE_PAGE_CSS}</style>
</head>
<body>
<h1>${name}</h1>
<main id="notes"></main>
${DATA_TAG}${data}</script>
<script>${UNLOCK_JS}${RICH_JS}${PAGE_JS}</script>
</body>
</html>
`;
}

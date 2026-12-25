// Translates the window's text into the chosen interface language. Works on the DOM, so the
// English strings in the code stay the single source: every text node and the title,
// placeholder and aria-label attributes are looked up in the catalog, now and whenever
// dialogs or panels add new elements. Terminal output and user data are left alone.
import { translate, type Language } from '../shared/i18n';

/** Never translated: terminals, editable text, and names the user chose (sessions, tabs). */
const SKIP = '.xterm, .term-body, .hex-view, pre, textarea, input, [contenteditable], [data-no-i18n], .node-row .label, .node-row .sub, .tab .title, .pane-title';
const ATTRS = ['title', 'placeholder', 'aria-label'];
/** Attributes are translated on fields too (placeholders), just not inside terminals or user names. */
const SKIP_ATTRS = '.xterm, .term-body, .hex-view, [data-no-i18n], .node-row .label, .tab .title, .pane-title';

let lang: Language = 'en';
let started = false;

export function currentLanguage(): Language {
  return lang;
}

/** Translates one string for code that builds text itself (status messages and the like). */
export function tr(text: string): string {
  return translate(lang, text);
}

function localizeElement(el: Element): void {
  if (!el.closest(SKIP_ATTRS)) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v) { const t = translate(lang, v); if (t !== v) el.setAttribute(a, t); }
    }
  }
  if (el.closest(SKIP)) return;
  for (const child of Array.from(el.childNodes)) localizeNode(child);
}


function localizeNode(n: Node): void {
  if (n.nodeType === Node.TEXT_NODE) {
    const parent = n.parentElement;
    if (!parent || parent.closest(SKIP)) return;
    const text = (n as Text).data;
    const t = translate(lang, text);
    if (t !== text) (n as Text).data = t;
  } else if (n.nodeType === Node.ELEMENT_NODE) localizeElement(n as Element);
}

/** Starts translating the document. English needs nothing. */
export function startLocalizing(language: Language, root: HTMLElement = document.body): void {
  lang = language;
  document.documentElement.lang = language;
  if (language === 'en') return;
  if (started) { localizeElement(root); return; }
  started = true;
  localizeRoot(root);
}

/** Translates `root` now and as it changes (the notes window has a page of its own). Returns a function that stops. */
export function localizeRoot(root: HTMLElement): () => void {
  if (lang === 'en') return () => {};
  localizeElement(root);
  const observer = new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'childList') r.addedNodes.forEach(localizeNode);
      else if (r.type === 'characterData') localizeNode(r.target);
      else if (r.type === 'attributes' && r.target instanceof Element && r.attributeName) {
        const v = r.target.getAttribute(r.attributeName);
        if (v && !r.target.closest(SKIP_ATTRS)) { const t = translate(lang, v); if (t !== v) r.target.setAttribute(r.attributeName, t); }
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  return () => observer.disconnect();
}

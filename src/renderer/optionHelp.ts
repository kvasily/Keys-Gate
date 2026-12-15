// Hover help: gives dialog fields, list choices, check boxes and buttons a tooltip that says
// what the option does and when you would use it (texts in shared/optionHelp.ts). Works on the
// DOM like localize.ts, so dialogs need no changes: elements are matched by their English text,
// with the dialog title or the field's label as context, or by a data-help key.
import { OPTION_HELP, findHelp, helpKey } from '../shared/optionHelp';
import { untranslate } from '../shared/i18n';
import { currentLanguage, tr } from './localize';

/** Elements that can carry help. Spans only where they name a check box or a list entry. */
const TARGETS = 'label, option, button, summary, [data-help], .inline > span, .auth-item > span, .algo-head, .pgp-label';
/** Never touched: terminals and user data. */
const SKIP = '.xterm, .term-body, .hex-view, [data-no-i18n]';
/** Controls and user data inside a label that are not part of its name. */
const NOT_NAME = 'select, input, textarea, button, [data-no-i18n], .badge';
const MARK = 'helpSet';

/** English for text that may already be translated. */
const english = (text: string) => untranslate(currentLanguage(), helpKey(text));

/** The element's own visible name: its text without nested controls and user data. */
function ownText(el: Element): string {
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === Node.TEXT_NODE) out += (n as Text).data;
    else if (n instanceof Element && !n.matches(NOT_NAME)) out += ownText(n);
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** The dialog's title, in English. */
function dialogTitle(el: Element): string | undefined {
  const t = el.closest('dialog, .panel')?.querySelector('.dlg-title')?.textContent;
  return t ? english(t) : undefined;
}

/** The label of the field an element belongs to, in English. */
function fieldLabel(el: Element): string | undefined {
  const field = el.closest('select, input, textarea') ?? el;
  if (field.id) {
    const l = field.ownerDocument.querySelector(`label[for="${CSS.escape(field.id)}"]`);
    if (l) return english(ownText(l));
  }
  for (let n: Element | null = field, depth = 0; n && depth < 3; n = n.parentElement, depth++) {
    const prev = n.previousElementSibling;
    if (prev?.tagName === 'LABEL') return english(ownText(prev));
  }
  return undefined;
}

function helpFor(el: Element): string | undefined {
  const key = el.getAttribute('data-help');
  if (key) return OPTION_HELP[key];
  const text = ownText(el);
  if (!text) return undefined;
  const contexts = el.tagName === 'OPTION' ? [dialogTitle(el), fieldLabel(el)] : [dialogTitle(el)];
  return findHelp(english(text), contexts);
}

/** Sets the tooltip, unless the element already has one of its own. */
function apply(el: HTMLElement): void {
  if (el.closest(SKIP)) return;
  if (el.title && el.dataset[MARK] === undefined) return;
  // A span inside a label is covered by the label's own tooltip.
  if (el.tagName === 'SPAN' && el.parentElement?.tagName === 'LABEL' && el.parentElement.title) return;
  const help = helpFor(el);
  if (!help) return;
  el.title = tr(help);
  el.dataset[MARK] = '';
}

/** A list shows the help of its current choice, or else its field's. */
function applySelect(sel: HTMLSelectElement): void {
  if (sel.closest(SKIP)) return;
  if (sel.title && sel.dataset[MARK] === undefined) return;
  const opt = sel.selectedOptions[0];
  const help = opt?.dataset[MARK] !== undefined ? opt.title : undefined;
  const label = fieldLabel(sel);
  const fallback = label ? findHelp(label, [dialogTitle(sel)]) : undefined;
  const text = help ?? (fallback ? tr(fallback) : '');
  if (text) { sel.title = text; sel.dataset[MARK] = ''; }
  else if (sel.dataset[MARK] !== undefined) { sel.removeAttribute('title'); delete sel.dataset[MARK]; }
}

/** Adds help to everything under root (root included). */
export function applyOptionHelp(root: Element): void {
  if (root.closest(SKIP)) return;
  if (root.matches(TARGETS)) apply(root as HTMLElement);
  root.querySelectorAll<HTMLElement>(TARGETS).forEach(apply);
  if (root instanceof HTMLSelectElement) applySelect(root);
  root.querySelectorAll('select').forEach(applySelect);
  // An option added to a list updates the list's tooltip too.
  const list = root.closest('select');
  if (list && list !== root) applySelect(list);
}

let started = false;

/** Keeps help on everything the window shows, now and as dialogs add elements. */
export function startOptionHelp(root: HTMLElement = document.body): void {
  if (started) return;
  started = true;
  applyOptionHelp(root);
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach((n) => { if (n instanceof Element) applyOptionHelp(n); });
  }).observe(root, { childList: true, subtree: true });
  root.addEventListener('change', (e) => { if (e.target instanceof HTMLSelectElement) applySelect(e.target); }, true);
}

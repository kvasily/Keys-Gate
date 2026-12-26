// The search box in the top right corner of an open note (Ctrl+F). A text box can't color parts of
// its text, so the matches are drawn on a copy of the text that lies behind it and scrolls with it.
import { findMatches, matchFrom, type TextMatch } from '../shared/textSearch';
import { h, icon } from './dom';
import { tr } from './localize';

/** Matches drawn at once, around the current one, so a letter found everywhere in a long note stays quick. */
const MAX_DRAWN = 2000;

export class NoteSearch {
  /** The search box, for the note's header. */
  readonly bar: HTMLElement;
  /** The text box with the marked matches behind it. */
  readonly view: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly buttons: HTMLButtonElement[];
  private readonly marks = h('div', { class: 'ne-marks-text' });
  private matches: TextMatch[] = [];
  private current = -1;

  /** `before` is the search of the same note before it was redrawn: its query is kept. */
  constructor(private readonly text: HTMLTextAreaElement, before?: NoteSearch) {
    this.input = h('input', { type: 'search', class: 'ne-find-input', placeholder: 'Find in note', title: 'Find in this note (Ctrl+F)', 'aria-label': 'Find in note', spellcheck: 'false' });
    this.count = h('span', { class: 'ne-find-count muted small', role: 'status', 'data-no-i18n': true });
    const prev = h('button', { type: 'button', class: 'icon-btn', title: 'Previous match', onclick: () => this.step(-1) }, '↑');
    const next = h('button', { type: 'button', class: 'icon-btn', title: 'Next match', onclick: () => this.step(1) }, '↓');
    this.buttons = [prev, next];
    this.bar = h('div', { class: 'ne-find', role: 'search' }, icon('find'), this.input, this.count, prev, next);
    this.view = h('div', { class: 'ne-text-box' }, h('div', { class: 'ne-marks', 'aria-hidden': 'true', 'data-no-i18n': true }, this.marks), text);

    this.input.addEventListener('input', () => { this.search(); this.reveal(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); this.step(e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    text.addEventListener('input', () => this.search());
    text.addEventListener('scroll', () => this.follow());
    if (before) { this.input.value = before.input.value; this.current = before.current; }
    this.search(this.current);
  }

  /** Goes to the search box, taking along a selected word. */
  open(): void {
    const { selectionStart, selectionEnd, value } = this.text;
    const selected = value.slice(selectionStart, selectionEnd);
    // While the box has the focus the selection is only the current match.
    if (this.text.ownerDocument.activeElement === this.text && selected.trim() && !selected.includes('\n')) {
      this.input.value = selected;
      this.search();
    }
    this.input.focus();
    this.input.select();
  }

  /** Clears the search and goes back to the text, with the last match selected. */
  private close(): void {
    this.input.value = '';
    this.search();
    this.text.focus();
  }

  /** Searches again; the current match becomes `keep`, or the first one from the cursor on. */
  private search(keep = -1): void {
    this.matches = findMatches(this.text.value, this.input.value);
    this.current = keep >= 0 && keep < this.matches.length ? keep : matchFrom(this.matches, this.text.selectionStart);
    this.draw();
  }

  private step(by: number): void {
    const n = this.matches.length;
    if (!n) return;
    this.current = (this.current + by + n) % n;
    this.draw();
    this.reveal();
  }

  private draw(): void {
    const n = this.matches.length;
    this.count.textContent = n ? `${this.current + 1}/${n}` : this.input.value ? tr('No matches') : '';
    this.bar.classList.toggle('none', !n && !!this.input.value);
    for (const b of this.buttons) b.disabled = !n;
    if (!n) { this.marks.replaceChildren(); return; }
    const from = Math.max(0, Math.min(this.current - MAX_DRAWN / 2, n - MAX_DRAWN));
    const value = this.text.value;
    const parts: (Node | string)[] = [];
    let at = 0;
    this.matches.slice(from, from + MAX_DRAWN).forEach((m, i) => {
      parts.push(value.slice(at, m.start), h('mark', { class: from + i === this.current ? 'current' : '' }, value.slice(m.start, m.end)));
      at = m.end;
    });
    parts.push(value.slice(at));
    this.marks.replaceChildren(...parts);
    this.follow();
  }

  /** Scrolls the note to the current match and puts the cursor there, for when the user goes on typing. */
  private reveal(): void {
    const m = this.matches[this.current];
    const el = this.marks.querySelector<HTMLElement>('.current');
    if (!m || !el) return;
    const t = this.text;
    t.setSelectionRange(m.start, m.end);
    const { offsetTop: top, offsetLeft: left, offsetHeight: height, offsetWidth: width } = el;
    if (top < t.scrollTop || top + height > t.scrollTop + t.clientHeight) t.scrollTop = top - t.clientHeight / 3;
    if (left < t.scrollLeft || left + width > t.scrollLeft + t.clientWidth) t.scrollLeft = left + width < t.clientWidth ? 0 : left - t.clientWidth / 3;
    this.follow();
  }

  private follow(): void {
    this.marks.style.transform = `translate(${-this.text.scrollLeft}px, ${-this.text.scrollTop}px)`;
  }
}

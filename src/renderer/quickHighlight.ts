// Quick highlight: a toolbar box that colors a word in every terminal right away, without editing
// the keyword list. Words stay until removed or the app closes; a word can be kept as a keyword.
import { compileKeywords, type KeywordRule } from '../shared/productivity';
import { h } from './dom';

const COLORS = ['#ffd75f', '#5fd7ff', '#ff87d7', '#87ff87', '#ffaf5f', '#af87ff'];

export class QuickHighlight {
  readonly el: HTMLElement;
  private words: { text: string; color: string }[] = [];
  private input: HTMLInputElement;
  private chips: HTMLElement;
  private live = '';

  /** onChange gets the extra rules to put ahead of the saved keywords. */
  constructor(private readonly onChange: (compiled: ReturnType<typeof compileKeywords>) => void, private readonly keep: (text: string, color: string) => void) {
    this.input = h('input', {
      id: 'quick-highlight', type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: 'Highlight...',
      title: 'Type to highlight a word in every session. Enter keeps it on screen; Esc clears (Ctrl+Shift+K)',
    });
    this.chips = h('div', { class: 'qh-chips' });
    this.input.addEventListener('input', () => { this.live = this.input.value; this.emit(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.pin(); }
      if (e.key === 'Escape') { this.input.value = ''; this.live = ''; this.emit(); this.input.blur(); }
    });
    this.el = h('div', { class: 'quick-highlight' }, this.input, this.chips);
  }

  focus(): void {
    this.input.focus();
    this.input.select();
  }

  clear(): void {
    this.words = [];
    this.live = '';
    this.input.value = '';
    this.render();
    this.emit();
  }

  private nextColor(): string {
    return COLORS[this.words.length % COLORS.length];
  }

  private pin(): void {
    const text = this.input.value.trim();
    if (!text || this.words.some((w) => w.text.toLowerCase() === text.toLowerCase())) return;
    this.words.push({ text, color: this.nextColor() });
    this.input.value = '';
    this.live = '';
    this.render();
    this.emit();
  }

  private render(): void {
    this.chips.replaceChildren(...this.words.map((w) => h('span', { class: 'qh-chip', style: `border-color: ${w.color}; color: ${w.color}` },
      w.text,
      h('button', { type: 'button', title: 'Keep as a saved keyword (Tools > Keyword Highlighting)', onclick: () => { this.keep(w.text, w.color); this.remove(w); } }, '★'),
      h('button', { type: 'button', title: 'Stop highlighting', onclick: () => this.remove(w) }, '×'))));
  }

  private remove(w: { text: string }): void {
    this.words = this.words.filter((x) => x !== w);
    this.render();
    this.emit();
  }

  private emit(): void {
    const rules: KeywordRule[] = this.words.map((w, i) => ({ id: `qh${i}`, pattern: w.text, regex: false, caseSensitive: false, color: w.color, enabled: true }));
    const live = this.live.trim();
    if (live) rules.unshift({ id: 'qh-live', pattern: live, regex: false, caseSensitive: false, color: this.nextColor(), enabled: true });
    this.onChange(compileKeywords(rules));
  }
}

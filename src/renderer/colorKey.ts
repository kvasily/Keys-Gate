// The color key: a slim bar under the terminal that says what each color of the active scheme
// usually marks (your user name, folders, links...). Only schemes with a legend have one, such as
// Terminal Guide, made for people new to the command line. The × hides it; Appearance shows it again.
import { legendColor, type ColorScheme } from '../shared/themes';
import { h } from './dom';
import { tr } from './localize';

/** Draws the key for a scheme, or hides it when there is nothing to show. */
export function renderColorKey(el: HTMLElement, scheme: ColorScheme | null, show: boolean, onHide: () => void): void {
  const legend = show && scheme?.legend;
  el.hidden = !legend;
  if (!legend || !scheme) { el.replaceChildren(); return; }
  el.style.background = scheme.background;
  el.style.color = scheme.foreground;
  el.replaceChildren(
    h('span', { class: 'ck-title' }, 'Color key:'),
    ...legend.map((e) => {
      const color = legendColor(scheme, e);
      const swatch = e.color === 'cursor' ? h('span', { class: 'ck-cursor', style: `background:${color}` })
        : e.color === 'selection' ? h('span', { class: 'ck-sel', style: `background:${color}` }, 'abc')
          : h('span', { class: 'ck-swatch', style: `background:${color}` });
      const label = h('span', { class: 'ck-label', style: typeof e.color === 'number' ? `color:${color}` : '' }, e.label);
      return h('span', { class: 'ck-item', title: tr(e.tip) }, swatch, label);
    }),
    h('button', { class: 'icon-btn ck-close', type: 'button', title: 'Hide the color key (Tools > Appearance shows it again)', onclick: onHide }, '×'));
}

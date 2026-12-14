// Editor for a terminal color scheme: text, background, cursor, selection and the 16 ANSI
// colors, with a live sample of terminal output.
import { ANSI_NAMES, isLightColor, joinAlpha, splitAlpha, type ColorScheme } from '../shared/themes';
import { modal } from './dialogs';
import { h } from './dom';

function colorInput(value: string, label: string, onInput: (v: string) => void): HTMLInputElement {
  const input = h('input', { type: 'color', value: splitAlpha(value).rgb, title: label, 'aria-label': label });
  input.addEventListener('input', () => onInput(input.value));
  return input;
}

/** Sample output that uses every color, so each change shows up at once. */
function preview(s: ColorScheme): HTMLElement {
  const c = (i: number, text: string, bold = false) => h('span', { style: `color:${s.ansi[i]}${bold ? ';font-weight:600' : ''}` }, text);
  const sel = h('span', { style: `background:${s.selection}` }, 'selected text');
  const cursor = h('span', { style: `background:${s.cursor};color:${s.background}` }, ' ');
  return h('pre', { class: 'scheme-preview', style: `background:${s.background};color:${s.foreground}` },
    c(2, 'admin@router', true), ':', c(4, '~/configs', true), '$ ls -l\n',
    c(4, 'backups'), '  ', c(6, 'link.cfg'), '  ', c(2, 'deploy.sh'), '  notes.txt\n',
    c(1, 'ERROR'), ' interface down  ', c(3, 'WARN'), ' high CPU  ', c(2, 'OK'), ' 12 peers\n',
    'Here is some ', sel, ' and a cursor', cursor, '\n',
    ...ANSI_NAMES.map((_, i) => h('span', { style: `background:${s.ansi[i]}` }, '   ')), '\n',
    ...ANSI_NAMES.map((_, i) => h('span', { style: `background:${s.ansi[i + 8]}` }, '   ')));
}

/** Shows the editor. Resolves with the edited scheme, or null when cancelled. */
export function schemeEditor(start: ColorScheme, title: string): Promise<ColorScheme | null> {
  return modal<ColorScheme | null>((done) => {
    const s: ColorScheme = { ...start, ansi: [...start.ansi] };
    const box = h('div', { class: 'scheme-preview-box' });
    const refresh = () => box.replaceChildren(preview(s));

    const name = h('input', { type: 'text', value: s.name, spellcheck: 'false', autofocus: true });
    const sel = splitAlpha(s.selection);
    let selRgb = sel.rgb;
    const opacity = h('input', { type: 'range', min: '10', max: '100', step: '5', value: String(Math.round(sel.alpha * 100)), 'aria-label': 'Selection opacity' });
    const opacityText = h('span', { class: 'muted small' }, `${opacity.value}%`);
    const setSelection = () => { s.selection = joinAlpha(selRgb, Number(opacity.value) / 100); opacityText.textContent = `${opacity.value}%`; refresh(); };
    opacity.addEventListener('input', setSelection);

    const basics = h('div', { class: 'form-grid' },
      h('label', {}, 'Name'), name,
      h('label', {}, 'Text'), colorInput(s.foreground, 'Text', (v) => { s.foreground = v; refresh(); }),
      h('label', {}, 'Background'), colorInput(s.background, 'Background', (v) => { s.background = v; refresh(); }),
      h('label', {}, 'Cursor'), colorInput(s.cursor, 'Cursor', (v) => { s.cursor = v; refresh(); }),
      h('label', {}, 'Selection'), h('div', { class: 'inline' }, colorInput(sel.rgb, 'Selection', (v) => { selRgb = v; setSelection(); }), opacity, opacityText));

    const row = (offset: number) => h('div', { class: 'ansi-row' }, ...ANSI_NAMES.map((n, i) => {
      const label = offset ? `Bright ${n.toLowerCase()}` : n;
      return h('label', { class: 'ansi-cell' }, colorInput(s.ansi[i + offset], label, (v) => { s.ansi[i + offset] = v; refresh(); }), h('span', { class: 'small' }, label));
    }));

    refresh();
    return [
      h('div', { class: 'dlg-title' }, title),
      h('div', { class: 'dlg-body scheme-editor' },
        basics,
        h('div', { class: 'help-heading' }, 'Normal colors'), row(0),
        h('div', { class: 'help-heading' }, 'Bright colors'), row(8),
        h('div', { class: 'help-heading' }, 'Preview'), box),
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done(null) }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => done({ ...s, name: name.value.trim() || 'Custom', light: isLightColor(s.background) }) }, 'Save')),
    ];
  }, null);
}

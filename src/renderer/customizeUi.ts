// Options > Customize Menus and Toolbar: an extra menu of the user's own items, which toolbar
// buttons show, and the kiosk profile.
import { ACTION_CHOICES, TOOLBAR_BUTTONS, isAccelerator, normaliseCustomization, type CustomItemKind, type CustomMenuItem, type Customization } from '../shared/customMenu';
import { modal } from './dialogs';
import { h, uid } from './dom';

const KINDS: [CustomItemKind, string][] = [['action', 'Menu command'], ['send', 'Send text'], ['script', 'Run script'], ['separator', 'Separator']];
const TARGETS: [string, string][] = [['current', 'current tab'], ['visible', 'visible tabs'], ['all', 'all tabs']];

export function customizeDialog(policyKiosk: boolean): Promise<void> {
  const api = window.skrt;
  return modal<void>((done) => {
    const body = h('div', { class: 'dlg-body customize-dialog' }, h('p', {}, 'Loading...'));
    const err = h('div', { class: 'field-error' });
    let c: Customization;
    let items: CustomMenuItem[] = [];
    const title = h('input', { type: 'text', spellcheck: 'false', maxlength: '40' });
    const toolbar = new Map<string, HTMLInputElement>();
    const kiosk = h('input', { type: 'checkbox' });
    const list = h('div', { class: 'custom-items' });

    const renderItems = () => {
      list.replaceChildren(...items.map((it, i) => {
        const kind = h('select', {}, ...KINDS.map(([v, l]) => h('option', { value: v, selected: v === it.kind }, l)));
        kind.onchange = () => { it.kind = kind.value as CustomItemKind; it.value = it.kind === 'action' ? ACTION_CHOICES[0][0] : ''; renderItems(); };
        const label = h('input', { type: 'text', value: it.label, placeholder: 'Menu text', spellcheck: 'false' });
        label.oninput = () => { it.label = label.value; };
        const accel = h('input', { type: 'text', value: it.accelerator ?? '', placeholder: 'Shortcut, e.g. Ctrl+Alt+1', spellcheck: 'false', class: 'accel' });
        accel.oninput = () => { it.accelerator = accel.value.trim() || undefined; };
        let value: HTMLElement;
        if (it.kind === 'action') {
          const sel = h('select', {}, ...ACTION_CHOICES.map(([v, l]) => h('option', { value: v, selected: v === it.value }, l)));
          if (!ACTION_CHOICES.some(([v]) => v === it.value)) sel.prepend(h('option', { value: it.value, selected: true }, it.value));
          sel.onchange = () => { it.value = sel.value; };
          value = sel;
        } else if (it.kind === 'send') {
          const text = h('input', { type: 'text', value: it.value, placeholder: 'Text, e.g. show version\\r', spellcheck: 'false' });
          text.oninput = () => { it.value = text.value; };
          const target = h('select', {}, ...TARGETS.map(([v, l]) => h('option', { value: v, selected: v === (it.target ?? 'current') }, l)));
          target.onchange = () => { it.target = target.value; };
          value = h('div', { class: 'inline' }, text, h('span', { class: 'muted' }, 'to'), target);
        } else if (it.kind === 'script') {
          const path = h('input', { type: 'text', value: it.value, placeholder: 'Script file (.js or .py)', spellcheck: 'false' });
          path.oninput = () => { it.value = path.value; };
          const args = h('input', { type: 'text', value: it.args ?? '', placeholder: 'Arguments', spellcheck: 'false', class: 'args' });
          args.oninput = () => { it.args = args.value || undefined; };
          const browse = h('button', { class: 'btn', onclick: async () => { const p = await api.chooseScriptFile(); if (p) { it.value = p; path.value = p; } } }, 'Browse...');
          value = h('div', { class: 'inline' }, path, browse, args);
        } else {
          value = h('span', { class: 'muted small' }, 'A line between items');
        }
        const move = (d: number) => { const j = i + d; if (j < 0 || j >= items.length) return; [items[i], items[j]] = [items[j], items[i]]; renderItems(); };
        return h('div', { class: 'custom-item' },
          h('div', { class: 'inline' }, kind, it.kind === 'separator' ? null : label, it.kind === 'separator' ? null : accel,
            h('span', { class: 'spacer' }),
            h('button', { class: 'icon-btn', title: 'Move up', onclick: () => move(-1) }, '↑'),
            h('button', { class: 'icon-btn', title: 'Move down', onclick: () => move(1) }, '↓'),
            h('button', { class: 'icon-btn', title: 'Remove', onclick: () => { items.splice(i, 1); renderItems(); } }, '×')),
          value);
      }), h('button', { class: 'btn add-custom-item', onclick: () => { items.push({ id: uid('m'), label: '', kind: 'action', value: ACTION_CHOICES[0][0] }); renderItems(); } }, 'Add Item'));
    };

    void api.loadSettings().then((s) => {
      c = s.custom;
      items = c.items.map((i) => ({ ...i }));
      title.value = c.menuTitle;
      kiosk.checked = c.kiosk || policyKiosk;
      kiosk.disabled = policyKiosk;
      body.replaceChildren(
        h('h3', {}, 'Custom menu'),
        h('div', { class: 'form-grid' }, h('label', {}, 'Menu name'), title),
        h('p', { class: 'muted small' }, 'Items run a menu command, send text to sessions (\\r for Enter, \\t, \\e, \\xHH) or run a script in the active session. The menu shows next to Window when it has items.'),
        list,
        h('h3', {}, 'Toolbar'),
        h('div', { class: 'toolbar-choices' }, ...TOOLBAR_BUTTONS.map(([id, name]) => {
          const box = h('input', { type: 'checkbox', checked: !c.hiddenToolbar.includes(id) });
          toolbar.set(id, box);
          return h('label', { class: 'inline' }, box, ` ${name}`);
        })),
        h('h3', {}, 'Kiosk mode'),
        h('label', { class: 'inline' }, kiosk, ' Lock the app down to connecting saved sessions'),
        h('p', { class: 'muted small' }, policyKiosk
          ? 'Your administrator turned kiosk mode on.'
          : 'Kiosk mode hides session editing, settings, local shells and Quick Connect, and leaves only the safe menu commands and this custom menu. It takes effect after a restart. To leave it, start the app with --no-kiosk.'),
        err);
      renderItems();
    });

    const save = async () => {
      for (const it of items) {
        if (it.kind === 'separator') continue;
        if (!it.label.trim()) { err.textContent = 'Every item needs menu text.'; return; }
        if (!it.value.trim()) { err.textContent = `"${it.label}" needs ${it.kind === 'script' ? 'a script file' : it.kind === 'send' ? 'text to send' : 'a command'}.`; return; }
        if (it.accelerator && !isAccelerator(it.accelerator)) { err.textContent = `"${it.accelerator}" is not a shortcut. Use a form like Ctrl+Alt+1 or CmdOrCtrl+Shift+F5.`; return; }
      }
      const latest = await api.loadSettings();
      const custom = normaliseCustomization({
        menuTitle: title.value,
        items,
        hiddenToolbar: TOOLBAR_BUTTONS.map(([id]) => id).filter((id) => !toolbar.get(id)?.checked),
        kiosk: policyKiosk ? latest.custom.kiosk : kiosk.checked,
      });
      await api.saveSettings({ ...latest, custom });
      done();
    };

    return [
      h('div', { class: 'dlg-title' }, 'Customize Menus and Toolbar'),
      body,
      h('div', { class: 'dlg-foot' },
        h('button', { class: 'btn', onclick: () => done() }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => void save() }, 'Save')),
    ];
  }, undefined);
}

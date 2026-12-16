// A side-dock panel with a row of views to switch between, such as "On Screen" and "Commands".
// Shared by the bundled extensions (each bundles its own copy); uses only the host API.
import type { ExtensionHost, SidePanel } from '../../src/shared/extensionApi';

export interface ViewedPanel<V extends string> {
  panel: SidePanel;
  /** The current view. */
  readonly view: V;
  /** Shows the panel on this view. */
  open(view: V): void;
  /** Where a view's contents go. */
  area(view: V): HTMLElement;
  /** Called when the panel becomes visible or switches view. */
  onShow(fn: (view: V) => void): void;
}

export function viewedPanel<V extends string>(host: ExtensionHost, title: string, views: { id: V; label: string; title?: string }[]): ViewedPanel<V> {
  const { h } = host;
  const panel = host.panel(title);
  let view: V = host.storage.get<V>('panelView', views[0].id);
  if (!views.some((v) => v.id === view)) view = views[0].id;
  const listeners: ((v: V) => void)[] = [];
  const buttons = new Map<V, HTMLButtonElement>();
  const areas = new Map<V, HTMLElement>();
  const nav = h('div', { class: 'ext-panel-nav', role: 'tablist' });
  for (const v of views) {
    const b = h('button', { type: 'button', class: 'ext-panel-navbtn', role: 'tab', title: v.title }, v.label);
    b.addEventListener('click', () => select(v.id));
    buttons.set(v.id, b);
    nav.append(b);
    areas.set(v.id, h('div', { class: 'ext-panel-view', role: 'tabpanel' }));
  }
  panel.body.classList.add('ext-panel');
  panel.body.append(nav, ...areas.values());

  const fire = () => { if (panel.visible) for (const fn of listeners) fn(view); };
  const paint = () => {
    for (const [id, b] of buttons) { b.classList.toggle('active', id === view); b.setAttribute('aria-selected', String(id === view)); }
    for (const [id, a] of areas) a.hidden = id !== view;
  };
  function select(v: V) {
    view = v;
    host.storage.set('panelView', v);
    paint();
    fire();
  }
  paint();
  panel.onVisibilityChange((visible) => { if (visible) fire(); });

  return {
    panel,
    get view() { return view; },
    open: (v) => { if (panel.visible) select(v); else { view = v; host.storage.set('panelView', v); paint(); panel.show(); } },
    area: (v) => areas.get(v)!,
    onShow: (fn) => void listeners.push(fn),
  };
}

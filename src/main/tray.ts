// Optional system tray icon: open saved sessions (by folder), Quick Connect or a local shell
// without bringing up the window first. Turned on in Tools > Terminal Options.
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { FolderNode } from '../shared/types';
import { trayIconPng } from './trayIcon';

export interface TrayActions {
  sessions(): FolderNode;
  openSession(id: string): void;
  menuAction(action: 'quick-connect' | 'new-local-shell'): void;
  show(): void;
  quit(): void;
}

let tray: Tray | null = null;

function folderItems(folder: FolderNode, a: TrayActions, depth = 0): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  for (const c of folder.children) {
    if (c.type === 'session') items.push({ label: c.session.name.replace(/&/g, '&&'), click: () => a.openSession(c.id) });
    else if (depth < 8) {
      const sub = folderItems(c, a, depth + 1);
      items.push({ label: c.name.replace(/&/g, '&&'), submenu: sub.length ? sub : [{ label: '(empty)', enabled: false }] });
    }
  }
  return items;
}

function buildMenu(a: TrayActions): Menu {
  const saved = folderItems(a.sessions(), a);
  return Menu.buildFromTemplate([
    { label: 'Show Window', click: () => a.show() },
    { type: 'separator' },
    ...(saved.length ? saved : [{ label: 'No saved sessions', enabled: false }]),
    { type: 'separator' },
    { label: 'Quick Connect...', click: () => a.menuAction('quick-connect') },
    { label: 'New Local Shell', click: () => a.menuAction('new-local-shell') },
    { type: 'separator' },
    { label: 'Quit', click: () => a.quit() },
  ]);
}

/** Shows or removes the tray icon. Call again after saved sessions change to refresh the menu. */
export function updateTray(enabled: boolean, a: TrayActions): void {
  if (!enabled) {
    tray?.destroy();
    tray = null;
    return;
  }
  if (!tray) {
    const img = nativeImage.createFromBuffer(trayIconPng(32), { scaleFactor: 2 });
    tray = new Tray(img);
    tray.setToolTip('SecureKeyRT');
    tray.on('click', () => a.show());
  }
  tray.setContextMenu(buildMenu(a));
}

// Tools > TFTP Server: choose a folder and port, start or stop the server, and watch requests.
// The server keeps running in the background after the dialog closes.
import type { TftpConfig, TftpLogEntry } from '../shared/api';
import { modal } from './dialogs';
import { h } from './dom';

const api = window.kg;
let listeners: ((e: TftpLogEntry, running: boolean) => void)[] = [];
let subscribed = false;
/** Shown in the status bar while the server runs. */
export let onTftpRunning: (running: boolean, port: number) => void = () => {};
export function setTftpIndicator(fn: (running: boolean, port: number) => void): void { onTftpRunning = fn; }

function subscribe(): void {
  if (subscribed) return;
  subscribed = true;
  api.onTftpLog((e, running) => listeners.forEach((l) => l(e, running)));
}

const time = (t: number) => new Date(t).toLocaleTimeString();

export async function tftpDialog(): Promise<void> {
  subscribe();
  const st = await api.tftpStatus();
  let running = st.running;
  let port = st.port;
  const cfg: TftpConfig = st.config;
  return modal<void>((done) => {
    const folder = h('input', { type: 'text', value: cfg.root, spellcheck: 'false', placeholder: 'Download folder' });
    const browse = h('button', { type: 'button', class: 'btn', onclick: async () => { const d = await api.tftpChooseFolder(folder.value); if (d) folder.value = d; } }, 'Browse...');
    const portIn = h('input', { type: 'number', value: cfg.port, min: 0, max: 65535 });
    const hostIn = h('input', { type: 'text', value: cfg.host, spellcheck: 'false', placeholder: 'all interfaces' });
    const allowWrite = h('input', { type: 'checkbox', checked: cfg.allowWrite });
    const overwrite = h('input', { type: 'checkbox', checked: cfg.overwrite });
    const state = h('p', { class: 'small' });
    const error = h('p', { class: 'error small' });
    const log = h('div', { class: 'tftp-log' });
    const toggle = h('button', { class: 'btn primary' });
    const fields = [folder, browse, portIn, hostIn, allowWrite, overwrite];
    const render = () => {
      state.textContent = running ? `Running on UDP port ${port}. Closing this window keeps it running.` : 'Stopped.';
      toggle.textContent = running ? 'Stop' : 'Start';
      toggle.className = `btn ${running ? 'danger' : 'primary'}`;
      for (const f of fields) (f as HTMLInputElement).disabled = running;
      overwrite.disabled = running || !allowWrite.checked;
      onTftpRunning(running, port);
    };
    const addLine = (e: TftpLogEntry) => {
      const line = h('div', { class: `tftp-line ${e.kind}` },
        h('span', { class: 'muted' }, time(e.time)), ' ',
        e.peer ? h('span', {}, `${e.peer} `) : '',
        e.file ? h('b', {}, `${e.kind === 'write' ? 'put' : e.kind === 'read' ? 'get' : ''} ${e.file} `.trimStart()) : '',
        e.message);
      log.append(line);
      while (log.childElementCount > 300) log.firstElementChild?.remove();
      log.scrollTop = log.scrollHeight;
    };
    st.log.forEach(addLine);
    const listener = (e: TftpLogEntry, r: boolean) => {
      if (!log.isConnected) { listeners = listeners.filter((l) => l !== listener); return; }
      addLine(e);
      if (running !== r) { running = r; render(); }
    };
    listeners.push(listener);
    allowWrite.onchange = render;
    toggle.onclick = async () => {
      error.textContent = '';
      if (running) {
        await api.tftpStop();
        running = false;
        return render();
      }
      const config: TftpConfig = {
        root: folder.value.trim(), port: Number(portIn.value) || 69, host: hostIn.value.trim(),
        allowWrite: allowWrite.checked, overwrite: allowWrite.checked && overwrite.checked,
      };
      const r = await api.tftpStart(config);
      if (!r.ok) { error.textContent = r.error; return; }
      running = true;
      port = r.value;
      render();
    };
    render();
    const close = () => { listeners = listeners.filter((l) => l !== listener); done(); };
    return [
      h('div', { class: 'dlg-title' }, 'TFTP Server'),
      h('div', { class: 'dlg-body' },
        h('div', { class: 'form-grid' },
          h('label', { 'data-help': 'TFTP folder' }, 'Folder'), h('div', { class: 'inline' }, folder, browse),
          h('label', {}, 'UDP port'), portIn,
          h('label', {}, 'Listen on'), hostIn,
          h('label', {}, 'Uploads'), h('div', { class: 'inline' }, allowWrite, h('span', {}, 'Let devices upload files into the folder')),
          h('label', {}, 'Existing files'), h('div', { class: 'inline' }, overwrite, h('span', {}, 'Uploads may replace files that are already there')),
          h('span', {}), h('span', { class: 'muted small' }, 'TFTP has no passwords or encryption: run it only on networks you trust, and stop it when done. Port 69 may need administrator rights.')),
        state, error, log),
      h('div', { class: 'dlg-foot' }, toggle, h('span', { style: 'flex: 1' }), h('button', { class: 'btn', onclick: close }, 'Close')),
    ];
  }, undefined);
}

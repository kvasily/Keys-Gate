// Tools > Packet Tracer: one window that pairs Key's Gate with Cisco Packet Tracer (once) and
// lists the devices of the network open there; picking one opens its command line in a tab.
// Everything happens inside this window, since dialogs can't open other dialogs.
import { modal } from './dialogs';
import { h } from './dom';
import { tr } from './localize';

const api = window.kg;

export interface PtDevicePick { device: string; model: string; save: boolean }

/** Device types (Packet Tracer's numbering) that have an IOS command line, then PCs and servers. */
const IOS_TYPES = new Set([0, 1, 7, 11, 16, 17, 27, 33, 41]);
const PROMPT_TYPES = new Set([8, 9, 18, 19]);
const KIND: Record<number, string> = { 0: 'Router', 1: 'Switch', 16: 'Multilayer switch', 17: 'Multilayer switch', 27: 'Firewall', 8: 'PC', 9: 'Server', 18: 'Laptop', 19: 'Tablet' };

export function packetTracerDialog(start: 'devices' | 'pair' = 'devices'): Promise<PtDevicePick | null> {
  return modal<PtDevicePick | null>((done) => {
    const body = h('div', { class: 'dlg-body pt-body' });
    const foot = h('div', { class: 'dlg-foot' });
    const save = h('input', { type: 'checkbox' }) as HTMLInputElement;
    const close = h('button', { class: 'btn', onclick: () => done(null) }, 'Close');

    const pairView = async (note = '') => {
      const st = await api.ptStatus();
      const status = h('p', { class: 'small' });
      const make = h('button', { class: 'btn primary' }, st.paired ? 'Make the Pairing File Again' : 'Make the Pairing File');
      const show = h('button', { class: 'btn', hidden: !st.paired, onclick: () => void api.ptShowPta() }, 'Show the File');
      const path = h('code', { class: 'pt-path', 'data-no-i18n': true }, st.ptaPath ?? '');
      const steps = h('ol', { class: 'pt-steps' },
        h('li', {}, 'Click Make the Pairing File. Key’s Gate makes KeysGate.pta with Packet Tracer’s own tool and shows it in its folder.'),
        h('li', {}, 'In Packet Tracer, open Extensions > IPC > Configure Apps.'),
        h('li', {}, 'Click Add, pick KeysGate.pta, and allow what it asks for (reading the network and using the device command lines).'),
        h('li', {}, 'Come back here and click Show Devices.'));
      const found = h('p', { class: 'small' });
      const showFound = (v: string | null) => {
        found.className = v ? 'small muted' : 'small error';
        found.textContent = v ? (v === 'found' ? tr('Found Packet Tracer.') : tr('Found Packet Tracer {v}.').replace('{v}', v)) : tr('Packet Tracer was not found on this computer. If it is installed, click Locate Packet Tracer and pick it.');
        locate.hidden = !!v;
      };
      const locate = h('button', { class: 'btn' }, 'Locate Packet Tracer...');
      locate.addEventListener('click', async () => {
        const r = await api.ptLocate();
        if (r.ok) { showFound(r.version); status.textContent = ''; return; }
        if (r.error) { status.className = 'small error'; status.textContent = tr(r.error); }
      });
      showFound(st.installed);
      make.addEventListener('click', async () => {
        make.disabled = true;
        status.className = 'small muted';
        status.textContent = tr('Making the pairing file…');
        const r = await api.ptPair();
        make.disabled = false;
        if (!r.ok) { status.className = 'small error'; status.textContent = tr(r.error); if (/not found/.test(r.error)) locate.hidden = false; return; }
        status.className = 'small';
        status.textContent = tr('Done. Now add the file in Packet Tracer (steps 2 and 3).');
        path.textContent = r.ptaPath;
        show.hidden = false;
        make.textContent = tr('Make the Pairing File Again');
      });
      body.replaceChildren(
        note ? h('p', { class: 'warn-box small' }, note) : '',
        h('p', {}, 'Packet Tracer only talks to applications it knows. Pair Key’s Gate with it once:'),
        steps,
        found,
        h('div', { class: 'inline' }, make, locate, show), path, status);
      foot.replaceChildren(close, h('button', { class: 'btn', onclick: () => void devicesView() }, 'Show Devices'));
    };

    const devicesView = async () => {
      body.replaceChildren(h('p', { class: 'muted' }, 'Asking Packet Tracer for its devices…'));
      foot.replaceChildren(close);
      const r = await api.ptDevices();
      if (!r.ok) {
        if ('needsPairing' in r && r.needsPairing) return pairView();
        body.replaceChildren(h('p', { class: 'error' }, r.error),
          h('p', { class: 'small muted' }, 'Packet Tracer has to be running with your network open. If you added the pairing file just now, or reinstalled Packet Tracer, check Extensions > IPC > Configure Apps.'));
        foot.replaceChildren(h('button', { class: 'btn left', onclick: () => void pairView() }, 'Pairing...'), close, h('button', { class: 'btn primary', onclick: () => void devicesView() }, 'Try Again'));
        return;
      }
      const cli = r.devices.filter((d) => IOS_TYPES.has(d.type) || PROMPT_TYPES.has(d.type));
      const list = h('div', { class: 'pt-devices', role: 'listbox' });
      const pick = (d: { name: string; model: string }) => done({ device: d.name, model: d.model, save: save.checked });
      for (const d of [...cli.filter((x) => IOS_TYPES.has(x.type)), ...cli.filter((x) => PROMPT_TYPES.has(x.type))]) {
        const row = h('button', { type: 'button', class: 'pt-device', role: 'option' },
          h('span', { class: 'pt-name', 'data-no-i18n': true }, d.name),
          h('span', { class: 'muted small' }, KIND[d.type] ?? 'Device'), ' ',
          h('span', { class: 'muted small', 'data-no-i18n': true }, d.model));
        row.addEventListener('click', () => pick(d));
        list.append(row);
      }
      body.replaceChildren(
        cli.length ? h('p', { class: 'small muted' }, 'Pick a device to open its command line in a new tab. What you type there also shows in Packet Tracer.')
          : h('p', {}, 'The network open in Packet Tracer has no routers, switches or PCs yet.'),
        list,
        h('label', { class: 'inline small' }, save, ' Also save it in the session manager'));
      foot.replaceChildren(h('button', { class: 'btn left', onclick: () => void pairView() }, 'Pairing...'), close, h('button', { class: 'btn', onclick: () => void devicesView() }, 'Refresh'));
      (list.firstElementChild as HTMLElement | null)?.focus();
    };

    void (start === 'pair' ? pairView() : devicesView());
    return [h('div', { class: 'dlg-title' }, 'Packet Tracer'), body, foot];
  }, null);
}

// Talks to the device for "Learn Commands from This Device": types "?" in each mode and reads
// the lists it prints. It only enters modes that change nothing: privileged EXEC, global
// configuration, an existing interface, the console line and an existing routing process, and it
// leaves with "end". Scans are kept in the extension's storage on this computer.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { parseIosLine, type IosMode } from './iosHelp';
import { terminalLines } from './runConfig';
import {
  SECOND_LOOK, answerLines, backAtPrompt, deviceIdentity, existingRouter, firstInterface, keepNewest, parseHelpList, scanKey,
  type DeviceScan, type ModeScan,
} from './deviceScan';

/** The device has finished when its prompt shows and nothing more arrives for this long. */
const SETTLE_MS = 350;
const ANSWER_MS = 15000;

export interface DeviceScanner {
  /** The scan for the device in this terminal (by its prompt's host name), else the newest. */
  current(t: TerminalView | null): DeviceScan | null;
  /** Scans the device in the terminal in front. `progress` gets short status texts (English). */
  learn(progress: (text: string) => void): Promise<DeviceScan>;
  stop(): void;
  readonly busy: boolean;
  forget(key: string): void;
}

const hostOf = (t: TerminalView | null) => {
  const p = t ? parseIosLine(t.cursorLine()).prompt : undefined;
  return p?.replace(/(\(.*\))?[>#]$/, '');
};

export function deviceScanner(host: ExtensionHost, timing = { settleMs: SETTLE_MS, answerMs: ANSWER_MS }): DeviceScanner {
  let stopped = false;
  let busy = false;
  // Read once: the panel asks on every screen update.
  let cache: DeviceScan[] | null = null;
  const load = () => (cache ??= host.storage.get<DeviceScan[]>('deviceScans', []));
  const save = (list: DeviceScan[]) => { cache = list; host.storage.set('deviceScans', list); };
  const hosts = () => host.storage.get<Record<string, string>>('deviceScanHosts', {});

  /** Types `text` and resolves with everything the device printed until it is back at a prompt. */
  const exchange = (t: TerminalView, text: string): Promise<string> => new Promise((resolve, reject) => {
    if (stopped) { reject(new Error('Stopped.')); return; }
    let raw = '';
    let settle: ReturnType<typeof setTimeout> | undefined;
    const done = (err?: Error) => { off(); clearTimeout(settle); clearTimeout(limit); if (err) reject(err); else resolve(raw); };
    const off = t.onOutput((chunk) => {
      raw += chunk;
      if (chunk.includes('--More--')) t.send(' ');
      clearTimeout(settle);
      if (stopped) done(new Error('Stopped.'));
      else if (backAtPrompt(raw)) settle = setTimeout(() => done(), timing.settleMs);
    });
    const limit = setTimeout(() => done(new Error('The device stopped answering.')), timing.answerMs);
    if (!t.send(text)) done(new Error('The terminal is not connected.'));
  });

  /** The mode the last prompt in some output shows. */
  const modeAfter = (raw: string): IosMode | undefined => {
    const lines = terminalLines(raw).filter((l) => l.trim());
    return parseIosLine(lines[lines.length - 1] ?? '').mode;
  };

  async function learn(progress: (text: string) => void): Promise<DeviceScan> {
    const t = host.activeTerminal();
    if (!t || !t.connected) throw new Error('Connect to a router or switch first, then try again.');
    const at = parseIosLine(t.cursorLine());
    if (!at.mode) throw new Error('No Cisco IOS prompt at the cursor. Press Enter on the device so its prompt shows, then try again.');
    if (busy) throw new Error('Already learning commands.');
    busy = true;
    stopped = false;
    let inConfig = at.mode !== 'user' && at.mode !== 'exec';
    const modes: DeviceScan['modes'] = {};
    const sample: DeviceScan['sample'] = {};
    // "?" lists the words that fit; the line keeps what we typed, so erase it after.
    const ask = async (prefix: string): Promise<ReturnType<typeof parseHelpList>> => {
      const raw = await exchange(t, `${prefix}?`);
      if (prefix) t.send('\x7f'.repeat(prefix.length));
      return parseHelpList(answerLines(raw));
    };
    const readMode = async (mode: IosMode, label: string) => {
      progress(label);
      const top = await ask('');
      const scan: ModeScan = { top, sub: {} };
      for (const w of SECOND_LOOK[mode] ?? []) {
        if (stopped) break;
        if (top.some((e) => e.word === w)) scan.sub[w] = await ask(`${w} `);
      }
      modes[mode] = scan;
    };
    try {
      if (at.command) t.send('\x15'); // clear anything typed at the prompt
      if (inConfig) { await exchange(t, 'end\r'); inConfig = false; }
      const level: IosMode = at.mode === 'user' ? 'user' : 'exec';
      await exchange(t, 'terminal length 0\r');
      progress('Reading show version…');
      const id = deviceIdentity(answerLines(await exchange(t, 'show version\r')));
      await readMode(level, level === 'user' ? 'Reading user EXEC commands…' : 'Reading privileged EXEC commands…');
      if (level === 'exec' && !stopped) {
        const iface = firstInterface(answerLines(await exchange(t, 'show ip interface brief\r')));
        const router = existingRouter(answerLines(await exchange(t, 'show running-config | include ^router\r')));
        if (modeAfter(await exchange(t, 'configure terminal\r')) === 'global') {
          inConfig = true;
          await readMode('global', 'Reading global configuration commands…');
          const sub = async (enter: string, mode: IosMode, label: string) => {
            if (stopped) return false;
            const raw = await exchange(t, `${enter}\r`);
            if (modeAfter(raw) !== mode) { if (modeAfter(raw) !== 'global') await exchange(t, 'exit\r'); return false; }
            await readMode(mode, label);
            await exchange(t, 'exit\r');
            return true;
          };
          if (iface && await sub(`interface ${iface}`, 'interface', 'Reading interface commands…')) sample.interface = iface;
          if (await sub('line console 0', 'line', 'Reading line commands…')) sample.line = 'line console 0';
          if (router && await sub(router, 'router', 'Reading routing protocol commands…')) sample.router = router;
          await exchange(t, 'end\r');
          inConfig = false;
        }
      }
      if (!Object.keys(modes).length || !Object.values(modes).some((m) => m!.top.length)) {
        throw new Error('The device listed no commands. Check that the terminal shows the device prompt, then try again.');
      }
      const hostname = hostOf(t) ?? at.prompt?.replace(/(\(.*\))?[>#]$/, '') ?? t.title;
      const scan: DeviceScan = { key: scanKey(id.model, id.version), hostname, model: id.model, version: id.version, scannedAt: new Date().toISOString(), modes, sample };
      save(keepNewest([scan, ...load().filter((s) => s.key !== scan.key)]));
      host.storage.set('deviceScanHosts', { ...hosts(), [hostname]: scan.key });
      return scan;
    } catch (e) {
      // Leave configuration mode even when something went wrong half way.
      if (inConfig) { stopped = false; await exchange(t, '\x15end\r').catch(() => undefined); }
      throw e;
    } finally {
      busy = false;
    }
  }

  return {
    current: (t) => {
      const all = load();
      const name = hostOf(t);
      const key = name ? hosts()[name] : undefined;
      return all.find((s) => s.key === key) ?? keepNewest(all)[0] ?? null;
    },
    learn,
    stop: () => { stopped = true; },
    get busy() { return busy; },
    forget: (key) => save(load().filter((s) => s.key !== key)),
  };
}

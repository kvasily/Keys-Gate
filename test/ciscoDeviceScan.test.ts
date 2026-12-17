// "Learn Commands from This Device": reading "?" lists, and a whole scan against a fake IOS device.
import { describe, expect, it } from 'vitest';
import type { ExtensionHost, TerminalView } from '../src/shared/extensionApi';
import { answerLines, backAtPrompt, deviceIdentity, existingRouter, firstInterface, keepNewest, parseHelpList, scanEntries, searchScan, type DeviceScan } from '../extensions/cisco-ios/src/deviceScan';
import { deviceScanner } from '../extensions/cisco-ios/src/deviceScanUi';

const EXEC_HELP = [
  'Exec commands:',
  '  access-enable    Create a temporary Access-List entry',
  '  clear            Reset functions',
  '  configure        Enter configuration mode',
  '  show             Show running system information',
  '  traceroute       Trace route to destination, a very long description that the',
  '                   device wraps onto a second line',
  '  <1-99>           Session number to resume',
];

describe('reading ? lists', () => {
  it('reads keywords, descriptions and wrapped lines', () => {
    expect(parseHelpList(EXEC_HELP)).toEqual([
      { word: 'access-enable', text: 'Create a temporary Access-List entry' },
      { word: 'clear', text: 'Reset functions' },
      { word: 'configure', text: 'Enter configuration mode' },
      { word: 'show', text: 'Show running system information' },
      { word: 'traceroute', text: 'Trace route to destination, a very long description that the device wraps onto a second line' },
      { word: '<1-99>', text: 'Session number to resume' },
    ]);
  });

  it('keeps <cr>, skips prompts and errors', () => {
    expect(parseHelpList(['  WORD  Name', '  <cr>', 'R1#show ', '% Unrecognized command'])).toEqual([{ word: 'WORD', text: 'Name' }, { word: '<cr>', text: '' }]);
  });

  it('knows when the device is back at its prompt', () => {
    expect(backAtPrompt('?\r\n  clear  Reset\r\n')).toBe(false);
    expect(backAtPrompt('?\r\n  clear  Reset\r\nR1#')).toBe(true);
    expect(backAtPrompt('show ?\r\n  ip  IP\r\nR1(config)#show ')).toBe(true);
    expect(answerLines('show ?\r\n  ip  IP\r\nR1#show ')).toEqual(['  ip  IP']);
  });

  it('picks an interface, an existing routing process and the model', () => {
    expect(firstInterface(['Interface              IP-Address      OK? Method Status                Protocol', 'Ethernet0/0.10         10.0.0.1        YES manual up                    up', 'Ethernet0/0            unassigned      YES unset  up                    up'])).toBe('Ethernet0/0');
    expect(firstInterface(['Vlan1   unassigned  YES unset  administratively down down'])).toBeUndefined();
    expect(existingRouter(['router ospf 1'])).toBe('router ospf 1');
    expect(existingRouter([' network 10.0.0.0 0.0.0.255 area 0'])).toBeUndefined();
    expect(deviceIdentity(['Cisco IOS Software, Linux Software (X86_64BI_LINUX-ADVENTERPRISEK9-M), Version 17.12.1, RELEASE SOFTWARE (fc5)', 'Cisco 2911 (revision 1.0) with 491520K/32768K bytes of memory.'])).toEqual({ model: '2911', version: '17.12.1' });
  });
});

// ---------- a fake IOS device behind a TerminalView ----------

const LISTS: Record<string, string[]> = {
  '#': EXEC_HELP.slice(1),
  '#show ': ['  ip        IP information', '  version   System hardware and software status'],
  '#clear ': ['  counters  Clear counters on one or all interfaces'],
  '(config)#': ['  hostname   Set system\'s network name', '  interface  Select an interface to configure', '  ip         Global IP configuration subcommands', '  router     Enable a routing process'],
  '(config)#ip ': ['  route      Establish static routes', '  routing    Enable IP routing'],
  '(config)#router ': ['  ospf  Open Shortest Path First (OSPF)'],
  '(config-if)#': ['  description  Interface specific description', '  ip           Interface Internet Protocol config commands', '  shutdown     Shutdown the selected interface'],
  '(config-if)#ip ': ['  address  Set the IP address of an interface'],
  '(config-line)#': ['  login     Enable password checking', '  password  Set a password'],
  '(config-line)#login ': ['  local  Local password checking', '  <cr>'],
  '(config-router)#': ['  network     Enable routing on an IP network', '  router-id   router-id for this OSPF process'],
  '(config-router)#network ': ['  A.B.C.D  Network number'],
};

function fakeIos(start = '#') {
  let mode = start; // '#', '>', '(config)#', '(config-if)#' ...
  let line = '';
  const typed: string[] = [];
  const listeners = new Set<(t: string) => void>();
  const emit = (t: string) => setTimeout(() => listeners.forEach((f) => f(t)), 5);
  const prompt = () => `R1${mode}`;
  const run = (cmd: string) => {
    typed.push(cmd);
    let out = '';
    if (cmd === 'show version') out = 'Cisco IOS Software, Version 15.1(4)M4, RELEASE SOFTWARE\r\nCisco 2911 (revision 1.0) with 491520K/32768K bytes of memory.\r\n';
    else if (cmd === 'show ip interface brief') out = 'Interface              IP-Address      OK? Method Status                Protocol\r\nGigabitEthernet0/0     unassigned      YES unset  administratively down down\r\n';
    else if (cmd === 'show running-config | include ^router') out = 'router ospf 1\r\n';
    else if (cmd === 'configure terminal') { out = 'Enter configuration commands, one per line.  End with CNTL/Z.\r\n'; mode = '(config)#'; }
    else if (cmd.startsWith('interface ')) mode = '(config-if)#';
    else if (cmd === 'line console 0') mode = '(config-line)#';
    else if (cmd === 'router ospf 1') mode = '(config-router)#';
    else if (cmd === 'exit') mode = '(config)#';
    else if (cmd === 'end') mode = '#';
    emit(`${cmd}\r\n${out}${prompt()}`);
  };
  const t: TerminalView = {
    id: 't', title: 'R1', connected: true,
    cursorLine: () => prompt() + line, selection: () => '', screenLines: () => [], focus: () => {}, overlay: () => { throw new Error('no'); }, markLines: () => {},
    onOutput: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    send: (text) => {
      for (const ch of text) {
        if (ch === '\x15') line = '';
        else if (ch === '\x7f') line = line.slice(0, -1);
        else if (ch === '\r') { const c = line; line = ''; run(c); }
        else if (ch === '?') {
          const list = LISTS[mode + line] ?? ['% Unrecognized command'];
          typed.push(`${line}?`);
          emit(`?\r\n${list.join('\r\n')}\r\n\r\n${prompt()}${line}`);
        } else if (ch !== ' ' || line) line += ch;
      }
      return true;
    },
  };
  return { t, typed, mode: () => mode };
}

const fast = (h: ExtensionHost) => [h, { settleMs: 30, answerMs: 2000 }] as const;

function fakeHost(t: TerminalView): ExtensionHost {
  const store = new Map<string, unknown>();
  return {
    activeTerminal: () => t,
    storage: { get: <T>(k: string, f: T) => (store.has(k) ? (structuredClone(store.get(k)) as T) : f), set: (k: string, v: unknown) => void store.set(k, structuredClone(v)) },
  } as unknown as ExtensionHost;
}

describe('learning commands from a device', () => {
  it('reads every mode it can enter without changing anything, then leaves config mode', async () => {
    const dev = fakeIos('#');
    const scanner = deviceScanner(...fast(fakeHost(dev.t)));
    const progress: string[] = [];
    const scan = await scanner.learn((p) => progress.push(p));
    expect(Object.keys(scan.modes)).toEqual(['exec', 'global', 'interface', 'line', 'router']);
    expect(scan.modes.exec!.top.map((e) => e.word)).toContain('configure');
    expect(Object.keys(scan.modes.exec!.sub)).toEqual(['show', 'clear']);
    expect(scan.modes.global!.sub.ip.map((e) => e.word)).toEqual(['route', 'routing']);
    expect(scan.modes.interface!.sub.ip).toEqual([{ word: 'address', text: 'Set the IP address of an interface' }]);
    expect(scan.modes.line!.sub.login.map((e) => e.word)).toEqual(['local', '<cr>']);
    expect(scan.sample).toEqual({ interface: 'GigabitEthernet0/0', line: 'line console 0', router: 'router ospf 1' });
    expect(scan).toMatchObject({ hostname: 'R1', model: '2911', version: '15.1(4)M4', key: '2911|15.1(4)M4' });
    expect(dev.mode()).toBe('#');
    // Only commands that change nothing were typed.
    const commands = dev.typed.filter((c) => !c.endsWith('?'));
    expect(commands).toEqual(['terminal length 0', 'show version', 'show ip interface brief', 'show running-config | include ^router', 'configure terminal',
      'interface GigabitEthernet0/0', 'exit', 'line console 0', 'exit', 'router ospf 1', 'exit', 'end']);
    expect(progress[0]).toMatch(/show version/);
    expect(scanner.current(dev.t)?.key).toBe(scan.key);
  });

  it('reads user EXEC only at the > prompt', async () => {
    const dev = fakeIos('>');
    LISTS['>'] = ['  enable  Turn on privileged commands', '  show    Show running system information'];
    LISTS['>show '] = ['  version  System hardware and software status'];
    const scan = await deviceScanner(...fast(fakeHost(dev.t))).learn(() => {});
    expect(Object.keys(scan.modes)).toEqual(['user']);
    expect(scan.modes.user!.sub.show.map((e) => e.word)).toEqual(['version']);
  });

  it('starts from a configuration mode by leaving it first', async () => {
    const dev = fakeIos('(config-if)#');
    const scan = await deviceScanner(...fast(fakeHost(dev.t))).learn(() => {});
    expect(dev.typed[0]).toBe('end');
    expect(scan.modes.exec).toBeDefined();
    expect(dev.mode()).toBe('#');
  });

  it('refuses without a device prompt', async () => {
    const dev = fakeIos('#');
    const t = { ...dev.t, cursorLine: () => 'user@host:~$ ' };
    await expect(deviceScanner(...fast(fakeHost(t))).learn(() => {})).rejects.toThrow(/No Cisco IOS prompt/);
  });
});

describe('searching what was learned', () => {
  const scan: DeviceScan = {
    key: 'k', hostname: 'R1', model: '2911', version: '15.1', scannedAt: '2026-12-17T00:00:00Z', sample: {},
    modes: {
      exec: { top: [{ word: 'show', text: 'Show running system information' }, { word: '<cr>', text: '' }], sub: { show: [{ word: 'ip', text: 'IP information' }, { word: 'interfaces', text: 'Interface status and configuration' }] } },
      global: { top: [{ word: 'hostname', text: "Set system's network name" }], sub: {} },
    },
  };

  it('lists entries per mode without <cr>', () => {
    expect(scanEntries(scan).map((e) => e.command)).toEqual(['show', 'show ip', 'show interfaces', 'hostname']);
    expect(scanEntries(scan, 'exec').map((e) => e.command)).toEqual(['show', 'show ip', 'show interfaces']);
    expect(scanEntries(scan, 'global').map((e) => e.command)).toEqual(['hostname']);
  });

  it('matches abbreviations first, then words in descriptions', () => {
    expect(searchScan(scan, 'sh ip').map((e) => e.command)[0]).toBe('show ip');
    expect(searchScan(scan, 'network name').map((e) => e.command)).toEqual(['hostname']);
    expect(searchScan(scan, 'sh', 'global')).toEqual([]);
  });

  it('keeps the newest scans', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...scan, key: String(i), scannedAt: `2026-12-1${i}T00:00:00Z` }));
    expect(keepNewest(many).map((s) => s.key)).toEqual(['7', '6', '5', '4', '3', '2']);
  });
});

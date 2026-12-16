import { describe, expect, it } from 'vitest';
import { IOS_COMMANDS, IOS_TASKS, iosTexts, lookupIos, modeFromPrompt, parseIosLine, planIosLookup, searchIos } from '../extensions/cisco-ios/src/iosHelp';
import { locales } from '../extensions/cisco-ios/src/locales';
import { MODE_INFO, NOTES, explainScreen, explainTexts, splitSpans } from '../extensions/cisco-ios/src/explain';
import manifest from '../extensions/cisco-ios/manifest.json';
import { parseExtension } from '../src/shared/extensions';
import { hasTranslation } from '../src/shared/i18n';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { searchHelp } from '../src/shared/helpSearch';

const jaCat = locales.ja;
const tj = (s: string) => jaCat[s] ?? s;

const best = (line: string) => lookupIos(line).matches[0]?.cmd;

describe('Cisco IOS help: prompts', () => {
  it('reads the mode from the prompt', () => {
    expect(modeFromPrompt('R1>')).toBe('user');
    expect(modeFromPrompt('core-sw.lab#')).toBe('exec');
    expect(modeFromPrompt('R1(config)#')).toBe('global');
    expect(modeFromPrompt('SW1(config-if-range)#')).toBe('interface');
    expect(modeFromPrompt('R1(config-subif)#')).toBe('interface');
    expect(modeFromPrompt('R1(config-line)#')).toBe('line');
    expect(modeFromPrompt('R1(config-router)#')).toBe('router');
    expect(modeFromPrompt('SW1(config-vlan)#')).toBe('vlan');
    expect(modeFromPrompt('R1(config-ext-nacl)#')).toBe('acl');
    expect(modeFromPrompt('R1(dhcp-config)#')).toBe('dhcp');
    expect(modeFromPrompt('user@host:~$')).toBeUndefined();
    expect(modeFromPrompt('bash-5.1#')).toBeUndefined();
  });

  it('splits a terminal line into prompt, mode and command', () => {
    expect(parseIosLine('R1(config-if)#no shut')).toMatchObject({ prompt: 'R1(config-if)#', mode: 'interface', command: 'shut', negated: true });
    expect(parseIosLine('R1(config)# do sh ip int br')).toMatchObject({ mode: 'exec', command: 'sh ip int br' });
    expect(parseIosLine('show ip route ?')).toMatchObject({ mode: undefined, command: 'show ip route' });
    expect(parseIosLine('[user@linux ~]# ls')).toMatchObject({ prompt: undefined, command: '[user@linux ~]# ls' });
  });
});

describe('Cisco IOS help: look-up', () => {
  it('understands shortened commands', () => {
    expect(best('sh ip int br')).toBe('show ip interface brief');
    expect(best('R1#sh run')).toBe('show running-config');
    expect(best('conf t')).toBe('configure terminal');
    expect(best('R1#wr')).toBe('write');
    expect(best('R1#wr mem')).toBe('write');
    expect(best('R1#write erase')).toBe('write erase');
    expect(best('SW1(config-if)#sw mo tr')).toBe('switchport mode trunk');
    expect(best('SW1(config-if)#switchport trunk allowed vlan add 30')).toBe('switchport trunk allowed vlan');
    expect(best('R1(config)#int range g1/0/1 - 24')).toBe('interface range');
    expect(best('R1(config)#int g0/1')).toBe('interface');
    expect(best('R1(config)#int lo0')).toBe('interface loopback');
    expect(best('SW1(config)#int Port-channel1')).toBe('interface port-channel');
  });

  it('uses the mode to choose between commands with the same words', () => {
    expect(lookupIos('SW1(config-if)#spanning-tree portfast').matches[0]).toMatchObject({ mode: 'interface', cmd: 'spanning-tree portfast' });
    expect(lookupIos('R1(config-router)#network 10.0.0.0 0.0.0.255 area 0').matches[0]).toMatchObject({ mode: 'router', cmd: 'network' });
    expect(lookupIos('R1(dhcp-config)#network 192.168.1.0 255.255.255.0').matches[0]).toMatchObject({ mode: 'dhcp' });
    expect(lookupIos('R1(config-ext-nacl)#permit tcp any any eq 22').matches[0]).toMatchObject({ mode: 'acl', cmd: 'permit' });
  });

  it('handles "no" forms, the default route and partial input', () => {
    expect(best('R1(config-if)#no shutdown')).toBe('shutdown');
    expect(best('R1(config)#no ip domain-lookup')).toBe('no ip domain-lookup');
    expect(best('ip route 0.0.0.0 0.0.0.0 203.0.113.1')).toBe('ip route 0.0.0.0 0.0.0.0');
    expect(best('ip route 10.0.0.0 255.0.0.0 192.0.2.1')).toBe('ip route');
    const r = lookupIos('R1#show ip ospf');
    expect(r.matches).toEqual([]);
    expect(r.partial.map((c) => c.cmd)).toContain('show ip ospf neighbor');
    expect(lookupIos('R1#').matches).toEqual([]);
  });

  it('plans what Look Up IOS Command shows', () => {
    expect(planIosLookup('R1(config-if)#sw mo acc')).toMatchObject({ query: 'sw mo acc', contextMode: 'interface', clearLine: true });
    // Just a prompt: list what that mode offers.
    expect(planIosLookup('SW1(config-line)#')).toMatchObject({ query: '', mode: 'line', clearLine: false });
    // A selection wins, but the cursor line's prompt still gives the mode.
    expect(planIosLookup('R1(config-router)#', 'passive-interface')).toMatchObject({ query: 'passive-interface', contextMode: 'router', clearLine: false });
  });
});

describe('Cisco IOS help: search', () => {
  it('puts a spelled-out command first', () => {
    expect(searchIos('sh ip int br').map((r) => r.kind === 'command' && r.command.cmd)).toEqual(['show ip interface brief']);
    expect(searchIos('sh run').map((r) => r.kind === 'command' && r.command.cmd)).toEqual(['show running-config', 'show running-config interface']);
    expect(searchIos('ip address 192.168.1.1 255.255.255.0')[0]).toMatchObject({ kind: 'command', command: { cmd: 'ip address' } });
  });

  it('finds commands and tasks by topic, in English and Japanese', () => {
    expect(searchIos('trunk').some((r) => r.kind === 'task' && r.task.id === 'trunk')).toBe(true);
    expect(searchIos('ssh').some((r) => r.kind === 'command' && r.command.cmd === 'crypto key generate rsa')).toBe(true);
    expect(searchIos('スパニング', tj).some((r) => r.kind === 'command' && r.command.category === 'Spanning tree')).toBe(true);
  });

  it('filters by mode', () => {
    expect(searchIos('vlan', undefined, 'vlan').every((r) => r.kind === 'command' && ['vlan', 'global'].includes(r.command.mode))).toBe(true);
  });

  it('is pointed to from the app\'s Search Help', () => {
    expect(searchHelp('cisco', [])[0]).toMatchObject({ kind: 'topic', topic: { id: 'extensions' } });
  });
});

describe('Cisco IOS help: content', () => {
  it('has unique ids and an example in the mode the command is for', () => {
    expect(new Set(IOS_COMMANDS.map((c) => c.id)).size).toBe(IOS_COMMANDS.length);
    expect(new Set(IOS_TASKS.map((t) => t.id)).size).toBe(IOS_TASKS.length);
    for (const c of IOS_COMMANDS) {
      expect(c.example, c.id).toBeTruthy();
      if (['do', 'no', 'default'].includes(c.cmd)) continue; // these wrap another command
      // Each example is found again by the look-up, as the command it illustrates.
      expect(lookupIos(c.example!).matches.map((m) => m.id), c.id).toContain(c.id);
    }
  });

  it('has a Japanese translation for everything it shows', () => {
    expect(iosTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
  });
});

describe('Cisco IOS extension: what am I looking at', () => {
  const screen = [
    'R1>en',
    'R1#sh ip int br',
    'Interface              IP-Address      OK? Method Status                Protocol',
    'GigabitEthernet0/0     203.0.113.2     YES manual up                    up',
    'GigabitEthernet0/1     unassigned      YES unset  administratively down down',
    'GigabitEthernet0/2     10.0.0.1        YES manual down                  down',
    'Serial0/0/0            192.0.2.1       YES manual up                    down',
    'R1#conf t',
    'Enter configuration commands, one per line.  End with CNTL/Z.',
    'R1(config)#int g0/1',
    'R1(config-if)#no shut',
    '*Mar  1 00:10:01.123: %LINK-3-UPDOWN: Interface GigabitEthernet0/1, changed state to up',
    '*Mar  1 00:10:02.123: %LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0/1, changed state to down',
    'R1(config-if)#swichport mode access',
    '                  ^',
    "% Invalid input detected at '^' marker.",
    '',
    'R1(config-if)#',
  ];
  const r = explainScreen(screen);
  const at = (text: string) => r.lines.find((l) => l.text === text)!;

  it('says where you are from the last prompt', () => {
    expect(r.mode).toBe('interface');
    expect(r.prompt).toBe('R1(config-if)#');
    expect(MODE_INFO[r.mode!].leave).toMatch(/exit/);
  });

  it('explains prompts and the commands typed at them', () => {
    expect(at('R1#sh ip int br')).toMatchObject({ kind: 'prompt', mode: 'exec', command: { cmd: 'show ip interface brief' } });
    expect(at('R1(config-if)#no shut')).toMatchObject({ command: { cmd: 'shutdown' } });
    const spans = splitSpans('R1(config-if)#no shut', at('R1(config-if)#no shut').spans);
    expect(spans).toEqual([
      { text: 'R1', cls: 'host' }, { text: '(config-if)', cls: 'mode' }, { text: '#', cls: '' },
      { text: 'no', cls: 'negate' }, { text: ' ', cls: '' }, { text: 'shut', cls: 'keyword' },
    ]);
    expect(at('R1(config-if)#')).toMatchObject({ kind: 'prompt', note: NOTES.prompt });
    expect(at('R1(config-if)#swichport mode access')).toMatchObject({ note: NOTES.unknownCommand });
  });

  it('colors interface states', () => {
    expect(at(screen[3])).toMatchObject({ kind: 'status', tone: 'good', note: NOTES.ifUpUp });
    expect(at(screen[4])).toMatchObject({ tone: 'muted', note: NOTES.ifAdminDown });
    expect(at(screen[5])).toMatchObject({ tone: 'bad', note: NOTES.ifDownDown });
    expect(at(screen[6])).toMatchObject({ tone: 'warn', note: NOTES.ifUpDown });
    expect(at(screen[2])).toMatchObject({ kind: 'heading', note: NOTES.ifBriefHeader });
  });

  it('explains log messages and errors', () => {
    expect(at(screen[11])).toMatchObject({ kind: 'log', tone: 'good', note: NOTES.logLinkUp });
    expect(at(screen[12])).toMatchObject({ kind: 'log', tone: 'bad', note: NOTES.logProtoDown });
    expect(at(screen[14])).toMatchObject({ kind: 'caret', tone: 'bad' });
    expect(at(screen[15])).toMatchObject({ kind: 'error', note: NOTES.invalid });
  });

  it('reads a configuration listing section by section', () => {
    const c = explainScreen(['R1#show run', 'Building configuration...', '!', 'hostname R1', 'interface GigabitEthernet0/1', ' ip address 10.0.0.1 255.255.255.0',
      ' no shutdown', 'router ospf 1', ' network 10.0.0.0 0.0.0.255 area 0', 'line vty 0 4', ' transport input ssh', 'end']);
    const cmd = (i: number) => c.lines[i].command && `${c.lines[i].command!.mode}:${c.lines[i].command!.cmd}`;
    expect([3, 4, 5, 6, 7, 8, 9, 10].map(cmd)).toEqual([
      'global:hostname', 'global:interface', 'interface:ip address', 'interface:shutdown',
      'global:router ospf', 'router:network', 'global:line vty', 'line:transport input',
    ]);
    expect(c.lines[2]).toMatchObject({ kind: 'comment' });
    expect(c.lines[11]).toMatchObject({ kind: 'heading', note: NOTES.configEnd });
  });

  it('explains routes, switch ports and OSPF neighbors', () => {
    const rt = explainScreen(['R1#show ip route', 'Gateway of last resort is not set', '      10.0.0.0/8 is variably subnetted, 2 subnets, 2 masks',
      'C        10.0.0.0/24 is directly connected, GigabitEthernet0/1', 'O IA     10.2.0.0/16 [110/20] via 10.0.0.2, 00:01:02, GigabitEthernet0/1', 'S*    0.0.0.0/0 [1/0] via 203.0.113.1']);
    expect(rt.lines.slice(1).map((l) => l.note)).toEqual([NOTES.gatewayNotSet, NOTES.subnetted, NOTES.routeConnected, NOTES.routeOspf, NOTES.routeStatic]);
    const sw = explainScreen(['SW1#sh int status', 'Port      Name               Status       Vlan       Duplex  Speed Type',
      'Gi1/0/1   PC-12              connected    10         a-full a-1000 10/100/1000BaseTX', 'Gi1/0/2                      err-disabled 10           auto   auto 10/100/1000BaseTX']);
    expect(sw.lines.slice(2).map((l) => l.tone)).toEqual(['good', 'bad']);
    const os = explainScreen(['R1#show ip ospf neighbor', '2.2.2.2           1   FULL/DR         00:00:38    10.0.0.2        GigabitEthernet0/1', '3.3.3.3           1   EXSTART/BDR     00:00:31    10.0.0.3        GigabitEthernet0/1']);
    expect(os.lines.slice(1).map((l) => l.note)).toEqual([NOTES.ospfFull, NOTES.ospfStuck]);
  });

  it('ignores a shell that only looks like a device', () => {
    expect(explainScreen(['bash-5.1# ls', 'file.txt']).mode).toBeUndefined();
  });

  it('has Japanese for every note, mode text and its own interface text', () => {
    expect(explainTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
  });
});

describe('Cisco IOS extension: package', () => {
  it('has a valid manifest whose text is translated', () => {
    const r = parseExtension(JSON.stringify({ format: 1, manifest, script: 'void 0' }));
    expect(r.ok).toBe(true);
    const texts = [manifest.name, manifest.description, ...manifest.commands.flatMap((c) => [c.label, c.description])];
    expect(texts.filter((t) => jaCat[t] === undefined)).toEqual([]);
  });

  it('has Japanese for the text its dialogs show', () => {
    const src = ['helpUi.ts', 'explainUi.ts', 'index.ts'].map((f) => readFileSync(join(__dirname, '../extensions/cisco-ios/src', f), 'utf8')).join('\n');
    // Quoted English passed to h(...) as a child, a title or a placeholder.
    const shown = [...src.matchAll(/(?:\}, |title: |placeholder: |tr\()'((?:[^'\\]|\\.)*[a-z](?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
      .filter((t) => /[A-Z]/.test(t[0]) && !/^(Router|Switch)/.test(t));
    expect(shown.length).toBeGreaterThan(15);
    const key = (t: string) => t.replace(/(:|\.\.\.)$/, '');
    expect(shown.filter((t) => jaCat[key(t)] === undefined && !hasTranslation('ja', key(t)))).toEqual([]);
  });
});

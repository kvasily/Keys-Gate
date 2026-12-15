import { describe, expect, it } from 'vitest';
import { IOS_COMMANDS, IOS_TASKS, iosTexts, lookupIos, modeFromPrompt, parseIosLine, planIosLookup, searchIos } from '../src/shared/iosHelp';
import { catalog, hasTranslation, translate } from '../src/shared/i18n';
import { ja } from '../src/shared/locales/ja';
import { jaHelp } from '../src/shared/locales/jaHelp';
import { jaIos } from '../src/shared/locales/jaIos';
import { searchHelp } from '../src/shared/helpSearch';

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
    const tj = (s: string) => translate('ja', s);
    expect(searchIos('スパニング', tj).some((r) => r.kind === 'command' && r.command.category === 'Spanning tree')).toBe(true);
  });

  it('filters by mode', () => {
    expect(searchIos('vlan', undefined, 'vlan').every((r) => r.kind === 'command' && ['vlan', 'global'].includes(r.command.mode))).toBe(true);
  });

  it('is reachable from Search Help', () => {
    expect(searchHelp('ospf', [])[0]).toMatchObject({ kind: 'topic', topic: { id: 'cisco-ios' } });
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
    expect(iosTexts().filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });

  it('does not change existing translations', () => {
    const before = { ...ja, ...jaHelp };
    expect(Object.keys(jaIos).filter((k) => before[k] !== undefined && before[k] !== jaIos[k])).toEqual([]);
    expect(catalog('ja')['Close']).toBe(ja['Close']);
  });
});

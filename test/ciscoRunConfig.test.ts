import { describe, expect, it } from 'vitest';
import { RunConfigCapture, maskBits, overview, readConfig, runConfigTexts, sectionOf, shortInterface, terminalLines } from '../extensions/cisco-ios/src/runConfig';
import { locales } from '../extensions/cisco-ios/src/locales';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hasTranslation } from '../src/shared/i18n';

// What an IOS router sends for "show running-config", paged, as it arrives on the wire.
const MORE = ' --More-- ';
const ERASE = '\b'.repeat(10) + ' '.repeat(10) + '\b'.repeat(10);
const page1 = [
  'show running-config', 'Building configuration...', '', 'Current configuration : 1890 bytes', '!',
  '! Last configuration change at 21:40:11 UTC Wed Dec 16 2026', '!', 'version 17.12', 'service timestamps debug datetime msec',
  'service timestamps log datetime msec', 'service password-encryption', '!', 'hostname R1', '!', 'boot-start-marker', 'boot-end-marker', '!',
  'enable secret 9 $9$abc', '!', 'no aaa new-model', '!', 'ip domain name lab.local', 'ip cef', 'no ipv6 cef', '!',
  'username admin privilege 15 secret 9 $9$def', '!', 'crypto pki trustpoint TP-self-signed-1', ' enrollment selfsigned', ' revocation-crl none', '!',
  'crypto pki certificate chain TP-self-signed-1', ' certificate self-signed 01', '  3082022B 30820194 A0030201 02020101', '  \tquit', '!',
];
const page2 = [
  'interface Ethernet0/0', ' description to SW1 trunk', ' no ip address', '!',
  'interface Ethernet0/0.10', ' description Users', ' encapsulation dot1Q 10', ' ip address 192.168.10.1 255.255.255.0', '!',
  'interface Ethernet0/0.20', ' encapsulation dot1Q 20', ' ip address 192.168.20.1 255.255.255.0', ' ip helper-address 10.0.0.5', '!',
  'interface Ethernet0/1', ' no ip address', ' shutdown', '!', 'interface Ethernet0/2', ' no ip address', ' shutdown', '!',
  'router ospf 1', ' router-id 1.1.1.1', ' network 192.168.10.0 0.0.0.255 area 0', ' passive-interface Ethernet0/0.10', '!',
  'ip forward-protocol nd', 'no ip http server', 'no ip http secure-server', 'ip route 0.0.0.0 0.0.0.0 203.0.113.1', '!',
  'access-list 10 permit 192.168.10.0 0.0.0.255', 'access-list 10 deny any', '!',
  'ip dhcp pool USERS', ' network 192.168.10.0 255.255.255.0', ' default-router 192.168.10.1', '!',
  'banner motd ^C', 'Authorized access only', '^C', '!', 'control-plane', '!',
  'line con 0', ' logging synchronous', ' exec-timeout 0 0', 'line vty 0 4', ' password 7 0822455D0A16', ' login', ' transport input telnet ssh', '!', 'end', '', 'R1#',
];
const wire = page1.join('\r\n') + '\r\n' + MORE + ERASE + page2.join('\r\n');

describe('Cisco IOS extension: show running-config', () => {
  it('turns terminal output back into lines', () => {
    expect(terminalLines('a\x1b[1mb\x1b[0m\r\nhello' + MORE + ERASE + 'next\r\nx\ty')).toEqual(['ab', 'hellonext', 'x       y']);
    expect(terminalLines('abc\rX\r\n')).toEqual(['Xbc', '']);
  });

  it('presses Space at --More-- and stops at the prompt', () => {
    const cap = new RunConfigCapture();
    const cut = wire.indexOf(MORE) + MORE.length;
    expect(cap.add(wire.slice(0, 40))).toEqual({ more: false, done: false });
    expect(cap.add(wire.slice(40, cut))).toEqual({ more: true, done: false });
    expect(cap.add(wire.slice(cut, -5))).toEqual({ more: false, done: false });
    expect(cap.add(wire.slice(-5))).toEqual({ more: false, done: true });
  });

  it('groups the configuration and leaves the filler out', () => {
    const cap = new RunConfigCapture();
    cap.add(wire);
    const read = readConfig(cap.lines());
    expect(read.complete).toBe(true);
    const ov = overview(read);
    expect(ov.hostname).toBe('R1');
    expect(ov.version).toBe('17.12');
    expect(ov.sections.map((s) => s.id)).toEqual(['device', 'interfaces', 'routing', 'security', 'lines', 'services']);
    const ifs = ov.sections.find((s) => s.id === 'interfaces')!.items;
    expect(ifs.map((i) => i.title)).toEqual(['Ethernet0/0', 'Ethernet0/0.10', 'Ethernet0/0.20']);
    expect(ifs[1].facts).toEqual(expect.arrayContaining([
      { label: 'VLAN tag', value: '10' }, { label: 'IP address', value: '192.168.10.1/24' }, { label: 'Description', value: 'Users' },
    ]));
    expect(ifs[2].facts).toContainEqual({ label: 'DHCP relay to', value: '10.0.0.5' });
    expect(ov.idleInterfaces).toEqual([{ name: 'Ethernet0/1', shutdown: true }, { name: 'Ethernet0/2', shutdown: true }]);
    const routing = ov.sections.find((s) => s.id === 'routing')!.items;
    expect(routing.map((i) => i.title)).toEqual(['router ospf 1', 'Default route']);
    expect(routing[0].facts).toContainEqual({ label: 'Router ID', value: '1.1.1.1' });
    const security = ov.sections.find((s) => s.id === 'security')!.items;
    expect(security.map((i) => i.title)).toEqual(['service password-encryption', 'enable secret', 'username admin', 'access-list 10']);
    expect(security[3].lines).toEqual(['access-list 10 permit 192.168.10.0 0.0.0.255', 'access-list 10 deny any']);
    const services = ov.sections.find((s) => s.id === 'services')!.items;
    expect(services.find((i) => i.title === 'banner motd')!.facts).toEqual([{ label: 'Text', value: 'Authorized access only' }]);
    expect(services.find((i) => i.title === 'ip dhcp pool USERS')!.facts).toContainEqual({ label: 'Network', value: '192.168.10.0/24' });
    // Filler is kept aside, certificate dump included; nothing of it shows in the sections.
    expect(ov.hidden).toEqual(expect.arrayContaining(['version 17.12', 'no aaa new-model', 'ip cef', '  3082022B 30820194 A0030201 02020101', 'control-plane']));
    const shown = ov.sections.flatMap((s) => s.items.flatMap((i) => i.lines)).join('\n');
    expect(shown).not.toMatch(/3082022B|boot-start-marker|Building configuration|Current configuration|^!$/m);
    expect(ov.checks.map((c) => c.detail)).toEqual(['line vty 0 4: transport input telnet ssh']);
  });

  it('reports an error instead of a configuration', () => {
    const r = readConfig(terminalLines('show running-config\r\n                ^\r\n% Invalid input detected at \'^\' marker.\r\n\r\nR1>'));
    expect(r.error).toMatch(/^% Invalid input/);
    expect(new RunConfigCapture().add('do show run\r\n% Invalid input\r\nR1(config)#').done).toBe(true);
  });

  it('knows masks, short names and sections', () => {
    expect([maskBits('255.255.255.0'), maskBits('255.255.255.252'), maskBits('0.0.0.0'), maskBits('255.0.255.0')]).toEqual([24, 30, 0, undefined]);
    expect([shortInterface('GigabitEthernet0/0/1'), shortInterface('Ethernet0/0.10'), shortInterface('Port-channel1'), shortInterface('Foo1')]).toEqual(['Gi0/0/1', 'Et0/0.10', 'Po1', 'Foo1']);
    expect(sectionOf('vlan 10', [' name USERS'])).toBe('vlans');
    expect(sectionOf('spanning-tree mode rapid-pvst', [])).toBe('vlans');
    expect(sectionOf('spanning-tree extend system-id', [])).toBe('filler');
    expect(sectionOf('ntp server 10.0.0.1', [])).toBe('services');
  });

  it('has Japanese for everything the view shows', () => {
    const ja = locales.ja;
    expect(runConfigTexts().filter((t) => ja[t] === undefined)).toEqual([]);
    const src = readFileSync(join(__dirname, '../extensions/cisco-ios/src/runConfigUi.ts'), 'utf8');
    const shown = [...src.matchAll(/(?:\}, |title: |placeholder: |tr\(|say\()'((?:[^'\\]|\\.)*[a-z](?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
      .filter((t) => /[A-Za-z]/.test(t[0]));
    expect(shown.length).toBeGreaterThan(12);
    expect(shown.filter((t) => ja[t] === undefined && !hasTranslation('ja', t))).toEqual([]);
  });
});

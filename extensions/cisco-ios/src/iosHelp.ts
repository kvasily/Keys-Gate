// Built-in help for configuring Cisco IOS routers and switches: a command reference, common
// tasks, and a look-up that reads a terminal line (prompt and abbreviations included) to find
// the command it shows. Written for this app in our own words. Pure, so it can be unit-tested.
// Japanese text is in jaIos.ts, keyed by the English. Part of the cisco-ios extension.

export type IosMode = 'user' | 'exec' | 'global' | 'interface' | 'line' | 'router' | 'vlan' | 'acl' | 'dhcp';

export const IOS_MODES: { id: IosMode; label: string; prompt: string }[] = [
  { id: 'user', label: 'User EXEC', prompt: 'Router>' },
  { id: 'exec', label: 'Privileged EXEC', prompt: 'Router#' },
  { id: 'global', label: 'Global configuration', prompt: 'Router(config)#' },
  { id: 'interface', label: 'Interface configuration', prompt: 'Router(config-if)#' },
  { id: 'line', label: 'Line configuration', prompt: 'Router(config-line)#' },
  { id: 'router', label: 'Routing protocol configuration', prompt: 'Router(config-router)#' },
  { id: 'vlan', label: 'VLAN configuration', prompt: 'Switch(config-vlan)#' },
  { id: 'acl', label: 'Access list configuration', prompt: 'Router(config-ext-nacl)#' },
  { id: 'dhcp', label: 'DHCP pool configuration', prompt: 'Router(dhcp-config)#' },
];

export const IOS_CATEGORIES = [
  'Getting around', 'Show and troubleshoot', 'Save, files and reload', 'Device basics', 'Remote access and passwords',
  'Interfaces', 'VLANs and trunks', 'Spanning tree', 'EtherChannel', 'Port security', 'Static routes', 'OSPF', 'EIGRP',
  'BGP', 'RIP', 'Access lists', 'NAT', 'DHCP', 'First-hop redundancy', 'Logging, time and SNMP', 'IPv6',
] as const;
export type IosCategory = (typeof IOS_CATEGORIES)[number];

export interface IosCommand {
  id: string;
  /** The command's keywords, in full, as IOS accepts them (abbreviations are matched). */
  cmd: string;
  /** What follows the keywords: <values> to fill in, [optional parts], {choice | other}. */
  args: string;
  mode: IosMode;
  category: IosCategory;
  /** What it does and when to use it (English; translated through the catalog). */
  text: string;
  /** A typical use, as typed at the prompt. Never translated. */
  example?: string;
  /** Extra words people might search for. Searched, never shown. */
  keywords?: string;
}

/** A short how-to: the commands for one common job, in order. */
export interface IosTask {
  id: string;
  title: string;
  text: string;
  /** Lines as typed, starting from privileged EXEC. Never translated. */
  steps: string[];
  keywords?: string;
}

type Row = [cmd: string, args: string, mode: IosMode, text: string, example?: string, keywords?: string];

function section(category: IosCategory, rows: Row[]): IosCommand[] {
  return rows.map(([cmd, args, mode, text, example, keywords]) => ({
    id: `${mode}:${cmd}`,
    cmd, args, mode, category, text, example, keywords,
  }));
}

export const IOS_COMMANDS: IosCommand[] = [
  ...section('Getting around', [
    ['enable', '', 'user', 'Moves from user EXEC (>) to privileged EXEC (#), where you can see everything and start configuring. Asks for the enable secret if one is set.', 'Router> enable', 'en privileged mode'],
    ['disable', '', 'exec', 'Drops back from privileged EXEC to user EXEC.', 'Router# disable'],
    ['configure terminal', '', 'exec', 'Enters global configuration mode. Changes take effect at once but are lost on reload until you save them.', 'Router# configure terminal', 'conf t config mode'],
    ['exit', '', 'global', 'Leaves the current mode and goes up one level, for example from interface to global configuration.', 'Router(config-if)# exit'],
    ['end', '', 'global', 'Leaves configuration mode completely and returns to privileged EXEC. Ctrl+Z does the same.', 'Router(config-if)# end', 'ctrl z'],
    ['do', '<exec command>', 'global', 'Runs a privileged EXEC command, such as a show command, without leaving configuration mode.', 'Router(config-if)# do show ip interface brief'],
    ['no', '<command>', 'global', 'Put in front of a configuration command to remove it or turn the feature off. Works in every configuration mode.', 'Router(config-if)# no shutdown', 'negate remove undo'],
    ['default', '<command>', 'global', 'Returns a setting to its factory value. "default interface" clears all settings of an interface at once.', 'Router(config)# default interface GigabitEthernet0/1', 'reset factory'],
    ['terminal length', '<lines>', 'exec', 'Sets how many lines are shown before --More--. 0 turns paging off, handy when logging or copying long output.', 'Router# terminal length 0', 'more paging pause'],
    ['terminal monitor', '', 'exec', 'Shows log messages in this SSH or Telnet session. Without it, log messages appear only on the console.', 'Router# terminal monitor', 'term mon debug output'],
    ['show history', '', 'exec', 'Lists the commands you typed recently in this session. Up arrow or Ctrl+P recalls them one by one.', 'Router# show history'],
  ]),
  ...section('Show and troubleshoot', [
    ['show running-config', '[interface <name>] [| include <text>]', 'exec', 'Shows the configuration in use now. Add "| include", "| section" or "| begin" to show only part of it.', 'Router# show running-config | section router ospf', 'sh run config current'],
    ['show running-config interface', '<name>', 'exec', 'Shows only the configuration of one interface.', 'Router# show running-config interface GigabitEthernet0/1'],
    ['show startup-config', '', 'exec', 'Shows the saved configuration that the device loads when it starts.', 'Router# show startup-config', 'sh start saved nvram'],
    ['show version', '', 'exec', 'Shows the IOS version, model, serial number, uptime, memory and the configuration register.', 'Router# show version', 'sh ver model serial uptime license'],
    ['show ip interface brief', '', 'exec', 'One line per interface with its IP address and status. The quickest check that interfaces are up/up.', 'Router# show ip interface brief', 'sh ip int br status ip address'],
    ['show interfaces', '[<name>]', 'exec', 'Detailed counters for an interface: speed, duplex, errors, drops and load. Use it to find a bad cable or a duplex mismatch.', 'Router# show interfaces GigabitEthernet0/1', 'sh int errors crc counters duplex'],
    ['show interfaces status', '', 'exec', 'On a switch, one line per port with its description, status, VLAN, duplex and speed.', 'Switch# show interfaces status', 'sh int status port'],
    ['show interfaces trunk', '', 'exec', 'Lists trunk ports, their native VLAN and which VLANs are allowed and active on each.', 'Switch# show interfaces trunk', 'sh int trunk'],
    ['show interfaces description', '', 'exec', 'Lists every interface with its status and the description you gave it.', 'Router# show interfaces description'],
    ['show ip route', '[<network>]', 'exec', 'Shows the routing table. The letter at the start of each line tells where the route came from (C connected, S static, O OSPF, D EIGRP, B BGP).', 'Router# show ip route', 'sh ip ro routing table'],
    ['show ip protocols', '', 'exec', 'Shows which routing protocols run, the networks they advertise, their neighbors and timers.', 'Router# show ip protocols'],
    ['show arp', '', 'exec', 'Lists the IP to MAC address mappings the device has learned.', 'Router# show arp', 'sh ip arp mac'],
    ['show mac address-table', '[dynamic] [interface <name>] [vlan <id>]', 'exec', 'On a switch, shows which MAC address was learned on which port and VLAN. Use it to find where a device is plugged in.', 'Switch# show mac address-table address 0011.2233.4455', 'sh mac cam'],
    ['show cdp neighbors', '[detail]', 'exec', 'Lists directly connected Cisco devices, the local and remote port, and with "detail" their IP address and software.', 'Router# show cdp neighbors detail', 'sh cdp nei neighbour discovery'],
    ['show lldp neighbors', '[detail]', 'exec', 'Like CDP neighbors, but with the vendor-neutral LLDP. Turn LLDP on first with "lldp run".', 'Switch# show lldp neighbors'],
    ['show logging', '', 'exec', 'Shows the logging settings and the messages kept in the local log buffer.', 'Router# show logging', 'sh log syslog messages'],
    ['show clock', '', 'exec', 'Shows the device\'s date and time.', 'Router# show clock', 'time date'],
    ['show users', '', 'exec', 'Lists who is logged in and on which line.', 'Router# show users', 'who sessions vty'],
    ['show processes cpu', '[sorted]', 'exec', 'Shows CPU load over the last 5 seconds, 1 minute and 5 minutes and which processes use it.', 'Router# show processes cpu sorted', 'cpu load high'],
    ['show inventory', '', 'exec', 'Lists the chassis, modules and transceivers with their part and serial numbers.', 'Router# show inventory', 'sfp serial hardware'],
    ['show environment', '[all]', 'exec', 'Shows fans, power supplies and temperatures, on platforms that report them.', 'Switch# show environment all', 'temperature fan power'],
    ['ping', '<address> [source <interface>] [repeat <count>]', 'exec', 'Sends ICMP echo requests. ! is a reply, . is a timeout, U is unreachable. Typing just "ping" starts an extended ping with questions.', 'Router# ping 10.0.0.1 source Loopback0', 'reachability icmp test'],
    ['traceroute', '<address>', 'exec', 'Shows each router on the path to an address. Press Ctrl+Shift+6 to stop it.', 'Router# traceroute 8.8.8.8', 'trace path hops'],
    ['debug', '<feature>', 'exec', 'Prints detailed messages about one feature. Can load the CPU heavily on a busy device; turn it off with "undebug all".', 'Router# debug ip ospf adj', 'troubleshoot'],
    ['undebug all', '', 'exec', 'Turns every debug off. Type it first if the device gets slow while debugging.', 'Router# undebug all', 'u all no debug'],
    ['clear counters', '[<interface>]', 'exec', 'Resets interface counters, so you can see whether errors are still increasing.', 'Router# clear counters GigabitEthernet0/1'],
    ['show tech-support', '', 'exec', 'Gathers a long report of the device\'s state for a support case. Set "terminal length 0" first and log the session.', 'Router# show tech-support', 'support case tac'],
  ]),
  ...section('Save, files and reload', [
    ['copy running-config startup-config', '', 'exec', 'Saves the configuration in use so it survives a reload. "write memory" does the same.', 'Router# copy running-config startup-config', 'save wr write memory'],
    ['write', '[memory]', 'exec', 'The short way to save the running configuration to startup configuration; "wr" is enough.', 'Router# write memory', 'wr save write memory'],
    ['write erase', '', 'exec', 'Erases the saved startup configuration. After a reload the device starts with factory settings.', 'Router# write erase', 'factory reset erase startup-config'],
    ['copy', '<source> <destination>', 'exec', 'Copies files and configurations, for example to or from a TFTP, SCP or FTP server. The app\'s TFTP server (Tools menu) can be the other end.', 'Router# copy running-config tftp://192.0.2.10/r1.cfg', 'backup tftp scp ftp upload download'],
    ['dir', '[<filesystem>:]', 'exec', 'Lists files in flash or another file system, with the free space.', 'Router# dir flash:', 'list files flash'],
    ['delete', '<file>', 'exec', 'Deletes a file, for example an old IOS image to make room for a new one.', 'Router# delete flash:old-image.bin'],
    ['verify /md5', '<file> [<hash>]', 'exec', 'Computes a file\'s MD5 hash, to check that an uploaded image arrived intact.', 'Router# verify /md5 flash:image.bin', 'checksum integrity'],
    ['reload', '[in <minutes> | at <time>] [cancel]', 'exec', 'Restarts the device. "reload in 10" before a risky change restarts with the saved configuration if you lock yourself out; "reload cancel" stops it.', 'Router# reload in 10', 'restart reboot'],
    ['boot system', '<filesystem>:<image>', 'global', 'Chooses which IOS image to load at the next start.', 'Router(config)# boot system flash:image.bin', 'image upgrade'],
    ['config-register', '<value>', 'global', 'Sets the configuration register. 0x2102 is the normal value; 0x2142 skips the startup configuration, used for password recovery.', 'Router(config)# config-register 0x2102', 'password recovery confreg'],
    ['archive', '', 'global', 'Enters archive mode to keep automatic configuration backups and allow "configure replace" to roll back.', 'Router(config)# archive', 'rollback backup'],
  ]),
  ...section('Device basics', [
    ['hostname', '<name>', 'global', 'Sets the device name shown in the prompt. Needed before you can create SSH keys.', 'Router(config)# hostname R1', 'name prompt'],
    ['banner motd', '<delimiter> <text> <delimiter>', 'global', 'Sets the message shown to everyone who connects, often a legal warning. The text ends at the next copy of the delimiter character.', 'Router(config)# banner motd # Authorized access only #', 'banner message login warning'],
    ['ip domain-name', '<domain>', 'global', 'Sets the device\'s DNS domain. Needed with the hostname to create SSH keys.', 'Router(config)# ip domain-name example.net', 'ip domain name'],
    ['ip name-server', '<address>', 'global', 'Sets the DNS servers the device uses to look up names.', 'Router(config)# ip name-server 192.0.2.53', 'dns resolver'],
    ['no ip domain-lookup', '', 'global', 'Stops the device from treating a mistyped command as a host name and trying to look it up, which makes you wait.', 'Router(config)# no ip domain-lookup', 'translating domain server typo'],
    ['cdp run', '', 'global', 'Turns CDP on or (with "no") off for the whole device. Interfaces use "cdp enable".', 'Router(config)# no cdp run', 'discovery'],
    ['lldp run', '', 'global', 'Turns LLDP on, so the device finds neighbors from other vendors and they find it.', 'Switch(config)# lldp run', 'discovery'],
  ]),
  ...section('Remote access and passwords', [
    ['enable secret', '<password>', 'global', 'Sets the password for privileged EXEC, stored as a strong hash. Prefer it to "enable password".', 'Router(config)# enable secret Str0ng!Secret', 'password enable'],
    ['service password-encryption', '', 'global', 'Hides plain-text passwords in the configuration with a weak cipher. Only stops shoulder surfing; use secrets for real protection.', 'Router(config)# service password-encryption', 'encrypt type 7'],
    ['username', '<name> privilege <0-15> secret <password>', 'global', 'Creates a local account. Used by "login local" on the lines and for SSH.', 'Router(config)# username admin privilege 15 secret Str0ng!Secret', 'user account local'],
    ['crypto key generate rsa', '[modulus <bits>]', 'global', 'Creates the RSA key pair SSH needs. Set the hostname and domain name first; 2048 bits or more is recommended.', 'Router(config)# crypto key generate rsa modulus 2048', 'ssh key rsa'],
    ['ip ssh version 2', '', 'global', 'Allows only SSH version 2, turning off the outdated version 1.', 'Router(config)# ip ssh version 2', 'ssh'],
    ['line vty', '<first> <last>', 'global', 'Enters configuration for the virtual lines used by SSH and Telnet sessions.', 'Router(config)# line vty 0 15', 'remote access vty'],
    ['line console', '0', 'global', 'Enters configuration for the console port.', 'Router(config)# line console 0', 'con console port'],
    ['transport input', '{ssh | telnet | all | none}', 'line', 'Chooses which protocols may connect on these lines. "transport input ssh" turns Telnet off.', 'Router(config-line)# transport input ssh', 'ssh only telnet'],
    ['login local', '', 'line', 'Asks for a username and password from the local accounts when someone connects on this line.', 'Router(config-line)# login local', 'authentication'],
    ['password', '<password>', 'line', 'Sets a line password, used with "login". Local accounts with "login local" are better.', 'Router(config-line)# password cisco123'],
    ['exec-timeout', '<minutes> [<seconds>]', 'line', 'Logs an idle session out after the time given. "exec-timeout 0 0" never logs out, which is only wise in a lab.', 'Router(config-line)# exec-timeout 10 0', 'idle timeout'],
    ['logging synchronous', '', 'line', 'Reprints what you were typing after a log message interrupts it.', 'Router(config-line)# logging synchronous', 'messages interrupt typing'],
    ['access-class', '<acl> in', 'line', 'Lets only the addresses an access list permits connect to these lines.', 'Router(config-line)# access-class MGMT in', 'restrict management'],
    ['aaa new-model', '', 'global', 'Turns on AAA, so logins can use RADIUS or TACACS+ servers. Set up a local fallback before you turn it on.', 'Router(config)# aaa new-model', 'radius tacacs authentication'],
    ['login block-for', '<seconds> attempts <tries> within <seconds>', 'global', 'Blocks logins for a while after too many failures, to slow down password guessing.', 'Router(config)# login block-for 120 attempts 5 within 60', 'brute force'],
  ]),
  ...section('Interfaces', [
    ['interface', '<type><number>', 'global', 'Enters configuration for one interface. Names can be shortened, for example g0/1 for GigabitEthernet0/1.', 'Router(config)# interface GigabitEthernet0/1', 'int port'],
    ['interface range', '<type><first> - <last>', 'global', 'Configures several interfaces at once, for example all access ports of a switch.', 'Switch(config)# interface range GigabitEthernet1/0/1 - 24', 'int range ports'],
    ['interface loopback', '<number>', 'global', 'Creates a loopback interface, an address that stays up as long as the device does. Often used as router ID and for management.', 'Router(config)# interface Loopback0', 'lo0'],
    ['interface vlan', '<vlan-id>', 'global', 'Creates a switched virtual interface: an IP address for a VLAN, for managing a switch or routing between VLANs.', 'Switch(config)# interface vlan 10', 'svi'],
    ['ip address', '<address> <mask> [secondary]', 'interface', 'Gives the interface an IPv4 address and subnet mask.', 'Router(config-if)# ip address 192.0.2.1 255.255.255.0', 'ip addr'],
    ['ip address dhcp', '', 'interface', 'Gets the interface\'s address from a DHCP server, for example on an internet link.', 'Router(config-if)# ip address dhcp'],
    ['shutdown', '', 'interface', 'Turns the interface off. "no shutdown" turns it on; router interfaces start shut down.', 'Router(config-if)# no shutdown', 'no shut enable port disable'],
    ['description', '<text>', 'interface', 'A note on the interface, such as what is connected to it. Shown in "show interfaces description".', 'Router(config-if)# description Uplink to core switch', 'desc label'],
    ['speed', '{10 | 100 | 1000 | auto}', 'interface', 'Sets the port speed. Leave it on auto unless the other side is fixed.', 'Switch(config-if)# speed 100'],
    ['duplex', '{full | half | auto}', 'interface', 'Sets duplex. Both ends must agree; a mismatch causes slow links and late collisions.', 'Switch(config-if)# duplex full', 'mismatch'],
    ['mtu', '<bytes>', 'interface', 'Sets the largest frame the interface sends. Change it on both ends together.', 'Router(config-if)# mtu 9000', 'jumbo'],
    ['ip helper-address', '<server>', 'interface', 'Forwards DHCP broadcasts from this subnet to a DHCP server in another subnet.', 'Router(config-if)# ip helper-address 192.0.2.67', 'dhcp relay'],
    ['interface', '<type><number>.<sub>', 'global', 'A subinterface: one physical port carrying several VLANs to a router ("router on a stick"). Use "encapsulation dot1Q" on it.', 'Router(config)# interface GigabitEthernet0/0.10', 'subinterface router on a stick'],
    ['encapsulation dot1Q', '<vlan-id> [native]', 'interface', 'Tags a subinterface with a VLAN so the router can route between VLANs on one trunk.', 'Router(config-subif)# encapsulation dot1Q 10', 'subinterface 802.1q'],
    ['cdp enable', '', 'interface', 'Turns CDP on or off on one interface. Turn it off on ports facing networks you don\'t control.', 'Router(config-if)# no cdp enable'],
  ]),
  ...section('VLANs and trunks', [
    ['vlan', '<vlan-id>', 'global', 'Creates a VLAN and enters VLAN configuration.', 'Switch(config)# vlan 10'],
    ['name', '<vlan-name>', 'vlan', 'Names the VLAN, so "show vlan brief" says what it is for.', 'Switch(config-vlan)# name USERS'],
    ['show vlan brief', '', 'exec', 'Lists the VLANs and which access ports belong to each. Trunk ports are not listed.', 'Switch# show vlan brief', 'sh vlan br'],
    ['switchport mode access', '', 'interface', 'Makes the port an access port that belongs to one VLAN, for a PC, printer or phone.', 'Switch(config-if)# switchport mode access', 'access port'],
    ['switchport access vlan', '<vlan-id>', 'interface', 'Puts an access port in a VLAN.', 'Switch(config-if)# switchport access vlan 10'],
    ['switchport voice vlan', '<vlan-id>', 'interface', 'Lets an IP phone send its traffic in a separate voice VLAN while the PC behind it uses the access VLAN.', 'Switch(config-if)# switchport voice vlan 20', 'phone voip'],
    ['switchport mode trunk', '', 'interface', 'Makes the port a trunk that carries many VLANs, for links between switches or to a router.', 'Switch(config-if)# switchport mode trunk', 'trunk port'],
    ['switchport trunk encapsulation dot1q', '', 'interface', 'On switches that also know ISL, chooses 802.1Q tagging. Must come before "switchport mode trunk" on those models.', 'Switch(config-if)# switchport trunk encapsulation dot1q'],
    ['switchport trunk allowed vlan', '{<list> | add <list> | remove <list>}', 'interface', 'Limits which VLANs the trunk carries. Use "add" to extend the list; without it the list is replaced.', 'Switch(config-if)# switchport trunk allowed vlan add 30', 'prune allowed'],
    ['switchport trunk native vlan', '<vlan-id>', 'interface', 'Sets the VLAN sent untagged on the trunk. It must match on both ends.', 'Switch(config-if)# switchport trunk native vlan 99', 'untagged'],
    ['switchport nonegotiate', '', 'interface', 'Stops the port from sending DTP, so it never forms a trunk on its own.', 'Switch(config-if)# switchport nonegotiate', 'dtp'],
    ['vtp mode', '{server | client | transparent | off}', 'global', 'Chooses how the switch takes part in VTP. Transparent or off avoids VLANs being changed from another switch.', 'Switch(config)# vtp mode transparent'],
    ['ip routing', '', 'global', 'Turns on routing in a multilayer switch, so its VLAN interfaces route between VLANs.', 'Switch(config)# ip routing', 'layer 3 inter-vlan'],
    ['no switchport', '', 'interface', 'Turns a multilayer switch port into a routed port that takes an IP address.', 'Switch(config-if)# no switchport', 'routed port layer 3'],
    ['ip default-gateway', '<address>', 'global', 'The gateway a switch uses for its own management traffic when it does not route.', 'Switch(config)# ip default-gateway 192.0.2.1'],
  ]),
  ...section('Spanning tree', [
    ['spanning-tree mode', '{pvst | rapid-pvst | mst}', 'global', 'Chooses the spanning tree version. Rapid PVST+ recovers from failures much faster than the classic one.', 'Switch(config)# spanning-tree mode rapid-pvst', 'stp rstp'],
    ['spanning-tree vlan', '<list> root primary', 'global', 'Makes this switch the root bridge for these VLANs. Put the root on a core switch, not by chance.', 'Switch(config)# spanning-tree vlan 1-100 root primary', 'priority root bridge'],
    ['spanning-tree vlan', '<list> priority <value>', 'global', 'Sets the bridge priority, in steps of 4096. Lower wins the root election.', 'Switch(config)# spanning-tree vlan 10 priority 4096'],
    ['spanning-tree portfast', '[trunk]', 'interface', 'Lets a port for a PC or server start forwarding at once instead of waiting about 30 seconds. Never on links to other switches.', 'Switch(config-if)# spanning-tree portfast', 'edge port'],
    ['spanning-tree portfast default', '', 'global', 'Turns PortFast on for every access port.', 'Switch(config)# spanning-tree portfast default'],
    ['spanning-tree bpduguard enable', '', 'interface', 'Shuts the port down if a switch is plugged into it. Pair it with PortFast on access ports.', 'Switch(config-if)# spanning-tree bpduguard enable', 'loop protection'],
    ['show spanning-tree', '[vlan <id>]', 'exec', 'Shows the root bridge and each port\'s role and state, to find why a link is blocking.', 'Switch# show spanning-tree vlan 10', 'sh span stp blocking'],
    ['errdisable recovery cause', '<cause>', 'global', 'Brings ports that were shut down for this reason back up by themselves after a while.', 'Switch(config)# errdisable recovery cause bpduguard', 'err-disabled'],
  ]),
  ...section('EtherChannel', [
    ['channel-group', '<number> mode {active | passive | on | desirable | auto}', 'interface', 'Bundles ports into one logical link. "active" uses LACP, the standard choice; both ends must match.', 'Switch(config-if-range)# channel-group 1 mode active', 'lacp pagp port-channel bundle lag'],
    ['interface port-channel', '<number>', 'global', 'Configures the bundle as a whole. Settings here apply to all its member ports.', 'Switch(config)# interface port-channel 1', 'po'],
    ['show etherchannel summary', '', 'exec', 'Lists bundles and their ports. Look for (SU) or (RU) on the bundle and (P) on each port.', 'Switch# show etherchannel summary', 'sh eth sum lacp'],
  ]),
  ...section('Port security', [
    ['switchport port-security', '', 'interface', 'Turns port security on for an access port, limiting which MAC addresses may use it.', 'Switch(config-if)# switchport port-security'],
    ['switchport port-security maximum', '<count>', 'interface', 'How many MAC addresses the port may learn.', 'Switch(config-if)# switchport port-security maximum 2'],
    ['switchport port-security mac-address sticky', '', 'interface', 'Remembers the addresses learned and writes them to the running configuration.', 'Switch(config-if)# switchport port-security mac-address sticky'],
    ['switchport port-security violation', '{shutdown | restrict | protect}', 'interface', 'What happens when another address appears: shut the port down (default), or drop the frames with or without logging.', 'Switch(config-if)# switchport port-security violation restrict'],
    ['show port-security', '[interface <name>]', 'exec', 'Shows the port security settings, learned addresses and violation counts.', 'Switch# show port-security interface GigabitEthernet1/0/5'],
  ]),
  ...section('Static routes', [
    ['ip route', '<network> <mask> {<next-hop> | <interface>} [<distance>]', 'global', 'Adds a static route. A higher distance makes it a backup that is only used when the dynamic route is gone.', 'Router(config)# ip route 10.20.0.0 255.255.0.0 192.0.2.2', 'static route floating'],
    ['ip route 0.0.0.0 0.0.0.0', '<next-hop>', 'global', 'The default route: where to send traffic for networks the router has no other route to, usually the internet.', 'Router(config)# ip route 0.0.0.0 0.0.0.0 203.0.113.1', 'default gateway route'],
  ]),
  ...section('OSPF', [
    ['router ospf', '<process-id>', 'global', 'Starts an OSPF process and enters its configuration. The number only matters on this router.', 'Router(config)# router ospf 1'],
    ['network', '<address> <wildcard> area <area>', 'router', 'Runs OSPF on interfaces whose address falls in the range. The wildcard is the inverse of the mask (0.0.0.255 for /24).', 'Router(config-router)# network 10.0.0.0 0.0.0.255 area 0', 'wildcard mask'],
    ['router-id', '<a.b.c.d>', 'router', 'Fixes the router ID instead of letting it pick the highest address. Changes need "clear ip ospf process".', 'Router(config-router)# router-id 1.1.1.1'],
    ['passive-interface', '{<interface> | default}', 'router', 'Advertises the interface\'s network but sends no hellos on it. Use on LAN ports with no routers behind them.', 'Router(config-router)# passive-interface GigabitEthernet0/1'],
    ['default-information originate', '[always]', 'router', 'Advertises this router\'s default route to the other routers.', 'Router(config-router)# default-information originate'],
    ['ip ospf', '<process-id> area <area>', 'interface', 'Runs OSPF on this interface directly, instead of with a network statement.', 'Router(config-if)# ip ospf 1 area 0'],
    ['ip ospf cost', '<cost>', 'interface', 'Sets the interface\'s OSPF cost. Lower cost paths are preferred.', 'Router(config-if)# ip ospf cost 10'],
    ['auto-cost reference-bandwidth', '<mbps>', 'router', 'Raises the reference so 1 and 10 Gbit links get different costs. Set the same value on every router.', 'Router(config-router)# auto-cost reference-bandwidth 100000'],
    ['show ip ospf neighbor', '', 'exec', 'Lists OSPF neighbors and their state. FULL means the adjacency is working.', 'Router# show ip ospf neighbor', 'sh ip ospf nei adjacency'],
    ['show ip ospf interface brief', '', 'exec', 'Lists the interfaces OSPF runs on, with area, cost and neighbor count.', 'Router# show ip ospf interface brief'],
    ['clear ip ospf process', '', 'exec', 'Restarts OSPF so a new router ID takes effect. Drops all OSPF neighbors for a moment.', 'Router# clear ip ospf process'],
  ]),
  ...section('EIGRP', [
    ['router eigrp', '<as-number>', 'global', 'Starts EIGRP. Neighbors only talk if they use the same AS number.', 'Router(config)# router eigrp 100'],
    ['network', '<address> [<wildcard>]', 'router', 'Runs EIGRP on interfaces in the range. Without a wildcard, the whole classful network is used.', 'Router(config-router)# network 10.1.0.0 0.0.255.255', 'eigrp network'],
    ['no auto-summary', '', 'router', 'Stops summarizing at classful boundaries, which breaks discontiguous networks. The default on newer releases.', 'Router(config-router)# no auto-summary'],
    ['show ip eigrp neighbors', '', 'exec', 'Lists EIGRP neighbors, their uptime and queue counts.', 'Router# show ip eigrp neighbors', 'sh ip eigrp nei'],
    ['show ip eigrp topology', '', 'exec', 'Shows the EIGRP topology table with successors and feasible successors.', 'Router# show ip eigrp topology'],
  ]),
  ...section('BGP', [
    ['router bgp', '<as-number>', 'global', 'Starts BGP for this autonomous system and enters its configuration.', 'Router(config)# router bgp 65001'],
    ['neighbor', '<address> remote-as <as-number>', 'router', 'Defines a BGP peer. A different AS makes it eBGP, the same AS iBGP.', 'Router(config-router)# neighbor 203.0.113.1 remote-as 65000', 'peer'],
    ['neighbor', '<address> update-source <interface>', 'router', 'Uses this interface\'s address for the session, usually a loopback for iBGP peers.', 'Router(config-router)# neighbor 10.0.0.2 update-source Loopback0'],
    ['network', '<address> mask <mask>', 'router', 'Advertises a network in BGP. It must exist exactly in the routing table.', 'Router(config-router)# network 198.51.100.0 mask 255.255.255.0', 'bgp advertise'],
    ['show ip bgp summary', '', 'exec', 'One line per neighbor. A number in the last column is the prefix count and means the session is up; a word such as Active or Idle means it is not.', 'Router# show ip bgp summary', 'sh ip bgp sum'],
    ['show ip bgp', '[<network>]', 'exec', 'Shows the BGP table and which path is best (>).', 'Router# show ip bgp 198.51.100.0'],
    ['clear ip bgp', '<neighbor> soft', 'exec', 'Applies new policy to a neighbor without dropping the session.', 'Router# clear ip bgp 203.0.113.1 soft'],
  ]),
  ...section('RIP', [
    ['router rip', '', 'global', 'Starts RIP, a simple protocol for small networks and labs.', 'Router(config)# router rip'],
    ['version 2', '', 'router', 'Uses RIP version 2, which carries subnet masks. Always set it.', 'Router(config-router)# version 2'],
    ['network', '<classful-network>', 'router', 'Runs RIP on interfaces in this classful network.', 'Router(config-router)# network 10.0.0.0', 'rip network'],
  ]),
  ...section('Access lists', [
    ['ip access-list standard', '<name>', 'global', 'Creates a named standard access list, which filters on source address only.', 'Router(config)# ip access-list standard MGMT', 'acl'],
    ['ip access-list extended', '<name>', 'global', 'Creates a named extended access list, which filters on source, destination, protocol and port.', 'Router(config)# ip access-list extended WEB-IN', 'acl'],
    ['permit', '<protocol> <source> <destination> [eq <port>]', 'acl', 'Allows matching traffic. Every list ends with a hidden "deny any", so permit what you need.', 'Router(config-ext-nacl)# permit tcp any host 192.0.2.80 eq 443', 'allow'],
    ['deny', '<protocol> <source> <destination> [log]', 'acl', 'Blocks matching traffic. Add "log" to see hits in the log.', 'Router(config-ext-nacl)# deny ip any any log', 'block'],
    ['remark', '<text>', 'acl', 'A comment inside the access list.', 'Router(config-ext-nacl)# remark Allow HTTPS to the web server'],
    ['access-list', '<number> {permit | deny} <match>', 'global', 'Adds a line to a numbered access list: 1-99 standard, 100-199 extended.', 'Router(config)# access-list 10 permit 192.0.2.0 0.0.0.255', 'acl numbered'],
    ['ip access-group', '<acl> {in | out}', 'interface', 'Applies an access list to traffic entering or leaving the interface.', 'Router(config-if)# ip access-group WEB-IN in', 'apply acl'],
    ['show access-lists', '[<name>]', 'exec', 'Shows the lists with a hit count per line, to see which line matches.', 'Router# show access-lists', 'sh access-list acl hits'],
  ]),
  ...section('NAT', [
    ['ip nat inside', '', 'interface', 'Marks the interface facing your private network.', 'Router(config-if)# ip nat inside'],
    ['ip nat outside', '', 'interface', 'Marks the interface facing the internet or other public network.', 'Router(config-if)# ip nat outside'],
    ['ip nat inside source list', '<acl> interface <interface> overload', 'global', 'Translates the private addresses the list permits to the outside interface\'s address (PAT), so many hosts share one public address.', 'Router(config)# ip nat inside source list NAT-LAN interface GigabitEthernet0/0 overload', 'pat overload masquerade'],
    ['ip nat inside source static', '<inside-local> <inside-global>', 'global', 'Maps one private address to one public address for good, so a server can be reached from outside.', 'Router(config)# ip nat inside source static 192.168.1.10 203.0.113.10', 'port forward'],
    ['show ip nat translations', '', 'exec', 'Lists the current address translations.', 'Router# show ip nat translations', 'sh ip nat tr'],
  ]),
  ...section('DHCP', [
    ['ip dhcp pool', '<name>', 'global', 'Creates a DHCP pool so the router or switch hands out addresses itself.', 'Router(config)# ip dhcp pool LAN'],
    ['network', '<address> <mask>', 'dhcp', 'The subnet the pool hands out addresses from.', 'Router(dhcp-config)# network 192.168.1.0 255.255.255.0', 'dhcp network'],
    ['default-router', '<address>', 'dhcp', 'The gateway address given to clients.', 'Router(dhcp-config)# default-router 192.168.1.1', 'gateway'],
    ['dns-server', '<address>', 'dhcp', 'The DNS servers given to clients.', 'Router(dhcp-config)# dns-server 192.168.1.1'],
    ['ip dhcp excluded-address', '<first> [<last>]', 'global', 'Addresses the pools must never hand out, such as the gateway and servers.', 'Router(config)# ip dhcp excluded-address 192.168.1.1 192.168.1.20'],
    ['show ip dhcp binding', '', 'exec', 'Lists the addresses handed out and to which client.', 'Router# show ip dhcp binding', 'leases'],
    ['ip dhcp snooping', '', 'global', 'Turns on DHCP snooping on a switch, which blocks rogue DHCP servers. Mark the uplink with "ip dhcp snooping trust".', 'Switch(config)# ip dhcp snooping', 'rogue'],
  ]),
  ...section('First-hop redundancy', [
    ['standby', '<group> ip <virtual-address>', 'interface', 'Joins an HSRP group: two routers share one gateway address and one takes over if the other fails.', 'Router(config-if)# standby 1 ip 192.0.2.254', 'hsrp gateway'],
    ['standby', '<group> priority <value>', 'interface', 'The router with the higher priority becomes active (default 100).', 'Router(config-if)# standby 1 priority 110'],
    ['standby', '<group> preempt', 'interface', 'Lets the preferred router take the active role back when it returns.', 'Router(config-if)# standby 1 preempt'],
    ['show standby brief', '', 'exec', 'One line per HSRP group with the active and standby routers.', 'Router# show standby brief', 'hsrp'],
  ]),
  ...section('Logging, time and SNMP', [
    ['logging host', '<address>', 'global', 'Sends log messages to a syslog server.', 'Router(config)# logging host 192.0.2.50', 'syslog'],
    ['logging buffered', '[<size>] [<level>]', 'global', 'Keeps log messages in memory to read with "show logging".', 'Router(config)# logging buffered 64000 informational'],
    ['service timestamps log datetime', 'msec localtime', 'global', 'Stamps each log message with date and time instead of uptime.', 'Router(config)# service timestamps log datetime msec localtime'],
    ['ntp server', '<address>', 'global', 'Synchronizes the clock with a time server, so log times match across devices.', 'Router(config)# ntp server 192.0.2.123', 'time sync clock'],
    ['clock timezone', '<name> <hours> [<minutes>]', 'global', 'Sets the time zone offset from UTC.', 'Router(config)# clock timezone JST 9', 'time zone'],
    ['clock set', '<hh:mm:ss> <day> <month> <year>', 'exec', 'Sets the clock by hand when no NTP server is available.', 'Router# clock set 14:30:00 15 Dec 2026'],
    ['show ntp status', '', 'exec', 'Shows whether the clock is synchronized and to which server.', 'Router# show ntp status'],
    ['snmp-server community', '<string> {ro | rw} [<acl>]', 'global', 'Allows SNMPv1/v2c monitoring with a community string. Use read-only and restrict it with an access list, or use SNMPv3.', 'Router(config)# snmp-server community MonitorOnly ro MGMT', 'monitoring'],
  ]),
  ...section('IPv6', [
    ['ipv6 unicast-routing', '', 'global', 'Turns IPv6 routing on. Without it the router does not forward IPv6 or send router advertisements.', 'Router(config)# ipv6 unicast-routing'],
    ['ipv6 address', '<prefix>/<length> [eui-64]', 'interface', 'Gives the interface an IPv6 address.', 'Router(config-if)# ipv6 address 2001:db8:1::1/64'],
    ['ipv6 route', '<prefix>/<length> <next-hop>', 'global', 'Adds an IPv6 static route.', 'Router(config)# ipv6 route ::/0 2001:db8::1', 'default route'],
    ['show ipv6 interface brief', '', 'exec', 'One line per interface with its IPv6 addresses and status.', 'Router# show ipv6 interface brief', 'sh ipv6 int br'],
    ['show ipv6 route', '', 'exec', 'Shows the IPv6 routing table.', 'Router# show ipv6 route'],
  ]),
];

// Give repeated keyword sets (network, neighbor, interface...) distinct ids.
{
  const seen = new Map<string, number>();
  for (const c of IOS_COMMANDS) {
    const n = (seen.get(c.id) ?? 0) + 1;
    seen.set(c.id, n);
    if (n > 1) c.id = `${c.id}#${n}`;
  }
}

export const IOS_TASKS: IosTask[] = [
  { id: 'first-setup', title: 'Basic setup of a new device', keywords: 'initial first new hostname password',
    text: 'Name the device, protect privileged mode and stop slow lookups of mistyped commands. Save at the end.',
    steps: ['configure terminal', 'hostname R1', 'enable secret Str0ng!Secret', 'no ip domain-lookup', 'service password-encryption', 'banner motd # Authorized access only #', 'end', 'copy running-config startup-config'] },
  { id: 'ssh', title: 'Allow SSH and turn Telnet off', keywords: 'ssh remote access vty secure telnet',
    text: 'SSH needs a host name, a domain name, an RSA key and a local account. Then allow only SSH on the virtual lines.',
    steps: ['configure terminal', 'hostname R1', 'ip domain-name example.net', 'crypto key generate rsa modulus 2048', 'ip ssh version 2', 'username admin privilege 15 secret Str0ng!Secret', 'line vty 0 15', ' login local', ' transport input ssh', ' exec-timeout 10 0', 'end', 'write memory'] },
  { id: 'interface-ip', title: 'Address an interface and bring it up', keywords: 'ip address interface no shutdown',
    text: 'Router interfaces start shut down. Give the interface an address, turn it on and check that it is up/up.',
    steps: ['configure terminal', 'interface GigabitEthernet0/1', ' description LAN', ' ip address 192.168.1.1 255.255.255.0', ' no shutdown', 'end', 'show ip interface brief'] },
  { id: 'access-port', title: 'Put switch ports in a VLAN', keywords: 'vlan access port switch',
    text: 'Create the VLAN, then make the ports access ports in it. PortFast and BPDU Guard suit ports for PCs.',
    steps: ['configure terminal', 'vlan 10', ' name USERS', 'interface range GigabitEthernet1/0/1 - 24', ' switchport mode access', ' switchport access vlan 10', ' spanning-tree portfast', ' spanning-tree bpduguard enable', 'end', 'show vlan brief'] },
  { id: 'trunk', title: 'Make a trunk between switches', keywords: 'trunk 802.1q uplink tagged',
    text: 'Trunks carry several VLANs. Set the same native VLAN on both ends and allow only the VLANs you need.',
    steps: ['configure terminal', 'interface GigabitEthernet1/0/48', ' description Uplink to SW2', ' switchport mode trunk', ' switchport trunk native vlan 99', ' switchport trunk allowed vlan 10,20,99', ' switchport nonegotiate', 'end', 'show interfaces trunk'] },
  { id: 'router-on-stick', title: 'Route between VLANs on one router port', keywords: 'router on a stick inter-vlan subinterface',
    text: 'One subinterface per VLAN, each the gateway for its VLAN. The switch port facing the router is a trunk.',
    steps: ['configure terminal', 'interface GigabitEthernet0/0', ' no shutdown', 'interface GigabitEthernet0/0.10', ' encapsulation dot1Q 10', ' ip address 192.168.10.1 255.255.255.0', 'interface GigabitEthernet0/0.20', ' encapsulation dot1Q 20', ' ip address 192.168.20.1 255.255.255.0', 'end'] },
  { id: 'svi-routing', title: 'Route between VLANs on a layer 3 switch', keywords: 'svi inter-vlan multilayer ip routing',
    text: 'Turn on routing and give each VLAN an interface with the gateway address.',
    steps: ['configure terminal', 'ip routing', 'interface vlan 10', ' ip address 192.168.10.1 255.255.255.0', ' no shutdown', 'interface vlan 20', ' ip address 192.168.20.1 255.255.255.0', ' no shutdown', 'end', 'show ip route'] },
  { id: 'ospf', title: 'Run OSPF in one area', keywords: 'ospf dynamic routing area 0',
    text: 'Start OSPF, fix the router ID, include the networks and keep hellos off LAN ports. Check that neighbors reach FULL.',
    steps: ['configure terminal', 'router ospf 1', ' router-id 1.1.1.1', ' network 10.0.0.0 0.0.0.255 area 0', ' network 192.168.1.0 0.0.0.255 area 0', ' passive-interface GigabitEthernet0/1', 'end', 'show ip ospf neighbor'] },
  { id: 'nat', title: 'Share one public address (NAT overload)', keywords: 'nat pat internet overload',
    text: 'Mark inside and outside, list the private addresses, and translate them to the outside interface\'s address.',
    steps: ['configure terminal', 'ip access-list standard NAT-LAN', ' permit 192.168.1.0 0.0.0.255', 'interface GigabitEthernet0/1', ' ip nat inside', 'interface GigabitEthernet0/0', ' ip nat outside', 'exit', 'ip nat inside source list NAT-LAN interface GigabitEthernet0/0 overload', 'ip route 0.0.0.0 0.0.0.0 203.0.113.1', 'end'] },
  { id: 'dhcp', title: 'Hand out addresses with DHCP', keywords: 'dhcp server pool',
    text: 'Keep the gateway and servers out of the pool, then give the subnet, gateway and DNS server.',
    steps: ['configure terminal', 'ip dhcp excluded-address 192.168.1.1 192.168.1.20', 'ip dhcp pool LAN', ' network 192.168.1.0 255.255.255.0', ' default-router 192.168.1.1', ' dns-server 192.168.1.1', 'end', 'show ip dhcp binding'] },
  { id: 'lacp', title: 'Bundle two links with LACP', keywords: 'etherchannel port-channel lacp lag',
    text: 'Configure the same on both switches; the bundle then acts as one link.',
    steps: ['configure terminal', 'interface range GigabitEthernet1/0/47 - 48', ' channel-group 1 mode active', 'interface port-channel 1', ' switchport mode trunk', 'end', 'show etherchannel summary'] },
  { id: 'safe-change', title: 'Make a risky change safely', keywords: 'reload in rollback lock out remote',
    text: 'Schedule a reload first. If the change cuts you off, the device restarts with the saved configuration; if it works, cancel the reload and save.',
    steps: ['reload in 10', 'configure terminal', '! ...your change...', 'end', 'reload cancel', 'copy running-config startup-config'] },
  { id: 'backup', title: 'Back up the configuration', keywords: 'backup tftp copy save archive',
    text: 'Start the TFTP server from the Tools menu, then copy the configuration to this computer\'s address.',
    steps: ['copy running-config tftp://192.0.2.10/R1-config.txt'] },
];

// ---------- reading a terminal line ----------

/** The mode a prompt shows, or undefined for a prompt we don't know. */
export function modeFromPrompt(prompt: string): IosMode | undefined {
  const m = /^([A-Za-z0-9][\w.\-]*)(?:\(([^)]*)\))?([>#])$/.exec(prompt.trim());
  // A root shell such as "bash-5.1#" looks like a device prompt; it isn't one.
  if (!m || /^(ba|z|k|c|tc|da|a)?sh(-[\d.]+)?$/i.test(m[1])) return undefined;
  m.shift();
  const sub = m[1];
  if (sub === undefined) return m[2] === '>' ? 'user' : 'exec';
  if (sub === 'config') return 'global';
  if (/^config-(if|subif)/.test(sub)) return 'interface';
  if (/^config-line/.test(sub)) return 'line';
  if (/^config-router/.test(sub)) return 'router';
  if (/^config-vlan/.test(sub)) return 'vlan';
  if (/^config-(std|ext|ipv6)-?nacl|^config-ipv6-acl/.test(sub)) return 'acl';
  if (sub === 'dhcp-config') return 'dhcp';
  return undefined;
}

export interface IosLine {
  /** The mode its prompt shows, when the line has one. */
  mode?: IosMode;
  prompt?: string;
  /** The command, without prompt, "do", "no" or a trailing "?". */
  command: string;
  negated: boolean;
}

export function parseIosLine(line: string): IosLine {
  let text = line.replace(/\s+$/, '');
  let mode: IosMode | undefined;
  let prompt: string | undefined;
  const p = /^\s*([A-Za-z0-9][\w.\-]*(?:\([^)]*\))?[>#])\s*/.exec(text);
  if (p && modeFromPrompt(p[1])) {
    prompt = p[1];
    mode = modeFromPrompt(p[1]);
    text = text.slice(p[0].length);
  }
  text = text.trim().replace(/\s*\?$/, '').trim();
  if (/^do\s/i.test(text) && mode && mode !== 'user' && mode !== 'exec') { text = text.slice(3).trim(); mode = 'exec'; }
  let negated = false;
  if (/^no\s/i.test(text)) { negated = true; text = text.slice(3).trim(); }
  else if (/^default\s/i.test(text) && mode && mode !== 'exec' && mode !== 'user') text = text.slice(8).trim();
  return { mode, prompt, command: text, negated };
}

/** Whether a mode's commands can be typed in another mode (show commands also work in user EXEC). */
function modeFits(entry: IosMode, at: IosMode): boolean {
  if (entry === at) return true;
  if (entry === 'exec' && at === 'user') return true;
  // Leaving a sub-mode for global configuration is allowed by typing a global command there.
  if (entry === 'global' && at !== 'user' && at !== 'exec') return true;
  return false;
}

/** How well the typed words spell out a command's keywords (each typed word may be shortened). */
function matchWords(typed: string[], cmd: string): { matched: number; exact: number; full: boolean; exactAt: boolean[] } {
  const words = cmd.toLowerCase().split(' ');
  let matched = 0;
  let exact = 0;
  const exactAt: boolean[] = [];
  for (; matched < words.length && matched < typed.length; matched++) {
    const t = typed[matched].toLowerCase();
    // The default route is written with numbers, so those words must match exactly.
    if (/^[\d.]+$/.test(words[matched]) ? t !== words[matched] : !words[matched].startsWith(t)) break;
    exactAt.push(t === words[matched]);
    if (t === words[matched]) exact++;
  }
  return { matched, exact, full: matched === words.length, exactAt };
}

export interface IosLookup extends IosLine {
  /** Commands the line spells out in full, best first. */
  matches: IosCommand[];
  /** Commands that start with what was typed, when the line stops part way (like "show ip"). */
  partial: IosCommand[];
}

/**
 * Finds the command a terminal line (prompt optional) shows. `mode` is used when the line has no
 * prompt, for example a line of a configuration listing.
 */
export function lookupIos(line: string, mode?: IosMode, commands: IosCommand[] = IOS_COMMANDS): IosLookup {
  const parsed = parseIosLine(line);
  if (!parsed.mode && mode) parsed.mode = mode;
  const typed = parsed.command.split(/\s+/).filter(Boolean);
  if (parsed.negated && !typed.length) { typed.push('no'); parsed.negated = false; }
  // Interface names are typed with their number ("Loopback0", "vlan10", "po1"): split it off so
  // the name can match "interface loopback" and the like.
  const ifName = typed.length > 1 && typed[0].length > 1 && 'interface'.startsWith(typed[0].toLowerCase()) && /^([a-z][a-z-]*)(\d[\d/.:]*)$/i.exec(typed[1]);
  if (ifName) typed.splice(1, 1, ifName[1], ifName[2]);
  const scored: { c: IosCommand; score: number; full: boolean; exactAt: boolean[] }[] = [];
  if (typed.length) {
    for (const c of commands) {
      // "no ip domain-lookup" is listed with its "no"; other commands are looked up without it.
      const m = parsed.negated && c.cmd.startsWith('no ') ? matchWords(['no', ...typed], c.cmd) : matchWords(typed, c.cmd);
      if (!m.matched || (parsed.negated && c.cmd.startsWith('no ') && m.matched === 1)) continue;
      const allTyped = m.matched === typed.length + (parsed.negated && c.cmd.startsWith('no ') ? 1 : 0);
      if (!m.full && !allTyped) continue;
      const modeScore = !parsed.mode ? 0 : c.mode === parsed.mode ? 4 : modeFits(c.mode, parsed.mode) ? 1 : -6;
      scored.push({ c, full: m.full, score: m.matched * 10 + m.exact + modeScore, exactAt: m.exactAt });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  // As on the device, a word typed out in full means that keyword, not a longer one it begins
  // ("ip" is not "ipv6").
  let full = scored.filter((s) => s.full && s.score > 0);
  // The longest command the line spells out wins: "int range ..." is not just "interface".
  const longest = Math.max(0, ...full.map((s) => s.exactAt.length));
  full = full.filter((s) => s.exactAt.length === longest);
  for (let i = 0; i < typed.length; i++) {
    if (full.some((s) => s.exactAt[i])) full = full.filter((s) => s.exactAt[i] || s.exactAt.length <= i);
  }
  return {
    ...parsed,
    matches: full.map((s) => s.c),
    partial: scored.filter((s) => !s.full).map((s) => s.c),
  };
}

/** How Look Up IOS Command opens the help for a terminal line. */
export interface IosLookupPlan {
  /** What to search for; empty lists the commands of `mode`. */
  query: string;
  /** Mode to filter by, when the line names no command we know. */
  mode?: IosMode;
  /** The text the look-up read, and the mode its prompt shows. */
  context: string;
  contextMode?: IosMode;
  /** Whether a command typed from the help should first clear what is typed at the prompt. */
  clearLine: boolean;
}

/**
 * What Look Up IOS Command reads: the selection when there is one, otherwise the line the cursor
 * is on. The prompt on the cursor line tells the mode even when only a word is selected.
 */
export function planIosLookup(cursorLine: string, selection = ''): IosLookupPlan {
  const sel = selection.split('\n').map((s) => s.trim()).find(Boolean) ?? '';
  const line = parseIosLine(cursorLine);
  const picked = sel ? parseIosLine(sel) : line;
  const mode = picked.mode ?? line.mode;
  const query = `${picked.negated ? 'no ' : ''}${picked.command}`.trim();
  const found = query ? lookupIos(query).matches.length > 0 : false;
  return {
    // A command we know, or a selected word: search for it. Otherwise list what the mode offers.
    query: found || sel ? query : '',
    mode: found ? undefined : mode,
    context: (sel || cursorLine).trim(),
    contextMode: mode,
    // Typing over the cursor line's command replaces it, so nothing is typed twice.
    clearLine: !sel && !!line.prompt && !!line.command,
  };
}

// ---------- searching ----------

function fold(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

export type IosResult = { kind: 'command'; command: IosCommand; score: number } | { kind: 'task'; task: IosTask; score: number };

/**
 * Searches commands and tasks. Every word must match somewhere; command keywords count most.
 * A query that spells out a command, even shortened ("sh ip int br"), puts that command first.
 * `translate` gives the interface language's text, searched as well as the English.
 */
export function searchIos(query: string, translate: (s: string) => string = (s) => s, mode?: IosMode): IosResult[] {
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const score = (fields: [string, number][]): number => {
    let total = 0;
    for (const term of terms) {
      let best = 0;
      for (const [text, weight] of fields) {
        const t = fold(text);
        const at = t.indexOf(term);
        if (at < 0) continue;
        best = Math.max(best, weight * (at === 0 || /[^\p{L}\p{N}]/u.test(t[at - 1]) ? 2 : 1));
      }
      if (!best) return 0;
      total += best;
    }
    return total;
  };
  const looked = lookupIos(query);
  const spelled = new Map(looked.matches.map((c, i) => [c.id, 100 - i]));
  // A command typed out ("sh ip int br") shows that command and the ones it begins, not every
  // command that happens to contain "sh" and "ip".
  const typedCommand = terms.length > 1 && looked.matches.length > 0;
  const continues = new Set(looked.partial.map((c) => c.id));
  const results: IosResult[] = [];
  for (const c of IOS_COMMANDS) {
    if (mode && !modeFits(c.mode, mode)) continue;
    if (typedCommand && !spelled.has(c.id) && !continues.has(c.id)) continue;
    const s = (spelled.get(c.id) ?? 0) + score([
      [c.cmd, 5], [c.args, 1], [c.keywords ?? '', 3], [c.category, 2], [translate(c.category), 2],
      [c.text, 1], [translate(c.text), 1],
    ]);
    if (s) results.push({ kind: 'command', command: c, score: s });
  }
  if (!mode && !typedCommand) {
    for (const t of IOS_TASKS) {
      const s = score([[t.title, 5], [translate(t.title), 5], [t.keywords ?? '', 3], [t.text, 1], [translate(t.text), 1], [t.steps.join(' '), 1]]);
      if (s) results.push({ kind: 'task', task: t, score: s + 2 });
    }
  }
  return results.sort((a, b) => b.score - a.score);
}

export function iosModeLabel(mode: IosMode): string {
  return IOS_MODES.find((m) => m.id === mode)!.label;
}

/** The command as you would type it, with what to fill in. */
export function iosSyntax(c: IosCommand): string {
  return c.args ? `${c.cmd} ${c.args}` : c.cmd;
}

/** Every English string the reference shows, for the translation catalogs and their test. */
export function iosTexts(): string[] {
  return [
    ...IOS_MODES.map((m) => m.label), ...IOS_CATEGORIES,
    ...IOS_COMMANDS.map((c) => c.text), ...IOS_TASKS.flatMap((t) => [t.title, t.text]),
  ];
}

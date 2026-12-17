# Packet Tracer sessions

Key’s Gate can open the command line of a device inside Cisco Packet Tracer (version 8.x or 9.x)
in a normal tab. Packet Tracer still runs the device; Key’s Gate types into its terminal line and
shows what it writes back, so what you type also appears in Packet Tracer’s own CLI window. This
is useful when you can’t run real or virtual routers and switches.

## Pair once

Packet Tracer only talks to applications it has been told about.

1. In Key’s Gate, open **Tools > Packet Tracer > Pair with Packet Tracer…** and click
   **Make the Pairing File**. Key’s Gate creates a random key, keeps it encrypted with the
   system keychain (like saved passwords), and uses Packet Tracer’s own `meta` tool to make
   `KeysGate.pta`. The plain-text description it hands to `meta` is deleted straight away.
2. In Packet Tracer, open **Extensions > IPC > Configure Apps**, click **Add**, pick
   `KeysGate.pta`, and allow what it asks for: reading the network and using device command lines.

Make the file again (and add it again) if you reinstall Packet Tracer or move to another computer.

## Open a device

With Packet Tracer running and your network open:

- **Tools > Packet Tracer > Open a Packet Tracer Device…** lists the routers, switches,
  firewalls and PCs. Click one to open it in a tab, optionally saving it as a session.
- Or make a session with protocol **Packet Tracer** and the device name (the **List Devices**
  button fills the list). Host 127.0.0.1 and port 39000 are Packet Tracer’s defaults.
- Or type `pt:R1` in the connect bar.

Routers, switches and firewalls open their IOS command line; PCs, servers and laptops open their
command prompt. The Cisco IOS help extension reads these tabs like any other terminal.

## Notes

- Keys are sent one by one, as Packet Tracer’s own console receives them. Letters, digits,
  Enter, Tab, Backspace, Ctrl keys and the arrow keys work; other keys (Home, Delete, function
  keys) are ignored. Characters outside ASCII are sent as `?`.
- Break sends Ctrl+Shift+6, the IOS escape key.
- If the tab shows nothing after connecting, press Enter.
- The connection uses Packet Tracer’s IPC protocol (PTMP) over TCP. It is written from the
  published protocol description; no Packet Tracer code is included.

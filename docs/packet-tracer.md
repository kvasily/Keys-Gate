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

Key’s Gate looks for Packet Tracer by itself: on Windows, any folder with “Packet Tracer” in its
name in Program Files; on macOS, any app with “Packet Tracer” in its name in `/Applications` or
`~/Applications` (also one or two folders down, as the installer puts it in a “Cisco Packet Tracer
9.0.1” folder) or anywhere Spotlight knows about. Inside, it searches the whole install for the
`meta` tool (on macOS it is `Contents/extensions/meta`). If it still isn't found, click
**Locate Packet Tracer…** and pick the app or its folder; the place is remembered.

Make the file again (and add it again) if you reinstall Packet Tracer or move to another computer.

## Open a device

With Packet Tracer running and your network open:

- Once paired, the **Packet Tracer** panel opens beside the terminals by itself when Packet
  Tracer starts answering. It lists the routers, switches, firewalls, wireless devices and PCs,
  grouped by kind, and reads the list again every few seconds. Click a device to open its
  command line in a tab, or to switch to its tab when it is open already (a filled dot marks a
  connected tab). **Tools > Packet Tracer > Packet Tracer Devices** shows or hides the panel; if
  you close it, it doesn't pop up again by itself until the next start.
- The session manager gets a **Packet Tracer** folder (open at first) with a session for every
  router, switch and PC in the network open now. It follows the network: new devices are added,
  renamed ones follow, and devices you delete in Packet Tracer drop out. Settings you change on
  those sessions are kept; move a session out of the folder to keep it whatever the network.
- Or make a session with protocol **Packet Tracer** and the device name (the **List Devices**
  button fills the list). Host 127.0.0.1 and port 39000 are Packet Tracer’s defaults.
- Or type `pt:R1` in the connect bar.

## Renaming devices

Device names (the names on the Packet Tracer canvas, not the IOS `hostname`) stay the same in
both places:

- Rename a device in Packet Tracer and, within a few seconds, its tabs here take the new name,
  and so do saved sessions for it. Saved sessions remember Packet Tracer’s id for the device, so
  they also find it after a rename made while Key’s Gate was closed. An open tab keeps working.
- Rename it here with the pencil button in the panel (or F2 on a row), **Rename Tab** on its
  tab, or **Rename** on its saved session in the session manager (when the session is named
  after the device), and Key’s Gate renames it in Packet Tracer too. Packet Tracer has to be
  running for that.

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

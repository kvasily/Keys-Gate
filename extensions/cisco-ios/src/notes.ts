// Notes linked to the Cisco IOS extension (Notes panel): a configuration note is typed into the
// router or switch in front in configuration mode, and can be saved to the startup configuration;
// a commands note is a list of EXEC commands typed one after another, like a small playbook.
// Pure, so testable.
import type { IosMode } from './iosHelp';

export const CONFIG_TEMPLATE = `! Lines to add to the running configuration, as you would type them
! in configuration mode. Lines starting with ! are comments and are not sent.
hostname R1
!
interface GigabitEthernet0/1
 description Uplink
 no shutdown
`;

export const COMMANDS_TEMPLATE = `! Commands typed one after another at the # prompt.
! Lines starting with ! are comments and are not sent.
show ip interface brief
show vlan brief
`;

/** The lines to send: comments ("!" lines), blank lines and a leading "configure terminal" or trailing "end" left out. */
export function noteConfigLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '' && !l.trim().startsWith('!'));
  while (lines.length && /^\s*conf(i(g(u(r(e)?)?)?)?)?(\s+t(e(r(m(i(n(a(l)?)?)?)?)?)?)?)?\s*$/i.test(lines[0])) lines.shift();
  while (lines.length && /^\s*end\s*$/i.test(lines[lines.length - 1])) lines.pop();
  return lines;
}

/** The EXEC commands of a commands note. */
export function noteCommandLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('!'));
}

export const SAVE_LINES = ['copy running-config startup-config', ''];

export type NotePlan = { ok: true; lines: string[] } | { ok: false; error: string };

/** Checks the prompt the device shows. */
function needPrivileged(mode: IosMode | undefined): string | null {
  if (!mode) return 'No Cisco IOS prompt at the cursor. Press Enter on the device so its prompt shows, then try again.';
  if (mode === 'user') return 'This needs privileged EXEC mode (the # prompt). Type enable, then try again.';
  return null;
}

/**
 * What to type to apply a configuration note: into configuration mode (leaving any mode it is in
 * first), the note's lines, back to EXEC, and on `save` the copy to the startup configuration.
 * An empty line answers the "Destination filename" question with its default.
 */
export function applyConfigPlan(mode: IosMode | undefined, text: string, save: boolean): NotePlan {
  const err = needPrivileged(mode);
  if (err) return { ok: false, error: err };
  const body = noteConfigLines(text);
  if (!body.length) return { ok: false, error: 'The note has no configuration lines to send (lines starting with ! are comments).' };
  return { ok: true, lines: [...(mode === 'exec' ? [] : ['end']), 'configure terminal', ...body, 'end', ...(save ? SAVE_LINES : [])] };
}

/** What to type to save the running configuration as the startup configuration. */
export function savePlan(mode: IosMode | undefined): NotePlan {
  const err = needPrivileged(mode);
  if (err) return { ok: false, error: err };
  return { ok: true, lines: [...(mode === 'exec' ? [] : ['end']), ...SAVE_LINES] };
}

/** What to type to run a commands note. Commands run in the mode the device is in. */
export function commandsPlan(mode: IosMode | undefined, text: string): NotePlan {
  if (!mode) return { ok: false, error: 'No Cisco IOS prompt at the cursor. Press Enter on the device so its prompt shows, then try again.' };
  const lines = noteCommandLines(text);
  if (!lines.length) return { ok: false, error: 'The note has no commands to send (lines starting with ! are comments).' };
  return { ok: true, lines };
}

/** Text of the running configuration for a note, from the blocks show running-config gave. */
export function configNoteText(blocks: { head: string; body: string[] }[], device: string, when: string): string {
  return [`! Running configuration of ${device}, read ${when}`, ...blocks.flatMap((b) => [b.head, ...b.body])].join('\n') + '\n';
}

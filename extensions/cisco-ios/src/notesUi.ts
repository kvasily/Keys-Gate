// The Cisco IOS kinds of note in the Notes panel (app API 5): "Cisco IOS configuration" and
// "Cisco IOS commands". Their buttons type the note into the router or switch in front, a line at a
// time (waiting for the device after each, so nothing is lost on a slow console), after showing
// every line; and read the running configuration into a note.
import type { ExtensionHost, NoteView, TerminalView } from '../../../src/shared/extensionApi';
import { confirmTyping, noteMessage } from '../../shared/confirmTyping';
import { parseIosLine } from './iosHelp';
import { COMMANDS_TEMPLATE, CONFIG_TEMPLATE, applyConfigPlan, commandsPlan, configNoteText, savePlan, type NotePlan } from './notes';
import { RunConfigCapture, readConfig } from './runConfig';

/** After a line, the device is taken to be done when it is quiet this long... */
const SETTLE_MS = 350;
/** ...or after this long at most. */
const LINE_MAX_MS = 8000;
const READ_QUIET_MS = 15000;

/** Types lines one at a time, waiting for the device's answer to each; answers --More-- with Space. */
async function typeLines(t: TerminalView, lines: string[]): Promise<boolean> {
  let last = Date.now();
  const off = t.onOutput((text) => {
    last = Date.now();
    if (text.includes('--More--')) t.send(' ');
  });
  try {
    for (const line of lines) {
      const sentAt = Date.now();
      if (!t.send(`${line}\r`)) return false;
      await new Promise<void>((resolve) => {
        const tick = () => {
          const now = Date.now();
          if ((last > sentAt && now - last >= SETTLE_MS) || now - sentAt >= LINE_MAX_MS) resolve();
          else setTimeout(tick, 60);
        };
        setTimeout(tick, 60);
      });
    }
    return true;
  } finally {
    off();
  }
}

export function registerCiscoNotes(host: ExtensionHost): void {
  const { tr } = host;
  const terminal = async (): Promise<TerminalView | null> => {
    const t = host.activeTerminal();
    if (t?.connected) return t;
    await noteMessage(host, 'No Device', tr('Connect to the router or switch in a terminal tab in front first, then try again.'));
    return null;
  };

  const run = async (plan: (t: TerminalView) => NotePlan, title: string, ok: string, warn?: string) => {
    const t = await terminal();
    if (!t) return;
    const p = plan(t);
    if (!p.ok) { await noteMessage(host, title, tr(p.error)); return; }
    if (!(await confirmTyping(host, { title, target: t.title, intro: 'These lines will be typed, one at a time, into', lines: p.lines, ok, warn }))) return;
    if (!(await typeLines(t, p.lines))) await noteMessage(host, title, tr('The terminal did not take the text: it may be locked or disconnected.'));
    else t.focus();
  };

  const mode = (t: TerminalView) => parseIosLine(t.cursorLine()).mode;

  host.addNoteKind({
    id: 'config',
    label: 'Cisco IOS configuration',
    description: 'Apply types the lines in configuration mode on the router or switch in front, then returns to the # prompt. Save also copies the running configuration to the startup configuration, so it is kept after a restart. Lines starting with ! are not sent.',
    template: CONFIG_TEMPLATE,
    actions: [
      {
        id: 'apply', label: 'Apply to Running Config', description: 'Types the note in configuration mode on the device in front. The change takes effect at once but is lost on restart until saved.',
        run: (note) => run((t) => applyConfigPlan(mode(t), note.text, false), tr('Apply to Running Config'), tr('Apply')),
      },
      {
        id: 'apply-save', label: 'Apply and Save to Startup Config', description: 'Applies the note, then saves the running configuration as the startup configuration.',
        run: (note) => run((t) => applyConfigPlan(mode(t), note.text, true), tr('Apply and Save to Startup Config'), tr('Apply and Save'), tr('Saving replaces the startup configuration with everything that is running now, not only these lines.')),
      },
      {
        id: 'save', label: 'Save Running to Startup', description: 'Copies the running configuration to the startup configuration (copy running-config startup-config), without sending the note.',
        run: (note) => run((t) => savePlan(mode(t)), tr('Save Running to Startup'), tr('Save'), tr('Saving replaces the startup configuration with everything that is running now, not only these lines.')),
      },
      {
        id: 'read', label: 'Replace with Running Config', writesNote: true, description: 'Runs show running-config on the device in front and puts the configuration in this note, in place of its text.',
        run: (note) => readInto(note),
      },
    ],
  });

  host.addNoteKind({
    id: 'commands',
    label: 'Cisco IOS commands',
    description: 'Run types each line on the device in front, one after another, waiting for the answer to each. Lines starting with ! are not sent.',
    template: COMMANDS_TEMPLATE,
    actions: [
      {
        id: 'run', label: 'Run on Device', description: 'Types each command on the router or switch in front, one after another.',
        run: (note) => run((t) => commandsPlan(mode(t), note.text), tr('Run on Device'), tr('Run')),
      },
    ],
  });

  /** Reads the running configuration of the device in front into the note. */
  async function readInto(note: NoteView): Promise<void> {
    const title = tr('Replace with Running Config');
    if (note.readOnly) { await noteMessage(host, title, tr('The note is read-only.')); return; }
    const t = await terminal();
    if (!t) return;
    const line = parseIosLine(t.cursorLine());
    const p = savePlan(line.mode); // same prompt checks: needs #
    if (!p.ok) { await noteMessage(host, title, tr(p.error)); return; }
    if (note.text.trim() && !(await confirmTyping(host, { title, target: t.title, intro: 'The note\'s text will be replaced with the running configuration of', lines: ['show running-config'], ok: tr('Replace') }))) return;
    const command = line.mode === 'exec' ? 'show running-config' : 'do show running-config';
    const cap = new RunConfigCapture();
    const text = await new Promise<string | null>((resolve) => {
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const finish = (ok: boolean) => { off(); clearTimeout(quiet); resolve(ok ? 'done' : null); };
      const arm = () => { clearTimeout(quiet); quiet = setTimeout(() => finish(cap.lines().length > 2), READ_QUIET_MS); };
      const off = t.onOutput((chunk) => {
        arm();
        const r = cap.add(chunk);
        if (r.more) t.send(' ');
        if (r.done) finish(true);
      });
      arm();
      if (!t.send(`\x15${command}\r`)) finish(false);
    });
    if (!text) { await noteMessage(host, title, tr('No configuration came back. Check that the terminal shows the device prompt, then try again.')); return; }
    const read = readConfig(cap.lines());
    if (read.error) { await noteMessage(host, title, tr('The device answered: {error}').replace('{error}', read.error)); return; }
    if (!read.blocks.length) { await noteMessage(host, title, tr('No configuration came back. Check that the terminal shows the device prompt, then try again.')); return; }
    const device = line.prompt?.replace(/(\(.*\))?[>#]$/, '') || t.title;
    const when = new Date().toLocaleString(host.language);
    if (!note.setText(configNoteText(read.blocks, device, when))) await noteMessage(host, title, tr('The note is read-only.'));
  }
}

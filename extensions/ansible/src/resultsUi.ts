// The "Results" view: what happened in a run, read from the terminal as it runs (or from the
// screen afterwards): a line per host, the failures with Ansible's message and a hint, warnings,
// and each task's result per host.
import type { ExtensionHost, TerminalView } from '../../../src/shared/extensionApi';
import { HINTS, RunReader, emptySummary, hostTotals, readRun, type HostStatus, type RunSummary } from './results';

export interface ResultsActions {
  /** Puts these hosts in the Playbooks view's Hosts box and opens it. */
  retry(hosts: string[]): void;
}

export interface ResultsView {
  /** Starts reading what the terminal prints from now on. */
  watch(t: TerminalView, label: string): void;
  /** Reads the lines on the screen of the terminal in front. */
  readScreen(): void;
  render(): void;
}

const WATCH_MS = 60 * 60 * 1000;
const STATUS_LABEL: Record<HostStatus, string> = { ok: 'ok', changed: 'changed', skipped: 'skipped', failed: 'failed', unreachable: 'unreachable', ignored: 'failed, ignored', rescued: 'rescued' };

export function resultsView(host: ExtensionHost, area: HTMLElement, actions: ResultsActions): ResultsView {
  const { h, tr } = host;
  let summary: RunSummary = emptySummary();
  let status = '';
  let source = '';
  let stop: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;

  const unwatch = () => {
    stop?.();
    stop = null;
    clearTimeout(timer);
  };

  const later = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; render(); });
  };

  function render() {
    const totals = hostTotals(summary);
    const empty = !totals.length && !summary.error && !summary.tasks.length && !summary.warnings.length;
    const readBtn = h('button', { type: 'button', class: 'btn', title: 'Reads the Ansible output on the screen of the terminal in front' }, 'Read From Screen');
    readBtn.addEventListener('click', () => view.readScreen());
    const stopBtn = stop ? h('button', { type: 'button', class: 'btn', title: 'Stops following the terminal' }, 'Stop Following') : null;
    stopBtn?.addEventListener('click', () => { unwatch(); status = 'Stopped following the terminal.'; render(); });
    const clearBtn = h('button', { type: 'button', class: 'btn' }, 'Clear');
    clearBtn.addEventListener('click', () => { unwatch(); summary = emptySummary(); status = ''; source = ''; render(); });

    const bad = totals.filter((t) => t.failed || t.unreachable).map((t) => t.host);
    const retry = bad.length ? h('button', { type: 'button', class: 'btn', title: 'Puts the hosts that failed in the Hosts box of the Playbooks view, to run again on them only' }, 'Run Again on Failed Hosts') : null;
    retry?.addEventListener('click', () => actions.retry(bad));

    const num = (n: number, cls: string) => h('td', { class: n ? cls : 'muted' }, String(n));
    const table = totals.length
      ? h('table', { class: 'ans-recap' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Host'), h('th', {}, 'ok'), h('th', {}, 'changed'), h('th', {}, 'failed'), h('th', {}, 'unreachable'), h('th', {}, 'skipped'))),
        h('tbody', {}, ...totals.map((t) => h('tr', { class: t.failed || t.unreachable ? 'ans-row-bad' : 'ans-row-good' },
          h('td', { 'data-no-i18n': true }, t.host), num(t.ok, 'ans-good'), num(t.changed, 'ans-changed'), num(t.failed, 'ans-bad'), num(t.unreachable, 'ans-bad'), num(t.skipped, 'muted')))))
      : null;

    const verdict = totals.length && summary.finished
      ? h('p', { class: bad.length ? 'ans-verdict ans-bad' : 'ans-verdict ans-good' },
        bad.length ? tr('Some hosts failed. Their messages are below.') : summary.recap.length && totals.every((t) => !t.changed) ? tr('Every host was already as asked: nothing changed.') : tr('Finished on every host with no failures.'))
      : null;

    const error = summary.error
      ? h('div', { class: 'ans-fail' },
        h('div', { class: 'ans-failhead' }, 'Ansible stopped before running anything'),
        h('pre', { class: 'ans-msg', 'data-no-i18n': true }, summary.error),
        h('p', { class: 'small' }, /yaml|syntax|mapping|indentation|line \d+/i.test(summary.error) ? HINTS.syntax : /no hosts|host pattern|inventory/i.test(summary.error) ? HINTS.noHosts : /could not be found|was not found|No such file/i.test(summary.error) ? HINTS.noFile : ''))
      : null;

    const failures = summary.failures.map((f) => h('div', { class: 'ans-fail' },
      h('div', { class: 'ans-failhead' }, h('code', { 'data-no-i18n': true }, f.host), ' ', f.unreachable ? tr('could not be reached') : tr('failed'), f.task ? h('span', { class: 'muted' }, ` · ${tr('task')} `) : null, f.task ? h('span', { 'data-no-i18n': true }, f.task) : null),
      f.msg ? h('pre', { class: 'ans-msg', 'data-no-i18n': true }, f.msg) : null,
      f.hint ? h('p', { class: 'small ans-hint' }, f.hint) : null));

    const warnings = summary.warnings.length
      ? h('details', { class: 'ans-warnings' }, h('summary', {}, `${tr('Warnings')} (${summary.warnings.length})`), ...summary.warnings.map((w) => h('p', { class: 'small', 'data-no-i18n': true }, w)))
      : null;

    const tasks = summary.tasks.filter((t) => t.name || t.results.length);
    const taskList = tasks.length
      ? h('details', { class: 'ans-tasks', open: tasks.length <= 8 },
        h('summary', {}, `${tr('Tasks')} (${tasks.length})`),
        ...tasks.map((t) => h('div', { class: 'ans-task' },
          h('div', { class: 'ans-taskname' }, t.handler ? h('span', { class: 'ans-tag' }, 'handler') : null, t.handler ? ' ' : '', h('span', { 'data-no-i18n': true }, t.name || '—')),
          h('div', { class: 'ans-chips' }, ...t.results.map((r) => h('span', { class: `ans-chip ans-s-${r.status}`, title: r.msg ?? '' },
            h('span', { 'data-no-i18n': true }, r.item ? `${r.host} (${r.item})` : r.host), ' ', tr(STATUS_LABEL[r.status])))))))
      : null;

    const parts: (HTMLElement | null)[] = [
      h('div', { class: 'ans-row' }, readBtn, stopBtn, clearBtn, retry),
      status ? h('p', { class: 'muted small' }, tr(status), source ? ' ' : '', source ? h('span', { 'data-no-i18n': true }, source) : null) : null,
      empty ? h('p', { class: 'muted' }, stop ? 'Waiting for Ansible output…' : 'Run a playbook or a module from this panel, or press Read From Screen after running one yourself, to see what happened on each host.') : null,
      verdict, table, error, ...failures, warnings, taskList,
    ];
    area.replaceChildren(...parts.filter((p): p is HTMLElement => !!p));
  }

  const view: ResultsView = {
    watch(t, label) {
      unwatch();
      const reader = new RunReader();
      summary = reader.summary;
      status = 'Following the terminal:';
      source = label;
      let done = false;
      stop = t.onOutput((chunk) => {
        if (reader.feed(chunk)) {
          summary = reader.summary;
          // Stop a moment after the recap or an error, once the rest of it has arrived.
          if (summary.finished && !done) {
            done = true;
            clearTimeout(timer);
            timer = setTimeout(() => { reader.flush(); summary = reader.summary; unwatch(); status = 'Finished:'; render(); }, 1500);
          }
          later();
        }
      });
      timer = setTimeout(() => { unwatch(); status = 'Stopped following the terminal.'; render(); }, WATCH_MS);
      render();
    },
    readScreen() {
      const t = host.activeTerminal();
      if (!t) { status = 'Open a terminal first.'; source = ''; render(); return; }
      unwatch();
      summary = readRun(t.screenLines());
      status = 'Read from the screen of';
      source = t.title;
      render();
    },
    render,
  };
  render();
  return view;
}

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ANSIBLE_COMMANDS, ANSIBLE_MODULES, ANSIBLE_TASKS, ansibleHelpTexts, linuxHelpPack, searchAnsible } from '../extensions/ansible/src/ansibleHelp';
import { addHosts, groupNameProblem, hostsFromSessions, inventoryIni, inventoryProblems, loadInventory, type Inventory } from '../extensions/ansible/src/inventory';
import { TEMPLATES, adhocCommand, checkPlaybook, freeName, playbookCommand, playbookFile, shQuote, writeFileLines } from '../extensions/ansible/src/playbooks';
import { HINTS, LINE_NOTES, RunReader, cleanLine, explainAnsibleLine, hintFor, hostTotals, readRun, resultTexts } from '../extensions/ansible/src/results';
import { locales } from '../extensions/ansible/src/locales';
import manifest from '../extensions/ansible/manifest.json';
import { addLinuxHelp, explainCommandLine, linuxCategories, searchLinux, LINUX_COMMANDS } from '../extensions/linux/src/linuxHelp';
import { addScreenReader, explainScreen } from '../extensions/linux/src/explain';
import { EXTENSION_API_VERSION, SharedTopics, parseExtension } from '../src/shared/extensions';
import { hasTranslation } from '../src/shared/i18n';

const jaCat = locales.ja;

describe('Ansible: inventory', () => {
  const inv: Inventory = {
    groups: [
      { name: 'web', hosts: [{ name: 'web01', address: '10.0.0.5', user: 'alice' }, { name: 'web02', address: '10.0.0.6', port: 2222 }], vars: 'ansible_python_interpreter=/usr/bin/python3\n# a comment\n' },
      { name: 'db', hosts: [{ name: 'db1' }], vars: '' },
    ],
  };

  it('writes an INI inventory', () => {
    expect(inventoryIni(inv)).toBe([
      '# Written by the Ansible extension of Key’s Gate.',
      '', '[web]', 'web01 ansible_host=10.0.0.5 ansible_user=alice', 'web02 ansible_host=10.0.0.6 ansible_port=2222',
      '', '[web:vars]', 'ansible_python_interpreter=/usr/bin/python3',
      '', '[db]', 'db1', '',
    ].join('\n'));
    expect(inventoryProblems(inv)).toEqual([]);
  });

  it('checks group and host names and variable lines', () => {
    expect(groupNameProblem('web-servers', inv)).toMatch(/no spaces or dashes/);
    expect(groupNameProblem('all', inv)).toMatch(/taken/);
    expect(groupNameProblem('web', inv)).toMatch(/already/);
    expect(groupNameProblem('web', inv, inv.groups[0])).toBeNull();
    const bad = loadInventory({ groups: [{ name: 'x y', hosts: [{ name: 'a b' }], vars: 'oops' }] });
    expect(inventoryProblems(bad).map((p) => p.value)).toEqual(['x y', 'a b', 'oops']);
    expect(inventoryProblems({ groups: [] })[0].text).toMatch(/no hosts/);
  });

  it('makes hosts from saved SSH sessions, without passwords', () => {
    const found = hostsFromSessions([
      { name: 'Web 01', protocol: 'ssh2', host: '10.0.0.5', port: 22, username: 'alice' },
      { name: 'Web 01', protocol: 'ssh2', host: '10.0.0.7', port: 2200, username: '' },
      { name: 'switch', protocol: 'telnet', host: '10.0.0.9', port: 23, username: '' },
    ]);
    expect(found.map((f) => f.host)).toEqual([
      { name: 'web-01', address: '10.0.0.5', user: 'alice' },
      { name: 'web-01-2', address: '10.0.0.7', port: 2200 },
    ]);
    const g = { name: 'web', hosts: [{ name: 'web-01' }], vars: '' };
    expect(addHosts(g, found.map((f) => f.host))).toBe(1);
  });

  it('reads stored data back and drops what is malformed', () => {
    expect(loadInventory({ groups: [{ name: 'a', hosts: [{ name: 'h', port: 99999 }, 5], vars: 3 }, null] })).toEqual({ groups: [{ name: 'a', hosts: [{ name: 'h', address: undefined, user: undefined, port: undefined }], vars: '' }] });
    expect(loadInventory('nonsense')).toEqual({ groups: [] });
  });
});

describe('Ansible: playbooks and the lines typed into the terminal', () => {
  it('has templates without mistakes', () => {
    for (const t of TEMPLATES) expect(checkPlaybook(t.text).filter((p) => p.bad), t.name).toEqual([]);
  });

  it('finds common YAML mistakes', () => {
    const r = checkPlaybook('- hosts: all\n  tasks:\n\t- name: x\n    debug:\n      msg: {{ foo }}\n');
    expect(r.map((p) => [p.line, p.bad])).toEqual([[3, true], [5, true]]);
    expect(checkPlaybook('- name: x\n  tasks: []\n').some((p) => /hosts:/.test(p.text))).toBe(true);
    expect(checkPlaybook('- hosts:\n  tasks: []').some((p) => p.line === 1 && p.bad)).toBe(true);
    expect(checkPlaybook('   ')[0].text).toMatch(/empty/);
    expect(checkPlaybook('- hosts: all\n   tasks: []').find((p) => p.line === 2)?.bad).toBe(false);
  });

  it('builds the commands', () => {
    expect(playbookCommand('site.yml', { inventory: 'inventory.ini', check: true, diff: true, limit: 'web,db', askBecome: true, verbosity: 2, tags: 'nginx' }))
      .toBe('ansible-playbook -i inventory.ini --limit web,db --check --diff -K -vv site.yml --tags nginx');
    expect(playbookCommand('my site.yml', { inventory: 'hosts', extraVars: 'version=1.2 env=prod' }))
      .toBe("ansible-playbook -i hosts -e 'version=1.2 env=prod' 'my site.yml'");
    expect(adhocCommand({ pattern: 'web', module: 'apt', args: 'name=htop state=present', become: true, askBecome: true, inventory: 'inventory.ini' }))
      .toBe("ansible web -i inventory.ini -K -b -m apt -a 'name=htop state=present'");
    expect(adhocCommand({ pattern: '', module: '', inventory: '' })).toBe('ansible all -i inventory.ini -m ping');
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
    expect(shQuote('~/my ansible')).toBe("~/'my ansible'");
    expect(adhocCommand({ pattern: 'all', module: 'setup', inventory: null })).toBe('ansible all -m setup');
    expect(adhocCommand({ pattern: 'all', module: 'ping', inventory: 'web01,10.0.0.5:2222,', user: 'ops' })).toBe('ansible all -i web01,10.0.0.5:2222, -u ops -m ping');
    expect(playbookFile('Web Server.YML')).toBe('web-server.yml');
    expect(playbookFile('../../etc/passwd')).toBe('etc-passwd.yml');
    expect(freeName('ping', ['ping', 'ping-2'])).toBe('ping-3');
  });

  it('writes files with a here-document, or base64 when typing would trip the shell', () => {
    const lines = writeFileLines('site.yml', '- hosts: all\n  tasks: []\n', 1);
    expect(lines).toEqual(["cat > site.yml <<'KG_END_1'", '- hosts: all', '  tasks: []', 'KG_END_1']);
    // The end word never occurs in the text.
    expect(writeFileLines('a', 'KG_END_1\n', 1)[0]).toBe("cat > a <<'KG_END_2'");
    const b = writeFileLines('x.yml', 'msg: "hi!"\n\tx: é\n', 5);
    expect(b[0]).toBe("base64 -d > x.yml <<'KG_END_5'");
    expect(Buffer.from(b.slice(1, -1).join(''), 'base64').toString('utf8')).toBe('msg: "hi!"\n\tx: é\n');
  });
});

describe('Ansible: reading a run', () => {
  const run = [
    '\x1b[0;32mPLAY [Install and start a web server] ****************************\x1b[0m',
    '',
    'TASK [Gathering Facts] *********************************************',
    'ok: [web01]',
    'fatal: [web02]: UNREACHABLE! => {"changed": false, "msg": "Failed to connect to the host via ssh: ssh: connect to host 10.0.0.6 port 22: Connection timed out", "unreachable": true}',
    '',
    'TASK [Install nginx] ***********************************************',
    'fatal: [web01]: FAILED! => {"changed": false, "msg": "Missing sudo password"}',
    '',
    'TASK [Show it] *****************************************************',
    'ok: [db1] => {',
    '    "msg": "hello"',
    '}',
    'changed: [db1] => (item=nginx)',
    'failed: [db1] (item=ngnix) => {"changed": false, "item": "ngnix", "msg": "No package matching \'ngnix\' is available"}',
    '...ignoring',
    '[WARNING]: Platform linux on host db1 is using the discovered Python interpreter',
    '',
    'PLAY RECAP *********************************************************',
    'db1                        : ok=3    changed=1    unreachable=0    failed=0    skipped=0    rescued=0    ignored=1',
    'web01                      : ok=1    changed=0    unreachable=0    failed=1    skipped=0    rescued=0    ignored=0',
    'web02                      : ok=0    changed=0    unreachable=1    failed=0    skipped=0    rescued=0    ignored=0',
  ];

  it('reads plays, tasks, failures with hints, and the recap', () => {
    const s = readRun(run);
    expect(s.plays).toEqual(['Install and start a web server']);
    expect(s.tasks.map((t) => t.name)).toEqual(['Gathering Facts', 'Install nginx', 'Show it']);
    expect(s.tasks[2].results.map((r) => [r.host, r.status, r.item, r.msg])).toEqual([['db1', 'ok', undefined, 'hello'], ['db1', 'changed', 'nginx', undefined], ['db1', 'ignored', 'ngnix', "No package matching 'ngnix' is available"]]);
    expect(s.failures.map((f) => [f.host, f.task, f.unreachable, f.hint])).toEqual([
      ['web02', 'Gathering Facts', true, HINTS.timeout],
      ['web01', 'Install nginx', false, HINTS.becomePass],
    ]);
    expect(s.recap.map((r) => [r.host, r.failed, r.unreachable])).toEqual([['db1', 0, 0], ['web01', 1, 0], ['web02', 0, 1]]);
    expect(s.warnings).toHaveLength(1);
    expect(s.finished).toBe(true);
  });

  it('reads output in pieces, as the terminal sends it', () => {
    const r = new RunReader();
    const text = run.join('\r\n');
    for (let i = 0; i < text.length; i += 37) r.feed(text.slice(i, i + 37));
    r.flush();
    expect(r.summary.failures).toHaveLength(2);
    expect(r.summary.recap).toHaveLength(3);
    expect(hostTotals(r.summary).map((t) => t.host)).toEqual(['db1', 'web01', 'web02']);
  });

  it('reads ad-hoc output and errors', () => {
    const s = readRun([
      'web01 | SUCCESS => {', '    "changed": false,', '    "ping": "pong"', '}',
      'web02 | UNREACHABLE! => {', '    "changed": false,', '    "msg": "Failed to connect to the host via ssh: Permission denied (publickey,password).",', '    "unreachable": true', '}',
      'db1 | CHANGED | rc=0 >>', ' 10:00:01 up 3 days',
    ]);
    expect(s.adhoc.map((r) => [r.host, r.status])).toEqual([['web01', 'ok'], ['web02', 'unreachable'], ['db1', 'changed']]);
    expect(s.failures[0]).toMatchObject({ host: 'web02', hint: HINTS.sshKey });
    expect(hostTotals(s).find((t) => t.host === 'web02')?.unreachable).toBe(1);
    expect(readRun(['ERROR! the playbook: site.yml could not be found']).error).toMatch(/could not be found/);
    // ansible-core 2.19 and later: "[ERROR]:" for early errors, and before each failed task.
    expect(readRun(['[ERROR]: the playbook: site.yml could not be found']).error).toMatch(/could not be found/);
    const late = readRun(["[ERROR]: Task failed: Unable to execute ssh command line on a controller: [Errno 2] No such file or directory: b'ssh'", 'web01 | FAILED! => {"changed": false, "msg": "Task failed: Unable to execute ssh command line on a controller"}']);
    expect(late.error).toBeUndefined();
    expect(late.failures[0].hint).toBe(HINTS.noSsh);
  });

  it('knows an ad-hoc run is over when the prompt comes back', () => {
    const r = new RunReader();
    r.feed('web01 | SUCCESS => {\r\n    "ping": "pong"\r\n}\r\n');
    expect(r.summary.finished).toBe(false);
    r.feed('alice@ctl:~/ansible$ ');
    expect(r.summary.finished).toBe(true);
  });

  it('gives hints for the usual failures', () => {
    expect(hintFor('Host key verification failed.')).toBe(HINTS.hostKey);
    expect(hintFor("'nginx_port' is undefined")).toBe(HINTS.undefinedVar);
    expect(hintFor('/bin/sh: 1: /usr/bin/python3: not found')).toBe(HINTS.python);
    expect(hintFor('python3-apt must be installed to use check mode.')).toBe(HINTS.missingDep);
    expect(hintFor('something else')).toBeUndefined();
    expect(cleanLine('\x1b[0;31mfatal\x1b[0m: x\r')).toBe('fatal: x');
    expect(cleanLine('50%\r100%')).toBe('100%');
  });

  it('explains single lines for the Linux extension', () => {
    expect(explainAnsibleLine('ok: [web01]')).toMatchObject({ tone: 'good', note: LINE_NOTES.ok });
    expect(explainAnsibleLine('web01  : ok=1 changed=0 unreachable=0 failed=1 skipped=0')).toMatchObject({ tone: 'bad', note: LINE_NOTES.recapBad });
    expect(explainAnsibleLine('[WARNING]: provided hosts list is empty, only localhost is available')).toMatchObject({ note: LINE_NOTES.noHosts });
    expect(explainAnsibleLine('total 48')).toBeNull();
  });
});

describe('Ansible: help, and sharing it with the Linux extension', () => {
  it('has unique entries and searches them', () => {
    expect(new Set(ANSIBLE_COMMANDS.map((c) => c.cmd)).size).toBe(ANSIBLE_COMMANDS.length);
    expect(new Set(ANSIBLE_MODULES.map((m) => m.name)).size).toBe(ANSIBLE_MODULES.length);
    expect(new Set(ANSIBLE_TASKS.map((t) => t.id)).size).toBe(ANSIBLE_TASKS.length);
    const first = searchAnsible('copy')[0];
    expect(first.kind === 'module' && first.module.name).toBe('copy');
    expect(searchAnsible('vault').some((r) => r.kind === 'task')).toBe(true);
    expect(searchAnsible('暗号化', (s) => jaCat[s] ?? s).some((r) => r.kind === 'command' && r.command.cmd === 'ansible-vault')).toBe(true);
  });

  it('adds Ansible to the Linux reference, whose look-up then explains Ansible lines', () => {
    const before = LINUX_COMMANDS.length;
    expect(addLinuxHelp(linuxHelpPack())).toBe(ANSIBLE_COMMANDS.length + ANSIBLE_TASKS.length);
    expect(addLinuxHelp(linuxHelpPack())).toBe(0);
    expect(LINUX_COMMANDS.length).toBe(before + ANSIBLE_COMMANDS.length);
    expect(linuxCategories().at(-1)).toBe('Ansible');
    for (const c of ANSIBLE_COMMANDS) {
      const run = explainCommandLine(c.example!).map((x) => x.command?.cmd);
      expect(run, c.example).toContain(c.cmd);
    }
    const [pb] = explainCommandLine('alice@ctl:~/ansible$ ansible-playbook -i inventory.ini site.yml -CD --limit web');
    expect(pb.options.map((o) => [o.typed, !!o.option])).toEqual([['-i', true], ['-C', true], ['-D', true], ['--limit', true]]);
    expect(explainCommandLine('ansible-galaxy collection install community.general')[0].options[0].option?.flag).toBe('install');
    expect(searchLinux('vault').some((r) => r.kind === 'task' && r.task.id === 'ansible-vault-secret')).toBe(true);
    // Malformed packs from another extension are ignored.
    expect(addLinuxHelp({ category: 'X', commands: [{ cmd: 'ls', text: 'dup' }, { cmd: 5 }], tasks: [{ id: 'z' }] })).toBe(0);
    expect(addLinuxHelp(null)).toBe(0);
  });

  it('adds its line reader to the Linux On Screen view', () => {
    expect(addScreenReader({ explainLine: explainAnsibleLine })).toBe(true);
    expect(addScreenReader({ nope: 1 })).toBe(false);
    const r = explainScreen(['alice@ctl:~/ansible$ ansible all -m ping', 'web01 | SUCCESS => {', 'fatal: [web02]: FAILED! => {"msg": "x"}']);
    expect(r.lines[0].command?.cmd).toBe('ansible');
    expect(r.lines[1]).toMatchObject({ tone: 'good', note: LINE_NOTES.adhocOk });
    expect(r.lines[2]).toMatchObject({ tone: 'bad', kind: 'error', note: LINE_NOTES.fatal });
  });

  it('shares values between extensions whatever order they load in', () => {
    const t = new SharedTopics();
    const got: unknown[] = [];
    t.share('linux.help', 1, 'ansible');
    t.listen('linux.help', (v, from) => got.push([v, from]));
    t.share('linux.help', 2, 'other');
    t.listen('linux.help', () => { throw new Error('a broken listener'); });
    t.share('other', 3, 'x');
    expect(got).toEqual([[1, 'ansible'], [2, 'other']]);
  });
});

describe('Ansible extension: package and translations', () => {
  it('has a valid manifest for this app, whose text is translated', () => {
    expect(manifest.apiVersion).toBeLessThanOrEqual(EXTENSION_API_VERSION);
    const r = parseExtension(JSON.stringify({ format: 1, manifest, script: 'void 0' }));
    expect(r.ok).toBe(true);
    const texts = [manifest.name, manifest.description, manifest.menuLabel, ...manifest.commands.flatMap((c) => [c.label, c.description])];
    expect(texts.filter((t) => jaCat[t] === undefined)).toEqual([]);
  });

  it('has a Japanese translation for everything the reference and results show', () => {
    expect(ansibleHelpTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
    expect(resultTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
    expect(TEMPLATES.map((t) => t.title).filter((t) => jaCat[t] === undefined)).toEqual([]);
  });

  it('has Japanese for the text its views show', () => {
    const files = ['index.ts', 'inventoryUi.ts', 'playbookUi.ts', 'planUi.ts', 'runPlan.ts', 'controlNode.ts', 'resultsUi.ts', 'helpUi.ts', 'inventory.ts', 'playbooks.ts', 'state.ts'];
    const src = files.map((f) => readFileSync(join(__dirname, '../extensions/ansible/src', f), 'utf8')).join('\n');
    const shown = [...src.matchAll(/(?:\}, |title: |placeholder: |tr\(|text: |status = |field\(host, |checkBox\(host, |copyButton\(host, |return )'((?:[^'\\]|\\.)*[a-z](?:[^'\\]|\\.)*)'/g)]
      .map((m) => m[1].replace(/\\'/g, "'"))
      .filter((t) => /^[A-Z]/.test(t) && !/^[A-Z_]+$/.test(t));
    expect(shown.length).toBeGreaterThan(60);
    const key = (t: string) => t.replace(/(:|\.\.\.|…)$/, '');
    expect([...new Set(shown)].filter((t) => jaCat[t] === undefined && jaCat[key(t)] === undefined && !hasTranslation('ja', t) && !hasTranslation('ja', key(t)))).toEqual([]);
  });
});

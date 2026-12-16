import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LINUX_COMMANDS, LINUX_TASKS, explainCommandLine, linuxTexts, parsePrompt, parsePromptHeader, searchLinux, splitCommands } from '../extensions/linux/src/linuxHelp';
import { NOTES, explainScreen, explainTexts, modeAtCursor, splitSpans } from '../extensions/linux/src/explain';
import { locales } from '../extensions/linux/src/locales';
import manifest from '../extensions/linux/manifest.json';
import { parseExtension } from '../src/shared/extensions';
import { hasTranslation } from '../src/shared/i18n';

const jaCat = locales.ja;
const tj = (s: string) => jaCat[s] ?? s;

describe('Linux help: reading a command line', () => {
  it('reads common prompts', () => {
    expect(parsePrompt('alice@web01:~/site$ ls -l')).toMatchObject({ user: 'alice', host: 'web01', path: '~/site', sigil: '$', rest: 'ls -l' });
    expect(parsePrompt('root@web01:/etc# ')).toMatchObject({ user: 'root', sigil: '#' });
    expect(parsePrompt('[alice@db1 ~]$ df -h')).toMatchObject({ user: 'alice', host: 'db1', path: '~', rest: 'df -h' });
    expect(parsePrompt('(venv) alice@laptop ~/app % python')).toMatchObject({ env: 'venv', host: 'laptop', sigil: '%' });
    expect(parsePrompt('bash-5.1$ echo hi')).toMatchObject({ sigil: '$', rest: 'echo hi' });
    expect(parsePrompt('R1(config)#')).toBeNull();
    expect(parsePrompt('Router>')).toBeNull();
    expect(parsePrompt('total 48')).toBeNull();
  });

  it('splits pipes, lists and quotes', () => {
    expect(splitCommands('ps aux | grep "my app" && echo ok; ls')).toEqual([['ps', 'aux'], ['grep', 'my app'], ['echo', 'ok'], ['ls']]);
    expect(splitCommands('echo a\\ b # comment')).toEqual([['echo', 'a b']]);
  });

  it('explains bundled flags, sudo and sub-commands', () => {
    const [ls] = explainCommandLine('sudo ls -lah /root');
    expect(ls.wrappers).toEqual(['sudo']);
    expect(ls.command?.cmd).toBe('ls');
    expect(ls.options.map((o) => [o.typed, !!o.option])).toEqual([['-l', true], ['-a', true], ['-h', true]]);
    const [tar] = explainCommandLine('tar -xzvf site.tar.gz -C /tmp');
    expect(tar.options.map((o) => o.typed)).toEqual(['-x', '-z', '-v', '-f', '-C']);
    expect(tar.options.every((o) => o.option)).toBe(true);
    expect(explainCommandLine('sudo systemctl restart nginx')[0].command?.cmd).toBe('systemctl restart');
    expect(explainCommandLine('ip a')[0].command?.cmd).toBe('ip addr');
    expect(explainCommandLine('sudo apt-get install -y curl')[0].command?.cmd).toBe('apt install');
    const [ps, grep] = explainCommandLine('alice@web:~$ ps aux | grep -v grep');
    expect(ps.options[0]).toMatchObject({ typed: 'aux' });
    expect(ps.options[0].option).toBeDefined();
    expect(grep.options[0].option?.flag).toBe('-v, --invert-match');
    expect(explainCommandLine('chmod 600 ~/.ssh/id_ed25519')[0].options[0].option?.flag).toBe('600');
    expect(explainCommandLine('rsync --delete -n a b')[0].options.map((o) => o.option?.flag)).toEqual(['--delete', '-n, --dry-run']);
    expect(explainCommandLine('LANG=C sudo -u postgres psql')[0]).toMatchObject({ wrappers: ['sudo'], name: 'psql', command: undefined });
  });
});

describe('Linux help: reference and search', () => {
  it('finds a typed command line first, and tasks by topic in English and Japanese', () => {
    expect((searchLinux('tar -czf x.tgz dir')[0] as { command: { cmd: string } }).command.cmd).toBe('tar');
    expect(searchLinux('firewall').some((r) => r.kind === 'task' && r.task.id === 'open-port')).toBe(true);
    expect(searchLinux('ファイアウォール', tj).some((r) => r.kind === 'command' && r.command.cmd === 'ufw')).toBe(true);
    expect(searchLinux('quit vim').some((r) => r.kind === 'task' && r.task.id === 'quit-vim')).toBe(true);
  });

  it('has unique commands with examples that run them', () => {
    const names = LINUX_COMMANDS.map((c) => c.cmd);
    expect(new Set(names).size).toBe(names.length);
    for (const c of LINUX_COMMANDS) {
      if (!c.example) continue;
      const run = explainCommandLine(c.example).map((x) => x.command?.cmd);
      const wrapped = explainCommandLine(c.example).flatMap((x) => x.wrappers);
      expect([...run, ...wrapped], c.example).toContain(c.cmd);
    }
    expect(LINUX_COMMANDS.length).toBeGreaterThan(120);
    expect(new Set(LINUX_TASKS.map((t) => t.id)).size).toBe(LINUX_TASKS.length);
  });

  it('has a Japanese translation for everything it shows', () => {
    expect(linuxTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
    expect(explainTexts().filter((t) => jaCat[t] === undefined)).toEqual([]);
  });
});

describe('Linux help: What Am I Looking At?', () => {
  it('says who and where you are', () => {
    const r = explainScreen(['Last login: Mon Dec 14 09:12:01 2026 from 10.0.0.9', 'alice@web01:~$ cd /etc', 'alice@web01:/etc$ ']);
    expect(r).toMatchObject({ mode: 'user', user: 'alice', host: 'web01', path: '/etc' });
    expect(r.lines[0].note).toBe(NOTES.lastLogin);
    expect(r.lines[1].command?.cmd).toBe('cd');
    expect(explainScreen(['root@web01:~# ']).mode).toBe('root');
  });

  it('explains errors', () => {
    const r = explainScreen([
      'alice@web01:~$ sl', 'sl: command not found',
      'alice@web01:~$ cat /etc/shadow', 'cat: /etc/shadow: Permission denied',
      'alice@web01:~$ ls nofile', "ls: cannot access 'nofile': No such file or directory",
      'alice is not in the sudoers file.  This incident will be reported.',
      'ssh: connect to host 10.0.0.5 port 22: Connection refused',
      'E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1234 (unattended-upgr)',
    ]);
    const notes = r.lines.filter((l) => l.kind === 'error').map((l) => l.note);
    expect(notes).toEqual([NOTES.notFound, NOTES.denied, NOTES.noSuchFile, NOTES.notSudoer, NOTES.refused, NOTES.locked]);
    expect(r.lines.filter((l) => l.kind === 'error').every((l) => l.tone === 'bad')).toBe(true);
  });

  it('reads file listings and flags risky permissions', () => {
    const r = explainScreen([
      'total 12',
      'drwxr-xr-x  2 alice alice 4096 Dec 14 09:00 docs',
      '-rw-r--r--  1 alice alice  220 Jan  6  2026 .bash_logout',
      'lrwxrwxrwx  1 root  root     7 Dec  1 10:00 bin -> usr/bin',
      '-rw-rw-rw-  1 alice alice   10 Dec 14 09:00 open.txt',
      '-rwsr-xr-x  1 root  root  68208 Nov 29 12:00 passwd',
    ]);
    expect(r.lines.map((l) => l.note)).toEqual([NOTES.lsTotal, NOTES.lsDir, NOTES.lsFile, NOTES.lsLink, NOTES.lsWorldWritable, NOTES.lsSetuid]);
    expect(splitSpans(r.lines[1].text, r.lines[1].spans).find((p) => p.cls === 'path')?.text).toBe('docs');
  });

  it('colors disks by how full they are, and services by state', () => {
    const r = explainScreen([
      'Filesystem      Size  Used Avail Use% Mounted on',
      '/dev/sda1        50G   20G   28G  42% /',
      '/dev/sdb1       100G   80G   20G  80% /data',
      'tmpfs           1.0G  1.0G     0 100% /run/user/1000',
      '● nginx.service - A high performance web server',
      '     Loaded: loaded (/lib/systemd/system/nginx.service; enabled; vendor preset: enabled)',
      '     Active: failed (Result: exit-code) since Mon 2026-12-14 09:00:00 UTC; 1min ago',
    ]);
    expect(r.lines.slice(1, 4).map((l) => l.tone)).toEqual(['good', 'warn', 'bad']);
    expect(r.lines[6]).toMatchObject({ tone: 'bad', note: NOTES.svcFailed });
    expect(explainScreen(['     Active: active (running) since Mon']).lines[0].tone).toBe('good');
  });

  it('reads network output', () => {
    const r = explainScreen([
      '1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN',
      '2: eth0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500 qdisc fq_codel state UP',
      '    inet 10.0.0.12/24 brd 10.0.0.255 scope global eth0',
      '3: eth1: <BROADCAST,MULTICAST> mtu 1500 qdisc noop state DOWN',
      'default via 10.0.0.1 dev eth0 proto dhcp',
      '64 bytes from 1.1.1.1: icmp_seq=1 ttl=57 time=11.2 ms',
      '4 packets transmitted, 0 received, 100% packet loss, time 3060ms',
      'tcp   LISTEN 0      128          0.0.0.0:22        0.0.0.0:*    users:(("sshd",pid=812,fd=3))',
    ]);
    expect(r.lines.map((l) => l.note)).toEqual([NOTES.ifLoopback, NOTES.ifUp, NOTES.ifInet, NOTES.ifDown, NOTES.routeDefault, NOTES.pingReply, NOTES.pingLoss, NOTES.listening]);
    expect(r.lines[6].tone).toBe('bad');
  });

  it('knows when you are in an editor, a pager or at a password prompt', () => {
    expect(explainScreen(['line one', '~', '~', '~', '-- INSERT --']).mode).toBe('vim');
    expect(explainScreen(['  GNU nano 7.2   /etc/hosts', '127.0.0.1 localhost', '^G Help  ^O Write Out  ^W Where Is  ^X Exit']).mode).toBe('nano');
    expect(explainScreen(['some text', '(END)']).mode).toBe('pager');
    expect(explainScreen(['alice@web01:~$ sudo apt update', '[sudo] password for alice: ']).mode).toBe('password');
    expect(modeAtCursor('root@web01:~# ', [])).toBe('root');
    expect(modeAtCursor('-- INSERT --', ['x', '~', '~', '~', '-- INSERT --'])).toBe('vim');
    expect(modeAtCursor('R1(config)#', ['R1(config)#'])).toBeUndefined();
  });
});

describe('Linux help: two-line prompts (Git Bash, MSYS2, conda)', () => {
  // As Git Bash with conda draws it: a blank line, "(base)", the title line, then "$".
  const gitBash = ['(base) ', 'Vasily@PCDESK UCRT64 ~', '$ man', 'bash: man: command not found', '(base) ', 'Vasily@PCDESK UCRT64 ~', '$ ls', ' Desktop/   Downloads/', '(base) ', 'Vasily@PCDESK UCRT64 ~', '$ '];

  it('reads the title line of the prompt', () => {
    expect(parsePromptHeader('alice@PC MINGW64 ~/src/app (main)')).toEqual({ user: 'alice', host: 'PC', system: 'MINGW64', path: '~/src/app', branch: 'main' });
    expect(parsePromptHeader('Vasily@PCDESK UCRT64 /c/Program Files')).toMatchObject({ system: 'UCRT64', path: '/c/Program Files' });
    expect(parsePromptHeader('bob@box ~')).toMatchObject({ user: 'bob', host: 'box', path: '~', system: undefined });
    expect(parsePromptHeader('see alice@example.com for help')).toBeNull();
    expect(parsePrompt('$ ls -la')).toMatchObject({ sigil: '$', rest: 'ls -la' });
    expect(parsePrompt('# a comment in a file')).toBeNull();
  });

  it('finds the shell, who and where from a Git Bash screen', () => {
    const r = explainScreen(gitBash);
    expect(r).toMatchObject({ mode: 'user', user: 'Vasily', host: 'PCDESK', path: '~', system: 'UCRT64', env: 'base', promptLine: 10 });
    expect(r.lines.map((l) => l.kind).slice(0, 4)).toEqual(['prompt', 'prompt', 'prompt', 'error']);
    expect(r.lines[0].note).toBe(NOTES.promptEnv);
    expect(r.lines[1].note).toBe(NOTES.promptHeaderMsys);
    expect(r.lines[1].spans.map((s) => s.cls)).toEqual(['user', 'host', 'value', 'path']);
    expect(r.lines[2].command?.cmd).toBe('man');
    expect(r.lines[3].note).toBe(NOTES.notFoundMsys); // not apt advice on Windows
    expect(r.lines[10].note).toBe(NOTES.promptSigil);
  });

  it('reads a root two-line prompt, and leaves # lines without a title line alone', () => {
    const r = explainScreen(['root@web01 ~', '# ls']);
    expect(r.mode).toBe('root');
    expect(r.lines[1].spans[0].cls).toBe('root');
    expect(explainScreen(['# a comment']).mode).toBeUndefined();
  });

  it('gives no badge for an ordinary two-line prompt', () => {
    expect(modeAtCursor('$ ', gitBash)).toBe('user');
  });
});

describe('Linux extension: package', () => {
  it('has a valid manifest whose text is translated', () => {
    const r = parseExtension(JSON.stringify({ format: 1, manifest, script: 'void 0' }));
    expect(r.ok).toBe(true);
    const texts = [manifest.name, manifest.description, manifest.menuLabel, ...manifest.commands.flatMap((c) => [c.label, c.description])];
    expect(texts.filter((t) => jaCat[t] === undefined)).toEqual([]);
  });

  it('has Japanese for the text its dialogs show', () => {
    const src = ['helpUi.ts', 'explainUi.ts', 'index.ts'].map((f) => readFileSync(join(__dirname, '../extensions/linux/src', f), 'utf8')).join('\n');
    const shown = [...src.matchAll(/(?:\}, |title: |placeholder: |tr\()'((?:[^'\\]|\\.)*[a-z](?:[^'\\]|\\.)*)'/g)].map((m) => m[1].replace(/\\'/g, "'"))
      .filter((t) => /[A-Za-z]/.test(t[0]));
    expect(shown.length).toBeGreaterThan(15);
    const key = (t: string) => t.replace(/(:|\.\.\.)$/, '');
    expect(shown.filter((t) => jaCat[t] === undefined && jaCat[key(t)] === undefined && !hasTranslation('ja', key(t)))).toEqual([]);
  });
});

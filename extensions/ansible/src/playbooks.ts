// Playbooks the Ansible panel keeps: starting points, simple checks for the mistakes people make
// most often in YAML, and the shell lines that write the files on the control node and run them.
// Pure, so testable.

export interface Playbook {
  name: string;
  text: string;
}

export interface PlaybookTemplate {
  /** Shown in the New menu (translated). */
  title: string;
  /** Playbook name and file name to start with. */
  name: string;
  text: string;
}

export const TEMPLATES: PlaybookTemplate[] = [
  {
    title: 'Check that every host answers', name: 'ping',
    text: `---
- name: Check that every host answers
  hosts: all
  gather_facts: false
  tasks:
    - name: Log in and run Python
      ansible.builtin.ping:
`,
  },
  {
    title: 'Show information about each host', name: 'facts',
    text: `---
- name: Show information about each host
  hosts: all
  tasks:
    - name: System, address and memory
      ansible.builtin.debug:
        msg: >-
          {{ ansible_facts['distribution'] }} {{ ansible_facts['distribution_version'] }},
          {{ ansible_facts['default_ipv4']['address'] | default('no address') }},
          {{ ansible_facts['memtotal_mb'] }} MB memory
`,
  },
  {
    title: 'Update all packages', name: 'update',
    text: `---
- name: Update all packages
  hosts: all
  become: true
  tasks:
    - name: Update packages (Debian and Ubuntu)
      ansible.builtin.apt:
        update_cache: true
        upgrade: dist
      when: ansible_facts['os_family'] == "Debian"

    - name: Update packages (Fedora and RHEL)
      ansible.builtin.dnf:
        name: "*"
        state: latest
      when: ansible_facts['os_family'] == "RedHat"

    - name: See if a restart is needed (Debian and Ubuntu)
      ansible.builtin.stat:
        path: /var/run/reboot-required
      register: reboot_needed

    - name: Say so
      ansible.builtin.debug:
        msg: "This host needs a restart."
      when: reboot_needed.stat.exists | default(false)
`,
  },
  {
    title: 'Install and start a web server', name: 'webserver',
    text: `---
- name: Install and start a web server
  hosts: all
  become: true
  tasks:
    - name: Install nginx
      ansible.builtin.package:
        name: nginx
        state: present

    - name: Put a home page in place
      ansible.builtin.copy:
        content: "Hello from {{ inventory_hostname }}\\n"
        dest: /var/www/html/index.html
        mode: "0644"
      notify: Restart nginx

    - name: Start nginx now and after a reboot
      ansible.builtin.service:
        name: nginx
        state: started
        enabled: true

  handlers:
    - name: Restart nginx
      ansible.builtin.service:
        name: nginx
        state: restarted
`,
  },
  {
    title: 'Add a user who can use sudo', name: 'admin-user',
    text: `---
- name: Add a user who can use sudo
  hosts: all
  become: true
  vars:
    new_user: alice
    admin_group: "{{ 'sudo' if ansible_facts['os_family'] == 'Debian' else 'wheel' }}"
  tasks:
    - name: Make the account
      ansible.builtin.user:
        name: "{{ new_user }}"
        groups: "{{ admin_group }}"
        append: true
        shell: /bin/bash
`,
  },
  {
    title: 'Empty playbook', name: 'playbook',
    text: `---
- name: Describe what this play does
  hosts: all
  become: false
  tasks:
    - name: Describe what this task does
      ansible.builtin.debug:
        msg: "Hello from {{ inventory_hostname }}"
`,
  },
];

/** A name made safe for a file name, without the .yml. */
export function playbookFile(name: string): string {
  const base = name.trim().toLowerCase().replace(/\.ya?ml$/, '').replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60);
  return `${base || 'playbook'}.yml`;
}

/** A name not used yet: "ping", then "ping-2" and so on. */
export function freeName(name: string, taken: string[]): string {
  if (!taken.includes(name)) return name;
  for (let i = 2; ; i++) if (!taken.includes(`${name}-${i}`)) return `${name}-${i}`;
}

export interface PlaybookProblem {
  /** 1-based line, when the problem is on one line. */
  line?: number;
  /** A fixed English sentence, translated for display. */
  text: string;
  bad: boolean;
}

/**
 * The mistakes that trip people up most, found without a full YAML parser: tabs, a missing
 * hosts line, a value that starts with {{ without quotes, and "name:" lines with nothing to do.
 */
export function checkPlaybook(text: string): PlaybookProblem[] {
  const out: PlaybookProblem[] = [];
  if (!text.trim()) return [{ text: 'The playbook is empty.', bad: true }];
  const lines = text.split(/\r?\n/);
  lines.forEach((l, i) => {
    if (/^\s*\t|^\t/.test(l) || /^ *\t/.test(l)) out.push({ line: i + 1, text: 'Tabs are not allowed for indenting YAML: use spaces.', bad: true });
    if (/^\s*(-\s+)?[\w.]+:\s+\{\{/.test(l)) out.push({ line: i + 1, text: 'A value that starts with {{ must be in quotes, such as "{{ name }}".', bad: true });
    if (/^\s*-\s*hosts\s*:\s*$|^\s*hosts\s*:\s*$/.test(l)) out.push({ line: i + 1, text: 'hosts: needs a value, such as all or a group name.', bad: true });
    const indent = /^( *)\S/.exec(l)?.[1].length ?? 0;
    if (indent % 2 === 1 && !/^\s*#/.test(l)) out.push({ line: i + 1, text: 'This line is indented by an odd number of spaces. Lines at the same level must line up exactly.', bad: false });
  });
  if (!lines.some((l) => /^\s*(-\s+)?hosts\s*:/.test(l)) && !lines.some((l) => /import_playbook/.test(l))) {
    out.push({ text: 'No play has a hosts: line saying which hosts it runs on.', bad: true });
  }
  if (!/^\s*(-\s+)?(tasks|roles|handlers|import_playbook|pre_tasks|post_tasks)\s*:/m.test(text)) {
    out.push({ text: 'There are no tasks: or roles: here, so the play would do nothing.', bad: false });
  }
  return out;
}

// ---------- shell lines ----------

/** Quotes a word for a POSIX shell, leaving plain words alone. A leading ~/ stays outside the quotes. */
export function shQuote(s: string): string {
  if (/^[\w@%+=:,./-]+$/.test(s)) return s;
  if (s.startsWith('~/')) return `~/${shQuote(s.slice(2))}`;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export interface RunOptions {
  /**
   * The inventory for -i: a file, or hosts separated by commas. Empty means inventory.ini; null
   * leaves -i out, for when $ANSIBLE_INVENTORY names it.
   */
  inventory: string | null;
  /** -u: the SSH user, for hosts given on the command line. */
  user?: string;
  limit?: string;
  tags?: string;
  check?: boolean;
  diff?: boolean;
  /** -K: ask for the sudo password. */
  askBecome?: boolean;
  /** -J: ask for the vault password. */
  askVault?: boolean;
  /** 0 to 4: the number of v's. */
  verbosity?: number;
  extraVars?: string;
}

function common(o: RunOptions): string[] {
  const a: string[] = o.inventory === null ? [] : ['-i', shQuote(o.inventory || 'inventory.ini')];
  if (o.user?.trim()) a.push('-u', shQuote(o.user.trim()));
  if (o.limit?.trim()) a.push('--limit', shQuote(o.limit.trim()));
  if (o.extraVars?.trim()) a.push('-e', shQuote(o.extraVars.trim()));
  if (o.check) a.push('--check');
  if (o.diff) a.push('--diff');
  if (o.askBecome) a.push('-K');
  if (o.askVault) a.push('--ask-vault-pass');
  const v = Math.max(0, Math.min(4, Math.round(o.verbosity ?? 0)));
  if (v) a.push(`-${'v'.repeat(v)}`);
  return a;
}

/** The ansible-playbook line for a playbook file. */
export function playbookCommand(file: string, o: RunOptions): string {
  const a = ['ansible-playbook', ...common(o), shQuote(file)];
  if (o.tags?.trim()) a.push('--tags', shQuote(o.tags.trim()));
  return a.join(' ');
}

/** The ansible-playbook line that only checks the playbook for mistakes. */
export function syntaxCheckCommand(file: string, inventory: string | null): string {
  return ['ansible-playbook', ...(inventory === null ? [] : ['-i', shQuote(inventory || 'inventory.ini')]), shQuote(file), '--syntax-check'].join(' ');
}

export interface AdhocOptions extends RunOptions {
  pattern: string;
  module: string;
  args?: string;
  /** -b: run as root. */
  become?: boolean;
}

/** An ad-hoc ansible line: one module on the hosts that match. */
export function adhocCommand(o: AdhocOptions): string {
  const a = ['ansible', shQuote(o.pattern.trim() || 'all'), ...common(o), '-m', shQuote(o.module.trim() || 'ping')];
  if (o.args?.trim()) a.push('-a', shQuote(o.args.trim()));
  if (o.become) a.splice(a.indexOf('-m'), 0, '-b');
  return a.join(' ');
}

/** A number from the text, so the same file is always written with the same lines (the preview shows them). */
function textSeed(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) n = (n * 31 + text.charCodeAt(i)) % 46656;
  return n;
}

/** A here-document end word that does not occur in the text. */
export function heredocWord(text: string, seed = textSeed(text)): string {
  let n = seed % 46656;
  for (;;) {
    const w = `KG_END_${n.toString(36)}`;
    if (!text.includes(w)) return w;
    n++;
  }
}

/**
 * The lines that write `content` to `file` on the control node. Normally a here-document, so the
 * person can read what is typed. Tabs would set off the shell's completion while typing, and "!"
 * its history expansion, so text with those goes through base64 instead.
 */
export function writeFileLines(file: string, content: string, seed?: number): string[] {
  const text = content.endsWith('\n') ? content : `${content}\n`;
  if (/[\t!]/.test(text) || /[\x00-\x08\x0b-\x1f\x7f]/.test(text.replace(/\r?\n/g, ''))) {
    let bin = '';
    for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
    const b64 = btoa(bin);
    const word = heredocWord(b64, seed);
    return [`base64 -d > ${shQuote(file)} <<'${word}'`, ...(b64.match(/.{1,76}/g) ?? ['']), word];
  }
  const word = heredocWord(text, seed);
  return [`cat > ${shQuote(file)} <<'${word}'`, ...text.replace(/\n$/, '').split(/\r?\n/), word];
}

/** Reads stored playbooks back, dropping anything malformed. */
export function loadPlaybooks(raw: unknown): Playbook[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((p): p is Playbook => !!p && typeof (p as Playbook).name === 'string' && typeof (p as Playbook).text === 'string')
    .map((p) => ({ name: p.name, text: p.text }));
}

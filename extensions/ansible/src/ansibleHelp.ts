// Ansible help written for this app in our own words: the command-line tools with their common
// options, the modules people use most, and step-by-step tasks. The commands and tasks are also
// shared with the Linux extension (topic "linux.help"), so its Commands view covers Ansible when
// both are installed. Nothing here comes from Ansible itself. Pure, so it can be unit-tested.
// Japanese text is in jaAnsible.ts, keyed by the English.

/** The topic the commands are listed under, in this extension and in the Linux extension. */
export const ANSIBLE_CATEGORY = 'Ansible';

export interface AnsibleOption { flag: string; text: string }

/** A command-line tool, in the same shape the Linux extension's reference uses. */
export interface AnsibleCommand {
  cmd: string;
  args: string;
  text: string;
  example?: string;
  options?: AnsibleOption[];
  keywords?: string;
}

export interface AnsibleModule {
  /** Short name, as used with -m and in playbooks. */
  name: string;
  /** Full name, such as ansible.builtin.copy. */
  fqcn: string;
  text: string;
  /** Its most used settings. */
  params: AnsibleOption[];
  /** A task using it, as YAML. Never translated. */
  example: string;
  /** What to put after -a for a one-off run, if it makes sense ad hoc. Never translated. */
  adhoc?: string;
  keywords?: string;
}

export interface AnsibleTask {
  id: string;
  title: string;
  text: string;
  /** Lines as typed. Lines starting with # are comments. Never translated. */
  steps: string[];
  keywords?: string;
}

type Opt = [flag: string, text: string];
const opts = (list: Opt[]): AnsibleOption[] => list.map(([flag, text]) => ({ flag, text }));

const COMMON: Opt[] = [
  ['-i, --inventory <file>', 'The inventory: the file (or folder) that lists your hosts and groups.'],
  ['-l, --limit <pattern>', 'Only runs on the hosts or groups that match, such as web01 or web:!web03.'],
  ['-u, --user <name>', 'Logs in to the hosts as this user.'],
  ['-k, --ask-pass', 'Asks for the SSH password instead of using a key.'],
  ['-b, --become', 'Runs as root on the hosts (with sudo by default).'],
  ['-K, --ask-become-pass', 'Asks for the sudo password once and uses it on every host.'],
  ['-e, --extra-vars <vars>', 'Sets variables for this run: key=value pairs, JSON, or @file.yml.'],
  ['-C, --check', 'Check mode: reports what would change without changing anything.'],
  ['-D, --diff', 'Shows the lines that change in files and templates.'],
  ['-f, --forks <n>', 'How many hosts to work on at once (5 by default).'],
  ['-v, --verbose', 'Shows more detail. -vvv shows the SSH connection too, which helps when a host can\'t be reached.'],
  ['--list-hosts', 'Lists the hosts it would run on, and stops.'],
];

export const ANSIBLE_COMMANDS: AnsibleCommand[] = [
  {
    cmd: 'ansible', args: '<hosts> -m <module> [-a <arguments>] [options]',
    text: 'Runs one module on a group of hosts straight from the command line, without a playbook. Good for quick checks and one-off jobs. With no -m it runs a command.',
    example: 'ansible web -i inventory.ini -m ping',
    options: opts([
      ['-m, --module-name <module>', 'The module to run, such as ping, command, shell, apt or service.'],
      ['-a, --args <arguments>', 'What to give the module: the command to run, or key=value settings.'],
      ...COMMON,
      ['-o, --one-line', 'One line of output per host.'],
    ]),
    keywords: 'ad hoc adhoc one-off quick',
  },
  {
    cmd: 'ansible-playbook', args: '<playbook.yml> [options]',
    text: 'Runs a playbook: a YAML file of plays, each a list of tasks for a group of hosts. Shows each task as it runs and a recap per host at the end.',
    example: 'ansible-playbook -i inventory.ini site.yml --check --diff',
    options: opts([
      ...COMMON,
      ['-t, --tags <tags>', 'Only runs the tasks with these tags.'],
      ['--skip-tags <tags>', 'Runs everything except the tasks with these tags.'],
      ['--syntax-check', 'Only checks the playbook for mistakes, and runs nothing.'],
      ['--list-tasks', 'Lists the tasks it would run, and stops.'],
      ['--list-tags', 'Lists the tags in the playbook, and stops.'],
      ['--start-at-task <name>', 'Starts at the task with this name, skipping the ones before it.'],
      ['--step', 'Asks before each task whether to run it.'],
      ['-J, --ask-vault-pass', 'Asks for the vault password, for playbooks with encrypted files.'],
    ]),
    keywords: 'playbook run deploy yaml',
  },
  {
    cmd: 'ansible-inventory', args: '-i <inventory> [--graph | --list | --host <host>]',
    text: 'Shows how Ansible reads your inventory: which hosts are in which groups and what variables each gets. Use it to check an inventory before running anything.',
    example: 'ansible-inventory -i inventory.ini --graph',
    options: opts([
      ['-i, --inventory <file>', 'The inventory: the file (or folder) that lists your hosts and groups.'],
      ['--graph', 'Draws the groups and their hosts as a tree.'],
      ['--list', 'Prints every host and group with their variables, as JSON.'],
      ['--host <host>', 'Prints the variables of one host.'],
      ['-y, --yaml', 'Prints YAML instead of JSON.'],
      ['--vars', 'Adds the variables to --graph.'],
    ]),
    keywords: 'inventory hosts groups check',
  },
  {
    cmd: 'ansible-galaxy collection', args: 'install <name> | list',
    text: 'Installs collections: packs of extra modules, such as community.general or ansible.posix. Some modules in this help need one.',
    example: 'ansible-galaxy collection install community.general',
    options: opts([
      ['install', 'Installs a collection by name, or every one in a requirements file with -r.'],
      ['list', 'Lists the collections installed.'],
      ['-r <requirements.yml>', 'Installs everything a requirements file lists.'],
      ['--upgrade', 'Installs the newest version even when one is already there.'],
    ]),
    keywords: 'galaxy collection install modules community',
  },
  {
    cmd: 'ansible-galaxy role', args: 'init <name> | install <name>',
    text: 'Makes or installs roles: a folder layout that groups tasks, templates, files and defaults so a playbook can reuse them.',
    example: 'ansible-galaxy role init webserver',
    options: opts([
      ['init', 'Makes the folders of a new, empty role.'],
      ['install', 'Downloads a role by name.'],
      ['list', 'Lists the roles installed.'],
    ]),
    keywords: 'galaxy role reuse',
  },
  {
    cmd: 'ansible-vault', args: '<action> <file>',
    text: 'Encrypts files (or single values) that hold secrets such as passwords, so they can be kept with your playbooks. Playbooks read them with --ask-vault-pass.',
    example: 'ansible-vault create secrets.yml',
    options: opts([
      ['create', 'Makes a new encrypted file and opens it in your editor.'],
      ['edit', 'Opens an encrypted file in your editor, and encrypts it again when you save.'],
      ['view', 'Shows what is in an encrypted file.'],
      ['encrypt', 'Encrypts a file that is not encrypted yet.'],
      ['decrypt', 'Turns an encrypted file back into plain text.'],
      ['encrypt_string', 'Encrypts one value, to paste into a variables file.'],
      ['rekey', 'Changes the password of encrypted files.'],
    ]),
    keywords: 'secret password encrypt vault',
  },
  {
    cmd: 'ansible-doc', args: '[options] <module>',
    text: 'Shows the documentation of a module on your own computer: what it does, its settings and examples.',
    example: 'ansible-doc -s apt',
    options: opts([
      ['-l, --list', 'Lists every module installed.'],
      ['-s, --snippet', 'Shows a short task to copy, with each setting.'],
      ['-t, --type <type>', 'Documents something other than a module, such as a lookup or a filter.'],
    ]),
    keywords: 'documentation module help',
  },
  {
    cmd: 'ansible-config', args: '<action>',
    text: 'Shows Ansible\'s settings and which ansible.cfg file it uses.',
    example: 'ansible-config dump --only-changed',
    options: opts([
      ['dump', 'Prints every setting and its value.'],
      ['--only-changed', 'With dump: only the settings that are not the defaults.'],
      ['view', 'Prints the ansible.cfg file in use.'],
      ['init', 'Prints a full ansible.cfg to start from. --disabled comments everything out.'],
    ]),
    keywords: 'config cfg settings',
  },
  {
    cmd: 'ansible-lint', args: '[playbook.yml]',
    text: 'A separate tool that checks playbooks for mistakes and bad habits and says how to fix them. Install it with pipx install ansible-lint.',
    example: 'ansible-lint site.yml',
    keywords: 'lint check style',
  },
  {
    cmd: 'ansible-pull', args: '-U <repository> [playbook.yml]',
    text: 'Turns things around: each host downloads a playbook from a Git repository and runs it on itself, for example from cron.',
    example: 'ansible-pull -U https://example.com/ops.git local.yml',
    options: opts([
      ['-U, --url <repository>', 'The Git repository to download.'],
      ['-C, --checkout <branch>', 'The branch or tag to use.'],
    ]),
    keywords: 'pull git cron',
  },
];

export const ANSIBLE_MODULES: AnsibleModule[] = [
  { name: 'ping', fqcn: 'ansible.builtin.ping', text: 'Checks that Ansible can log in to a host and run Python there. It answers "pong"; it is not a network ping.', params: [],
    example: '- name: Check the host answers\n  ansible.builtin.ping:', keywords: 'test connection reach' },
  { name: 'command', fqcn: 'ansible.builtin.command', text: 'Runs a program on the host. No shell, so pipes, > and $VARIABLES don\'t work; use shell for those.',
    params: opts([['cmd', 'The command to run.'], ['chdir', 'The folder to run it in.'], ['creates', 'Skips the task if this file already exists.']]),
    example: '- name: Show how long the host has been up\n  ansible.builtin.command: uptime\n  changed_when: false', adhoc: 'uptime', keywords: 'run program' },
  { name: 'shell', fqcn: 'ansible.builtin.shell', text: 'Runs a command through the shell on the host, so pipes, redirection and variables work.',
    params: opts([['cmd', 'The command to run.'], ['chdir', 'The folder to run it in.'], ['creates', 'Skips the task if this file already exists.']]),
    example: '- name: Count the users who can log in\n  ansible.builtin.shell: grep -c "/bin/bash" /etc/passwd\n  changed_when: false', adhoc: 'df -h / | tail -1', keywords: 'pipe run script' },
  { name: 'setup', fqcn: 'ansible.builtin.setup', text: 'Collects facts about the host: system, addresses, disks, memory and more. Playbooks do this first by themselves ("Gathering Facts").',
    params: opts([['filter', 'Only the facts whose names match, such as ansible_distribution*.']]),
    example: '- name: Collect facts again\n  ansible.builtin.setup:', adhoc: 'filter=ansible_distribution*', keywords: 'facts gather information' },
  { name: 'debug', fqcn: 'ansible.builtin.debug', text: 'Prints a message or a variable while the playbook runs. Handy to see what a value really is.',
    params: opts([['msg', 'The message to print.'], ['var', 'A variable to print.']]),
    example: '- name: Show the address\n  ansible.builtin.debug:\n    msg: "{{ inventory_hostname }} is {{ ansible_facts[\'default_ipv4\'][\'address\'] }}"', keywords: 'print show variable' },
  { name: 'copy', fqcn: 'ansible.builtin.copy', text: 'Copies a file from your computer to the hosts, or writes the given text into a file there.',
    params: opts([['src', 'The file on your computer (next to the playbook).'], ['dest', 'Where it goes on the host.'], ['content', 'Text to write instead of a file.'], ['owner, group, mode', 'Who owns the file and its permissions, such as \'0644\'.'], ['backup', 'Keeps a copy of the old file.']]),
    example: '- name: Put the message of the day in place\n  ansible.builtin.copy:\n    content: "Managed by Ansible\\n"\n    dest: /etc/motd\n    mode: "0644"', adhoc: 'src=./motd dest=/etc/motd mode=0644', keywords: 'file upload put' },
  { name: 'template', fqcn: 'ansible.builtin.template', text: 'Like copy, but fills in {{ variables }} in the file first, so each host can get its own version. Templates usually end in .j2.',
    params: opts([['src', 'The template on your computer.'], ['dest', 'Where it goes on the host.'], ['owner, group, mode', 'Who owns the file and its permissions, such as \'0644\'.'], ['validate', 'A command that checks the new file before it replaces the old one; %s is the file.']]),
    example: '- name: Write the site settings\n  ansible.builtin.template:\n    src: site.conf.j2\n    dest: /etc/nginx/conf.d/site.conf\n  notify: Restart nginx', keywords: 'jinja config file variables' },
  { name: 'file', fqcn: 'ansible.builtin.file', text: 'Makes folders, links and empty files, removes them, or sets their owner and permissions.',
    params: opts([['path', 'The file or folder.'], ['state', 'directory, file, link, touch or absent (removes it).'], ['owner, group, mode', 'Who owns the file and its permissions, such as \'0644\'.'], ['recurse', 'With a folder: also applies to everything inside.']]),
    example: '- name: Make the app folder\n  ansible.builtin.file:\n    path: /opt/app\n    state: directory\n    owner: www-data\n    mode: "0755"', adhoc: 'path=/opt/app state=directory', keywords: 'folder directory permissions delete' },
  { name: 'lineinfile', fqcn: 'ansible.builtin.lineinfile', text: 'Makes sure one line is in a file (or not), replacing the line that matches a pattern. Good for a single setting.',
    params: opts([['path', 'The file to change.'], ['regexp', 'A pattern for the line to replace.'], ['line', 'The line that should be there.'], ['state', 'present, or absent to remove matching lines.']]),
    example: '- name: Turn off SSH password logins\n  ansible.builtin.lineinfile:\n    path: /etc/ssh/sshd_config\n    regexp: "^#?PasswordAuthentication"\n    line: "PasswordAuthentication no"\n  notify: Restart ssh', keywords: 'edit line setting config' },
  { name: 'blockinfile', fqcn: 'ansible.builtin.blockinfile', text: 'Keeps a block of several lines in a file, between marker comments, so it can be updated later.',
    params: opts([['path', 'The file to change.'], ['block', 'The lines to keep in it.'], ['marker', 'The comment around the block.']]),
    example: '- name: Add the lab hosts\n  ansible.builtin.blockinfile:\n    path: /etc/hosts\n    block: |\n      10.0.0.5 web01\n      10.0.0.6 web02', keywords: 'edit block lines' },
  { name: 'package', fqcn: 'ansible.builtin.package', text: 'Installs or removes packages with whatever package tool the host uses (apt, dnf and others).',
    params: opts([['name', 'The package, or a list of them.'], ['state', 'present, latest or absent.']]),
    example: '- name: Install a few tools\n  ansible.builtin.package:\n    name: [htop, curl]\n    state: present', adhoc: 'name=htop state=present', keywords: 'install software' },
  { name: 'apt', fqcn: 'ansible.builtin.apt', text: 'Installs, updates or removes packages on Debian and Ubuntu.',
    params: opts([['name', 'The package, or a list of them.'], ['state', 'present, latest or absent.'], ['update_cache', 'Runs apt update first.'], ['upgrade', 'dist or yes: upgrades every package.']]),
    example: '- name: Install nginx\n  ansible.builtin.apt:\n    name: nginx\n    state: present\n    update_cache: true', adhoc: 'name=nginx state=present update_cache=true', keywords: 'install ubuntu debian package' },
  { name: 'dnf', fqcn: 'ansible.builtin.dnf', text: 'Installs, updates or removes packages on Fedora, RHEL, Rocky and Alma Linux.',
    params: opts([['name', 'The package, or a list of them. "*" with state latest updates everything.'], ['state', 'present, latest or absent.']]),
    example: '- name: Install nginx\n  ansible.builtin.dnf:\n    name: nginx\n    state: present', adhoc: 'name=nginx state=present', keywords: 'install fedora rhel yum package' },
  { name: 'service', fqcn: 'ansible.builtin.service', text: 'Starts, stops or restarts a service, and turns starting at boot on or off.',
    params: opts([['name', 'The service.'], ['state', 'started, stopped, restarted or reloaded.'], ['enabled', 'Whether it starts when the host boots.']]),
    example: '- name: Make sure nginx runs now and after a reboot\n  ansible.builtin.service:\n    name: nginx\n    state: started\n    enabled: true', adhoc: 'name=nginx state=restarted', keywords: 'start stop restart systemd daemon' },
  { name: 'systemd_service', fqcn: 'ansible.builtin.systemd_service', text: 'The systemd version of service, with extras such as reloading systemd after a unit file changed. Also called systemd.',
    params: opts([['name', 'The service.'], ['state', 'started, stopped, restarted or reloaded.'], ['enabled', 'Whether it starts when the host boots.'], ['daemon_reload', 'Reloads systemd first, after you changed a unit file.']]),
    example: '- name: Start the app service\n  ansible.builtin.systemd_service:\n    name: myapp\n    state: started\n    daemon_reload: true', keywords: 'systemctl unit' },
  { name: 'user', fqcn: 'ansible.builtin.user', text: 'Makes, changes or removes a user account.',
    params: opts([['name', 'The user name.'], ['groups', 'Extra groups, such as sudo or wheel.'], ['append', 'Adds to those groups instead of replacing the user\'s groups.'], ['shell', 'The login shell.'], ['state', 'present, or absent to remove it.']]),
    example: '- name: Add an admin user\n  ansible.builtin.user:\n    name: alice\n    groups: sudo\n    append: true\n    shell: /bin/bash', adhoc: 'name=alice state=present', keywords: 'account add user' },
  { name: 'authorized_key', fqcn: 'ansible.posix.authorized_key', text: 'Adds an SSH public key to a user\'s authorized_keys, so they can log in with their key. Needs the ansible.posix collection.',
    params: opts([['user', 'Whose account.'], ['key', 'The public key, or a lookup that reads it from a file.'], ['state', 'present, or absent to remove it.']]),
    example: '- name: Let alice log in with a key\n  ansible.posix.authorized_key:\n    user: alice\n    key: "{{ lookup(\'file\', \'~/.ssh/id_ed25519.pub\') }}"', keywords: 'ssh key login' },
  { name: 'cron', fqcn: 'ansible.builtin.cron', text: 'Adds or removes a line in a user\'s cron schedule.',
    params: opts([['name', 'A label, so Ansible can find the line again.'], ['minute, hour, weekday', 'When it runs, as in crontab.'], ['job', 'The command to run.']]),
    example: '- name: Back up every night at 2:30\n  ansible.builtin.cron:\n    name: nightly backup\n    minute: "30"\n    hour: "2"\n    job: /usr/local/bin/backup.sh', keywords: 'schedule timer nightly' },
  { name: 'get_url', fqcn: 'ansible.builtin.get_url', text: 'Downloads a file from the web onto the host.',
    params: opts([['url', 'What to download.'], ['dest', 'Where it goes on the host.'], ['checksum', 'Checks the download, such as sha256:<hash>.']]),
    example: '- name: Download the installer\n  ansible.builtin.get_url:\n    url: https://example.com/tool.tar.gz\n    dest: /tmp/tool.tar.gz', keywords: 'download wget curl' },
  { name: 'unarchive', fqcn: 'ansible.builtin.unarchive', text: 'Unpacks a .tar.gz or .zip on the host, from your computer or one already there.',
    params: opts([['src', 'The archive.'], ['dest', 'The folder to unpack into.'], ['remote_src', 'The archive is already on the host.']]),
    example: '- name: Unpack the tool\n  ansible.builtin.unarchive:\n    src: /tmp/tool.tar.gz\n    dest: /opt\n    remote_src: true', keywords: 'extract tar zip' },
  { name: 'git', fqcn: 'ansible.builtin.git', text: 'Clones or updates a Git repository on the host.',
    params: opts([['repo', 'The repository address.'], ['dest', 'The folder it goes in.'], ['version', 'The branch, tag or commit.']]),
    example: '- name: Get the site\n  ansible.builtin.git:\n    repo: https://example.com/site.git\n    dest: /var/www/site\n    version: main', keywords: 'clone repository' },
  { name: 'stat', fqcn: 'ansible.builtin.stat', text: 'Looks at a file without changing it: whether it exists, its size, owner and so on. Save the answer with register and use it in when.',
    params: opts([['path', 'The file or folder.']]),
    example: '- name: See if the app is installed\n  ansible.builtin.stat:\n    path: /opt/app/bin/app\n  register: app_bin', keywords: 'exists check file' },
  { name: 'fetch', fqcn: 'ansible.builtin.fetch', text: 'Copies a file from the hosts back to your computer, one folder per host.',
    params: opts([['src', 'The file on the host.'], ['dest', 'The folder on your computer.'], ['flat', 'Leaves out the per-host folders (use with one host).']]),
    example: '- name: Collect the config\n  ansible.builtin.fetch:\n    src: /etc/nginx/nginx.conf\n    dest: ./backups/', adhoc: 'src=/etc/hostname dest=./fetched/', keywords: 'download backup' },
  { name: 'reboot', fqcn: 'ansible.builtin.reboot', text: 'Restarts the host and waits until it is back before going on.',
    params: opts([['reboot_timeout', 'How many seconds to wait for it to come back.'], ['msg', 'The message shown to logged-in users.']]),
    example: '- name: Restart after the kernel update\n  ansible.builtin.reboot:\n    reboot_timeout: 600', keywords: 'restart' },
  { name: 'wait_for', fqcn: 'ansible.builtin.wait_for', text: 'Waits until a port answers, a file appears or some time passes.',
    params: opts([['port', 'The port to wait for.'], ['path', 'A file to wait for.'], ['timeout', 'How many seconds to wait at most.']]),
    example: '- name: Wait for the web server\n  ansible.builtin.wait_for:\n    port: 80\n    timeout: 60', keywords: 'wait port' },
  { name: 'ufw', fqcn: 'community.general.ufw', text: 'Changes the ufw firewall on Ubuntu. Needs the community.general collection.',
    params: opts([['rule', 'allow, deny or limit.'], ['port', 'The port.'], ['proto', 'tcp or udp.'], ['state', 'enabled to turn the firewall on.']]),
    example: '- name: Allow HTTPS\n  community.general.ufw:\n    rule: allow\n    port: "443"\n    proto: tcp', keywords: 'firewall port ubuntu' },
  { name: 'firewalld', fqcn: 'ansible.posix.firewalld', text: 'Changes firewalld on Fedora and RHEL. Needs the ansible.posix collection.',
    params: opts([['service', 'A service name such as https.'], ['port', 'A port such as 8080/tcp.'], ['permanent', 'Keeps the rule after a restart.'], ['immediate', 'Also applies it now.'], ['state', 'enabled or disabled.']]),
    example: '- name: Allow HTTPS\n  ansible.posix.firewalld:\n    service: https\n    permanent: true\n    immediate: true\n    state: enabled', keywords: 'firewall port rhel fedora' },
  { name: 'include_tasks', fqcn: 'ansible.builtin.include_tasks', text: 'Runs the tasks from another file, to split a long playbook.',
    params: opts([['file', 'The tasks file.']]),
    example: '- name: Set up the database\n  ansible.builtin.include_tasks: database.yml', keywords: 'split import' },
];

export const ANSIBLE_TASKS: AnsibleTask[] = [
  {
    id: 'ansible-install', title: 'Install Ansible',
    text: 'Ansible only needs to be on the computer that runs it (the control node), not on the hosts it manages. The hosts need SSH and Python.',
    steps: ['# Ubuntu/Debian:', 'sudo apt update && sudo apt install -y ansible', '# Fedora/RHEL:', 'sudo dnf install -y ansible-core', '# any Linux or macOS, newest version:', 'python3 -m pip install --user pipx', 'pipx install --include-deps ansible', 'ansible --version'],
    keywords: 'install setup control node',
  },
  {
    id: 'ansible-first-run', title: 'Check that Ansible can reach your hosts',
    text: 'List your hosts in an inventory file, then ping them all. "pong" means Ansible logged in and Python works there.',
    steps: ['mkdir -p ~/ansible && cd ~/ansible', 'printf "[web]\\n10.0.0.5\\n10.0.0.6\\n" > inventory.ini', 'ansible-inventory -i inventory.ini --graph', 'ansible all -i inventory.ini -m ping'],
    keywords: 'first ping inventory start',
  },
  {
    id: 'ansible-keys', title: 'Let Ansible log in without a password',
    text: 'Ansible logs in over SSH. Copy your public key to each host once, so every run can log in without asking.',
    steps: ['ssh-keygen -t ed25519', 'ssh-copy-id admin@10.0.0.5', 'ssh-copy-id admin@10.0.0.6', 'ansible all -i inventory.ini -u admin -m ping'],
    keywords: 'ssh key password login',
  },
  {
    id: 'ansible-adhoc', title: 'Run one command on many hosts',
    text: 'Without a playbook: -a is the command, -b runs it as root and -K asks for the sudo password.',
    steps: ['ansible all -i inventory.ini -a "uptime"', 'ansible web -i inventory.ini -b -K -m apt -a "name=htop state=present"', 'ansible web -i inventory.ini -b -K -m service -a "name=nginx state=restarted"'],
    keywords: 'adhoc ad hoc many servers',
  },
  {
    id: 'ansible-dry-run', title: 'Try a playbook without changing anything',
    text: 'Check it for mistakes, see where it would run, then run it in check mode with the differences shown. Run it for real on one host before all of them.',
    steps: ['ansible-playbook -i inventory.ini site.yml --syntax-check', 'ansible-playbook -i inventory.ini site.yml --list-hosts --list-tasks', 'ansible-playbook -i inventory.ini site.yml --check --diff', 'ansible-playbook -i inventory.ini site.yml --limit web01'],
    keywords: 'check mode dry run test safe',
  },
  {
    id: 'ansible-vault-secret', title: 'Keep a password secret in a playbook',
    text: 'Put secrets in a file encrypted with ansible-vault, load it in the playbook with vars_files, and give the vault password when you run it.',
    steps: ['ansible-vault create secrets.yml', '# in it, for example:  db_password: s3cret', '# in the playbook:  vars_files: [secrets.yml]', 'ansible-playbook -i inventory.ini site.yml --ask-vault-pass'],
    keywords: 'vault secret password encrypt',
  },
  {
    id: 'ansible-why-failed', title: 'Find out why a host failed',
    text: 'Read the "msg" in its fatal line. Then run again on that host only, with more detail, and try SSH by hand if it was unreachable.',
    steps: ['ansible-playbook -i inventory.ini site.yml --limit web02 -vvv', 'ansible web02 -i inventory.ini -m ping -vvv', 'ssh admin@10.0.0.6'],
    keywords: 'failed unreachable error debug fatal',
  },
];

/** The help shared with the Linux extension's Commands view (topic "linux.help"). */
export function linuxHelpPack() {
  return { category: ANSIBLE_CATEGORY, commands: ANSIBLE_COMMANDS, tasks: ANSIBLE_TASKS };
}

export function commandSyntax(c: AnsibleCommand): string {
  return c.args ? `${c.cmd} ${c.args}` : c.cmd;
}

// ---------- search ----------

export type AnsibleResult =
  | { kind: 'command'; command: AnsibleCommand; score: number }
  | { kind: 'module'; module: AnsibleModule; score: number }
  | { kind: 'task'; task: AnsibleTask; score: number };

const fold = (s: string) => s.toLowerCase().normalize('NFKC');

/** Searches the commands, modules and tasks; a name scores highest, then words in the text. */
export function searchAnsible(query: string, translate: (s: string) => string = (s) => s): AnsibleResult[] {
  const q = fold(query.trim());
  if (!q) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const both = (s: string) => `${s} ${translate(s)}`;
  const out: AnsibleResult[] = [];
  const score = (names: string[], hay: string) => {
    let n = 0;
    if (names.some((x) => x === q)) n += 100;
    else if (names.some((x) => x.startsWith(q))) n += 60;
    if (words.every((w) => hay.includes(w))) n += 10 + words.filter((w) => names.some((x) => x.split(/[\s.]/).includes(w))).length * 20;
    return n;
  };
  for (const c of ANSIBLE_COMMANDS) {
    const s = score([fold(c.cmd)], fold(`${c.cmd} ${c.args} ${both(c.text)} ${c.keywords ?? ''} ${(c.options ?? []).map((o) => `${o.flag} ${both(o.text)}`).join(' ')}`));
    if (s) out.push({ kind: 'command', command: c, score: s + 5 });
  }
  for (const m of ANSIBLE_MODULES) {
    const s = score([fold(m.name), fold(m.fqcn)], fold(`${m.name} ${m.fqcn} ${both(m.text)} ${m.keywords ?? ''} ${m.params.map((p) => `${p.flag} ${both(p.text)}`).join(' ')}`));
    if (s) out.push({ kind: 'module', module: m, score: s });
  }
  for (const t of ANSIBLE_TASKS) {
    const hay = fold(`${both(t.title)} ${both(t.text)} ${t.keywords ?? ''} ${t.steps.join(' ')}`);
    if (words.every((w) => hay.includes(w))) out.push({ kind: 'task', task: t, score: 15 });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** Every English text the reference shows, for the translation check. */
export function ansibleHelpTexts(): string[] {
  return [
    ANSIBLE_CATEGORY,
    ...ANSIBLE_COMMANDS.flatMap((c) => [c.text, ...(c.options ?? []).map((o) => o.text)]),
    ...ANSIBLE_MODULES.flatMap((m) => [m.text, ...m.params.map((p) => p.text)]),
    ...ANSIBLE_TASKS.flatMap((t) => [t.title, t.text]),
  ];
}

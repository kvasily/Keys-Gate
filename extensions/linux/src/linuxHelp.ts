// Built-in help for working at a Linux command line: a command reference with the options people
// use most, common tasks, and a look-up that reads a command line (prompt, sudo, pipes and
// bundled flags included) and says what each part does. Written for this app in our own words.
// Pure, so it can be unit-tested. Japanese text is in jaLinux.ts, keyed by the English.

export const LINUX_CATEGORIES = [
  'Getting around', 'Files and folders', 'Reading and searching text', 'Permissions and owners', 'Processes and system',
  'Users and groups', 'Installing software', 'Services and logs', 'Networking', 'Disks and storage',
  'Archives and copying', 'Shell and environment', 'Editors and pagers',
] as const;
type BuiltInCategory = (typeof LINUX_CATEGORIES)[number];
/** A built-in topic, or one another extension added (see addLinuxHelp). */
export type LinuxCategory = BuiltInCategory | (string & {});

export interface LinuxOption {
  /** As typed: -l, --all, -n <lines>. Several spellings are separated by ", ". */
  flag: string;
  text: string;
}

export interface LinuxCommand {
  /** The program name, or a program and its sub-command ("systemctl status"). */
  cmd: string;
  /** What follows: <values> to fill in, [optional parts]. */
  args: string;
  category: LinuxCategory;
  /** What it does (English; translated through the catalog). */
  text: string;
  /** A typical use, as typed. Never translated. */
  example?: string;
  options?: LinuxOption[];
  /** Usually needs sudo (changes the system). */
  admin?: boolean;
  /** Extra words people might search for. Searched, never shown. */
  keywords?: string;
}

export interface LinuxTask {
  id: string;
  title: string;
  text: string;
  /** Lines as typed. Lines starting with # are comments. Never translated. */
  steps: string[];
  keywords?: string;
}

type Opt = [flag: string, text: string];
type Row = [cmd: string, args: string, text: string, example?: string, options?: Opt[], extra?: { admin?: boolean; keywords?: string }];

function section(category: BuiltInCategory, rows: Row[]): LinuxCommand[] {
  return rows.map(([cmd, args, text, example, options, extra]) => ({
    cmd, args, category, text, example,
    options: options?.map(([flag, t]) => ({ flag, text: t })),
    ...extra,
  }));
}

export const LINUX_COMMANDS: LinuxCommand[] = [
  ...section('Getting around', [
    ['pwd', '', 'Prints the folder you are in now (the working directory).', 'pwd', undefined, { keywords: 'where am i current directory' }],
    ['cd', '[folder]', 'Changes the folder you are in. With no folder it goes to your home folder; "cd -" goes back to the previous one and "cd .." goes up one level.', 'cd /var/log', undefined, { keywords: 'change directory move' }],
    ['ls', '[options] [path...]', 'Lists the files and folders in a folder.', 'ls -lah', [
      ['-l', 'Long listing: permissions, owner, group, size and date for each entry.'],
      ['-a, --all', 'Also shows hidden entries, whose names start with a dot.'],
      ['-A', 'Shows hidden entries but not . and .. themselves.'],
      ['-h, --human-readable', 'Shows sizes as K, M and G instead of bytes.'],
      ['-t', 'Sorts by time changed, newest first.'],
      ['-r, --reverse', 'Reverses the sort order.'],
      ['-S', 'Sorts by size, largest first.'],
      ['-R, --recursive', 'Also lists every folder inside, all the way down.'],
      ['-d', 'Lists a folder itself instead of what is in it.'],
      ['-1', 'One name per line.'],
      ['-i', 'Shows each file\'s inode number.'],
      ['--color', 'Colors names by type.'],
    ], { keywords: 'dir list directory files' }],
    ['tree', '[options] [folder]', 'Draws a folder and everything inside it as a tree. Often not installed by default.', 'tree -L 2', [
      ['-L <depth>', 'Only goes this many levels down.'],
      ['-a', 'Includes hidden files.'],
      ['-d', 'Folders only.'],
    ]],
    ['man', '<command>', 'Opens the manual page for a command. Use the arrow keys to scroll, / to search and q to quit.', 'man ssh', [
      ['-k <word>', 'Searches the manual page titles for a word.'],
    ], { keywords: 'manual help documentation' }],
    ['which', '<command>', 'Shows the file that runs when you type a command, found through PATH.', 'which python3', undefined, { keywords: 'where path location' }],
    ['type', '<name>', 'Says what a name is to the shell: an alias, a built-in, a function or a program file.', 'type ll'],
    ['history', '[count]', 'Lists the commands you typed before, numbered. !n runs number n again; Ctrl+R searches them as you type.', 'history | grep ssh', undefined, { keywords: 'previous commands recall' }],
    ['clear', '', 'Clears the terminal screen. Ctrl+L does the same.', 'clear', undefined, { keywords: 'cls' }],
    ['exit', '[code]', 'Closes the shell. In an SSH session this disconnects; after su or sudo -i it goes back to your own user.', 'exit', undefined, { keywords: 'logout quit leave' }],
  ]),
  ...section('Files and folders', [
    ['cp', '[options] <source...> <destination>', 'Copies files. To copy a folder and everything in it, add -r.', 'cp -av site/ /backup/site/', [
      ['-r, -R, --recursive', 'Copies folders and everything inside them.'],
      ['-a, --archive', 'Copies everything inside and keeps permissions, owners, times and links: the usual choice for backups.'],
      ['-i, --interactive', 'Asks before overwriting a file.'],
      ['-n, --no-clobber', 'Never overwrites a file that exists.'],
      ['-v, --verbose', 'Prints each file as it is copied.'],
      ['-u, --update', 'Only copies when the source is newer than the copy.'],
      ['-p', 'Keeps permissions, owner and times.'],
    ], { keywords: 'copy duplicate' }],
    ['mv', '[options] <source...> <destination>', 'Moves or renames files and folders.', 'mv report.txt archive/', [
      ['-i, --interactive', 'Asks before overwriting a file.'],
      ['-n, --no-clobber', 'Never overwrites a file that exists.'],
      ['-v, --verbose', 'Prints each file as it is moved.'],
    ], { keywords: 'move rename' }],
    ['rm', '[options] <file...>', 'Deletes files. There is no recycle bin: deleted files are gone. To delete a folder and everything in it, add -r.', 'rm -i old.log', [
      ['-r, -R, --recursive', 'Deletes folders and everything inside them.'],
      ['-f, --force', 'Never asks and ignores files that do not exist. Together with -r, check the path twice.'],
      ['-i', 'Asks before each file.'],
      ['-I', 'Asks once before deleting more than three files or a folder.'],
      ['-v, --verbose', 'Prints each file as it is deleted.'],
    ], { keywords: 'delete remove erase' }],
    ['mkdir', '[options] <folder...>', 'Makes new folders.', 'mkdir -p projects/site/assets', [
      ['-p, --parents', 'Also makes any missing folders on the way, and does not complain if the folder exists.'],
      ['-m <mode>', 'Sets the permissions of the new folder, such as 700.'],
    ], { keywords: 'create directory new folder' }],
    ['rmdir', '<folder...>', 'Deletes empty folders. Use rm -r for a folder that still has files in it.', 'rmdir old'],
    ['touch', '<file...>', 'Makes an empty file, or updates the time of a file that exists.', 'touch notes.txt', undefined, { keywords: 'create empty file' }],
    ['ln', '[options] <target> <link name>', 'Makes a link to a file. With -s it makes a symbolic link (a shortcut), which is what you want nearly always.', 'ln -s /opt/app/current app', [
      ['-s, --symbolic', 'Makes a symbolic link (a shortcut) instead of a hard link.'],
      ['-f, --force', 'Replaces a link that is already there.'],
    ], { keywords: 'symlink shortcut' }],
    ['find', '<folder> [tests] [actions]', 'Searches a folder and everything below it for files by name, type, size, age and more.', 'find /var/log -name "*.log" -mtime +7', [
      ['-name <pattern>', 'Name matches the pattern, such as "*.conf". Put quotes around patterns.'],
      ['-iname <pattern>', 'Like -name but ignores upper and lower case.'],
      ['-type f', 'Files only (d for folders, l for links).'],
      ['-size +100M', 'Bigger than 100 MB (- for smaller).'],
      ['-mtime +7', 'Changed more than 7 days ago (-7 for within 7 days).'],
      ['-mmin -30', 'Changed in the last 30 minutes.'],
      ['-user <name>', 'Owned by that user.'],
      ['-maxdepth <n>', 'Goes at most this many folders down.'],
      ['-exec <command> {} \\;', 'Runs a command for each file found; {} is the file.'],
      ['-delete', 'Deletes what was found. Run without it first to see what would go.'],
      ['-print', 'Prints each path found (the default).'],
    ], { keywords: 'search locate files' }],
    ['locate', '<pattern>', 'Finds files by name using a prepared index: much faster than find, but misses files made since the index was last updated (sudo updatedb).', 'locate sshd_config'],
    ['stat', '<file>', 'Shows everything about a file: size, permissions as a number, owner, and when it was last read, changed and modified.', 'stat /etc/hosts'],
    ['file', '<file...>', 'Tells what kind of data a file holds, whatever its name ends with.', 'file download.bin'],
    ['du', '[options] [path...]', 'Shows how much disk space files and folders use.', 'du -sh /var/* | sort -h', [
      ['-s, --summarize', 'One total for each path instead of every folder inside.'],
      ['-h, --human-readable', 'Shows sizes as K, M and G.'],
      ['-a', 'Includes files, not just folders.'],
      ['-d <n>, --max-depth=<n>', 'Shows folders only this many levels down.'],
      ['-c', 'Adds a grand total.'],
      ['-x', 'Stays on one file system.'],
    ], { keywords: 'disk usage size folder space' }],
    ['rsync', '[options] <source> <destination>', 'Copies files, locally or over SSH, sending only what changed. Good for backups and big folders. A slash at the end of the source means "what is inside".', 'rsync -avz --progress site/ user@server:/var/www/site/', [
      ['-a, --archive', 'Copies everything inside and keeps permissions, times and links.'],
      ['-v, --verbose', 'Lists the files it copies.'],
      ['-z, --compress', 'Compresses data on the way: helps over slow networks.'],
      ['-P', 'Shows progress and keeps partly copied files, so a broken copy can carry on.'],
      ['--progress', 'Shows progress for each file.'],
      ['--delete', 'Deletes files at the destination that are not in the source. Try with -n first.'],
      ['-n, --dry-run', 'Shows what would happen without copying anything.'],
      ['-e ssh', 'Chooses the program for the remote connection, such as "ssh -p 2222".'],
      ['--exclude=<pattern>', 'Leaves out files that match.'],
    ], { keywords: 'sync backup copy remote' }],
  ]),
  ...section('Reading and searching text', [
    ['cat', '<file...>', 'Prints files to the screen. Best for short files; use less for long ones.', 'cat /etc/os-release', [
      ['-n', 'Numbers the lines.'],
      ['-A', 'Shows hidden characters such as tabs and line ends.'],
    ], { keywords: 'print show file contents' }],
    ['less', '<file>', 'Shows a file one screen at a time. Space goes down a page, / searches, G goes to the end and q quits.', 'less /var/log/syslog', [
      ['-N', 'Numbers the lines.'],
      ['-S', 'Does not wrap long lines; scroll sideways with the arrow keys.'],
      ['+F', 'Follows the end of the file as it grows, like tail -f. Ctrl+C stops following.'],
      ['-R', 'Shows colors in the text.'],
    ], { keywords: 'pager more view' }],
    ['head', '[options] <file>', 'Prints the first lines of a file (10 unless you say otherwise).', 'head -n 20 access.log', [
      ['-n <lines>', 'How many lines to print.'],
      ['-c <bytes>', 'Prints this many bytes instead of lines.'],
    ]],
    ['tail', '[options] <file>', 'Prints the last lines of a file. With -f it keeps printing new lines as they are added: the usual way to watch a log.', 'tail -f /var/log/nginx/error.log', [
      ['-n <lines>', 'How many lines to print.'],
      ['-f, --follow', 'Keeps printing new lines as the file grows. Ctrl+C stops.'],
      ['-F', 'Like -f, and carries on when the log file is rotated.'],
    ], { keywords: 'log watch follow end' }],
    ['grep', '[options] <pattern> [file...]', 'Prints the lines that contain a pattern. Often used after a pipe to filter another command\'s output.', 'grep -rni "error" /var/log/app/', [
      ['-i, --ignore-case', 'Ignores upper and lower case.'],
      ['-r, -R, --recursive', 'Searches every file in a folder and below.'],
      ['-n, --line-number', 'Shows the line number of each match.'],
      ['-v, --invert-match', 'Prints the lines that do NOT match.'],
      ['-l', 'Prints only the names of files that match.'],
      ['-c, --count', 'Prints how many lines match.'],
      ['-w', 'Matches whole words only.'],
      ['-E', 'Extended patterns: | for "or", + and ? without backslashes.'],
      ['-o', 'Prints only the matching part.'],
      ['-A <n>', 'Also prints n lines after each match.'],
      ['-B <n>', 'Also prints n lines before each match.'],
      ['-C <n>', 'Also prints n lines around each match.'],
      ['--color', 'Highlights the matches.'],
    ], { keywords: 'search find text filter' }],
    ['wc', '[options] <file...>', 'Counts lines, words and bytes.', 'wc -l users.csv', [
      ['-l', 'Counts lines only.'],
      ['-w', 'Counts words only.'],
      ['-c', 'Counts bytes only.'],
    ], { keywords: 'count lines' }],
    ['sort', '[options] [file]', 'Sorts lines.', 'du -sh * | sort -h', [
      ['-n', 'Sorts numbers by value.'],
      ['-h', 'Sorts sizes such as 2K, 5M and 1G by value.'],
      ['-r', 'Reverses the order.'],
      ['-k <n>', 'Sorts by column n.'],
      ['-u', 'Drops repeated lines.'],
      ['-t <char>', 'The character between columns, such as , or :.'],
    ]],
    ['uniq', '[options]', 'Drops repeated lines that are next to each other; sort first to catch them all.', 'sort ips.txt | uniq -c | sort -rn', [
      ['-c', 'Puts how many times each line appeared in front of it.'],
      ['-d', 'Prints only lines that repeat.'],
    ]],
    ['cut', '[options] [file]', 'Takes columns out of each line.', 'cut -d: -f1 /etc/passwd', [
      ['-d <char>', 'The character between columns.'],
      ['-f <list>', 'Which columns to keep, such as 1,3 or 2-4.'],
      ['-c <list>', 'Which characters to keep.'],
    ]],
    ['awk', '\'<program>\' [file]', 'A small language for reading columns of text. Columns are $1, $2 and so on; $0 is the whole line.', 'awk \'{print $1}\' access.log | sort | uniq -c', [
      ['-F <char>', 'The character between columns.'],
    ]],
    ['sed', '[options] \'<script>\' [file]', 'Edits text as it streams past: most often to replace text with s/old/new/.', 'sed -i \'s/old.example.com/new.example.com/g\' site.conf', [
      ['-i', 'Changes the file itself instead of printing the result. Add a suffix (-i.bak) to keep a copy.'],
      ['-n', 'Prints only the lines the script asks for.'],
      ['-E', 'Extended patterns.'],
    ], { keywords: 'replace substitute edit' }],
    ['tr', '<set1> <set2>', 'Replaces or deletes characters, for example to change upper case to lower case.', 'echo HELLO | tr A-Z a-z'],
    ['diff', '[options] <file1> <file2>', 'Shows the differences between two files: lines starting with < are only in the first, > only in the second.', 'diff -u nginx.conf.bak nginx.conf', [
      ['-u', 'Unified format, with a few lines around each change: easier to read.'],
      ['-r', 'Compares folders and everything in them.'],
      ['-q', 'Only says whether files differ.'],
    ], { keywords: 'compare difference' }],
    ['tee', '[options] <file>', 'Writes its input to a file and to the screen at the same time. With sudo it can write files your user can\'t.', 'echo "nameserver 1.1.1.1" | sudo tee -a /etc/resolv.conf', [
      ['-a, --append', 'Adds to the end of the file instead of replacing it.'],
    ]],
    ['xargs', '[options] <command>', 'Runs a command with the lines it reads as arguments.', 'find . -name "*.tmp" | xargs rm', [
      ['-0', 'Names are separated by a null character: use with find -print0 for names with spaces.'],
      ['-n <n>', 'At most n arguments per run.'],
      ['-I {}', 'Puts each input line where {} is.'],
    ]],
    ['echo', '<text>', 'Prints text. Handy in scripts and to see a variable, such as echo $PATH.', 'echo $HOME'],
  ]),
  ...section('Permissions and owners', [
    ['chmod', '[options] <mode> <file...>', 'Changes who may read, write and run a file. A mode is a number (755) or letters (u+x). In a number, each digit is for the owner, the group and everyone else: 4 read + 2 write + 1 run.', 'chmod 600 ~/.ssh/id_ed25519', [
      ['-R, --recursive', 'Changes a folder and everything inside it.'],
      ['u+x', 'Lets the owner (u) run the file. g is the group, o everyone else, a all three; - takes a right away.'],
      ['755', 'Owner can do everything; group and others can read and run. Usual for programs and folders.'],
      ['644', 'Owner can read and write; others can only read. Usual for ordinary files.'],
      ['600', 'Only the owner can read and write. Needed for private keys.'],
    ], { keywords: 'permissions mode rwx executable' }],
    ['chown', '[options] <user>[:<group>] <file...>', 'Changes the owner and group of files.', 'sudo chown -R www-data:www-data /var/www/site', [
      ['-R, --recursive', 'Changes a folder and everything inside it.'],
    ], { admin: true, keywords: 'owner ownership' }],
    ['chgrp', '<group> <file...>', 'Changes the group of files.', 'sudo chgrp developers project/', undefined, { admin: true }],
    ['umask', '[mask]', 'Shows or sets which permissions new files do not get. 022 is usual: others can read but not write.', 'umask'],
    ['sudo', '[options] <command>', 'Runs one command as the administrator (root). Asks for your own password, not root\'s, and only works if you are allowed in the sudoers list.', 'sudo apt update', [
      ['-i', 'Opens a root shell with root\'s environment. Type exit to leave it.'],
      ['-u <user>', 'Runs the command as that user instead of root.'],
      ['-l', 'Lists what you are allowed to run with sudo.'],
      ['-k', 'Forgets your password, so the next sudo asks again.'],
      ['-E', 'Keeps your environment variables.'],
    ], { keywords: 'root admin administrator superuser' }],
    ['su', '[-] [user]', 'Switches to another user (root if none is given). Asks for that user\'s password. su - also loads their environment.', 'su - postgres'],
  ]),
  ...section('Processes and system', [
    ['ps', '[options]', 'Lists running processes.', 'ps aux | grep nginx', [
      ['aux', 'Every process of every user, with CPU, memory and the full command.'],
      ['-ef', 'Every process, with its parent process number.'],
      ['--sort=-%mem', 'Sorts by memory use, largest first.'],
      ['-u <user>', 'Only that user\'s processes.'],
    ], { keywords: 'processes running tasks' }],
    ['top', '', 'Shows the busiest processes, updated live. Press M to sort by memory, P by CPU, k to stop one and q to quit.', 'top'],
    ['htop', '', 'A friendlier top with colors and the mouse. F9 stops a process, F10 quits. Often not installed by default.', 'htop'],
    ['kill', '[-signal] <pid...>', 'Sends a signal to a process, by its number (PID). Without a signal it asks the process to stop (TERM).', 'kill 4321', [
      ['-9, -KILL', 'Stops the process at once, without letting it clean up. Use only when a normal kill does not work.'],
      ['-15, -TERM', 'Asks the process to stop (the default).'],
      ['-1, -HUP', 'Many services reload their configuration on this signal.'],
      ['-l', 'Lists the signal names.'],
    ], { keywords: 'stop end terminate process' }],
    ['pkill', '[options] <name>', 'Sends a signal to processes by name instead of number.', 'pkill -f "python app.py"', [
      ['-f', 'Matches the whole command line, not just the program name.'],
      ['-u <user>', 'Only that user\'s processes.'],
    ]],
    ['killall', '<name>', 'Stops every process with that program name.', 'killall firefox'],
    ['jobs', '', 'Lists the jobs started from this shell. Ctrl+Z pauses the one in front; bg carries it on in the background, fg brings it back.', 'jobs'],
    ['nohup', '<command> &', 'Runs a command that carries on after you log out. Its output goes to nohup.out.', 'nohup ./backup.sh &'],
    ['uptime', '', 'Shows how long the system has been running and the load average for the last 1, 5 and 15 minutes.', 'uptime', undefined, { keywords: 'load average' }],
    ['free', '[options]', 'Shows memory and swap: total, used, and available. "available" is what programs can still get.', 'free -h', [
      ['-h, --human', 'Shows sizes as M and G.'],
      ['-s <seconds>', 'Repeats every few seconds.'],
    ], { keywords: 'memory ram swap' }],
    ['uname', '[options]', 'Shows the kernel name and version.', 'uname -a', [
      ['-a', 'Everything: kernel version, host name and machine type.'],
      ['-r', 'Kernel release only.'],
    ], { keywords: 'kernel version' }],
    ['hostnamectl', '[set-hostname <name>]', 'Shows the host name, operating system and kernel; can also change the host name.', 'sudo hostnamectl set-hostname web01', undefined, { keywords: 'hostname rename computer' }],
    ['lsb_release', '-a', 'Shows which Linux distribution and version this is. cat /etc/os-release works everywhere.', 'lsb_release -a', undefined, { keywords: 'distribution version os release' }],
    ['date', '[+format]', 'Shows the date and time. timedatectl shows the time zone and whether the clock is synchronized.', 'date +%F'],
    ['timedatectl', '[set-timezone <zone>]', 'Shows or sets the time zone and clock synchronization.', 'sudo timedatectl set-timezone America/Los_Angeles', undefined, { keywords: 'time zone ntp clock' }],
    ['shutdown', '[options] [time]', 'Turns the computer off or restarts it, now or later.', 'sudo shutdown -r now', [
      ['-r', 'Restarts instead of turning off.'],
      ['-h', 'Turns off.'],
      ['now', 'At once. +10 means in ten minutes.'],
      ['-c', 'Cancels a planned shutdown.'],
    ], { admin: true, keywords: 'reboot restart power off halt' }],
    ['reboot', '', 'Restarts the computer.', 'sudo reboot', undefined, { admin: true, keywords: 'restart' }],
    ['crontab', '[options]', 'Edits your list of scheduled jobs. Each line is minute, hour, day of month, month, day of week, then the command.', 'crontab -e', [
      ['-e', 'Opens your schedule in an editor.'],
      ['-l', 'Lists your schedule.'],
      ['-r', 'Deletes your whole schedule. Careful: it does not ask.'],
    ], { keywords: 'schedule cron job timer' }],
    ['watch', '[options] <command>', 'Runs a command again and again and shows the latest output.', 'watch -n 2 df -h', [
      ['-n <seconds>', 'How often to run it.'],
      ['-d', 'Highlights what changed.'],
    ]],
  ]),
  ...section('Users and groups', [
    ['whoami', '', 'Prints the user you are working as.', 'whoami'],
    ['id', '[user]', 'Shows a user\'s number and the groups they are in.', 'id alice', undefined, { keywords: 'groups uid gid' }],
    ['who', '', 'Lists who is logged in now.', 'who'],
    ['last', '', 'Lists recent logins and restarts.', 'last -n 20'],
    ['adduser', '<user>', 'Makes a new user with a home folder, asking for a password and details (Debian and Ubuntu).', 'sudo adduser alice', undefined, { admin: true, keywords: 'create user account new' }],
    ['useradd', '[options] <user>', 'Makes a new user, on any distribution. Set a password afterwards with passwd.', 'sudo useradd -m -s /bin/bash -G sudo alice', [
      ['-m', 'Makes the home folder.'],
      ['-s <shell>', 'The shell the user gets.'],
      ['-G <groups>', 'Extra groups, separated by commas.'],
    ], { admin: true, keywords: 'create user account' }],
    ['usermod', '[options] <user>', 'Changes a user, most often to add them to a group.', 'sudo usermod -aG docker alice', [
      ['-aG <group>', 'Adds the user to a group and keeps the others. Without -a the user leaves every group not listed.'],
      ['-L', 'Locks the account.'],
      ['-s <shell>', 'Changes the shell.'],
    ], { admin: true, keywords: 'add user to group' }],
    ['userdel', '[options] <user>', 'Deletes a user.', 'sudo userdel -r olduser', [
      ['-r', 'Also deletes their home folder and mail.'],
    ], { admin: true }],
    ['passwd', '[user]', 'Changes your password, or another user\'s with sudo.', 'passwd', [
      ['-l', 'Locks the user\'s password.'],
      ['-e', 'Makes the user choose a new password at the next login.'],
    ], { keywords: 'password change' }],
    ['groups', '[user]', 'Lists the groups a user is in. A new group takes effect at the next login.', 'groups'],
  ]),
  ...section('Installing software', [
    ['apt update', '', 'Downloads the latest package lists on Debian and Ubuntu. Run it before installing or upgrading.', 'sudo apt update', undefined, { admin: true, keywords: 'debian ubuntu refresh' }],
    ['apt upgrade', '', 'Installs newer versions of everything installed (Debian, Ubuntu).', 'sudo apt upgrade', [
      ['-y', 'Answers yes to the question instead of asking.'],
    ], { admin: true, keywords: 'update all packages' }],
    ['apt install', '<package...>', 'Installs packages and what they need (Debian, Ubuntu).', 'sudo apt install nginx', [
      ['-y', 'Answers yes to the question instead of asking.'],
      ['--no-install-recommends', 'Leaves out suggested extras.'],
    ], { admin: true, keywords: 'install package software' }],
    ['apt remove', '<package...>', 'Removes packages but keeps their settings; "apt purge" removes the settings too.', 'sudo apt remove apache2', undefined, { admin: true, keywords: 'uninstall' }],
    ['apt search', '<word>', 'Searches the package lists.', 'apt search tftp'],
    ['apt autoremove', '', 'Removes packages that were installed only because something else needed them and are no longer needed.', 'sudo apt autoremove', undefined, { admin: true }],
    ['dpkg', '[options]', 'The low-level Debian package tool, for .deb files and listing what is installed.', 'dpkg -l | grep ssh', [
      ['-i <file.deb>', 'Installs a downloaded .deb file.'],
      ['-l', 'Lists installed packages.'],
      ['-L <package>', 'Lists the files a package installed.'],
      ['-S <file>', 'Finds which package a file came from.'],
    ]],
    ['dnf install', '<package...>', 'Installs packages on Fedora, RHEL, Rocky and Alma (yum on older ones).', 'sudo dnf install httpd', [
      ['-y', 'Answers yes instead of asking.'],
    ], { admin: true, keywords: 'yum redhat fedora centos rocky' }],
    ['dnf upgrade', '', 'Installs newer versions of everything installed (Fedora, RHEL).', 'sudo dnf upgrade', undefined, { admin: true, keywords: 'yum update' }],
    ['dnf remove', '<package...>', 'Removes packages (Fedora, RHEL).', 'sudo dnf remove httpd', undefined, { admin: true }],
    ['dnf search', '<word>', 'Searches for packages (Fedora, RHEL).', 'dnf search nmap'],
    ['rpm', '[options]', 'The low-level Red Hat package tool.', 'rpm -qa | grep openssl', [
      ['-qa', 'Lists every installed package.'],
      ['-qf <file>', 'Finds which package a file came from.'],
      ['-ivh <file.rpm>', 'Installs a downloaded .rpm file.'],
    ]],
    ['pacman', '[options] [package...]', 'The package manager of Arch Linux and Manjaro.', 'sudo pacman -Syu', [
      ['-Syu', 'Refreshes the lists and upgrades everything.'],
      ['-S <package>', 'Installs a package.'],
      ['-R <package>', 'Removes a package.'],
      ['-Ss <word>', 'Searches for packages.'],
    ], { admin: true, keywords: 'arch manjaro' }],
    ['zypper', '<command> [package...]', 'The package manager of openSUSE and SUSE.', 'sudo zypper install vim', undefined, { admin: true, keywords: 'suse' }],
    ['snap', '<command> [package]', 'Installs self-contained snap packages (mostly Ubuntu).', 'sudo snap install code --classic'],
    ['flatpak', '<command> [app]', 'Installs self-contained desktop apps from Flathub and other sources.', 'flatpak install flathub org.gimp.GIMP'],
  ]),
  ...section('Services and logs', [
    ['systemctl status', '<service>', 'Shows whether a service is running, since when, its main process and its latest log lines.', 'systemctl status ssh', undefined, { keywords: 'service running state daemon' }],
    ['systemctl start', '<service>', 'Starts a service now. It won\'t start again after a restart unless it is enabled.', 'sudo systemctl start nginx', undefined, { admin: true }],
    ['systemctl stop', '<service>', 'Stops a service now.', 'sudo systemctl stop nginx', undefined, { admin: true }],
    ['systemctl restart', '<service>', 'Stops and starts a service, for example after changing its settings.', 'sudo systemctl restart nginx', undefined, { admin: true }],
    ['systemctl reload', '<service>', 'Asks a service to read its settings again without stopping. Not every service supports it.', 'sudo systemctl reload nginx', undefined, { admin: true }],
    ['systemctl enable', '<service>', 'Makes a service start when the computer starts. Add --now to start it at once too.', 'sudo systemctl enable --now nginx', [
      ['--now', 'Also starts it now.'],
    ], { admin: true, keywords: 'boot autostart startup' }],
    ['systemctl disable', '<service>', 'Stops a service from starting when the computer starts.', 'sudo systemctl disable bluetooth', [
      ['--now', 'Also stops it now.'],
    ], { admin: true }],
    ['systemctl list-units', '[options]', 'Lists services and other units.', 'systemctl list-units --type=service --state=failed', [
      ['--type=service', 'Only services.'],
      ['--state=failed', 'Only the ones that failed.'],
    ]],
    ['systemctl daemon-reload', '', 'Reads changed service files again. Needed after you edit a unit file.', 'sudo systemctl daemon-reload', undefined, { admin: true }],
    ['journalctl', '[options]', 'Reads the system log kept by systemd.', 'journalctl -u ssh -n 50 --no-pager', [
      ['-u <service>', 'Only that service\'s messages.'],
      ['-f', 'Keeps printing new messages as they arrive.'],
      ['-n <lines>', 'Only the last few lines.'],
      ['-b', 'Only since the last start of the computer (-b -1 for the one before).'],
      ['-p err', 'Only errors and worse.'],
      ['--since <time>', 'Only since then, such as "1 hour ago" or "2026-01-01".'],
      ['-e', 'Jumps to the end.'],
      ['-x', 'Adds explanations to some messages.'],
      ['--no-pager', 'Prints everything instead of opening a pager.'],
    ], { keywords: 'logs log system messages' }],
    ['dmesg', '[options]', 'Shows the kernel\'s messages: hardware, drivers, disks and USB devices being plugged in.', 'sudo dmesg -T | tail', [
      ['-T', 'Shows readable times.'],
      ['-w', 'Keeps printing new messages.'],
    ], { keywords: 'kernel hardware usb log' }],
  ]),
  ...section('Networking', [
    ['ip addr', '[show [<interface>]]', 'Shows the network interfaces and their addresses. "ip a" for short.', 'ip -br addr', [
      ['-br', 'One short line per interface.'],
      ['-4', 'IPv4 only.'],
    ], { keywords: 'ip address ifconfig interfaces nic' }],
    ['ip route', '[show]', 'Shows the routing table; "default via" is the gateway.', 'ip route', undefined, { keywords: 'gateway routes routing' }],
    ['ip link', '[set <interface> up|down]', 'Shows interfaces, or turns one on or off.', 'sudo ip link set eth0 up'],
    ['ping', '[options] <host>', 'Checks whether a host answers, and how long the answers take. Runs until Ctrl+C on Linux.', 'ping -c 4 8.8.8.8', [
      ['-c <count>', 'Stops after this many pings.'],
      ['-i <seconds>', 'Time between pings.'],
      ['-4, -6', 'Uses IPv4 or IPv6 only.'],
      ['-W <seconds>', 'How long to wait for each answer.'],
    ], { keywords: 'reachability test connectivity' }],
    ['traceroute', '<host>', 'Shows each router on the way to a host. tracepath and mtr do similar jobs.', 'traceroute example.com', undefined, { keywords: 'tracert path hops' }],
    ['ss', '[options]', 'Lists network connections and listening ports (replaces netstat).', 'sudo ss -tulpn', [
      ['-t', 'TCP.'],
      ['-u', 'UDP.'],
      ['-l', 'Only listening sockets.'],
      ['-p', 'Shows which program owns each one (needs sudo for other users\' programs).'],
      ['-n', 'Shows numbers instead of names for ports and addresses.'],
      ['-a', 'All sockets.'],
    ], { keywords: 'netstat ports listening open connections' }],
    ['netstat', '[options]', 'The older tool for connections and listening ports; ss does the same job.', 'netstat -tulpn', [
      ['-tulpn', 'TCP and UDP listening ports, as numbers, with their programs.'],
      ['-r', 'Shows the routing table.'],
    ]],
    ['curl', '[options] <url>', 'Fetches a URL and prints it. Good for testing web servers and APIs.', 'curl -I https://example.com', [
      ['-I, --head', 'Only fetches the headers.'],
      ['-o <file>', 'Saves to a file.'],
      ['-O', 'Saves to a file named like the one on the server.'],
      ['-L', 'Follows redirects.'],
      ['-v', 'Shows the whole conversation with the server.'],
      ['-k', 'Accepts any certificate. Only for testing.'],
      ['-X <method>', 'The request method, such as POST.'],
      ['-d <data>', 'Sends data with the request.'],
      ['-H <header>', 'Adds a header.'],
    ], { keywords: 'http download web api' }],
    ['wget', '[options] <url>', 'Downloads files.', 'wget https://example.com/file.tar.gz', [
      ['-c', 'Carries on with a broken download.'],
      ['-O <file>', 'Saves under another name.'],
      ['-q', 'Quiet.'],
    ], { keywords: 'download' }],
    ['dig', '<name> [type]', 'Asks DNS about a name. Add +short for just the answer.', 'dig +short example.com MX', undefined, { keywords: 'dns lookup nslookup' }],
    ['nslookup', '<name>', 'Asks DNS for a name\'s address; simpler than dig.', 'nslookup example.com', undefined, { keywords: 'dns' }],
    ['host', '<name>', 'Short DNS look-up.', 'host example.com'],
    ['ssh', '[options] [user@]<host> [command]', 'Logs in to another computer securely, or runs one command there.', 'ssh -p 2222 admin@10.0.0.5', [
      ['-p <port>', 'The port, when it isn\'t 22.'],
      ['-i <key>', 'The private key file to use.'],
      ['-L <local>:<host>:<port>', 'Forwards a local port through the server.'],
      ['-J <jump host>', 'Goes through another SSH server on the way.'],
      ['-v', 'Shows what happens while connecting: handy when login fails.'],
      ['-t', 'Gives the remote command a terminal (needed for interactive programs).'],
    ], { keywords: 'remote login secure shell' }],
    ['ssh-keygen', '[options]', 'Makes a new SSH key pair, and does other key jobs.', 'ssh-keygen -t ed25519 -C "laptop"', [
      ['-t <type>', 'The kind of key: ed25519 is the modern choice.'],
      ['-C <comment>', 'A comment to recognize the key by.'],
      ['-f <file>', 'Where to save it.'],
      ['-R <host>', 'Deletes a host\'s old key from known_hosts after it really changed.'],
      ['-l -f <file>', 'Shows a key\'s fingerprint.'],
    ], { keywords: 'key pair generate' }],
    ['ssh-copy-id', '[user@]<host>', 'Copies your public key to a server so you can log in without a password.', 'ssh-copy-id admin@10.0.0.5'],
    ['scp', '[options] <source> <destination>', 'Copies files over SSH. A remote path looks like user@host:/path.', 'scp backup.tar.gz admin@10.0.0.5:/tmp/', [
      ['-r', 'Copies folders.'],
      ['-P <port>', 'The port (capital P here).'],
    ], { keywords: 'copy remote transfer' }],
    ['sftp', '[user@]<host>', 'Opens a file transfer session over SSH: get, put, ls and cd, then bye.', 'sftp admin@10.0.0.5'],
    ['nc', '[options] <host> <port>', 'Netcat: opens a raw connection, to test whether a port is open or to send data by hand.', 'nc -zv 10.0.0.5 22', [
      ['-z', 'Only checks whether the port is open.'],
      ['-v', 'Says what happened.'],
      ['-l', 'Listens for a connection instead.'],
      ['-u', 'Uses UDP.'],
    ], { keywords: 'netcat port test telnet' }],
    ['ufw', '<command>', 'The simple firewall on Ubuntu.', 'sudo ufw allow 22/tcp', [
      ['status', 'Shows whether it is on and its rules (status verbose for more).'],
      ['allow <port>', 'Allows incoming connections to a port, such as 80/tcp or OpenSSH.'],
      ['deny <port>', 'Blocks a port.'],
      ['enable', 'Turns the firewall on. Allow SSH first if you are connected over SSH.'],
      ['delete <rule>', 'Removes a rule.'],
    ], { admin: true, keywords: 'firewall port open' }],
    ['firewall-cmd', '[options]', 'The firewall on Fedora, RHEL and similar.', 'sudo firewall-cmd --add-service=http --permanent', [
      ['--list-all', 'Shows the rules.'],
      ['--add-port=<port>/tcp', 'Opens a port.'],
      ['--add-service=<name>', 'Opens a known service, such as http or ssh.'],
      ['--permanent', 'Keeps the change after a restart; then run --reload.'],
      ['--reload', 'Applies the permanent rules.'],
    ], { admin: true, keywords: 'firewalld firewall port open' }],
    ['nmcli', '<object> <command>', 'Controls NetworkManager: connections, Wi-Fi and addresses.', 'nmcli device status', [
      ['device status', 'Lists the network devices and whether they are connected.'],
      ['connection show', 'Lists saved connections.'],
      ['device wifi list', 'Lists Wi-Fi networks in range.'],
    ], { keywords: 'networkmanager wifi static ip' }],
  ]),
  ...section('Disks and storage', [
    ['df', '[options] [path]', 'Shows how full each mounted disk is.', 'df -h', [
      ['-h', 'Shows sizes as M and G.'],
      ['-T', 'Shows the file system type.'],
      ['-i', 'Shows inodes (file slots) instead of space: a disk can run out of these first.'],
    ], { keywords: 'disk free space full' }],
    ['lsblk', '[options]', 'Lists disks and partitions as a tree, with sizes and where they are mounted.', 'lsblk -f', [
      ['-f', 'Adds file system type, label and UUID.'],
    ], { keywords: 'disks partitions drives' }],
    ['mount', '[<device> <folder>]', 'Attaches a disk or partition to a folder. With no arguments, lists what is mounted.', 'sudo mount /dev/sdb1 /mnt/usb', [
      ['-t <type>', 'The file system type.'],
      ['-o <options>', 'Options such as ro (read-only).'],
      ['-a', 'Mounts everything listed in /etc/fstab.'],
    ], { admin: true, keywords: 'attach usb drive' }],
    ['umount', '<folder or device>', 'Detaches a mounted disk. Leave the folder first (cd elsewhere), or it is "busy".', 'sudo umount /mnt/usb', undefined, { admin: true, keywords: 'unmount eject' }],
    ['fdisk', '-l | <disk>', 'Lists partitions (-l), or edits a disk\'s partition table. Changes are only written when you type w.', 'sudo fdisk -l', undefined, { admin: true, keywords: 'partition' }],
    ['mkfs', '-t <type> <partition>', 'Formats a partition. Everything on it is erased.', 'sudo mkfs -t ext4 /dev/sdb1', undefined, { admin: true, keywords: 'format' }],
    ['blkid', '', 'Shows the UUID and type of each partition, for /etc/fstab.', 'sudo blkid', undefined, { admin: true }],
    ['fsck', '<partition>', 'Checks and repairs a file system. Run it only on a partition that is not mounted.', 'sudo fsck /dev/sdb1', undefined, { admin: true, keywords: 'repair check disk' }],
  ]),
  ...section('Archives and copying', [
    ['tar', '[options] <archive> [files...]', 'Packs files into one archive file, or unpacks one. The letters: c make, x unpack, t list, z gzip, J xz, v list files, f archive name.', 'tar -czvf site.tar.gz /var/www/site', [
      ['-c', 'Makes a new archive.'],
      ['-x', 'Unpacks an archive.'],
      ['-t', 'Lists what is in an archive.'],
      ['-z', 'Compresses or uncompresses with gzip (.tar.gz, .tgz).'],
      ['-J', 'Uses xz (.tar.xz).'],
      ['-j', 'Uses bzip2 (.tar.bz2).'],
      ['-v', 'Lists the files as it goes.'],
      ['-f <file>', 'The archive file. Put it last in a group of letters, as in -czf.'],
      ['-C <folder>', 'Unpacks into that folder.'],
    ], { keywords: 'archive compress extract unpack zip tgz' }],
    ['gzip', '[options] <file>', 'Compresses a file to file.gz (and deletes the original). gunzip undoes it.', 'gzip -k big.log', [
      ['-d', 'Uncompresses.'],
      ['-k', 'Keeps the original file.'],
    ]],
    ['zip', '[options] <archive.zip> <files...>', 'Makes a .zip archive.', 'zip -r site.zip site/', [
      ['-r', 'Includes folders and everything in them.'],
    ]],
    ['unzip', '<archive.zip>', 'Unpacks a .zip archive.', 'unzip site.zip -d /tmp/site', [
      ['-d <folder>', 'Unpacks into that folder.'],
      ['-l', 'Lists what is inside.'],
    ]],
    ['dd', 'if=<input> of=<output> [bs=<size>]', 'Copies raw data byte by byte, for example to write a disk image to a USB stick. A wrong of= erases a disk: check it with lsblk first.', 'sudo dd if=ubuntu.iso of=/dev/sdX bs=4M status=progress', undefined, { admin: true, keywords: 'image usb iso' }],
  ]),
  ...section('Shell and environment', [
    ['export', '<NAME>=<value>', 'Sets an environment variable for this shell and the programs it starts. Put it in ~/.bashrc to keep it.', 'export EDITOR=nano', undefined, { keywords: 'variable environment path' }],
    ['env', '', 'Lists the environment variables.', 'env | sort'],
    ['alias', '[name=\'command\']', 'Makes a short name for a longer command. Put it in ~/.bashrc to keep it.', 'alias ll=\'ls -lah\''],
    ['source', '<file>', 'Runs a file in the current shell, for example to load changes to ~/.bashrc without logging in again. "." does the same.', 'source ~/.bashrc'],
    ['chsh', '-s <shell>', 'Changes your login shell, such as /bin/zsh.', 'chsh -s /bin/zsh'],
    ['tmux', '[command]', 'Keeps terminal sessions running on the server even when you disconnect, with several windows in one. Ctrl+B then d detaches; "tmux attach" comes back.', 'tmux new -s work', undefined, { keywords: 'screen multiplexer detach persistent' }],
    ['screen', '[options]', 'The older way to keep sessions running after you disconnect. Ctrl+A then d detaches; screen -r comes back.', 'screen -r'],
    ['bash', '[script]', 'Runs a script with bash, or starts a new bash shell.', 'bash install.sh'],
  ]),
  ...section('Editors and pagers', [
    ['nano', '<file>', 'A simple text editor. The keys are listed at the bottom: ^ means Ctrl. Ctrl+O saves, Ctrl+X quits.', 'sudo nano /etc/hosts', undefined, { keywords: 'edit editor text' }],
    ['vim', '<file>', 'A powerful editor with modes. Press i to type, Esc to stop typing, then :wq and Enter to save and quit, or :q! to quit without saving.', 'vim ~/.bashrc', undefined, { keywords: 'vi edit editor quit exit' }],
    ['vi', '<file>', 'The classic editor, often vim under another name. i to type, Esc, then :wq to save and quit or :q! to quit without saving.', 'vi /etc/fstab', undefined, { keywords: 'vim edit editor quit exit' }],
    ['more', '<file>', 'Shows a file a screen at a time; Space goes on, q quits. less does more.', 'more README'],
  ]),
];

export const LINUX_TASKS: LinuxTask[] = [
  {
    id: 'disk-full', title: 'Find out what is filling a disk',
    text: 'See which disk is full, then which folders use the most space.',
    steps: ['df -h', 'sudo du -xh --max-depth=1 / | sort -h | tail -15', 'sudo du -xh --max-depth=1 /var | sort -h | tail -15', '# old logs from systemd can be trimmed:', 'sudo journalctl --vacuum-size=200M'],
    keywords: 'disk full space no space left',
  },
  {
    id: 'service-failed', title: 'Find out why a service won\'t start',
    text: 'Look at its state, then its recent log lines, fix the cause and start it again.',
    steps: ['systemctl status nginx', 'journalctl -u nginx -n 50 --no-pager', '# check the settings if the service has a test option, e.g.:', 'sudo nginx -t', 'sudo systemctl restart nginx'],
    keywords: 'service failed start error systemctl',
  },
  {
    id: 'add-admin', title: 'Add a user who can use sudo',
    text: 'Make the user, give them a password and put them in the admin group (sudo on Debian and Ubuntu, wheel on Fedora and RHEL).',
    steps: ['sudo adduser alice', 'sudo usermod -aG sudo alice', '# Fedora/RHEL: sudo usermod -aG wheel alice', 'groups alice'],
    keywords: 'create user admin sudoers',
  },
  {
    id: 'ssh-keys', title: 'Log in to a server with a key instead of a password',
    text: 'Make a key pair on your computer, copy the public half to the server, then test.',
    steps: ['ssh-keygen -t ed25519 -C "my laptop"', 'ssh-copy-id admin@server', 'ssh admin@server', '# once that works, passwords can be turned off in /etc/ssh/sshd_config (PasswordAuthentication no)'],
    keywords: 'ssh key passwordless authorized_keys',
  },
  {
    id: 'open-port', title: 'Open a port in the firewall',
    text: 'Ubuntu uses ufw; Fedora, RHEL and similar use firewalld. Allow SSH before turning a firewall on over SSH.',
    steps: ['# Ubuntu (ufw):', 'sudo ufw allow OpenSSH', 'sudo ufw allow 443/tcp', 'sudo ufw enable', 'sudo ufw status', '# Fedora/RHEL (firewalld):', 'sudo firewall-cmd --add-port=443/tcp --permanent', 'sudo firewall-cmd --reload'],
    keywords: 'firewall port allow',
  },
  {
    id: 'whats-listening', title: 'See what is listening on a port',
    text: 'List listening ports with the program behind each, or ask about one port.',
    steps: ['sudo ss -tulpn', 'sudo ss -tulpn | grep :80', 'sudo lsof -i :80'],
    keywords: 'port in use address already in use listening',
  },
  {
    id: 'update', title: 'Update the system',
    text: 'Refresh the package lists and install the updates. Restart if a new kernel was installed.',
    steps: ['# Debian/Ubuntu:', 'sudo apt update && sudo apt upgrade', '# Fedora/RHEL:', 'sudo dnf upgrade', '# Arch:', 'sudo pacman -Syu'],
    keywords: 'upgrade patch updates',
  },
  {
    id: 'cron', title: 'Run a script every night',
    text: 'Add a line to your schedule: minute, hour, day of month, month, day of week, then the command. This one runs at 2:30 every night.',
    steps: ['crontab -e', '30 2 * * * /home/alice/backup.sh >> /home/alice/backup.log 2>&1', 'crontab -l'],
    keywords: 'cron schedule nightly timer',
  },
  {
    id: 'mount-usb', title: 'Use a USB stick or new disk',
    text: 'Find the device, make a folder for it and mount it. Unmount before unplugging.',
    steps: ['lsblk -f', 'sudo mkdir -p /mnt/usb', 'sudo mount /dev/sdb1 /mnt/usb', 'ls /mnt/usb', 'sudo umount /mnt/usb'],
    keywords: 'usb mount disk drive',
  },
  {
    id: 'big-files', title: 'Find big or old files',
    text: 'List the biggest files under a folder, or the ones not changed for a long time.',
    steps: ['sudo find / -xdev -type f -size +500M -exec ls -lh {} \\; 2>/dev/null', 'find ~/Downloads -type f -mtime +90'],
    keywords: 'large files cleanup',
  },
  {
    id: 'permissions', title: 'Fix "Permission denied"',
    text: 'See who owns the file and who you are. Then either run the command with sudo, change the owner, or change the permissions.',
    steps: ['ls -l file.txt', 'id', 'sudo chown $USER file.txt', 'chmod u+rw file.txt', '# a script that won\'t run needs the run permission:', 'chmod +x script.sh'],
    keywords: 'permission denied access',
  },
  {
    id: 'network-check', title: 'Check a network connection step by step',
    text: 'Work outwards: your address, the gateway, the internet by address, then by name.',
    steps: ['ip -br addr', 'ip route', 'ping -c 3 $(ip route | awk \'/default/ {print $3; exit}\')', 'ping -c 3 1.1.1.1', 'ping -c 3 example.com', 'cat /etc/resolv.conf'],
    keywords: 'no internet troubleshoot dns network',
  },
  {
    id: 'quit-vim', title: 'Get out of vim',
    text: 'Press Esc first so vim stops typing, then one of these and Enter.',
    steps: [':wq     # save and quit', ':q!     # quit without saving', ':w      # save and stay'],
    keywords: 'exit vi stuck quit editor',
  },
  {
    id: 'keep-running', title: 'Keep a long job running after you disconnect',
    text: 'Start it inside tmux, detach, and come back later, even from another computer.',
    steps: ['tmux new -s job', './long-task.sh', '# press Ctrl+B, then d, to detach', 'tmux ls', 'tmux attach -t job'],
    keywords: 'tmux screen nohup background disconnect',
  },
];

// ---------- help added by other extensions ----------

/** Topics other extensions added, after the built-in ones. */
const ADDED_CATEGORIES: string[] = [];

/** Every topic: the built-in ones, then those other extensions added. */
export function linuxCategories(): string[] {
  return [...LINUX_CATEGORIES, ...ADDED_CATEGORIES];
}

/** Help another extension shares under the topic "linux.help" (the Ansible extension, for one). */
export interface LinuxHelpPack {
  /** The topic its commands are listed under, in English (the extension translates it). */
  category: string;
  commands?: { cmd: string; args?: string; text: string; example?: string; options?: { flag: string; text: string }[]; admin?: boolean; keywords?: string }[];
  tasks?: { id: string; title: string; text: string; steps: string[]; keywords?: string }[];
}

const isStr = (v: unknown, max = 2000): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const optStr = (v: unknown): string | undefined => (isStr(v) ? v : undefined);

/**
 * Adds another extension's commands and tasks to the reference. The pack comes from another
 * extension, so anything malformed is skipped, and nothing replaces a command or task already
 * there. Returns how many entries were added.
 */
export function addLinuxHelp(pack: unknown): number {
  const p = (pack ?? {}) as Record<string, unknown>;
  if (!isStr(p.category, 60)) return 0;
  const category = p.category;
  let added = 0;
  for (const raw of Array.isArray(p.commands) ? p.commands : []) {
    const c = (raw ?? {}) as Record<string, unknown>;
    if (!isStr(c.cmd, 60) || !isStr(c.text) || LINUX_COMMANDS.some((x) => x.cmd === c.cmd)) continue;
    const options = (Array.isArray(c.options) ? c.options : [])
      .map((o) => (o ?? {}) as Record<string, unknown>)
      .filter((o) => isStr(o.flag, 80) && isStr(o.text))
      .map((o) => ({ flag: o.flag as string, text: o.text as string }));
    LINUX_COMMANDS.push({ cmd: c.cmd, args: optStr(c.args) ?? '', category, text: c.text, example: optStr(c.example), options: options.length ? options : undefined, admin: c.admin === true || undefined, keywords: optStr(c.keywords) });
    added++;
  }
  for (const raw of Array.isArray(p.tasks) ? p.tasks : []) {
    const t = (raw ?? {}) as Record<string, unknown>;
    if (!isStr(t.id, 60) || !isStr(t.title, 200) || !isStr(t.text) || !Array.isArray(t.steps) || LINUX_TASKS.some((x) => x.id === t.id)) continue;
    const steps = t.steps.filter((x): x is string => typeof x === 'string');
    if (!steps.length) continue;
    LINUX_TASKS.push({ id: t.id, title: t.title, text: t.text, steps, keywords: optStr(t.keywords) });
    added++;
  }
  if (added && !linuxCategories().includes(category)) ADDED_CATEGORIES.push(category);
  return added;
}

// ---------- reading a command line ----------

/** Programs that run the command after them: they and their own flags are skipped to find the real command. */
const WRAPPERS = new Set(['sudo', 'doas', 'time', 'nohup', 'nice', 'exec', 'command', 'builtin', 'env', 'watch', 'xargs', 'stdbuf', 'timeout']);
const WRAPPER_ARGS: Record<string, Set<string>> = {
  sudo: new Set(['-u', '-g', '-h', '-p', '-C', '-D', '-r', '-t', '-U']),
  nice: new Set(['-n']),
  watch: new Set(['-n']),
  xargs: new Set(['-n', '-I', '-d', '-P', '-L', '-s', '-E']),
  timeout: new Set(['-s', '-k']),
};

/** Splits a prompt such as "alice@web01:~/site$ " off the front of a line. */
export interface PromptParts {
  prompt: string;
  user?: string;
  host?: string;
  path?: string;
  /** The last character: $ for a user, # for root, % or > for other shells. */
  sigil: string;
  /** The text after the prompt. */
  rest: string;
  /** Text in brackets before the prompt, such as a Python virtual environment. */
  env?: string;
  /** Git Bash and MSYS2 on Windows: the environment the prompt names, such as MINGW64 or UCRT64. */
  system?: string;
}

const PROMPTS: RegExp[] = [
  // (venv) alice@web01:~/site$   ·   alice@web01 ~/site %   ·   root@web01:/etc#
  /^(?<env>\([^)]{1,40}\)\s+)?(?<user>[a-z_][\w.-]{0,31})@(?<host>[\w.-]{1,63})(?::|\s+)(?<path>[~/][^\s$#%>]*)?\s?(?:\((?<branch>[^)]{1,60})\)\s?)?(?<sigil>[$#%>])(?:\s|$)/i,
  // [alice@web01 site]$   ·   [root@web01 ~]#
  /^(?<env>\([^)]{1,40}\)\s+)?\[(?<user>[a-z_][\w.-]{0,31})@(?<host>[\w.-]{1,63})\s+(?<path>[^\]]*)\](?<sigil>[$#])(?:\s|$)/i,
  // bash-5.1$   ·   sh-4.4#
  /^(?<env>)(?<path>)(?<user>)(?<host>)(?<shell>(?:ba|z|k|da)?sh(?:-[\d.]+)?)(?<sigil>[$#%])(?:\s|$)/,
  // The second line of a two-line prompt (Git Bash, MSYS2, many themes): just $ and what is typed.
  // A lone # is left out here: it could be a comment; explainScreen accepts it under a prompt header.
  /^(?<env>)(?<path>)(?<user>)(?<host>)(?<sigil>\$)(?:\s|$)/,
];

/** The MSYS2 environments Git Bash and MSYS2 put in their prompt. */
const MSYS_SYSTEMS = 'MINGW64|MINGW32|UCRT64|CLANG64|CLANG32|CLANGARM64|MSYS';

// The first line of a two-line prompt: user@host, maybe an MSYS2 environment, then the folder and
// maybe a git branch in brackets. Git Bash: "alice@PC MINGW64 ~/project (main)".
const PROMPT_HEADER = new RegExp(`^(?<user>[a-z_][\\w.-]{0,31})@(?<host>[\\w.-]{1,63})(?:\\s+(?<system>${MSYS_SYSTEMS}))?(?::|\\s+)(?<path>[~/].*?)(?:\\s+\\((?<branch>[^)]{1,60})\\))?\\s*$`, 'i');

export interface PromptHeader {
  user: string;
  host: string;
  path: string;
  system?: string;
  branch?: string;
}

/** The first line of a two-line prompt, such as Git Bash's "alice@PC MINGW64 ~". Only a prompt when a $ or # line follows. */
export function parsePromptHeader(line: string): PromptHeader | null {
  const m = PROMPT_HEADER.exec(line.trimEnd());
  if (!m?.groups) return null;
  const g = m.groups;
  return { user: g.user, host: g.host, path: g.path.trimEnd(), system: g.system?.toUpperCase() || undefined, branch: g.branch || undefined };
}

/** A line with only an environment name in brackets, such as conda's "(base)" above a two-line prompt. */
export function parseEnvLine(line: string): string | null {
  const m = /^\(([\w.@ -]{1,40})\)\s*$/.exec(line);
  return m ? m[1].trim() : null;
}

/** The sigil line under a prompt header: "$ ls" or, for root, "# ls". */
export function parseSigilLine(line: string): PromptParts | null {
  const m = /^([$#])(?:\s|$)/.exec(line);
  return m ? { prompt: m[0].trimEnd(), sigil: m[1], rest: line.slice(m[0].length) } : null;
}

export function parsePrompt(line: string): PromptParts | null {
  for (const re of PROMPTS) {
    const m = re.exec(line);
    if (!m?.groups) continue;
    const g = m.groups;
    return {
      prompt: m[0].trimEnd(),
      user: g.user || undefined, host: g.host || undefined, path: g.path || undefined,
      sigil: g.sigil, rest: line.slice(m[0].length), env: g.env?.trim().replace(/^\(|\)$/g, '') || undefined,
    };
  }
  return null;
}

/** Words of a command line, quotes removed; pipes and ;, && and || separate commands. */
export function splitCommands(line: string): string[][] {
  const out: string[][] = [[]];
  let word = '';
  let has = false;
  let quote: string | null = null;
  const push = () => { if (has) out[out.length - 1].push(word); word = ''; has = false; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
      continue;
    }
    if (c === '\'' || c === '"') { quote = c; has = true; continue; }
    if (c === '\\' && i + 1 < line.length) { word += line[++i]; has = true; continue; }
    if (/\s/.test(c)) { push(); continue; }
    if (c === '|' || c === ';' || c === '&') {
      push();
      if ((c === '|' || c === '&') && line[i + 1] === c) i++;
      if (out[out.length - 1].length) out.push([]);
      continue;
    }
    if (c === '#' && !has) break; // a comment
    word += c;
    has = true;
  }
  push();
  return out.filter((w) => w.length);
}

export interface ExplainedOption {
  /** As typed. */
  typed: string;
  option?: LinuxOption;
}

export interface ExplainedCommand {
  /** The words of this part of the line. */
  words: string[];
  /** Wrappers in front, such as sudo. */
  wrappers: string[];
  /** The program (and sub-command) as typed. */
  name: string;
  command?: LinuxCommand;
  options: ExplainedOption[];
}

function optionSpellings(o: LinuxOption): string[] {
  return o.flag.split(', ').map((f) => f.split(/[\s=<]/)[0]).filter(Boolean);
}

/** The reference entry for a program name and the words after it (sub-commands such as "systemctl status"). */
export function findCommand(name: string, rest: string[] = []): { command?: LinuxCommand; used: number } {
  const base = name.split('/').pop() ?? name;
  const prog = base === 'yum' ? 'dnf' : base === 'apt-get' ? 'apt' : base;
  const sub = rest.find((w) => !w.startsWith('-'));
  if (sub) {
    const two = LINUX_COMMANDS.find((c) => c.cmd === `${prog} ${sub}`);
    if (two) return { command: two, used: 1 };
  }
  if (prog === 'ip' && sub) {
    const short: Record<string, string> = { a: 'addr', address: 'addr', r: 'route', ro: 'route', l: 'link' };
    const hit = LINUX_COMMANDS.find((c) => c.cmd === `ip ${short[sub] ?? sub}`);
    if (hit) return { command: hit, used: 1 };
  }
  return { command: LINUX_COMMANDS.find((c) => c.cmd === prog), used: 0 };
}

/** Explains each command on a line: which program, what each option does. */
export function explainCommandLine(line: string): ExplainedCommand[] {
  const p = parsePrompt(line);
  const text = p ? p.rest : line.replace(/^\s*[$#]\s+/, '');
  return splitCommands(text).map((words) => {
    const wrappers: string[] = [];
    let i = 0;
    while (i < words.length) {
      const w = words[i];
      if (/^[A-Za-z_]\w*=/.test(w)) { i++; continue; } // VAR=value in front
      const base = w.split('/').pop() ?? w;
      if (!WRAPPERS.has(base)) break;
      wrappers.push(base);
      i++;
      while (i < words.length && words[i].startsWith('-')) {
        const takesValue = WRAPPER_ARGS[base]?.has(words[i]);
        i += takesValue ? 2 : 1;
      }
      if (base === 'timeout' && i < words.length && /^\d/.test(words[i])) i++;
    }
    const name = words[i] ?? '';
    const { command, used } = name ? findCommand(name, words.slice(i + 1)) : { command: undefined, used: 0 };
    const args = words.slice(i + 1);
    let subSkipped = used;
    const options: ExplainedOption[] = [];
    for (const w of args) {
      if (subSkipped && !w.startsWith('-')) { subSkipped--; continue; }
      if (w === '--') break;
      const opts = command?.options ?? [];
      // A word the reference lists as an option, as is (aux, -ef, 755, u+x, status).
      const whole = opts.find((o) => optionSpellings(o).includes(w.split('=')[0]));
      if (whole) { options.push({ typed: w, option: whole }); continue; }
      if (/^--[\w-]/.test(w)) { options.push({ typed: w }); continue; }
      if (/^-[A-Za-z0-9]{2,}$/.test(w)) {
        // Bundled short flags: -lah is -l -a -h.
        for (const ch of w.slice(1)) {
          const hit = opts.find((o) => optionSpellings(o).includes(`-${ch}`));
          options.push({ typed: `-${ch}`, option: hit });
        }
        continue;
      }
      if (/^-[A-Za-z0-9]$/.test(w)) options.push({ typed: w });
    }
    return { words, wrappers, name, command, options };
  });
}

// ---------- search ----------

export type LinuxResult = { kind: 'command'; command: LinuxCommand; score: number } | { kind: 'task'; task: LinuxTask; score: number };

function fold(s: string): string {
  return s.toLowerCase().normalize('NFKC');
}

/** Searches the reference: a command name scores highest, then words in the text. */
export function searchLinux(query: string, translate: (s: string) => string = (s) => s, category?: LinuxCategory): LinuxResult[] {
  const q = fold(query.trim());
  if (!q) return [];
  // A typed command line: show what it runs first.
  const typed = explainCommandLine(query).map((c) => c.command).filter((c): c is LinuxCommand => !!c);
  const words = q.split(/\s+/).filter(Boolean);
  const out: LinuxResult[] = [];
  for (const c of LINUX_COMMANDS) {
    if (category && c.category !== category) continue;
    const name = fold(c.cmd);
    const hay = fold(`${c.cmd} ${c.args} ${c.text} ${translate(c.text)} ${c.keywords ?? ''} ${c.category} ${translate(c.category)} ${(c.options ?? []).map((o) => `${o.flag} ${o.text} ${translate(o.text)}`).join(' ')}`);
    let score = 0;
    const at = typed.indexOf(c);
    if (at >= 0) score += 200 - at;
    if (name === q) score += 100;
    else if (name.startsWith(q)) score += 60;
    if (words.every((w) => hay.includes(w))) score += 10 + words.filter((w) => name.split(' ').includes(w)).length * 20;
    if (score) out.push({ kind: 'command', command: c, score });
  }
  if (!category) {
    for (const t of LINUX_TASKS) {
      const hay = fold(`${t.title} ${translate(t.title)} ${t.text} ${translate(t.text)} ${t.keywords ?? ''} ${t.steps.join(' ')}`);
      if (words.every((w) => hay.includes(w))) out.push({ kind: 'task', task: t, score: 15 });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

export function linuxSyntax(c: LinuxCommand): string {
  return c.args ? `${c.cmd} ${c.args}` : c.cmd;
}

/** Every English text the reference shows, for the translation check. */
export function linuxTexts(): string[] {
  return [
    ...LINUX_CATEGORIES,
    ...LINUX_COMMANDS.flatMap((c) => [c.text, ...(c.options ?? []).map((o) => o.text)]),
    ...LINUX_TASKS.flatMap((t) => [t.title, t.text]),
  ];
}

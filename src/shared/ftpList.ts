// Parses FTP folder listings: MLSD/MLST facts (RFC 3659), and for older servers the Unix
// "ls -l" and Windows/IIS "DOS" styles that LIST returns. Pure, so it can be tested.

export interface FtpEntry {
  name: string;
  kind: 'dir' | 'file' | 'link' | 'other';
  size: number;
  /** Milliseconds since the epoch; 0 when unknown. */
  mtime: number;
  /** Permission bits when the server gives them (UNIX.mode or ls -l). */
  mode?: number;
}

/** "20241231235959" or with ".sss", always UTC. */
function mlsdTime(v: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(v);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
}

export function parseMlsd(text: string): FtpEntry[] {
  const out: FtpEntry[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^ /, '');
    const sp = line.indexOf(' ');
    if (!line.trim() || sp < 0) continue;
    const facts: Record<string, string> = {};
    for (const f of line.slice(0, sp).split(';')) {
      const eq = f.indexOf('=');
      if (eq > 0) facts[f.slice(0, eq).toLowerCase()] = f.slice(eq + 1);
    }
    const name = line.slice(sp + 1);
    const type = (facts.type ?? '').toLowerCase();
    if (type === 'cdir' || type === 'pdir' || name === '.' || name === '..') continue;
    const kind = type === 'dir' ? 'dir' : type === 'file' ? 'file' : /^os\.unix=(slink|symlink)/.test(type) ? 'link' : type ? 'other' : 'file';
    const rawMode = facts['unix.mode']?.replace(/^0o/i, ''); // some servers write 0o755
    const mode = rawMode && /^[0-7]+$/.test(rawMode) ? parseInt(rawMode, 8) : undefined;
    out.push({ name, kind, size: Number(facts.size ?? facts.sizd ?? 0) || 0, mtime: facts.modify ? mlsdTime(facts.modify) : 0, mode });
  }
  return out;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function modeBits(perms: string): number {
  let m = 0;
  for (let i = 0; i < 9; i++) if (perms[i] && perms[i] !== '-') m |= 1 << (8 - i);
  return m;
}

/** LIST output in Unix or DOS style. `now` decides the year for recent Unix dates. */
export function parseFtpList(text: string, now = new Date()): FtpEntry[] {
  const out: FtpEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^total \d+/.test(line)) continue;
    // Unix: drwxr-xr-x  2 user group  4096 Jan  5 12:34 name   (or "Jan  5  2023")
    const u = /^([-dlbcps])([-rwxsStTl]{9})[+.@]?\s+\d+\s+\S+\s+(?:\S+\s+)?(\d+)\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}:\d{2}|\d{4})\s(.+)$/.exec(line);
    if (u) {
      let name = u[7];
      const kind = u[1] === 'd' ? 'dir' : u[1] === '-' ? 'file' : u[1] === 'l' ? 'link' : 'other';
      if (kind === 'link') name = name.replace(/ -> .*$/, '');
      if (name === '.' || name === '..') continue;
      const month = MONTHS.indexOf(u[4].toLowerCase());
      let mtime = 0;
      if (month >= 0) {
        if (u[6].includes(':')) {
          const [hh, mm] = u[6].split(':').map(Number);
          let year = now.getUTCFullYear();
          // Without a year the date is within the last six months; a future date means last year.
          if (Date.UTC(year, month, +u[5]) > now.getTime() + 86400000) year--;
          mtime = Date.UTC(year, month, +u[5], hh, mm);
        } else mtime = Date.UTC(+u[6], month, +u[5]);
      }
      out.push({ name, kind, size: Number(u[3]), mtime, mode: modeBits(u[2]) });
      continue;
    }
    // DOS/IIS: 01-05-24  12:34PM       <DIR>          name   or a size instead of <DIR>
    const d = /^(\d{2})-(\d{2})-(\d{2,4})\s+(\d{1,2}):(\d{2})(AM|PM)?\s+(<DIR>|\d+)\s+(.+)$/i.exec(line);
    if (d) {
      let year = Number(d[3]);
      if (year < 100) year += year < 70 ? 2000 : 1900;
      let hour = Number(d[4]);
      if (d[6]) hour = (hour % 12) + (d[6].toUpperCase() === 'PM' ? 12 : 0);
      const dir = d[7].toUpperCase() === '<DIR>';
      out.push({ name: d[8], kind: dir ? 'dir' : 'file', size: dir ? 0 : Number(d[7]), mtime: Date.UTC(year, Number(d[1]) - 1, Number(d[2]), hour, Number(d[5])) });
    }
  }
  return out;
}

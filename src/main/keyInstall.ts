// Adds a public key to ~/.ssh/authorized_keys on a server over SFTP, the way ssh-copy-id does,
// without running shell commands on the server. Electron-free.
import type { SFTPWrapper } from 'ssh2';

export interface InstallResult {
  added: boolean;
  path: string;
  /** Extra advice, e.g. for Windows servers. */
  note?: string;
}

const p = <T>(fn: (cb: (err: Error | null | undefined, v?: T) => void) => void) =>
  new Promise<T>((resolve, reject) => fn((err, v) => (err ? reject(err) : resolve(v as T))));

function readAll(sftp: SFTPWrapper, path: string): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    sftp.readFile(path, (err: Error & { code?: number } | undefined, data: Buffer) => {
      if (!err) return resolve(data);
      if (err.code === 2) return resolve(null); // no such file
      reject(err);
    });
  });
}

async function exists(sftp: SFTPWrapper, path: string): Promise<boolean> {
  try {
    await p((cb) => sftp.stat(path, cb));
    return true;
  } catch {
    return false;
  }
}

/** The base64 key blob of a one-line public key, used to spot it among existing lines. */
export function keyBlob(line: string): string {
  const parts = line.trim().split(/\s+/);
  const i = parts.findIndex((x) => /^(ssh-|ecdsa-|sk-)/.test(x));
  return i >= 0 ? parts[i + 1] ?? '' : '';
}

export async function installPublicKey(sftp: SFTPWrapper, publicKey: string): Promise<InstallResult> {
  const line = publicKey.trim().split(/\r?\n/)[0];
  const blob = keyBlob(line);
  if (!blob) throw new Error('That does not look like an OpenSSH public key.');
  const home = (await p<string>((cb) => sftp.realpath('.', cb))).replace(/\/$/, '');
  const dir = `${home}/.ssh`;
  const file = `${dir}/authorized_keys`;
  const windows = /^\/[A-Za-z]:/.test(home);
  const note = windows
    ? 'This looks like a Windows server. If the account is an administrator, OpenSSH reads C:\\ProgramData\\ssh\\administrators_authorized_keys instead.'
    : undefined;

  if (!(await exists(sftp, dir))) await p((cb) => sftp.mkdir(dir, { mode: 0o700 }, cb));
  const current = await readAll(sftp, file);
  const text = current?.toString('utf8') ?? '';
  if (text.split(/\r?\n/).some((l) => keyBlob(l) === blob)) return { added: false, path: file, note };

  const addition = Buffer.from(`${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`, 'utf8');
  const handle = await p<Buffer>((cb) => sftp.open(file, 'a', { mode: 0o600 }, cb));
  try {
    await p((cb) => sftp.write(handle, addition, 0, addition.length, current?.length ?? 0, cb));
  } finally {
    await p((cb) => sftp.close(handle, cb)).catch(() => {});
  }
  // sshd refuses keys when the folder or file is writable by others.
  if (!windows) {
    await p((cb) => sftp.chmod(dir, 0o700, cb)).catch(() => {});
    await p((cb) => sftp.chmod(file, 0o600, cb)).catch(() => {});
  }
  return { added: true, path: file, note };
}

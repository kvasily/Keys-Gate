// File operations a script can run over a session's SFTP channel (skrt.sftp). Electron-free.
import type { SFTPWrapper } from 'ssh2';
import { RemoteFs } from './fileOps';

export type ScriptSftpOp = 'list' | 'upload' | 'download' | 'mkdir' | 'remove' | 'rename' | 'exists' | 'stat' | 'realpath';

export async function runSftpOp(sftp: SFTPWrapper, op: ScriptSftpOp, args: string[]): Promise<unknown> {
  const fs = new RemoteFs(sftp);
  const need = (n: number) => {
    if (args.length < n || args.slice(0, n).some((a) => typeof a !== 'string' || !a)) throw new Error(`sftp.${op} needs ${n} path${n === 1 ? '' : 's'}.`);
  };
  switch (op) {
    case 'list': {
      const l = await fs.list(args[0] || '.');
      return l.entries.map((e) => ({ name: e.name, type: e.kind, size: e.size, modified: new Date(e.mtime).toISOString(), mode: e.mode }));
    }
    case 'stat': {
      need(1);
      const st = await fs.stat(args[0]);
      return { size: st.size, modified: new Date(st.mtime * 1000).toISOString(), mode: st.mode & 0o7777, isDirectory: st.isDirectory() };
    }
    case 'realpath': return fs.realpath(args[0] || '.');
    case 'exists': need(1); return fs.exists(args[0]);
    case 'mkdir': need(1); await fs.mkdir(args[0]); return true;
    case 'remove': need(1); await fs.remove(args[0]); return true;
    case 'rename': need(2); await fs.rename(args[0], args[1]); return true;
    case 'upload':
      need(2);
      await new Promise<void>((res, rej) => sftp.fastPut(args[0], args[1], (err) => (err ? rej(err) : res())));
      return true;
    case 'download':
      need(2);
      await new Promise<void>((res, rej) => sftp.fastGet(args[0], args[1], (err) => (err ? rej(err) : res())));
      return true;
  }
  throw new Error(`Unknown SFTP operation ${op}`);
}

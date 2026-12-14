// FTP and FTPS sessions. They open in the file browser (like SFTP) rather than a terminal:
// `fs` is the remote side the browser and transfer queue use. Electron-free.
import { createReadStream, createWriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { BaseConnection } from './connection';
import { FtpClient, ftpSecurity, type FtpLogin } from './ftpClient';
import type { FileBackend } from './fileOps';
import { joinRemote, sortEntries, type FileEntry, type FileKind, type Listing } from '../shared/sftp';

/** Absolute remote path: relative paths are taken from `cwd`; "." and ".." are resolved. */
export function resolveFtpPath(cwd: string, path: string): string {
  const parts = (path.startsWith('/') ? path : `${cwd}/${path}`).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop(); else out.push(p);
  }
  return `/${out.join('/')}`;
}

export class FtpFs implements FileBackend {
  constructor(private readonly ftp: FtpClient, private home = '/') {}

  async realpath(path: string): Promise<string> {
    return resolveFtpPath(this.home, path || '.');
  }

  async list(path: string): Promise<Listing> {
    const abs = await this.realpath(path);
    const entries: FileEntry[] = (await this.ftp.list(abs)).map((e) => ({ name: e.name, kind: e.kind, size: e.size, mtime: e.mtime, mode: e.mode ?? -1 }));
    return { path: abs, entries: sortEntries(entries) };
  }

  mkdir(path: string): Promise<void> {
    return this.ftp.mkdir(path);
  }

  rename(from: string, to: string): Promise<void> {
    return this.ftp.rename(from, to);
  }

  async remove(path: string): Promise<void> {
    const info = await this.ftp.info(path);
    if (info?.kind === 'dir') {
      for (const e of (await this.list(path)).entries) await this.remove(joinRemote(path, e.name));
      await this.ftp.rmdir(path);
    } else await this.ftp.deleteFile(path);
  }

  async exists(path: string): Promise<boolean> {
    return (await this.ftp.info(path)) !== null;
  }

  async info(path: string): Promise<{ kind: FileKind; size: number }> {
    const i = await this.ftp.info(path);
    if (!i) throw new Error(`${path} does not exist.`);
    return i;
  }

  get(remote: string, local: string, onBytes: (n: number) => void): Promise<void> {
    return this.ftp.download(remote, createWriteStream(local), onBytes);
  }

  put(local: string, remote: string, onBytes: (n: number) => void): Promise<void> {
    return this.ftp.upload(createReadStream(local), remote, onBytes);
  }
}

export class FtpConnection extends BaseConnection {
  fs: FtpFs | null = null;
  private client: FtpClient | null = null;

  connect(): void {
    const { host, port } = this.session;
    this.connecting(`Connecting to ${host}:${port} (FTP)...`);
    this.open().catch((err: Error) => this.finish(err.message));
  }

  private async login(): Promise<FtpLogin | null> {
    const s = this.session;
    const user = s.username?.trim() || 'anonymous';
    if (user === 'anonymous' || user === 'ftp') return { user, password: 'guest@' };
    const saved = s.encryptedPassword ? this.host.decryptPassword(s.encryptedPassword) : null;
    if (saved != null) return { user, password: saved };
    const answers = await this.host.askCredentials({
      requestId: randomUUID(), connectionId: this.id, title: 'Password', instructions: `${user}@${s.host}`,
      prompts: [{ prompt: 'Password:', echo: false }],
    });
    return answers ? { user, password: answers[0] } : null;
  }

  private async open(): Promise<void> {
    const security = ftpSecurity(this.session);
    const client = await FtpClient.connect(this.session, this.host, () => this.login(), (m) => this.progress(m), this.session.trace ? (l) => this.trace(l) : undefined);
    if (this.closedByUser) { client.destroy(); return this.finish(); }
    this.client = client;
    client.onClose(() => this.finish('The server closed the connection.'));
    this.fs = new FtpFs(client, await client.pwd());
    this.connected(`Connected to ${this.session.host} (${security === 'none' ? 'FTP, not encrypted' : `FTPS, ${security} TLS`})`);
  }

  write(_data: string): void {
    // A file browser session: nothing is typed into it.
  }

  writeBytes(_data: Uint8Array): void {}

  close(): void {
    this.closedByUser = true;
    const c = this.client;
    if (!c) return this.finish();
    void c.quit().finally(() => this.finish());
  }
}

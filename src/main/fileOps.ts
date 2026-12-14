// Remote (SFTP) and local file operations plus a transfer queue. Electron-free for testing.
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { SFTPWrapper, Stats } from 'ssh2';
import {
  isSafeName, joinRemote, sortEntries, type FileEntry, type FileKind, type Listing, type TransferProgress, type TransferRequest,
} from '../shared/sftp';

const S_IFMT = 0o170000, S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;

function kindOf(mode: number): FileKind {
  switch (mode & S_IFMT) {
    case S_IFDIR: return 'dir';
    case S_IFREG: return 'file';
    case S_IFLNK: return 'link';
    default: return 'other';
  }
}

const p = <T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void) =>
  new Promise<T>((res, rej) => fn((err, v) => (err ? rej(err) : res(v))));

// ---------- remote ----------

/** A remote file system the file browser and transfer queue can use (SFTP or FTP). */
export interface FileBackend {
  realpath(path: string): Promise<string>;
  list(path: string): Promise<Listing>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Folder or file, and its size. */
  info(path: string): Promise<{ kind: FileKind; size: number }>;
  /** Copies a remote file to a local path; `onBytes` gets the running total. */
  get(remote: string, local: string, onBytes: (n: number) => void): Promise<void>;
  put(local: string, remote: string, onBytes: (n: number) => void): Promise<void>;
}

export class RemoteFs implements FileBackend {
  constructor(private readonly sftp: SFTPWrapper) {}

  realpath(path: string): Promise<string> {
    return p<string>((cb) => this.sftp.realpath(path, cb));
  }

  stat(path: string): Promise<Stats> {
    return p<Stats>((cb) => this.sftp.stat(path, cb));
  }

  async list(path: string): Promise<Listing> {
    const abs = await this.realpath(path || '.');
    const raw = await p<{ filename: string; attrs: Stats }[]>((cb) => this.sftp.readdir(abs, cb as never));
    const entries: FileEntry[] = [];
    for (const r of raw) {
      if (r.filename === '.' || r.filename === '..') continue;
      let kind = kindOf(r.attrs.mode);
      if (kind === 'link') {
        // Show links to folders as folders so they can be opened.
        try { if (kindOf((await this.stat(joinRemote(abs, r.filename))).mode) === 'dir') kind = 'dir'; } catch { /* dangling */ }
      }
      entries.push({ name: r.filename, kind, size: r.attrs.size, mtime: r.attrs.mtime * 1000, mode: r.attrs.mode & 0o7777 });
    }
    return { path: abs, entries: sortEntries(entries) };
  }

  mkdir(path: string): Promise<void> {
    return p<void>((cb) => this.sftp.mkdir(path, cb as never));
  }

  rename(from: string, to: string): Promise<void> {
    return p<void>((cb) => this.sftp.rename(from, to, cb as never));
  }

  async remove(path: string): Promise<void> {
    const st = await p<Stats>((cb) => this.sftp.lstat(path, cb));
    if (kindOf(st.mode) === 'dir') {
      const { entries } = await this.list(path);
      for (const e of entries) await this.remove(joinRemote(path, e.name));
      await p<void>((cb) => this.sftp.rmdir(path, cb as never));
    } else {
      await p<void>((cb) => this.sftp.unlink(path, cb as never));
    }
  }

  async exists(path: string): Promise<boolean> {
    try { await this.stat(path); return true; } catch { return false; }
  }

  async info(path: string): Promise<{ kind: FileKind; size: number }> {
    const st = await this.stat(path);
    return { kind: kindOf(st.mode), size: st.size };
  }

  get(remote: string, local: string, onBytes: (n: number) => void): Promise<void> {
    return p<void>((cb) => this.sftp.fastGet(remote, local, { step: (done) => onBytes(done) }, cb as never));
  }

  put(local: string, remote: string, onBytes: (n: number) => void): Promise<void> {
    return p<void>((cb) => this.sftp.fastPut(local, remote, { step: (done) => onBytes(done) }, cb as never));
  }
}

// ---------- local ----------

export async function listLocal(path: string): Promise<Listing> {
  const abs = resolve(path || homedir());
  const dirents = await fsp.readdir(abs, { withFileTypes: true });
  const entries: FileEntry[] = [];
  for (const d of dirents) {
    try {
      const st = await fsp.stat(join(abs, d.name));
      entries.push({
        name: d.name,
        kind: st.isDirectory() ? 'dir' : st.isFile() ? 'file' : d.isSymbolicLink() ? 'link' : 'other',
        size: st.size,
        mtime: st.mtimeMs,
        mode: st.mode & 0o7777,
      });
    } catch { /* unreadable entry: skip */ }
  }
  return { path: abs, entries: sortEntries(entries) };
}

/** Drive roots on Windows, "/" elsewhere. */
export function localRoots(): string[] {
  if (process.platform !== 'win32') return ['/'];
  const roots: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const r = `${String.fromCharCode(c)}:\\`;
    if (existsSync(r)) roots.push(r);
  }
  return roots;
}

export async function localMkdir(path: string): Promise<void> {
  await fsp.mkdir(path);
}

export async function localRename(from: string, to: string): Promise<void> {
  await fsp.rename(from, to);
}

export async function localRemove(path: string): Promise<void> {
  await fsp.rm(path, { recursive: true, force: false });
}

// ---------- transfers ----------

interface Job extends TransferProgress {
  req: TransferRequest;
  cancelled: boolean;
}

/**
 * Runs uploads and downloads one at a time per connection. Folders are transferred
 * recursively. Progress is reported through `onProgress`.
 */
export class TransferQueue {
  private jobs: Job[] = [];
  private running = false;

  constructor(
    private readonly connectionId: string,
    private readonly remote: FileBackend,
    private readonly onProgress: (p: TransferProgress) => void,
  ) {}

  enqueue(req: TransferRequest): string {
    const name = req.direction === 'upload' ? basename(req.source) : req.source.replace(/\/+$/, '').split('/').pop()!;
    const job: Job = {
      id: randomUUID(), connectionId: this.connectionId, direction: req.direction, name,
      transferred: 0, total: 0, state: 'queued', req, cancelled: false,
    };
    this.jobs.push(job);
    this.emit(job);
    void this.pump();
    return job.id;
  }

  cancel(id: string): void {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.state === 'done' || job.state === 'error') return;
    job.cancelled = true;
    if (job.state === 'queued') { job.state = 'cancelled'; this.emit(job); }
  }

  cancelAll(): void {
    for (const j of this.jobs) this.cancel(j.id);
  }

  private emit(job: Job): void {
    const { req: _req, cancelled: _c, ...progress } = job;
    this.onProgress({ ...progress });
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.next(); job; job = this.next()) {
        job.state = 'running';
        this.emit(job);
        try {
          if (job.req.direction === 'upload') await this.upload(job, job.req.source, job.req.targetDir);
          else await this.download(job, job.req.source, job.req.targetDir);
          job.state = job.cancelled ? 'cancelled' : 'done';
        } catch (err) {
          job.state = job.cancelled ? 'cancelled' : 'error';
          job.error = (err as Error).message;
        }
        this.emit(job);
      }
    } finally {
      this.running = false;
    }
  }

  private next(): Job | undefined {
    return this.jobs.find((j) => j.state === 'queued');
  }

  private check(job: Job): void {
    if (job.cancelled) throw new Error('Cancelled');
  }

  private async upload(job: Job, local: string, remoteDir: string): Promise<void> {
    this.check(job);
    const name = basename(local);
    if (!isSafeName(name)) throw new Error(`Bad file name: ${name}`);
    const target = joinRemote(remoteDir, name);
    const st = await fsp.stat(local);
    if (st.isDirectory()) {
      if (!(await this.remote.exists(target))) await this.remote.mkdir(target);
      for (const child of await fsp.readdir(local)) await this.upload(job, join(local, child), target);
      return;
    }
    job.total += st.size;
    await this.copy(job, (onBytes) => this.remote.put(local, target, onBytes));
  }

  private async download(job: Job, remote: string, localDir: string): Promise<void> {
    this.check(job);
    const name = remote.replace(/\/+$/, '').split('/').pop()!;
    if (!isSafeName(name)) throw new Error(`Bad file name: ${name}`);
    const target = join(localDir, name);
    const st = await this.remote.info(remote);
    if (st.kind === 'dir') {
      await fsp.mkdir(target, { recursive: true });
      const { entries } = await this.remote.list(remote);
      for (const e of entries) await this.download(job, joinRemote(remote, e.name), target);
      return;
    }
    job.total += st.size;
    await this.copy(job, (onBytes) => this.remote.get(remote, target, onBytes));
  }

  /** Runs one file copy, turning its byte count into (throttled) progress. */
  private async copy(job: Job, run: (onBytes: (n: number) => void) => Promise<void>): Promise<void> {
    const base = job.transferred;
    let last = 0;
    await run((n) => {
      job.transferred = base + n;
      const now = Date.now();
      if (now - last > 100) { last = now; this.emit(job); }
    });
  }
}

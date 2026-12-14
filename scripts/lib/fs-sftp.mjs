// A small SFTP subsystem for ssh2's Server that serves a real folder on disk.
// Used by the dev server and the tests. Not hardened: development only.
import fs from 'node:fs';
import path from 'node:path';
import ssh2 from 'ssh2';

const { OPEN_MODE, STATUS_CODE } = ssh2.utils.sftp;

/** Handles one SFTP session; `root` is the folder shown as "/". */
export function serveSftp(sftp, root) {
  const handles = new Map();
  let nextHandle = 0;
  const toLocal = (p) => {
    const norm = path.posix.normalize('/' + (p || '.')).replace(/^\/+/, '');
    const full = path.resolve(root, norm);
    if (full !== path.resolve(root) && !full.startsWith(path.resolve(root) + path.sep)) throw new Error('outside root');
    return full;
  };
  const toRemote = (full) => '/' + path.relative(root, full).split(path.sep).filter(Boolean).join('/');
  const handle = (value) => {
    const h = Buffer.alloc(4);
    h.writeUInt32BE(nextHandle++);
    handles.set(h.toString('hex'), value);
    return h;
  };
  const get = (h) => handles.get(h.toString('hex'));
  const attrs = (st) => ({ mode: st.mode, uid: st.uid, gid: st.gid, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
  const fail = (id, err) => sftp.status(id, err?.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : err?.code === 'EACCES' ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE, err?.message);
  const guard = (id, fn) => { try { fn(); } catch (e) { fail(id, e); } };

  sftp
    .on('REALPATH', (id, p) => guard(id, () => {
      const full = toLocal(p);
      sftp.name(id, [{ filename: toRemote(full), longname: toRemote(full), attrs: {} }]);
    }))
    .on('STAT', (id, p) => guard(id, () => sftp.attrs(id, attrs(fs.statSync(toLocal(p))))))
    .on('LSTAT', (id, p) => guard(id, () => sftp.attrs(id, attrs(fs.lstatSync(toLocal(p))))))
    .on('FSTAT', (id, h) => guard(id, () => sftp.attrs(id, attrs(fs.fstatSync(get(h).fd)))))
    .on('OPENDIR', (id, p) => guard(id, () => {
      const full = toLocal(p);
      if (!fs.statSync(full).isDirectory()) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      sftp.handle(id, handle({ dir: full, names: fs.readdirSync(full), sent: false }));
    }))
    .on('READDIR', (id, h) => guard(id, () => {
      const d = get(h);
      if (!d || d.sent) return sftp.status(id, STATUS_CODE.EOF);
      d.sent = true;
      sftp.name(id, d.names.map((n) => {
        const st = fs.lstatSync(path.join(d.dir, n));
        return { filename: n, longname: n, attrs: attrs(st) };
      }));
    }))
    .on('OPEN', (id, p, flags) => guard(id, () => {
      let mode = 'r';
      if (flags & OPEN_MODE.WRITE) mode = flags & OPEN_MODE.APPEND ? 'a' : flags & OPEN_MODE.TRUNC || flags & OPEN_MODE.CREAT ? 'w' : 'r+';
      if (flags & OPEN_MODE.READ && flags & OPEN_MODE.WRITE) mode = mode === 'w' ? 'w+' : 'r+';
      sftp.handle(id, handle({ fd: fs.openSync(toLocal(p), mode) }));
    }))
    .on('READ', (id, h, offset, length) => guard(id, () => {
      const buf = Buffer.alloc(length);
      const n = fs.readSync(get(h).fd, buf, 0, length, offset);
      if (n === 0) return sftp.status(id, STATUS_CODE.EOF);
      sftp.data(id, buf.subarray(0, n));
    }))
    .on('WRITE', (id, h, offset, data) => guard(id, () => {
      fs.writeSync(get(h).fd, data, 0, data.length, offset);
      sftp.status(id, STATUS_CODE.OK);
    }))
    .on('CLOSE', (id, h) => guard(id, () => {
      const v = get(h);
      if (v?.fd !== undefined) fs.closeSync(v.fd);
      handles.delete(h.toString('hex'));
      sftp.status(id, STATUS_CODE.OK);
    }))
    .on('MKDIR', (id, p, a) => guard(id, () => { fs.mkdirSync(toLocal(p), a?.mode ? { mode: a.mode & 0o777 } : undefined); sftp.status(id, STATUS_CODE.OK); }))
    .on('RMDIR', (id, p) => guard(id, () => { fs.rmdirSync(toLocal(p)); sftp.status(id, STATUS_CODE.OK); }))
    .on('REMOVE', (id, p) => guard(id, () => { fs.unlinkSync(toLocal(p)); sftp.status(id, STATUS_CODE.OK); }))
    .on('RENAME', (id, a, b) => guard(id, () => { fs.renameSync(toLocal(a), toLocal(b)); sftp.status(id, STATUS_CODE.OK); }))
    .on('SETSTAT', (id, p, a) => guard(id, () => { if (a?.mode !== undefined) fs.chmodSync(toLocal(p), a.mode & 0o777); sftp.status(id, STATUS_CODE.OK); }))
    .on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
}

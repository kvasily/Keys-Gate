import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { SkrtApi } from '../shared/api';

const api: SkrtApi = {
  loadSessions: () => ipcRenderer.invoke('sessions:load'),
  saveSessions: (tree) => ipcRenderer.invoke('sessions:save', tree),
  encryptSecret: (plain) => ipcRenderer.invoke('secret:encrypt', plain),
  chooseKeyFile: () => ipcRenderer.invoke('dialog:key-file'),
  listSerialPorts: () => ipcRenderer.invoke('serial:list'),
  listShells: () => ipcRenderer.invoke('shell:list'),
  listKeys: () => ipcRenderer.invoke('keys:list'),
  generateKey: (req) => ipcRenderer.invoke('keys:generate', req),
  importKey: () => ipcRenderer.invoke('keys:import'),
  importPpk: (token, passphrase) => ipcRenderer.invoke('keys:import-ppk', token, passphrase),
  installKey: (session, publicKey) => ipcRenderer.invoke('keys:install', session, publicKey),
  forgetPassphrases: () => ipcRenderer.invoke('keys:forget-passphrases'),
  loadLogins: () => ipcRenderer.invoke('logins:load'),
  saveLogins: (logins) => ipcRenderer.invoke('logins:save', logins),
  revealFile: (path) => ipcRenderer.send('file:reveal', path),
  appInfo: () => ipcRenderer.invoke('app:info'),

  open: (session, cols, rows) => ipcRenderer.invoke('conn:open', session, cols, rows),
  write: (id, data) => ipcRenderer.send('conn:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('conn:resize', id, cols, rows),
  close: (id) => ipcRenderer.send('conn:close', id),

  openSftp: (session) => ipcRenderer.invoke('sftp:open', session),
  sftpList: (id, path) => ipcRenderer.invoke('sftp:list', id, path),
  sftpMkdir: (id, path) => ipcRenderer.invoke('sftp:mkdir', id, path),
  sftpRename: (id, from, to) => ipcRenderer.invoke('sftp:rename', id, from, to),
  sftpRemove: (id, path) => ipcRenderer.invoke('sftp:remove', id, path),
  sftpTransfer: (id, req) => ipcRenderer.invoke('sftp:transfer', id, req),
  sftpCancel: (id, transferId) => ipcRenderer.send('sftp:cancel', id, transferId),
  onTransfer: (cb) => void ipcRenderer.on('sftp:progress', (_e, p) => cb(p)),

  localList: (path) => ipcRenderer.invoke('local:list', path),
  localRoots: () => ipcRenderer.invoke('local:roots'),
  localMkdir: (path) => ipcRenderer.invoke('local:mkdir', path),
  localRename: (from, to) => ipcRenderer.invoke('local:rename', from, to),
  localRemove: (path) => ipcRenderer.invoke('local:remove', path),
  localJoin: (dir, name) => ipcRenderer.invoke('local:join', dir, name),
  localParent: (path) => ipcRenderer.invoke('local:parent', path),
  pathForFile: (file) => webUtils.getPathForFile(file),

  exportSettings: () => ipcRenderer.invoke('settings:export'),
  importSettings: () => ipcRenderer.invoke('settings:import'),
  importSshConfig: () => ipcRenderer.invoke('ssh-config:import'),
  runScript: (id) => ipcRenderer.invoke('script:run', id),
  stopScript: (id) => ipcRenderer.send('script:stop', id),
  onScriptLog: (cb) => void ipcRenderer.on('script:log', (_e, id, line) => cb(id, line)),
  onScriptStatus: (cb) => void ipcRenderer.on('script:status', (_e, id, name, state, error) => cb(id, name, state, error)),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  startLog: (id) => ipcRenderer.invoke('log:start', id),
  stopLog: (id) => ipcRenderer.invoke('log:stop', id),
  onLogStatus: (cb) => void ipcRenderer.on('log:status', (_e, id, path, error) => cb(id, path, error)),

  answerHostKey: (requestId, decision) => ipcRenderer.send('prompt:host-key-answer', requestId, decision),
  answerCredentials: (requestId, answers) => ipcRenderer.send('prompt:credentials-answer', requestId, answers),

  onData: (cb) => void ipcRenderer.on('conn:data', (_e, id, data) => cb(id, data)),
  onStatus: (cb) => void ipcRenderer.on('conn:status', (_e, id, status, message) => cb(id, status, message)),
  onHostKeyPrompt: (cb) => void ipcRenderer.on('prompt:host-key', (_e, p) => cb(p)),
  onCredentialPrompt: (cb) => void ipcRenderer.on('prompt:credentials', (_e, p) => cb(p)),
  onMenu: (cb) => void ipcRenderer.on('menu', (_e, action) => cb(action)),
};

contextBridge.exposeInMainWorld('skrt', api);

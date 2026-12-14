import { contextBridge, ipcRenderer } from 'electron';
import type { SkrtApi } from '../shared/api';

const api: SkrtApi = {
  loadSessions: () => ipcRenderer.invoke('sessions:load'),
  saveSessions: (tree) => ipcRenderer.invoke('sessions:save', tree),
  encryptSecret: (plain) => ipcRenderer.invoke('secret:encrypt', plain),
  chooseKeyFile: () => ipcRenderer.invoke('dialog:key-file'),
  listSerialPorts: () => ipcRenderer.invoke('serial:list'),
  listKeys: () => ipcRenderer.invoke('keys:list'),
  generateKey: (req) => ipcRenderer.invoke('keys:generate', req),
  importKey: () => ipcRenderer.invoke('keys:import'),
  revealFile: (path) => ipcRenderer.send('file:reveal', path),
  appInfo: () => ipcRenderer.invoke('app:info'),

  open: (session, cols, rows) => ipcRenderer.invoke('conn:open', session, cols, rows),
  write: (id, data) => ipcRenderer.send('conn:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('conn:resize', id, cols, rows),
  close: (id) => ipcRenderer.send('conn:close', id),

  answerHostKey: (requestId, decision) => ipcRenderer.send('prompt:host-key-answer', requestId, decision),
  answerCredentials: (requestId, answers) => ipcRenderer.send('prompt:credentials-answer', requestId, answers),

  onData: (cb) => void ipcRenderer.on('conn:data', (_e, id, data) => cb(id, data)),
  onStatus: (cb) => void ipcRenderer.on('conn:status', (_e, id, status, message) => cb(id, status, message)),
  onHostKeyPrompt: (cb) => void ipcRenderer.on('prompt:host-key', (_e, p) => cb(p)),
  onCredentialPrompt: (cb) => void ipcRenderer.on('prompt:credentials', (_e, p) => cb(p)),
  onMenu: (cb) => void ipcRenderer.on('menu', (_e, action) => cb(action)),
};

contextBridge.exposeInMainWorld('skrt', api);

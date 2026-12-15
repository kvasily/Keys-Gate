// IPC for the PGP key manager (Tools > PGP Keys). The renderer never names a file path: files are
// picked here in main and handed back as tokens, so the window can't make us read or write any file.
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { PgpGenerateRequest, PgpRunRequest, PgpRunResult } from '../shared/types';
import { PgpPassphraseNeeded, type PgpKeyring } from './pgpKeyring';
import { pgpOutputName } from './pgpOutputName';

const MAX_FILE = 256 * 1024 * 1024;
const picked = new Map<string, string>();

const win = (e: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(e.sender)!;
const fail = (err: unknown) => (err instanceof PgpPassphraseNeeded
  ? { needPassphrase: { fingerprint: err.fingerprint, userId: err.userId, wrong: err.wrong } }
  : { error: (err as Error).message });

function readPicked(token: string): Uint8Array {
  const path = picked.get(token);
  if (!path) throw new Error('Pick the file again.');
  if (statSync(path).size > MAX_FILE) throw new Error('That file is larger than 256 MB.');
  return new Uint8Array(readFileSync(path));
}

/**
 * `vaultPassphrase` gives the password vault's entry for a key (by fingerprint), so a key whose
 * passphrase is in the vault doesn't have to be typed.
 */
export function registerPgpIpc(ring: () => PgpKeyring, isLocked: () => boolean, vaultPassphrase: (fingerprint: string) => string | undefined = () => undefined): void {
  ipcMain.handle('pgp:list', async () => ({ keys: await ring().list(), locked: isLocked() }));
  ipcMain.handle('pgp:generate', async (_e, req: PgpGenerateRequest) => {
    try { return { key: await ring().generate(req) }; } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:import-text', async (_e, text: string) => {
    try { return await ring().import(String(text)); } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:import-file', async (e) => {
    const r = await dialog.showOpenDialog(win(e), { title: 'Import PGP keys', properties: ['openFile'], filters: [{ name: 'PGP keys', extensions: ['asc', 'gpg', 'pgp', 'key', 'pub'] }, { name: 'All files', extensions: ['*'] }] });
    if (r.canceled) return null;
    try {
      if (statSync(r.filePaths[0]).size > 4 * 1024 * 1024) throw new Error('That file is too big to be a key.');
      return await ring().import(new Uint8Array(readFileSync(r.filePaths[0])));
    } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:export', async (e, fp: string, which: 'public' | 'private', toFile: boolean) => {
    try {
      const text = which === 'private' ? await ring().exportPrivate(fp) : ring().exportPublic(fp);
      if (!toFile) return { text };
      const short = fp.slice(-8).toUpperCase();
      const r = await dialog.showSaveDialog(win(e), { title: which === 'private' ? 'Export private key' : 'Export public key', defaultPath: `${short}-${which}.asc`, filters: [{ name: 'Armored key', extensions: ['asc'] }] });
      if (r.canceled || !r.filePath) return null;
      writeFileSync(r.filePath, text, { mode: which === 'private' ? 0o600 : 0o644 });
      return { savedPath: r.filePath };
    } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:delete', (_e, fp: string, privateOnly: boolean) => {
    try { ring().remove(fp, privateOnly); return {}; } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:passphrase', async (_e, fp: string, current: string, next: string) => {
    try { await ring().changePassphrase(fp, current || undefined, next); return {}; } catch (err) { return fail(err); }
  });
  ipcMain.handle('pgp:pick-file', async (e, title: string) => {
    const r = await dialog.showOpenDialog(win(e), { title: String(title), properties: ['openFile'] });
    if (r.canceled) return null;
    const token = randomUUID();
    picked.set(token, r.filePaths[0]);
    return { token, name: basename(r.filePaths[0]) };
  });
  ipcMain.handle('pgp:run', async (e, req: PgpRunRequest): Promise<PgpRunResult | null> => {
    try {
      const k = ring();
      const fromFile = !!req.fileToken;
      if (req.signer && req.passphrase === undefined) req.passphrase = vaultPassphrase(req.signer);
      if (req.op === 'decrypt') {
        const given = { ...(req.passphrases ?? {}) };
        for (const key of await k.list()) {
          if (!key.hasPrivate || !key.passphrase || given[key.fingerprint] !== undefined) continue;
          const p = vaultPassphrase(key.fingerprint);
          if (p !== undefined) given[key.fingerprint] = p;
        }
        req.passphrases = given;
      }
      const data: Uint8Array | string = fromFile ? readPicked(req.fileToken!) : String(req.text ?? '');
      const armor = fromFile ? !!req.armor : true;
      let out: Uint8Array | string | undefined;
      let signatures;
      switch (req.op) {
        case 'encrypt':
          out = await k.encrypt({ data, recipients: req.recipients ?? [], signer: req.signer || undefined, passphrase: req.passphrase, armor });
          break;
        case 'decrypt': {
          const r = await k.decrypt({ data, passphrases: req.passphrases, binary: fromFile });
          out = r.data; signatures = r.signatures;
          break;
        }
        case 'sign':
          if (!req.signer) throw new Error('Choose the key to sign with.');
          out = await k.sign({ data, signer: req.signer, passphrase: req.passphrase, mode: fromFile && req.mode === 'cleartext' ? 'inline' : req.mode ?? 'cleartext', armor });
          break;
        case 'verify': {
          const signature = req.signatureToken ? readPicked(req.signatureToken) : req.signatureText?.trim() ? req.signatureText : undefined;
          const r = await k.verify({ data, signature });
          signatures = r.signatures;
          // A signed message carries its content; give it back so it can be read or saved.
          out = r.data;
          break;
        }
        default:
          throw new Error('Unknown operation.');
      }
      if (!fromFile || out === undefined) {
        const text = out === undefined ? undefined : typeof out === 'string' ? out : Buffer.from(out).toString('utf8');
        return { text, signatures };
      }
      if (req.op === 'verify' && req.signatureToken) return { signatures };
      const input = picked.get(req.fileToken!)!;
      const r = await dialog.showSaveDialog(win(e), { title: 'Save result', defaultPath: join(dirname(input), basename(pgpOutputName(input, req.op, armor, req.mode))) });
      if (r.canceled || !r.filePath) return { signatures, cancelled: true };
      writeFileSync(r.filePath, out);
      return { savedPath: r.filePath, signatures };
    } catch (err) {
      return fail(err);
    }
  });
}

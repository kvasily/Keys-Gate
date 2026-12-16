# Key’s Gate

Free, open-source SSH/terminal client. Electron + TypeScript + xterm.js + ssh2.

## Rules
- Original implementation only. Do not copy code, icons, images, help text or the exact visual design of any commercial terminal client, and do not use other products' names in the UI.
- Never store secrets in plain text. Saved passwords go through Electron `safeStorage`.
- `src/shared` and the connection classes in `src/main/*Connection.ts` stay free of Electron imports so they can be unit-tested. New protocols implement `Connection` (see `src/main/connection.ts`) and are registered in `connectionFactory.ts`.
- `serialport`, `node-pty` and `pkcs11js` (optional dependency) are native modules loaded lazily; the app must still run when any fails to load.
- Network connections get their socket from `openTransport` (`src/main/transport.ts`) so proxies and jump hosts work for every TCP protocol.

- `ssh2` carries a small patch (`patches/`, applied by `patch-package` on install) so certificates, FIDO keys and smart cards can send their own signature blob, so channels can send an RFC 4335 break, and so the client can log in with `gssapi-with-mic` (Kerberos, RFC 4462; the Kerberos protocol itself is in `src/main/kerberos.ts`, and Windows sign-in tickets go through the PowerShell SSPI helper in `src/main/sspi.ts`). Keep it working when upgrading `ssh2`.
- Scripts run in a worker thread (`src/main/scriptRunner.ts`); keep the documented `kg` API in `docs/scripting.md` in sync with it. Python scripts (`.py`) run in the user's interpreter with the bootstrap in `src/main/pythonBoot.ts`; keep it in step with the JavaScript API.

- The headless command line (`src/main/cli.ts`, wrappers in `bin/`) stays Electron-free; `main.ts` only feeds it the stores. Admin policy (`src/shared/policy.ts`, loaded by `src/main/policy.ts`) is enforced in main, not just hidden in the UI; keep the ADMX template in `policy/` in step with `POLICY_KEYS`.

- Optional features ship as extensions (`extensions/<id>/`, built to `release/extensions/<id>.kgext` by `npm run build:extensions`), not in the app: they use only the host API in `src/shared/extensionApi.ts` (bump `EXTENSION_API_VERSION` in `src/shared/extensions.ts` on breaking changes) and carry their own translations. Keep `docs/extensions.md` in step.

- UI text is written in English and translated through `src/shared/i18n.ts` with catalogs in `src/shared/locales/` (keyed by the English string). Menus are translated in `main.ts`, the window by `src/renderer/localize.ts` on the DOM. When you add or reword UI text, add the Japanese entry too; user data (session names, terminal output) must never be translated.

## Commands
- `npm start` build and run the app
- `npm test` vitest (includes an SSH integration test against an in-process ssh2 server)
- `npm run typecheck`
- `node scripts/dev-ssh-server.mjs` local toy SSH server on 127.0.0.1:2222 (demo/demo)

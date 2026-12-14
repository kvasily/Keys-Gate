// Saved logins: one username, password and/or key shared by many sessions, so changing a
// password means editing one place. Pure functions.
import type { SessionConfig } from './types';

export interface SavedLogin {
  id: string;
  name: string;
  username: string;
  /** Encrypted with the OS keychain (safeStorage), base64. Never plain text. */
  encryptedPassword?: string;
  privateKeyPath?: string;
  description?: string;
}

/** Fills a session's login details from its saved login, if it has one that still exists. */
export function applyLogin(session: SessionConfig, logins: SavedLogin[]): SessionConfig {
  if (!session.loginId) return session;
  const login = logins.find((l) => l.id === session.loginId);
  if (!login) return session;
  return {
    ...session,
    username: login.username || session.username,
    encryptedPassword: login.encryptedPassword ?? session.encryptedPassword,
    privateKeyPath: login.privateKeyPath || session.privateKeyPath,
  };
}

export function parseLogins(raw: unknown): SavedLogin[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is SavedLogin => !!l && typeof l === 'object' && typeof (l as SavedLogin).id === 'string' && typeof (l as SavedLogin).name === 'string')
    .map((l) => ({ id: l.id, name: l.name, username: String(l.username ?? ''), encryptedPassword: l.encryptedPassword || undefined, privateKeyPath: l.privateKeyPath || undefined, description: l.description || undefined }));
}

/** How many saved sessions use each login, for the delete warning. */
export function loginUsage(sessions: SessionConfig[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of sessions) if (s.loginId) m.set(s.loginId, (m.get(s.loginId) ?? 0) + 1);
  return m;
}

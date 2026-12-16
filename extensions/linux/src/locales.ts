// Translations shipped in the .kgext file, by language.
import { jaLinux } from './jaLinux';
import { jaUi } from './jaUi';

export const locales: Record<string, Record<string, string>> = { ja: { ...jaLinux, ...jaUi } };

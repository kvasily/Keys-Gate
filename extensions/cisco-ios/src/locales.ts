// Translations shipped in the .kgext file, by language.
import { jaExplain } from './jaExplain';
import { jaIos } from './jaIos';
import { jaUi } from './jaUi';

export const locales: Record<string, Record<string, string>> = { ja: { ...jaIos, ...jaUi, ...jaExplain } };

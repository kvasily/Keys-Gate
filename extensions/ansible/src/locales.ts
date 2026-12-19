// Translations shipped in the .kgext file, by language.
import { jaAnsible } from './jaAnsible';
import { jaUi } from './jaUi';

export const locales: Record<string, Record<string, string>> = { ja: { ...jaAnsible, ...jaUi } };

// Interface translations. English text is the key: the app is written in English, and a catalog
// maps each English string to its translation. Anything a catalog lacks stays in English, so a
// partial catalog is safe. Menus are translated in main; the window's text in the renderer
// (renderer/localize.ts), which also catches text added later by dialogs.
import { ja } from './locales/ja';
import { jaHelp } from './locales/jaHelp';

export type Language = 'en' | 'ja';
export type LanguageSetting = 'auto' | Language;

export const LANGUAGES: { id: Language; name: string }[] = [
  { id: 'en', name: 'English' },
  { id: 'ja', name: '日本語 (Japanese)' },
];

const CATALOGS: Record<Exclude<Language, 'en'>, Record<string, string>> = { ja: { ...ja, ...jaHelp } };

/** The language to show: the setting, or for "auto" the system's locale when we have it. */
export function resolveLanguage(setting: LanguageSetting | undefined, systemLocale: string): Language {
  if (setting && setting !== 'auto') return setting;
  const base = systemLocale.toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.some((l) => l.id === base) ? (base as Language) : 'en';
}

/**
 * Translates one piece of interface text. Exact matches first; then the same text with a
 * trailing "..." or ":" (so "Connect..." and "Host:" reuse "Connect" and "Host").
 */
export function translate(lang: Language, text: string): string {
  if (lang === 'en' || !text) return text;
  const cat = CATALOGS[lang];
  const trimmed = text.trim();
  if (!trimmed) return text;
  const lead = text.slice(0, text.indexOf(trimmed));
  const tail = text.slice(lead.length + trimmed.length);
  const hit = cat[trimmed];
  if (hit !== undefined) return lead + hit + tail;
  const m = /^(.*?)(\.\.\.|…|:)$/.exec(trimmed);
  if (m && cat[m[1]] !== undefined) return lead + cat[m[1]] + (m[2] === ':' ? '：' : '...') + tail;
  return text;
}

/**
 * Translates a menu label. "&" marks the access key in English ("&File"); translated labels
 * keep it as a suffix in parentheses, as is usual for Japanese menus ("ファイル(&F)").
 */
export function translateMenuLabel(lang: Language, label: string): string {
  if (lang === 'en') return label;
  const amp = /&(\w)/.exec(label);
  const plain = label.replace(/&(\w)/, '$1');
  const t = translate(lang, plain);
  if (t === plain) return label;
  return amp ? `${t}(&${amp[1].toUpperCase()})` : t;
}

/** True when a catalog has an entry (used by tests to check coverage). */
export function hasTranslation(lang: Exclude<Language, 'en'>, text: string): boolean {
  return CATALOGS[lang][text] !== undefined;
}

export function catalog(lang: Exclude<Language, 'en'>): Readonly<Record<string, string>> {
  return CATALOGS[lang];
}

const REVERSE: Partial<Record<Exclude<Language, 'en'>, Map<string, string>>> = {};

/**
 * Adds an extension's translations. Text the app already translates keeps the app's wording, so
 * an extension can't change the rest of the interface.
 */
export function addTranslations(lang: string, entries: Record<string, string>): void {
  if (!(lang in CATALOGS)) return;
  const cat = CATALOGS[lang as Exclude<Language, 'en'>];
  for (const [en, t] of Object.entries(entries)) if (cat[en] === undefined && typeof t === 'string') cat[en] = t;
  delete REVERSE[lang as Exclude<Language, 'en'>];
}

/**
 * The English text a translated string came from, or the text itself when it isn't in the
 * catalog. Lets code that keys on English text (hover help) work after the DOM was translated.
 */
export function untranslate(lang: Language, text: string): string {
  if (lang === 'en' || !text) return text;
  let rev = REVERSE[lang];
  if (!rev) {
    rev = new Map();
    for (const [en, t] of Object.entries(CATALOGS[lang])) if (!rev.has(t)) rev.set(t, en);
    REVERSE[lang] = rev;
  }
  const trimmed = text.trim();
  const hit = rev.get(trimmed);
  if (hit !== undefined) return hit;
  const m = /^(.*?)(\.\.\.|…|：|:)$/.exec(trimmed);
  if (m && rev.has(m[1])) return rev.get(m[1])! + (m[2] === '：' || m[2] === ':' ? ':' : '...');
  return text;
}

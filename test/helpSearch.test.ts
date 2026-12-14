import { describe, expect, it } from 'vitest';
import { HELP_TOPICS, cleanMenuLabel, searchHelp, type HelpCommand } from '../src/shared/helpSearch';
import { hasTranslation, translate } from '../src/shared/i18n';

const commands: HelpCommand[] = [
  { id: '0', label: 'Key Manager', path: ['Tools'] },
  { id: '1', label: 'Start or Stop Logging', path: ['Tools'], accelerator: 'Alt+L' },
  { id: '2', label: 'Upload with ZMODEM', path: ['Transfer'] },
  { id: '3', label: 'Zoom In', path: ['View'] },
];

describe('help search', () => {
  it('finds topics by keywords that are not in their text', () => {
    const r = searchHelp('bastion', commands);
    expect(r[0]).toMatchObject({ kind: 'topic', topic: { id: 'jump' } });
  });

  it('finds both the menu command and the help topic', () => {
    const r = searchHelp('logging', commands);
    expect(r.map((x) => (x.kind === 'topic' ? x.topic.id : x.command.label)).slice(0, 2)).toEqual(['Start or Stop Logging', 'logging']);
  });

  it('ranks a title match above a match in the text', () => {
    const r = searchHelp('sftp', []);
    expect(r[0]).toMatchObject({ kind: 'topic', topic: { id: 'sftp' } });
  });

  it('needs every word to match, ignoring case and width', () => {
    expect(searchHelp('ＺＭＯＤＥＭ upload', commands).some((x) => x.kind === 'command' && x.command.id === '2')).toBe(true);
    expect(searchHelp('zmodem banana', commands)).toEqual([]);
    expect(searchHelp('   ', commands)).toEqual([]);
  });

  it('searches the translated text as well as the English', () => {
    const ja = (s: string) => translate('ja', s);
    expect(searchHelp('トンネル', [], ja)[0]).toMatchObject({ kind: 'topic', topic: { id: 'forwarding' } });
    expect(searchHelp('tunnel', [], ja)[0]).toMatchObject({ kind: 'topic', topic: { id: 'forwarding' } });
  });

  it('has a Japanese entry for every topic and the dialog text', () => {
    const texts = HELP_TOPICS.flatMap((t) => [t.title, t.body]).concat(['Search Help', 'Menu commands', 'Help topics', 'All help topics', 'Results',
      'Nothing matches. Try another word.', 'Type a keyword, for example: tunnel, log or font', 'Search help']);
    expect(texts.filter((t) => !hasTranslation('ja', t))).toEqual([]);
  });

  it('has unique topic ids', () => {
    expect(new Set(HELP_TOPICS.map((t) => t.id)).size).toBe(HELP_TOPICS.length);
  });

  it('cleans menu labels', () => {
    expect(cleanMenuLabel('&File')).toBe('File');
    expect(cleanMenuLabel('Key Manager...')).toBe('Key Manager');
  });
});

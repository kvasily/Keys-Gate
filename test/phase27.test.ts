// Phase 27: answerback variables and more key mapping presets.
import { describe, expect, it } from 'vitest';
import { expandAnswerback, unescapeSendText } from '../src/shared/productivity';
import { KEYMAP_PRESETS, findMapping } from '../src/shared/terminalPrefs';
import { hasTranslation } from '../src/shared/i18n';

describe('answerback variables', () => {
  const s = { name: 'Core switch', host: '10.0.0.1', username: 'admin', port: 23 };
  it('fills in the session name, host, user and port', () => {
    expect(expandAnswerback('%n@%h:%p as %u', s)).toBe('Core switch@10.0.0.1:23 as admin');
    expect(expandAnswerback('100%% %x', s)).toBe('100% %x');
    expect(unescapeSendText(expandAnswerback('VT-%u\\r', { ...s, username: undefined }))).toBe('VT-\r');
  });
});

describe('key mapping presets', () => {
  it('match real key presses, and every label is translated', () => {
    const maps = KEYMAP_PRESETS.map((p, i) => ({ id: String(i), ...p.mapping }));
    expect(findMapping(maps, { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false })?.action).toBe('copy');
    expect(findMapping(maps, { key: 'Delete', code: 'Delete', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })?.text).toBe('\\x7f');
    expect(findMapping(maps, { key: 'Home', code: 'Home', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false })?.text).toBe('\\x1b[1~');
    expect(KEYMAP_PRESETS.filter((p) => !hasTranslation('ja', p.label))).toEqual([]);
    expect(new Set(KEYMAP_PRESETS.map((p) => p.mapping.key)).size).toBe(KEYMAP_PRESETS.length);
  });
});

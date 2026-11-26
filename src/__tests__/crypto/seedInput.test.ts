import { describe, it, expect } from 'vitest';
import {
  normalizeSeedWord, parseSeedPhrase, isSeedWord, isSeedWordPrefix, completeSeedWord, suggestSeedWords } from '../../crypto/seedInput';

/**
 * A BIP-39 phrase fails as a unit: one stray capital or trailing space and
 * recovery reports a wrong phrase, which to the person reads as "my data is
 * gone". So input is repaired, never rejected.
 */

describe('normalizeSeedWord', () => {
  it('lowercases whatever the keyboard capitalised', () => {
    // Phones capitalise the first letter of every field by default.
    expect(normalizeSeedWord('Abandon')).toBe('abandon');
    expect(normalizeSeedWord('ABANDON')).toBe('abandon');
  });

  it('drops surrounding whitespace', () => {
    expect(normalizeSeedWord('  ability \n')).toBe('ability');
  });

  it('drops punctuation and digits that came from list numbering', () => {
    expect(normalizeSeedWord('1.')).toBe('');
    expect(normalizeSeedWord('3)abandon')).toBe('abandon');
    expect(normalizeSeedWord('ability,')).toBe('ability');
  });

  it('survives non-string input', () => {
    expect(normalizeSeedWord(undefined as never)).toBe('');
  });
});

describe('parseSeedPhrase', () => {
  const twelve = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

  it('reads a plain single line', () => {
    expect(parseSeedPhrase(twelve)).toHaveLength(12);
  });

  it('reads one word per line', () => {
    expect(parseSeedPhrase('abandon\nability\nable')).toEqual(['abandon', 'ability', 'able']);
  });

  it('reads a numbered list, the shape password managers export', () => {
    expect(parseSeedPhrase('1. abandon\n2. ability\n3. able')).toEqual(['abandon', 'ability', 'able']);
    expect(parseSeedPhrase('1) abandon 2) ability')).toEqual(['abandon', 'ability']);
  });

  it('reads a comma-separated list', () => {
    expect(parseSeedPhrase('abandon, ability, able')).toEqual(['abandon', 'ability', 'able']);
  });

  it('collapses runs of whitespace instead of producing empty words', () => {
    expect(parseSeedPhrase('  abandon   ability  ')).toEqual(['abandon', 'ability']);
  });

  it('lowercases the whole phrase', () => {
    expect(parseSeedPhrase('Abandon ABILITY AbLe')).toEqual(['abandon', 'ability', 'able']);
  });

  it('returns nothing for empty or junk input', () => {
    expect(parseSeedPhrase('')).toEqual([]);
    expect(parseSeedPhrase('   ')).toEqual([]);
    expect(parseSeedPhrase('1. 2. 3.')).toEqual([]);
  });
});

describe('isSeedWord', () => {
  it('accepts real wordlist entries', () => {
    expect(isSeedWord('abandon')).toBe(true);
    expect(isSeedWord('zoo')).toBe(true);
  });

  it('rejects near misses', () => {
    expect(isSeedWord('abandonn')).toBe(false);
    expect(isSeedWord('')).toBe(false);
  });
});

describe('isSeedWordPrefix', () => {
  it('accepts a word still being typed', () => {
    // Flagging "aban" while someone types "abandon" would be noise.
    expect(isSeedWordPrefix('aban')).toBe(true);
    expect(isSeedWordPrefix('a')).toBe(true);
  });

  it('accepts an empty box', () => {
    expect(isSeedWordPrefix('')).toBe(true);
  });

  it('rejects something that can no longer become a word', () => {
    // This is when highlighting the box is genuinely helpful.
    expect(isSeedWordPrefix('abandonn')).toBe(false);
    expect(isSeedWordPrefix('qqq')).toBe(false);
  });
});

describe('completeSeedWord', () => {
  it('completes once the prefix is unambiguous', () => {
    // BIP-39 words are unique in their first four letters.
    expect(completeSeedWord('aban')).toBe('abandon');
  });

  it('declines while several words still match', () => {
    expect(completeSeedWord('ab')).toBeNull();
  });

  it('declines on an empty or impossible prefix', () => {
    expect(completeSeedWord('')).toBeNull();
    expect(completeSeedWord('qqq')).toBeNull();
  });
});

describe('suggestSeedWords', () => {
  it('offers the words a prefix could still become', () => {
    const out = suggestSeedWords('ab');
    expect(out.length).toBeGreaterThan(1);
    expect(out.every(w => w.startsWith('ab'))).toBe(true);
  });

  it('respects the limit, so the row stays tappable on a phone', () => {
    expect(suggestSeedWords('a', 3)).toHaveLength(3);
  });

  it('stays quiet for an empty box', () => {
    expect(suggestSeedWords('')).toEqual([]);
  });

  it('stays quiet once the word is already complete and unique', () => {
    // Suggesting "abandon" to someone who has typed "abandon" is noise.
    expect(suggestSeedWords('abandon')).toEqual([]);
  });

  it('still offers longer words when the typed one is also a prefix', () => {
    // "act" is a word, but so is "action" — the person may want either.
    expect(suggestSeedWords('act')).toContain('action');
  });

  it('returns nothing for an impossible prefix', () => {
    expect(suggestSeedWords('qqq')).toEqual([]);
  });
});

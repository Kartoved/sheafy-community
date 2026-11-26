// Cleaning up what a person actually types when entering a seed phrase.
//
// A BIP-39 phrase is 12 lowercase words from a fixed list, and the checksum
// makes it all-or-nothing: one stray capital, one trailing space, and recovery
// fails with a generic "wrong phrase" — which reads as "your data is gone".
//
// So nothing here rejects input; it repairs it. People paste numbered lists out
// of password managers, phones capitalise the first letter of every field, and
// autocorrect helpfully turns seed words into English prose.

import { wordlist } from '@scure/bip39/wordlists/english';

const WORDS = new Set(wordlist);

/**
 * One word, reduced to what BIP-39 can accept: lowercase letters only.
 *
 * Everything else is dropped rather than flagged — a digit or period in a word
 * position is punctuation the person did not mean to type (list numbering,
 * a stray comma), never part of a real word.
 */
export function normalizeSeedWord(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.toLowerCase().replace(/[^a-z]/g, '');
}

/**
 * Split pasted text into words. Copes with the shapes a phrase actually arrives
 * in: one line, one word per line, comma-separated, or numbered ("1. abandon").
 */
export function parseSeedPhrase(text: string): string[] {
  if (typeof text !== 'string') return [];
  return text
    .split(/[\s,;]+/)
    .map(normalizeSeedWord)
    .filter((w) => w.length > 0);
}

/** Is this exactly a BIP-39 word? */
export function isSeedWord(word: string): boolean {
  return WORDS.has(word);
}

/**
 * Could this still become a BIP-39 word by typing more?
 *
 * Used to decide when to show a word as wrong: flagging "aban" while someone is
 * still typing "abandon" is noise, flagging "abandonn" is help.
 */
export function isSeedWordPrefix(partial: string): boolean {
  if (!partial) return true;
  for (const w of wordlist) if (w.startsWith(partial)) return true;
  return false;
}

/**
 * The single word this prefix can only become, if there is exactly one.
 *
 * BIP-39 words are unique in their first four letters, so this resolves early
 * and lets the UI finish a word the person has already unambiguously chosen.
 */
export function completeSeedWord(partial: string): string | null {
  if (!partial) return null;
  let found: string | null = null;
  for (const w of wordlist) {
    if (!w.startsWith(partial)) continue;
    if (found) return null; // more than one candidate
    found = w;
  }
  return found;
}

/**
 * Wordlist entries starting with `partial`, at most `limit` of them.
 *
 * Offered as tappable suggestions: on a phone, picking the right word beats
 * spelling it, and it removes the class of failure where a phrase is rejected
 * for one misremembered letter.
 */
export function suggestSeedWords(partial: string, limit = 3): string[] {
  if (!partial) return [];
  const out: string[] = [];
  for (const w of wordlist) {
    if (!w.startsWith(partial)) continue;
    out.push(w);
    if (out.length === limit) break;
  }
  // An exact, unique match needs no suggesting.
  if (out.length === 1 && out[0] === partial) return [];
  return out;
}

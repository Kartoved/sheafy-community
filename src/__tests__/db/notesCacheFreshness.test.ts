import { describe, it, expect, beforeEach } from 'vitest';
import { encrypt } from '../../crypto/cipher';
import { randomBytes } from '@noble/ciphers/webcrypto';
import {
  clearNotesCache, getOrDecrypt, peekDecryptCache, putDecryptCache,
  peekPropsCache, putPropsCache, getOrParseProps,
} from '../../db/notesCache';

// CR-SQLite merges per column, so a synced row can get a new `properties`
// while `updated_at` stays the same (the other device won that column). A cache
// validated by updated_at alone kept serving the old status. These pin the
// ciphertext check that closes it.

const key = randomBytes(32);
const dec = (s: string) => {
  // Real decrypt is irrelevant here; a counter proves whether we hit the cache.
  calls++;
  return `plain:${s.slice(5, 12)}`;
};
let calls = 0;

describe('notes cache freshness', () => {
  beforeEach(() => { clearNotesCache(); calls = 0; });

  it('re-decrypts when properties change under the same updated_at', () => {
    const content = encrypt('c', key);
    const p1 = encrypt('{"status":"todo"}', key);
    const p2 = encrypt('{"status":"done"}', key);
    const a = getOrDecrypt('n', 100, content, p1, dec);
    const b = getOrDecrypt('n', 100, content, p2, dec);
    expect(b.properties).not.toBe(a.properties);
    expect(calls).toBe(4);
  });

  it('hits while the ciphertext is unchanged', () => {
    const content = encrypt('c', key);
    const props = encrypt('{}', key);
    getOrDecrypt('n', 100, content, props, dec);
    getOrDecrypt('n', 100, content, props, dec);
    expect(calls).toBe(2);
  });

  it('a writer-seeded entry is pinned by its first read, then checked', () => {
    putDecryptCache('n', 100, 'doc', '{"status":"todo"}');
    const content = encrypt('doc', key);
    const props = encrypt('{"status":"todo"}', key);
    expect(peekDecryptCache('n', 100, content, props)?.properties).toBe('{"status":"todo"}');
    expect(peekDecryptCache('n', 100, content, encrypt('{"status":"done"}', key))).toBeNull();
  });

  it('props-only cache is checked the same way', () => {
    const p1 = encrypt('{"status":"todo"}', key);
    putPropsCache('n', 100, '{"status":"todo"}', p1);
    expect(peekPropsCache('n', 100, p1)).toBe('{"status":"todo"}');
    expect(peekPropsCache('n', 100, encrypt('{"status":"done"}', key))).toBeNull();
  });

  it('parsed props follow the plaintext, not just updated_at', () => {
    expect(getOrParseProps('n', 100, '{"status":"todo"}').status).toBe('todo');
    expect(getOrParseProps('n', 100, '{"status":"done"}').status).toBe('done');
  });
});

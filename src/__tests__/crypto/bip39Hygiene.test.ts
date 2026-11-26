import { describe, it, expect } from 'vitest';
import { generateMnemonic, validateMnemonic, mnemonicToSeed } from '../../crypto/bip39';
import { bytesToHex } from '@noble/hashes/utils';

// As with cipherHygiene: we can't prove BIP-39 is sound (the spec does that).
// What these tests verify is that we're invoking @scure/bip39 correctly —
// the validation gate actually rejects bad input, and seed derivation is
// deterministic (so the same mnemonic always restores the same identity).

const KNOWN_VECTOR = {
  // BIP-39 official test vector #1 (English).
  mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  // Expected PBKDF2-HMAC-SHA512 seed (no passphrase), 64 bytes hex:
  seedHex:
    '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4',
};

describe('generateMnemonic', () => {
  it('produces a 12-word mnemonic', () => {
    const m = generateMnemonic();
    expect(m.split(' ')).toHaveLength(12);
  });

  it('produces a valid mnemonic every time (1000 samples)', () => {
    for (let i = 0; i < 1000; i++) {
      expect(validateMnemonic(generateMnemonic())).toBe(true);
    }
  });

  it('produces different mnemonics on each call (entropy sanity)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(generateMnemonic());
    expect(seen.size).toBe(200);
  });
});

describe('validateMnemonic — rejects malformed input', () => {
  it('accepts the canonical test vector', () => {
    expect(validateMnemonic(KNOWN_VECTOR.mnemonic)).toBe(true);
  });

  it('rejects wrong length (11 words)', () => {
    const eleven = KNOWN_VECTOR.mnemonic.split(' ').slice(0, 11).join(' ');
    expect(validateMnemonic(eleven)).toBe(false);
  });

  it('rejects wrong length (13 words)', () => {
    const thirteen = KNOWN_VECTOR.mnemonic + ' about';
    expect(validateMnemonic(thirteen)).toBe(false);
  });

  it('rejects non-wordlist words', () => {
    // "zzzzzz" is not in the English wordlist.
    const bad = 'zzzzzz ' + KNOWN_VECTOR.mnemonic.split(' ').slice(1).join(' ');
    expect(validateMnemonic(bad)).toBe(false);
  });

  it('rejects wrong checksum (last word swapped to wrong-but-valid word)', () => {
    // Replace last word "about" with another wordlist word: this breaks the checksum.
    const swapped = KNOWN_VECTOR.mnemonic.replace(/ about$/, ' zoo');
    expect(validateMnemonic(swapped)).toBe(false);
  });

  it('rejects empty string', () => {
    expect(validateMnemonic('')).toBe(false);
  });

  it('rejects mnemonic with extra whitespace / wrong separators', () => {
    // Double-spaced — most BIP-39 libs normalize, but some do not. Our wrapper
    // delegates to @scure; this test pins current behavior.
    const doubled = KNOWN_VECTOR.mnemonic.replace(/ /g, '  ');
    expect(validateMnemonic(doubled)).toBe(false);
  });
});

describe('mnemonicToSeed — determinism & spec compliance', () => {
  it('matches BIP-39 official test vector #1', () => {
    const seed = mnemonicToSeed(KNOWN_VECTOR.mnemonic);
    expect(bytesToHex(seed)).toBe(KNOWN_VECTOR.seedHex);
  });

  it('produces a 64-byte seed', () => {
    const seed = mnemonicToSeed(KNOWN_VECTOR.mnemonic);
    expect(seed.length).toBe(64);
  });

  it('is deterministic across calls', () => {
    const a = mnemonicToSeed(KNOWN_VECTOR.mnemonic);
    const b = mnemonicToSeed(KNOWN_VECTOR.mnemonic);
    expect(bytesToHex(a)).toBe(bytesToHex(b));
  });

  it('different mnemonics produce different seeds', () => {
    const m2 = generateMnemonic();
    const a = mnemonicToSeed(KNOWN_VECTOR.mnemonic);
    const b = mnemonicToSeed(m2);
    expect(bytesToHex(a)).not.toBe(bytesToHex(b));
  });
});

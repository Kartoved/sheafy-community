import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, isEncrypted, assertValidFekHex, canDecryptWith } from '../../crypto/cipher';

// Test keys — never use these in production.
const KEY_A = new Uint8Array(32).fill(0x01);
const KEY_B = new Uint8Array(32).fill(0x02);

// Crypto-strength can't be proven by tests; the security of xchacha20poly1305
// comes from the literature. These tests verify CORRECT USAGE of the primitive,
// which is where ~95% of real-world crypto bugs live.

describe('AEAD authentication (tamper detection)', () => {
  it('flipping a single byte in the auth tag breaks decrypt', () => {
    const ct = encrypt('important data', KEY_A);
    // Tamper near the end (auth tag region in xchacha20poly1305 is last 16 bytes).
    const tampered = ct.slice(0, -2) + (ct.slice(-2) === 'AA' ? 'BB' : 'AA');
    expect(() => decrypt(tampered, KEY_A)).toThrow();
  });

  it('flipping a single byte in the nonce breaks decrypt', () => {
    const ct = encrypt('data', KEY_A);
    // First base64 chars after the prefix encode the nonce.
    const prefix = 'enc2:';
    const body = ct.slice(prefix.length);
    const tampered = prefix + (body[0] === 'A' ? 'B' : 'A') + body.slice(1);
    expect(() => decrypt(tampered, KEY_A)).toThrow();
  });

  it('flipping a byte in the ciphertext middle breaks decrypt', () => {
    const ct = encrypt('a longer payload to ensure we have material to flip', KEY_A);
    const mid = Math.floor(ct.length / 2);
    const tampered = ct.slice(0, mid) + (ct[mid] === 'A' ? 'B' : 'A') + ct.slice(mid + 1);
    expect(() => decrypt(tampered, KEY_A)).toThrow();
  });

  it('truncating the auth tag breaks decrypt', () => {
    const ct = encrypt('data', KEY_A);
    // Drop the last few base64 chars — this corrupts the auth tag.
    const truncated = ct.slice(0, -8);
    expect(() => decrypt(truncated, KEY_A)).toThrow();
  });

  it('truncating ciphertext entirely (empty body) breaks decrypt', () => {
    expect(() => decrypt('enc2:', KEY_A)).toThrow();
  });
});

describe('format invariant', () => {
  it('always emits the enc2: prefix', () => {
    expect(encrypt('hello', KEY_A).startsWith('enc2:')).toBe(true);
    expect(encrypt('', KEY_A).startsWith('enc2:')).toBe(true);
    expect(encrypt('🌍', KEY_A).startsWith('enc2:')).toBe(true);
  });

  it('produces base64 body after the prefix (no raw bytes / control chars)', () => {
    const ct = encrypt('data', KEY_A);
    const body = ct.slice('enc2:'.length);
    // base64 alphabet only.
    expect(body).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it('ciphertext is longer than plaintext by at least nonce (24) + auth tag (16) = 40 bytes', () => {
    // After base64 encoding, 40 bytes ≈ 56 chars. Hello UTF-8 = 5 bytes → ct
    // body ≥ ceil((5 + 24 + 16) * 4 / 3) ≈ 60 chars.
    const ct = encrypt('hello', KEY_A);
    const bodyChars = ct.length - 'enc2:'.length;
    expect(bodyChars).toBeGreaterThanOrEqual(56);
  });
});

describe('confidentiality smoke checks', () => {
  it('ciphertext does not contain the plaintext as a substring', () => {
    const plain = 'super-secret-password-2026';
    const ct = encrypt(plain, KEY_A);
    expect(ct.includes(plain)).toBe(false);
  });

  it('ciphertext does not leak distinctive plaintext bytes (ASCII)', () => {
    const plain = 'abcdefghijklmnopqrstuvwxyz';
    const ct = encrypt(plain, KEY_A);
    // No ASCII substring of length 6+ from plaintext should appear in ct body.
    for (let i = 0; i <= plain.length - 6; i++) {
      expect(ct.includes(plain.slice(i, i + 6))).toBe(false);
    }
  });
});

describe('nonce uniqueness (statistical sanity)', () => {
  // 24-byte random nonce → birthday collision at ~2^96. Across 1k samples,
  // collisions are astronomically unlikely; we just confirm we're not
  // accidentally derivative.
  it('1000 encryptions of identical plaintext produce 1000 unique ciphertexts', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      seen.add(encrypt('same', KEY_A));
    }
    expect(seen.size).toBe(1000);
  });
});

describe('cross-message attack resistance', () => {
  it('splicing the nonce from one ciphertext onto another body fails to decrypt', () => {
    const ct1 = encrypt('message one', KEY_A);
    const ct2 = encrypt('message two', KEY_A);

    // Body = base64(nonce || aead_output). Nonce takes 24 bytes = 32 base64 chars.
    const prefix = 'enc2:';
    const NONCE_B64 = 32;
    const noncePart1 = ct1.slice(prefix.length, prefix.length + NONCE_B64);
    const bodyPart2 = ct2.slice(prefix.length + NONCE_B64);
    const spliced = prefix + noncePart1 + bodyPart2;

    expect(() => decrypt(spliced, KEY_A)).toThrow();
  });

  it('mixing keys: ciphertext encrypted with A cannot be authenticated with B', () => {
    const ct = encrypt('secret', KEY_A);
    expect(() => decrypt(ct, KEY_B)).toThrow();
  });
});

describe('isEncrypted gate', () => {
  it('rejects malformed inputs without false positives', () => {
    expect(isEncrypted('enc2')).toBe(false);            // no colon
    expect(isEncrypted('enc3:abc')).toBe(false);        // wrong version
    expect(isEncrypted(' enc2:abc')).toBe(false);       // leading whitespace
    expect(isEncrypted('Enc2:abc')).toBe(false);        // case-sensitive
    expect(isEncrypted(42 as any)).toBe(false);         // non-string
    expect(isEncrypted({} as any)).toBe(false);
  });

  it('accepts genuine ciphertext (both legacy v1 and current v2 prefixes)', () => {
    expect(isEncrypted(encrypt('x', KEY_A))).toBe(true);
    // Legacy enc1: ciphertext must still gate-pass (we still decrypt it).
    expect(isEncrypted('enc1:abc')).toBe(true);
  });
});

describe('canDecryptWith', () => {
  it('returns true only for ciphertext that authenticates with the given key', () => {
    const ct = encrypt('payload', KEY_A);
    expect(canDecryptWith(ct, KEY_A)).toBe(true);
    expect(canDecryptWith(ct, KEY_B)).toBe(false);
  });

  it('returns false for plaintext (must not bypass the auth check)', () => {
    expect(canDecryptWith('plain text', KEY_A)).toBe(false);
  });

  it('returns false for tampered ciphertext', () => {
    const ct = encrypt('payload', KEY_A);
    const tampered = ct.slice(0, -2) + (ct.slice(-2) === 'AA' ? 'BB' : 'AA');
    expect(canDecryptWith(tampered, KEY_A)).toBe(false);
  });
});

describe('assertValidFekHex', () => {
  it('accepts a 64-char hex string', () => {
    expect(() => assertValidFekHex('0'.repeat(64))).not.toThrow();
    expect(() => assertValidFekHex('a'.repeat(64))).not.toThrow();
    expect(() => assertValidFekHex('A'.repeat(64))).not.toThrow();
  });

  it('rejects wrong length', () => {
    expect(() => assertValidFekHex('0'.repeat(63))).toThrow();
    expect(() => assertValidFekHex('0'.repeat(65))).toThrow();
    expect(() => assertValidFekHex('')).toThrow();
  });

  it('rejects non-hex characters', () => {
    expect(() => assertValidFekHex('z'.repeat(64))).toThrow();
    expect(() => assertValidFekHex('g' + '0'.repeat(63))).toThrow();
  });

  it('rejects non-string inputs', () => {
    expect(() => assertValidFekHex(undefined as any)).toThrow();
    expect(() => assertValidFekHex(null as any)).toThrow();
    expect(() => assertValidFekHex(123 as any)).toThrow();
  });
});

describe('plaintext leakage check at format boundary', () => {
  // The threat model says plaintext should NEVER hit storage. We can't test
  // that the DB never sees plaintext (that's an architectural invariant),
  // but we can verify that encrypt() itself doesn't leave plaintext in
  // any visible portion of its output.
  it('CRLF, null bytes, and control chars in plaintext do not appear in ciphertext body', () => {
    const plain = 'line1\r\nline2\x00line3\x07';
    const ct = encrypt(plain, KEY_A);
    const body = ct.slice('enc2:'.length);
    expect(body).not.toContain('\r');
    expect(body).not.toContain('\n');
    expect(body).not.toContain('\x00');
    expect(body).not.toContain('\x07');
    expect(decrypt(ct, KEY_A)).toBe(plain); // and still roundtrips
  });
});

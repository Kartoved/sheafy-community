import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, calcPaddedLen } from '../../crypto/cipher';

// Padding hides byte-exact plaintext length from anyone who only sees the
// ciphertext (e.g., a Nostr relay logging event sizes). Verify the bucketing
// is correct, the roundtrip preserves the original, and equally-sized
// plaintexts produce equally-sized ciphertexts.

const KEY = new Uint8Array(32).fill(0x42);

describe('calcPaddedLen bucketing (NIP-44 v2 spec)', () => {
  it('all sizes ≤ 32 bucket into 32', () => {
    for (const n of [0, 1, 5, 16, 31, 32]) {
      expect(calcPaddedLen(n)).toBe(32);
    }
  });

  it('sizes 33–256 bucket into 64/96/128/160/192/224/256 (32-byte chunks)', () => {
    expect(calcPaddedLen(33)).toBe(64);
    expect(calcPaddedLen(64)).toBe(64);
    expect(calcPaddedLen(65)).toBe(96);
    expect(calcPaddedLen(100)).toBe(128);
    expect(calcPaddedLen(160)).toBe(160);
    expect(calcPaddedLen(255)).toBe(256);
    expect(calcPaddedLen(256)).toBe(256);
  });

  it('sizes 257–512 use 64-byte chunks (320, 384, 448, 512)', () => {
    expect(calcPaddedLen(257)).toBe(320);
    expect(calcPaddedLen(320)).toBe(320);
    expect(calcPaddedLen(321)).toBe(384);
    expect(calcPaddedLen(500)).toBe(512);
  });

  it('sizes around 1KB use 128-byte chunks', () => {
    expect(calcPaddedLen(513)).toBe(640);
    expect(calcPaddedLen(1000)).toBe(1024);
    expect(calcPaddedLen(1024)).toBe(1024);
    // 1025 crosses into the next nextPower (2048) → chunk jumps to 256.
    expect(calcPaddedLen(1025)).toBe(1280);
  });

  it('overhead stays bounded (< 26%) — worst case is just past a power of 2', () => {
    // Worst case: n = 2^k + 1 lands in a fresh bucket where chunk = 2^(k-2),
    // producing 5 * chunk = 1.25 * 2^k. ~25% overhead is the cap.
    for (const n of [2000, 5000, 10000, 50000]) {
      const padded = calcPaddedLen(n);
      expect(padded).toBeGreaterThanOrEqual(n);
      expect((padded - n) / n).toBeLessThan(0.26);
    }
  });
});

describe('Length-hiding padding roundtrip', () => {
  it('short and long plaintexts both decrypt to original', () => {
    for (const plain of ['', 'a', 'hello world', 'x'.repeat(200), 'y'.repeat(5000)]) {
      const ct = encrypt(plain, KEY);
      expect(decrypt(ct, KEY)).toBe(plain);
    }
  });

  it('binary-looking content roundtrips', () => {
    const plain = '\x00\x01\x02\xff\xfe text\nmore\r\n';
    expect(decrypt(encrypt(plain, KEY), KEY)).toBe(plain);
  });

  it('UTF-8 multi-byte (emoji, Cyrillic) survives padding', () => {
    const plain = 'Привет 🌍 это длинный текст с эмодзи 🎉 и буквами';
    expect(decrypt(encrypt(plain, KEY), KEY)).toBe(plain);
  });
});

describe('Length-hiding property (the whole point)', () => {
  it('1-char and 30-char plaintexts produce identical ciphertext size', () => {
    // Both pad to 32-byte plaintext → same ciphertext length.
    const a = encrypt('x', KEY);
    const b = encrypt('x'.repeat(30), KEY);
    expect(a.length).toBe(b.length);
  });

  it('100-char and 128-char plaintexts produce identical ciphertext size', () => {
    const a = encrypt('y'.repeat(100), KEY);
    const b = encrypt('y'.repeat(128), KEY);
    expect(a.length).toBe(b.length);
  });

  it('messages crossing a bucket boundary produce DIFFERENT sizes (smoke)', () => {
    // 32-byte vs 33-byte plaintext fall in different buckets (32 vs 64).
    const a = encrypt('z'.repeat(32), KEY);
    const b = encrypt('z'.repeat(33), KEY);
    expect(a.length).toBeLessThan(b.length);
  });
});

describe('Backwards compatibility with v1 ciphertext', () => {
  // A V1 row produced before the padding upgrade must still decrypt. We
  // re-create the V1 format byte-for-byte so the test doesn't depend on
  // historical fixtures from disk.
  it('decrypt accepts a hand-crafted v1 ciphertext', async () => {
    // Build v1: prefix + base64(nonce || aead(plaintext_no_padding))
    const { xchacha20poly1305 } = await import('@noble/ciphers/chacha');
    const { randomBytes } = await import('@noble/ciphers/webcrypto');
    const nonce = randomBytes(24);
    const data = new TextEncoder().encode('legacy unpadded');
    const aead = xchacha20poly1305(KEY, nonce).encrypt(data);
    const combined = new Uint8Array(nonce.length + aead.length);
    combined.set(nonce, 0); combined.set(aead, nonce.length);
    let binary = '';
    for (let i = 0; i < combined.length; i++) binary += String.fromCharCode(combined[i]);
    const v1ct = 'enc1:' + btoa(binary);

    expect(decrypt(v1ct, KEY)).toBe('legacy unpadded');
  });

  it('current encrypt output is v2 (the padded variant)', () => {
    expect(encrypt('x', KEY).startsWith('enc2:')).toBe(true);
  });
});

describe('Invalid length prefix rejection', () => {
  // A maliciously-crafted v2 ciphertext could carry a length value that
  // exceeds the padded buffer. decrypt must reject — silent acceptance would
  // leak garbage bytes from padding region as if they were plaintext.
  it('rejects v2 with len > actual data region', async () => {
    const { xchacha20poly1305 } = await import('@noble/ciphers/chacha');
    const { randomBytes } = await import('@noble/ciphers/webcrypto');
    const nonce = randomBytes(24);
    // Build padded buffer with len declared as 9999 but actual buffer is 32+4=36 bytes
    const padded = new Uint8Array(4 + 32);
    padded[0] = 0; padded[1] = 0; padded[2] = 0x27; padded[3] = 0x0f; // 9999
    const aead = xchacha20poly1305(KEY, nonce).encrypt(padded);
    const combined = new Uint8Array(nonce.length + aead.length);
    combined.set(nonce, 0); combined.set(aead, nonce.length);
    let binary = '';
    for (let i = 0; i < combined.length; i++) binary += String.fromCharCode(combined[i]);
    const tampered = 'enc2:' + btoa(binary);

    expect(() => decrypt(tampered, KEY)).toThrow(/length/i);
  });
});

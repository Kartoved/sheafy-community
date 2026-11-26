import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { randomBytes } from '@noble/ciphers/webcrypto';

// Wire format versions:
//   enc1: nonce(24) || aead(plaintext)                — legacy, read-only.
//   enc2: nonce(24) || aead(len(4) || plaintext || padding)
//
// V2 adds NIP-44-style length-hiding padding: plaintext is padded up to the
// next bucket size (32-byte granularity for short msgs, finer-grained for
// long ones). A 4-byte big-endian length prefix lets the receiver strip
// padding back to the original. Defends against relay-side traffic analysis
// by collapsing byte-exact lengths into a small set of bucket sizes —
// THREAT_MODEL §S4 / Roadmap §6.

const ENC_PREFIX_V1 = 'enc1:';
const ENC_PREFIX_V2 = 'enc2:';
const NONCE_LENGTH = 24;
const LEN_BYTES = 4;

/**
 * NIP-44 padding algorithm: bucket sizes are 32 / 64 / 96 / ... / 256 / 320 / ...
 * Coarse for short messages, fine for long ones. Hides byte-exact plaintext
 * length while keeping overhead bounded (≤ 12% for large messages).
 */
export function calcPaddedLen(unpadded: number): number {
  if (unpadded <= 0) return 32;
  if (unpadded <= 32) return 32;
  const nextPower = 1 << (Math.floor(Math.log2(unpadded - 1)) + 1);
  const chunk = nextPower <= 256 ? 32 : nextPower / 8;
  return chunk * (Math.floor((unpadded - 1) / chunk) + 1);
}

export function encrypt(plaintext: string, key: Uint8Array): string {
  const data = new TextEncoder().encode(plaintext);
  const paddedLen = calcPaddedLen(data.length);
  const padded = new Uint8Array(LEN_BYTES + paddedLen);
  // Big-endian uint32 length prefix; bytes past data.length stay zero (pad).
  padded[0] = (data.length >>> 24) & 0xff;
  padded[1] = (data.length >>> 16) & 0xff;
  padded[2] = (data.length >>> 8)  & 0xff;
  padded[3] =  data.length         & 0xff;
  padded.set(data, LEN_BYTES);

  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = xchacha20poly1305(key, nonce);
  const ciphertext = cipher.encrypt(padded);
  const combined = new Uint8Array(NONCE_LENGTH + ciphertext.length);
  combined.set(nonce, 0);
  combined.set(ciphertext, NONCE_LENGTH);
  return ENC_PREFIX_V2 + uint8ToBase64(combined);
}

export function decrypt(encoded: string, key: Uint8Array): string {
  if (typeof encoded !== 'string') return encoded;
  if (encoded.startsWith(ENC_PREFIX_V2)) {
    const raw = base64ToUint8(encoded.slice(ENC_PREFIX_V2.length));
    const nonce = raw.slice(0, NONCE_LENGTH);
    const ciphertext = raw.slice(NONCE_LENGTH);
    const cipher = xchacha20poly1305(key, nonce);
    const padded = cipher.decrypt(ciphertext);
    if (padded.length < LEN_BYTES) throw new Error('Decrypted payload too short for length prefix');
    const len = (padded[0] << 24) | (padded[1] << 16) | (padded[2] << 8) | padded[3];
    if (len < 0 || len > padded.length - LEN_BYTES) throw new Error('Invalid padding length prefix');
    return new TextDecoder().decode(padded.slice(LEN_BYTES, LEN_BYTES + len));
  }
  if (encoded.startsWith(ENC_PREFIX_V1)) {
    const raw = base64ToUint8(encoded.slice(ENC_PREFIX_V1.length));
    const nonce = raw.slice(0, NONCE_LENGTH);
    const ciphertext = raw.slice(NONCE_LENGTH);
    const cipher = xchacha20poly1305(key, nonce);
    const plaintext = cipher.decrypt(ciphertext);
    return new TextDecoder().decode(plaintext);
  }
  return encoded;
}

export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && (
    value.startsWith(ENC_PREFIX_V2) || value.startsWith(ENC_PREFIX_V1)
  );
}

/** Validates FEK format: 64 hex chars (32 bytes). Throws on invalid. */
export function assertValidFekHex(fekHex: string): void {
  if (typeof fekHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(fekHex)) {
    throw new Error('Invalid FEK format: must be 64 hex characters');
  }
}

/** Attempts to decrypt with the given key. Returns true only if the input was
 *  actually encrypted with `ENC_PREFIX` AND the AEAD verification passed.
 *  Returns false for any failure (bad MAC, malformed, plaintext input, etc.). */
export function canDecryptWith(ciphertext: string, key: Uint8Array): boolean {
  if (!isEncrypted(ciphertext)) return false;
  try {
    decrypt(ciphertext, key);
    return true;
  } catch {
    return false;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

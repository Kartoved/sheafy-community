import { describe, it, expect } from 'vitest';
import {
  encryptPayloadForPubkey, decryptPayloadForMe, isPubkeyEnvelope,
  NPUBENC_PREFIX_V2, NPUBENC_PREFIX_V1,
} from '../../sharing/pubkeyEnvelope';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

// Deterministic test keys — never use in production.
const ALICE_PRIV = new Uint8Array(32).fill(0xa1);
const ALICE_PUB = bytesToHex(schnorr.getPublicKey(ALICE_PRIV));
const BOB_PRIV = new Uint8Array(32).fill(0xb2);
const BOB_PUB = bytesToHex(schnorr.getPublicKey(BOB_PRIV));
const MALLORY_PRIV = new Uint8Array(32).fill(0xcc);

describe('pubkey envelope — NIP-44 v2 roundtrip', () => {
  it('Alice → Bob: Bob can decrypt with his private key', () => {
    const env = encryptPayloadForPubkey('hello bob', BOB_PUB, ALICE_PRIV);
    expect(env.startsWith(NPUBENC_PREFIX_V2)).toBe(true);
    expect(decryptPayloadForMe(env, BOB_PRIV)).toBe('hello bob');
  });

  it('embeds Alice\'s pubkey so Bob knows which conversation key to derive', () => {
    const env = encryptPayloadForPubkey('msg', BOB_PUB, ALICE_PRIV);
    // Format: npubenc2:{sender_hex}:{nip44_payload}
    const body = env.slice(NPUBENC_PREFIX_V2.length);
    expect(body.startsWith(ALICE_PUB + ':')).toBe(true);
  });

  it('Mallory cannot decrypt Alice → Bob envelope with her own key', () => {
    const env = encryptPayloadForPubkey('secret', BOB_PUB, ALICE_PRIV);
    expect(() => decryptPayloadForMe(env, MALLORY_PRIV)).toThrow();
  });

  it('roundtrip survives unicode, newlines, JSON-like content', () => {
    const plain = JSON.stringify({
      flow_id: 'feed-1', fek: 'a'.repeat(64), name: 'Проект 🚀', notes: ['a\nb'],
    });
    const env = encryptPayloadForPubkey(plain, BOB_PUB, ALICE_PRIV);
    expect(decryptPayloadForMe(env, BOB_PRIV)).toBe(plain);
  });

  it('two encryptions of the same plaintext produce different ciphertexts (random nonce)', () => {
    const a = encryptPayloadForPubkey('same', BOB_PUB, ALICE_PRIV);
    const b = encryptPayloadForPubkey('same', BOB_PUB, ALICE_PRIV);
    expect(a).not.toBe(b);
  });
});

describe('pubkey envelope — length-hiding (inherited from NIP-44 padding)', () => {
  it('short and longer plaintexts at same bucket → same envelope size', () => {
    // NIP-44's padding buckets 32-char inputs together. Both plaintexts pad
    // to 32 → identical NIP-44 ciphertext length → identical envelope length
    // (sender hex prefix is also identical length).
    const a = encryptPayloadForPubkey('x', BOB_PUB, ALICE_PRIV);
    const b = encryptPayloadForPubkey('x'.repeat(30), BOB_PUB, ALICE_PRIV);
    expect(a.length).toBe(b.length);
  });

  it('crossing a bucket boundary increases envelope size', () => {
    const a = encryptPayloadForPubkey('y'.repeat(32), BOB_PUB, ALICE_PRIV);
    const b = encryptPayloadForPubkey('y'.repeat(33), BOB_PUB, ALICE_PRIV);
    expect(a.length).toBeLessThan(b.length);
  });
});

describe('pubkey envelope — backwards compat with npubenc1', () => {
  it('decryptPayloadForMe still reads legacy npubenc1 envelopes', async () => {
    // Build a v1 envelope from scratch using the same crypto recipe as the
    // historical code: ECDH x-coord → xchacha20poly1305 directly. Confirms
    // that envelopes already in the wild (issued before the NIP-44 upgrade)
    // remain decryptable.
    const { secp256k1 } = await import('@noble/curves/secp256k1');
    const { xchacha20poly1305 } = await import('@noble/ciphers/chacha');
    const { randomBytes } = await import('@noble/ciphers/webcrypto');

    const sharedPoint = secp256k1.getSharedSecret(ALICE_PRIV, '02' + BOB_PUB);
    const sharedSecret = sharedPoint.slice(1, 33);
    const nonce = randomBytes(24);
    const ct = xchacha20poly1305(sharedSecret, nonce).encrypt(
      new TextEncoder().encode('legacy envelope'),
    );
    const combined = new Uint8Array(24 + ct.length);
    combined.set(nonce, 0); combined.set(ct, 24);
    const legacy = NPUBENC_PREFIX_V1 + ALICE_PUB + ':' + bytesToHex(combined);

    expect(decryptPayloadForMe(legacy, BOB_PRIV)).toBe('legacy envelope');
  });

  it('isPubkeyEnvelope recognizes both prefixes', () => {
    expect(isPubkeyEnvelope(NPUBENC_PREFIX_V2 + 'whatever')).toBe(true);
    expect(isPubkeyEnvelope(NPUBENC_PREFIX_V1 + 'whatever')).toBe(true);
    expect(isPubkeyEnvelope('npubenc3:whatever')).toBe(false);
    expect(isPubkeyEnvelope('')).toBe(false);
    expect(isPubkeyEnvelope('plain text')).toBe(false);
  });

  it('throws on truly unknown format', () => {
    expect(() => decryptPayloadForMe('junk:abc', BOB_PRIV)).toThrow(/unknown.*format/i);
  });
});

describe('pubkey envelope — tamper rejection (inherited from NIP-44 MAC)', () => {
  it('flipping a byte in the ciphertext body breaks decrypt', () => {
    const env = encryptPayloadForPubkey('important', BOB_PUB, ALICE_PRIV);
    const mid = Math.floor(env.length * 0.7);
    const tampered = env.slice(0, mid) + (env[mid] === 'A' ? 'B' : 'A') + env.slice(mid + 1);
    expect(() => decryptPayloadForMe(tampered, BOB_PRIV)).toThrow();
  });

  it('swapping sender pubkey breaks decrypt (conversation key changes)', () => {
    const env = encryptPayloadForPubkey('msg', BOB_PUB, ALICE_PRIV);
    const body = env.slice(NPUBENC_PREFIX_V2.length);
    const colonIdx = body.indexOf(':');
    const malloryPubHex = bytesToHex(schnorr.getPublicKey(MALLORY_PRIV));
    const tampered = NPUBENC_PREFIX_V2 + malloryPubHex + body.slice(colonIdx);
    // Decrypts with myPrivKey + claimed sender → wrong conv key → MAC fail
    expect(() => decryptPayloadForMe(tampered, BOB_PRIV)).toThrow();
  });
});

// hexToBytes is used by the legacy-format synthesis test; reference it so
// the import isn't flagged as unused when this file is read in isolation.
void hexToBytes;

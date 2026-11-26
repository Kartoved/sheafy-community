// Pubkey-targeted envelope for sharing invite payloads with one specific
// recipient. The recipient hex-pubkey is the "address"; only they (or
// someone with their nsec) can decrypt.
//
// Wire format `npubenc2:` uses NIP-44 v2 (HKDF + ChaCha20 + HMAC-SHA256 +
// length-hiding padding) via nostr-tools. The sender's pubkey is bundled in
// cleartext so the receiver knows whose key to derive a conversation key
// with — we don't try to hide the sender from the recipient.
//
// `npubenc1:` is the legacy home-rolled format (ECDH x-coord → xchacha20-
// poly1305, no HKDF, no padding). Kept for decrypt-only backwards compat
// with envelopes already in the wild.

import { secp256k1, schnorr } from '@noble/curves/secp256k1';
import { xchacha20poly1305 } from '@noble/ciphers/chacha';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { nip44 } from 'nostr-tools';

export const NPUBENC_PREFIX_V2 = 'npubenc2:';
export const NPUBENC_PREFIX_V1 = 'npubenc1:';

export function encryptPayloadForPubkey(
  payload: string,
  recipientPubHex: string,
  senderPrivKey: Uint8Array,
): string {
  const convKey = nip44.v2.utils.getConversationKey(senderPrivKey, recipientPubHex);
  const ct = nip44.v2.encrypt(payload, convKey);
  const senderPubHex = bytesToHex(schnorr.getPublicKey(senderPrivKey));
  return `${NPUBENC_PREFIX_V2}${senderPubHex}:${ct}`;
}

export function decryptPayloadForMe(encoded: string, myPrivKey: Uint8Array): string {
  if (encoded.startsWith(NPUBENC_PREFIX_V2)) {
    const rest = encoded.slice(NPUBENC_PREFIX_V2.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx === -1) throw new Error('invalid npubenc2 format');
    const senderPubHex = rest.slice(0, colonIdx);
    const nip44Payload = rest.slice(colonIdx + 1);
    const convKey = nip44.v2.utils.getConversationKey(myPrivKey, senderPubHex);
    return nip44.v2.decrypt(nip44Payload, convKey);
  }
  if (encoded.startsWith(NPUBENC_PREFIX_V1)) {
    // Legacy: ECDH x-coord → xchacha20poly1305 directly. No HKDF, no padding.
    const rest = encoded.slice(NPUBENC_PREFIX_V1.length);
    const colonIdx = rest.indexOf(':');
    if (colonIdx === -1) throw new Error('invalid npubenc1 format');
    const senderPubHex = rest.slice(0, colonIdx);
    const encHex = rest.slice(colonIdx + 1);
    const bytes = hexToBytes(encHex);
    const nonce = bytes.slice(0, 24);
    const ct = bytes.slice(24);
    const sharedPoint = secp256k1.getSharedSecret(myPrivKey, '02' + senderPubHex);
    const sharedSecret = sharedPoint.slice(1, 33);
    const cipher = xchacha20poly1305(sharedSecret, nonce);
    return new TextDecoder().decode(cipher.decrypt(ct));
  }
  throw new Error('Unknown encrypted-payload format');
}

export function isPubkeyEnvelope(encoded: string): boolean {
  return typeof encoded === 'string' && (
    encoded.startsWith(NPUBENC_PREFIX_V2) || encoded.startsWith(NPUBENC_PREFIX_V1)
  );
}

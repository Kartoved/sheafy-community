// Encode/decode invite payloads as URLs for QR codes and share links.
//
// The invite JSON is compacted (no whitespace), base64url-encoded, and placed
// in the URL fragment (#) so it never hits any server's access logs.
// `/invite#i=<base64url>` is the canonical form.
//
// Snapshots (notes + links) are INTENTIONALLY STRIPPED before encoding:
//   - QR capacity is ~2–3 KB at most; a feed with 50+ notes exceeds it.
//   - Nostr relay sync delivers the full history after import anyway.
// If the caller wants to share a snapshot, they use the textarea / pubkey-
// encrypted flow instead — link mode is for lean invites only.
//
// SIGNING (THREAT_MODEL §S5): an invite that carries `author_npub` + `sig`
// is signed via BIP-340 Schnorr over the canonical JSON of the payload
// (with `sig` removed). This prevents a MITM from swapping the FEK while
// leaving the sender's npub intact. Unsigned invites are still accepted
// (backwards compat) but flagged so the UI can warn the user.

import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';

export interface InvitePayload {
  flow_id: string;
  fek: string;
  name: string;
  author_npub?: string;
  role?: 'reader' | 'participant' | 'admin';
  /** BIP-340 Schnorr signature (hex) over the canonical payload sans `sig`. */
  sig?: string;
  // Snapshots are allowed on the wire but stripped for links.
  notes?: unknown[];
  links?: unknown[];
}

const INVITE_PATH = '/invite';
const FRAGMENT_KEY = 'i';

/** Build a shareable URL (origin + /invite#i=<base64url>) from a payload. */
export function encodeInviteLink(payload: InvitePayload, origin: string): string {
  const lean: InvitePayload = {
    flow_id: payload.flow_id,
    fek: payload.fek,
    name: payload.name,
  };
  if (payload.author_npub) lean.author_npub = payload.author_npub;
  if (payload.role) lean.role = payload.role;
  if (payload.sig) lean.sig = payload.sig;

  const json = JSON.stringify(lean);
  const b64 = base64UrlEncode(json);
  return `${origin.replace(/\/$/, '')}${INVITE_PATH}#${FRAGMENT_KEY}=${b64}`;
}

/**
 * Sign an invite payload with the sender's private key. Mutates the input,
 * returning the same object with `sig` and `author_npub` populated.
 *
 * The signature covers the canonical JSON of the payload with `sig`,
 * `notes`, and `links` stripped — so adding/removing a snapshot later
 * does not invalidate the signature, but tampering with flow_id / fek /
 * name / author_npub / role does.
 */
export function signInvitePayload(payload: InvitePayload, privKey: Uint8Array): InvitePayload {
  const pubKeyHex = bytesToHex(schnorr.getPublicKey(privKey));
  payload.author_npub = pubKeyHex;
  const msg = sha256(new TextEncoder().encode(canonicalPayloadJSON(payload)));
  payload.sig = bytesToHex(schnorr.sign(msg, privKey));
  return payload;
}

export type InviteVerifyResult = 'signed-valid' | 'signed-invalid' | 'unsigned';

/**
 * Verify the signature on an invite, if one is present.
 *   - 'signed-valid'   — sig + author_npub both present and verify
 *   - 'signed-invalid' — sig present but doesn't match author_npub (tampered)
 *   - 'unsigned'       — no sig (legacy invite); caller decides whether to accept
 */
export function verifyInvitePayload(payload: InvitePayload): InviteVerifyResult {
  if (!payload.sig || !payload.author_npub) return 'unsigned';
  try {
    const msg = sha256(new TextEncoder().encode(canonicalPayloadJSON(payload)));
    const ok = schnorr.verify(hexToBytes(payload.sig), msg, hexToBytes(payload.author_npub));
    return ok ? 'signed-valid' : 'signed-invalid';
  } catch {
    return 'signed-invalid';
  }
}

/**
 * Canonical JSON used as the signing input. Sorted keys, no whitespace,
 * `sig`/`notes`/`links` excluded so signature stays stable across snapshot
 * inclusion / link vs textarea encodings.
 */
function canonicalPayloadJSON(p: InvitePayload): string {
  const obj: Record<string, unknown> = {};
  const keys: Array<keyof InvitePayload> = ['author_npub', 'fek', 'flow_id', 'name', 'role'];
  for (const k of keys.sort()) {
    if (p[k] !== undefined) obj[k as string] = p[k];
  }
  return JSON.stringify(obj);
}

/**
 * Try to decode an invite from a URL (or raw `#i=...` fragment). Returns null
 * if the URL doesn't look like an invite or decoding fails.
 */
export function decodeInviteLink(urlOrFragment: string): InvitePayload | null {
  try {
    // Accept full URL, path+fragment, or bare fragment.
    let frag = urlOrFragment;
    const hashIdx = frag.indexOf('#');
    if (hashIdx >= 0) frag = frag.slice(hashIdx + 1);

    const params = new URLSearchParams(frag);
    const b64 = params.get(FRAGMENT_KEY);
    if (!b64) return null;

    const json = base64UrlDecode(b64);
    const parsed = JSON.parse(json);
    if (!isValidPayload(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** True if the current location.hash carries an invite. */
export function hashHasInvite(hash: string): boolean {
  const frag = hash.startsWith('#') ? hash.slice(1) : hash;
  return new URLSearchParams(frag).has(FRAGMENT_KEY);
}

function isValidPayload(x: unknown): x is InvitePayload {
  if (!x || typeof x !== 'object') return false;
  const p = x as Record<string, unknown>;
  if (typeof p.flow_id !== 'string' || p.flow_id.length === 0) return false;
  if (typeof p.fek !== 'string' || !/^[0-9a-f]{64}$/.test(p.fek)) return false;
  if (typeof p.name !== 'string') return false;
  if (p.sig !== undefined && (typeof p.sig !== 'string' || !/^[0-9a-f]{128}$/.test(p.sig))) return false;
  if (p.author_npub !== undefined && (typeof p.author_npub !== 'string' || !/^[0-9a-f]{64}$/.test(p.author_npub))) return false;
  return true;
}

// ─── base64url (no padding) ─────────────────────────────────────────────
function base64UrlEncode(s: string): string {
  // Handle UTF-8 safely (names/emojis)
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(b64url: string): string {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

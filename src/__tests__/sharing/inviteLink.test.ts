import { describe, it, expect } from 'vitest';
import {
  encodeInviteLink, decodeInviteLink, hashHasInvite,
  signInvitePayload, verifyInvitePayload,
  type InvitePayload,
} from '../../sharing/inviteLink';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';

// Deterministic test keys — never use in production.
const ALICE_PRIV = new Uint8Array(32).fill(0xa1);
const ALICE_PUB = bytesToHex(schnorr.getPublicKey(ALICE_PRIV));
const MALLORY_PRIV = new Uint8Array(32).fill(0xb2);

const VALID_FEK = 'a'.repeat(64);

const basePayload: InvitePayload = {
  flow_id: 'feed-abc123',
  fek: VALID_FEK,
  name: 'My Flow',
  author_npub: 'b'.repeat(64),
  role: 'participant',
};

describe('encodeInviteLink / decodeInviteLink', () => {
  it('roundtrips a minimal payload', () => {
    const url = encodeInviteLink(basePayload, 'https://sheafy.app');
    expect(url).toContain('https://sheafy.app/invite#i=');
    const back = decodeInviteLink(url);
    expect(back).toEqual(basePayload);
  });

  it('strips notes/links snapshots from the link (lean mode)', () => {
    const fat: InvitePayload = { ...basePayload, notes: [1, 2, 3], links: [{ a: 1 }] };
    const url = encodeInviteLink(fat, 'https://sheafy.app');
    const back = decodeInviteLink(url)!;
    expect(back.notes).toBeUndefined();
    expect(back.links).toBeUndefined();
    // FEK and flow_id survive
    expect(back.fek).toBe(VALID_FEK);
    expect(back.flow_id).toBe('feed-abc123');
  });

  it('preserves unicode in name', () => {
    const p = { ...basePayload, name: 'Проект 🚀 «Шифлоу»' };
    const url = encodeInviteLink(p, 'https://x.test');
    expect(decodeInviteLink(url)!.name).toBe('Проект 🚀 «Шифлоу»');
  });

  it('trims trailing slash from origin', () => {
    const url = encodeInviteLink(basePayload, 'https://sheafy.app/');
    expect(url).toContain('https://sheafy.app/invite#');
    expect(url).not.toContain('app//invite');
  });

  it('returns null for non-invite URLs', () => {
    expect(decodeInviteLink('https://sheafy.app/')).toBeNull();
    expect(decodeInviteLink('https://sheafy.app/invite')).toBeNull();
    expect(decodeInviteLink('https://sheafy.app/invite#other=data')).toBeNull();
  });

  it('returns null for corrupted base64', () => {
    expect(decodeInviteLink('https://sheafy.app/invite#i=!!!not-base64!!!')).toBeNull();
  });

  it('returns null for JSON missing required fields', () => {
    const bad = btoa(JSON.stringify({ flow_id: 'x' })).replace(/=+$/, '');
    expect(decodeInviteLink(`https://sheafy.app/invite#i=${bad}`)).toBeNull();
  });

  it('returns null when fek is not 64 hex chars', () => {
    const bad = btoa(JSON.stringify({ flow_id: 'f', fek: 'short', name: 'n' })).replace(/=+$/, '');
    expect(decodeInviteLink(`https://sheafy.app/invite#i=${bad}`)).toBeNull();
  });

  it('accepts a bare fragment (for location.hash handling)', () => {
    const url = encodeInviteLink(basePayload, 'https://sheafy.app');
    const fragment = url.slice(url.indexOf('#'));
    expect(decodeInviteLink(fragment)).toEqual(basePayload);
  });
});

describe('signInvitePayload / verifyInvitePayload', () => {
  function makePayload(): InvitePayload {
    return {
      flow_id: 'feed-abc123',
      fek: VALID_FEK,
      name: 'My Flow',
      role: 'participant',
    };
  }

  it('signed payload verifies', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    expect(signed.author_npub).toBe(ALICE_PUB);
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyInvitePayload(signed)).toBe('signed-valid');
  });

  it('unsigned payload reports "unsigned"', () => {
    expect(verifyInvitePayload(makePayload())).toBe('unsigned');
  });

  it('tampering with fek invalidates signature (THREAT_MODEL §S5 attack)', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    // Mallory swaps in their own FEK while keeping Alice's npub
    signed.fek = 'c'.repeat(64);
    expect(verifyInvitePayload(signed)).toBe('signed-invalid');
  });

  it('tampering with flow_id invalidates signature', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    signed.flow_id = 'feed-mallory';
    expect(verifyInvitePayload(signed)).toBe('signed-invalid');
  });

  it('tampering with name invalidates signature', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    signed.name = 'Different Flow';
    expect(verifyInvitePayload(signed)).toBe('signed-invalid');
  });

  it('tampering with role invalidates signature', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    signed.role = 'admin';
    expect(verifyInvitePayload(signed)).toBe('signed-invalid');
  });

  it('swapping author_npub to attacker invalidates signature', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    // Attacker tries to pass Alice's signature off as their own pubkey
    signed.author_npub = bytesToHex(schnorr.getPublicKey(MALLORY_PRIV));
    expect(verifyInvitePayload(signed)).toBe('signed-invalid');
  });

  it('adding a snapshot after signing does NOT invalidate', () => {
    // notes/links are excluded from the signed canonical form, so the same
    // signature works whether snapshots are bundled or not.
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    (signed as InvitePayload).notes = [{ id: 'n1' }];
    (signed as InvitePayload).links = [{ a: 'b' }];
    expect(verifyInvitePayload(signed)).toBe('signed-valid');
  });

  it('signed payload roundtrips through encode/decode', () => {
    const signed = signInvitePayload(makePayload(), ALICE_PRIV);
    const url = encodeInviteLink(signed, 'https://sheafy.app');
    const back = decodeInviteLink(url)!;
    expect(back.sig).toBe(signed.sig);
    expect(back.author_npub).toBe(signed.author_npub);
    expect(verifyInvitePayload(back)).toBe('signed-valid');
  });

  it('decodeInviteLink rejects payload with malformed sig field', () => {
    const bad = btoa(JSON.stringify({
      flow_id: 'f', fek: VALID_FEK, name: 'n', sig: 'not-hex',
    })).replace(/=+$/, '');
    expect(decodeInviteLink(`https://sheafy.app/invite#i=${bad}`)).toBeNull();
  });

  it('decodeInviteLink rejects payload with malformed author_npub', () => {
    const bad = btoa(JSON.stringify({
      flow_id: 'f', fek: VALID_FEK, name: 'n', author_npub: 'short',
    })).replace(/=+$/, '');
    expect(decodeInviteLink(`https://sheafy.app/invite#i=${bad}`)).toBeNull();
  });

  it('a forged invite from Mallory cannot impersonate Alice', () => {
    // Mallory crafts a payload as if from Alice. Without Alice's private
    // key, the signature Mallory produces is over Mallory's pubkey — the
    // resulting payload self-identifies as Mallory's, not Alice's.
    const forged = signInvitePayload(makePayload(), MALLORY_PRIV);
    expect(forged.author_npub).not.toBe(ALICE_PUB);
    // If Mallory then manually swaps in Alice's npub to deceive Bob:
    forged.author_npub = ALICE_PUB;
    expect(verifyInvitePayload(forged)).toBe('signed-invalid');
  });
});

describe('hashHasInvite', () => {
  it('detects invite fragment', () => {
    expect(hashHasInvite('#i=abc')).toBe(true);
    expect(hashHasInvite('i=abc')).toBe(true);
  });

  it('ignores other hash content', () => {
    expect(hashHasInvite('')).toBe(false);
    expect(hashHasInvite('#')).toBe(false);
    expect(hashHasInvite('#some-anchor')).toBe(false);
    expect(hashHasInvite('#x=y')).toBe(false);
  });
});

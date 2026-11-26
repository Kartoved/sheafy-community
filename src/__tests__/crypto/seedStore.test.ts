// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  seedGuards, hasPasswordGuard, hasBiometricGuard, hasPlaintextSeed,
  dropPlaintextSeed, restorePlaintextSeed, isLastGuard, SeedWouldBeLostError, setPasswordGuard,
} from '../../crypto/seedStore';

/**
 * The seed is the master key — every note on the device decrypts from it and
 * nothing else can. So the device must always hold at least one way to get it
 * back. Spreading the three storage paths across CryptoContext and
 * SettingsModal is what let that slip: enrolling biometric wrapped the seed but
 * left the bare copy beside it, so biometric protected nothing at rest.
 */

const MNEMONIC = 'abandon abandon abandon about';

const setPassword = () => {
  localStorage.setItem('sn_has_password', '1');
  localStorage.setItem('sn_seed_encrypted', 'v2:ciphertext');
};
const setBiometric = () => {
  localStorage.setItem('sn_bio_cred_id', 'cred');
  localStorage.setItem('sn_bio_seed_enc', 'wrapped');
};
const setPlaintext = () => localStorage.setItem('sn_seed_plain', MNEMONIC);

describe('seedGuards', () => {
  beforeEach(() => localStorage.clear());

  it('reports nothing on a blank device', () => {
    expect(seedGuards()).toEqual([]);
  });

  it('recognises each guard', () => {
    setPassword(); setBiometric(); setPlaintext();
    expect(seedGuards().sort()).toEqual(['biometric', 'password', 'plaintext']);
  });

  it('does not count a password flag with no ciphertext behind it', () => {
    localStorage.setItem('sn_has_password', '1');
    expect(hasPasswordGuard()).toBe(false);
  });

  it('does not count a half-finished biometric enrolment', () => {
    localStorage.setItem('sn_bio_cred_id', 'cred'); // no wrapped seed
    expect(hasBiometricGuard()).toBe(false);
  });
});

describe('dropPlaintextSeed', () => {
  beforeEach(() => localStorage.clear());

  it('removes the bare copy once biometric holds the seed', () => {
    // THE fix: enrolling biometric has to actually take the plaintext away,
    // or it guards nothing against someone with the browser profile.
    setPlaintext(); setBiometric();
    dropPlaintextSeed();
    expect(hasPlaintextSeed()).toBe(false);
  });

  it('removes the bare copy once a password holds the seed', () => {
    setPlaintext(); setPassword();
    dropPlaintextSeed();
    expect(hasPlaintextSeed()).toBe(false);
  });

  it('refuses when nothing else can recover the seed', () => {
    // The failure this exists to prevent: deleting the only copy there is.
    setPlaintext();
    expect(() => dropPlaintextSeed()).toThrow(SeedWouldBeLostError);
    expect(hasPlaintextSeed()).toBe(true);
  });

  it('leaves the seed alone when it throws', () => {
    setPlaintext();
    try { dropPlaintextSeed(); } catch { /* expected */ }
    expect(localStorage.getItem('sn_seed_plain')).toBe(MNEMONIC);
  });
});

describe('isLastGuard', () => {
  beforeEach(() => localStorage.clear());

  it('says biometric is the last one when it stands alone', () => {
    // Turning it off in this state must restore the bare copy first.
    setBiometric();
    expect(isLastGuard('biometric')).toBe(true);
  });

  it('says it is not the last one when a password is also set', () => {
    setBiometric(); setPassword();
    expect(isLastGuard('biometric')).toBe(false);
  });

  it('says it is not the last one when a plaintext copy remains', () => {
    setBiometric(); setPlaintext();
    expect(isLastGuard('biometric')).toBe(false);
  });

  it('answers for the password guard too', () => {
    setPassword();
    expect(isLastGuard('password')).toBe(true);
    setBiometric();
    expect(isLastGuard('password')).toBe(false);
  });
});

describe('restorePlaintextSeed', () => {
  beforeEach(() => localStorage.clear());

  it('puts the seed back so disabling the last guard cannot orphan it', () => {
    setBiometric();
    restorePlaintextSeed(MNEMONIC);
    expect(localStorage.getItem('sn_seed_plain')).toBe(MNEMONIC);
  });

  it('refuses to write an empty seed, which would look like a guard but is not', () => {
    expect(() => restorePlaintextSeed('')).toThrow();
    expect(hasPlaintextSeed()).toBe(false);
  });
});

describe('the invariant across transitions', () => {
  beforeEach(() => localStorage.clear());

  it('never leaves the device without a guard: plaintext → biometric → off', () => {
    setPlaintext();
    expect(seedGuards().length).toBeGreaterThan(0);

    setBiometric();          // enrol
    dropPlaintextSeed();     // and take the bare copy away
    expect(seedGuards()).toEqual(['biometric']);

    // Disabling: restore first, then clear — the order the context uses.
    if (isLastGuard('biometric')) restorePlaintextSeed(MNEMONIC);
    localStorage.removeItem('sn_bio_cred_id');
    localStorage.removeItem('sn_bio_seed_enc');
    expect(seedGuards()).toEqual(['plaintext']);
  });

  it('never leaves the device without a guard: password → remove while biometric on', () => {
    setPassword(); setBiometric();

    // Removing the password must NOT write the bare copy back — biometric
    // still holds the seed, and a plaintext copy would undo it.
    if (!hasBiometricGuard()) restorePlaintextSeed(MNEMONIC);
    localStorage.removeItem('sn_seed_encrypted');
    localStorage.removeItem('sn_has_password');

    expect(seedGuards()).toEqual(['biometric']);
    expect(hasPlaintextSeed()).toBe(false);
  });

  it('does write the bare copy back when the password was the only guard', () => {
    setPassword();

    if (!hasBiometricGuard()) restorePlaintextSeed(MNEMONIC);
    localStorage.removeItem('sn_seed_encrypted');
    localStorage.removeItem('sn_has_password');

    expect(seedGuards()).toEqual(['plaintext']);
  });
});

describe('setPasswordGuard — putting a password on later', () => {
  beforeEach(() => localStorage.clear());

  it('retires the bare copy: a password beside a plaintext seed guards nothing', () => {
    setPlaintext();
    setPasswordGuard('v2:blob');
    expect(seedGuards()).toEqual(['password']);
    expect(hasPlaintextSeed()).toBe(false);
  });

  it('leaves a biometric copy in place', () => {
    setBiometric();
    setPasswordGuard('v2:blob');
    expect(seedGuards().sort()).toEqual(['biometric', 'password']);
  });

  it('replaces the previous blob — that is how a password is changed', () => {
    setPassword();
    setPasswordGuard('v2:new');
    expect(localStorage.getItem('sn_seed_encrypted')).toBe('v2:new');
  });

  it('refuses an empty blob, and leaves the seed where it was', () => {
    setPlaintext();
    expect(() => setPasswordGuard('')).toThrow();
    expect(seedGuards()).toEqual(['plaintext']);
  });
});

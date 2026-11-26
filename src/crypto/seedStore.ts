/**
 * Where the seed lives on this device — and the one rule that must never break.
 *
 * The seed is the master key: from it come the content key, the export key and
 * every feed key. Losing it means losing every note, because nothing else can
 * decrypt them. It can be held in four ways:
 *
 *   password   — `sn_seed_encrypted`, PBKDF2-wrapped, needs the password
 *   passkey    — `sn_seed_prf_v1`, needs the authenticator's PRF secret
 *   biometric  — `sn_bio_seed_enc` + a wrap key in IndexedDB, needs the authenticator
 *   nothing    — `sn_seed_plain`, the bare mnemonic
 *
 * **At least one must exist at all times.** That sounds obvious and it is
 * exactly what got lost by spreading these three across CryptoContext and
 * SettingsModal: enabling biometric wrote a wrapped copy but left the bare one
 * in place (so biometric protected nothing at rest), while removing the last
 * guard in the other order would have deleted the only copy there was.
 *
 * PRF enrolment/cleanup lives in passkey.ts; password/plain transitions live
 * here. `dropPlaintextSeed` refuses to
 * run when it would leave the seed unrecoverable.
 */

import { hasPasskeyGuard, clearPasskey } from './passkey';

export { hasPasskeyGuard } from './passkey';

const PLAIN_KEY = 'sn_seed_plain';
const ENCRYPTED_KEY = 'sn_seed_encrypted';
const HAS_PASSWORD_KEY = 'sn_has_password';
// Mirrors crypto/biometric.ts — read-only here, that module owns writing them.
const BIO_CRED_KEY = 'sn_bio_cred_id';
const BIO_SEED_KEY = 'sn_bio_seed_enc';

export class SeedWouldBeLostError extends Error {
  constructor() {
    super('Refusing to remove the plaintext seed: nothing else on this device can recover it.');
    this.name = 'SeedWouldBeLostError';
  }
}

export function hasPasswordGuard(): boolean {
  return localStorage.getItem(HAS_PASSWORD_KEY) === '1'
    && !!localStorage.getItem(ENCRYPTED_KEY);
}

export function hasBiometricGuard(): boolean {
  return !!localStorage.getItem(BIO_CRED_KEY) && !!localStorage.getItem(BIO_SEED_KEY);
}

export function hasPlaintextSeed(): boolean {
  return !!localStorage.getItem(PLAIN_KEY);
}

/** Every way this device can currently get the seed back. Empty means trouble. */
export function seedGuards(): Array<'password' | 'biometric' | 'plaintext' | 'passkey'> {
  const guards: Array<'password' | 'biometric' | 'plaintext' | 'passkey'> = [];
  if (hasPasskeyGuard()) guards.push('passkey');
  if (hasPasswordGuard()) guards.push('password');
  if (hasBiometricGuard()) guards.push('biometric');
  if (hasPlaintextSeed()) guards.push('plaintext');
  return guards;
}

/**
 * Remove the bare copy, leaving the seed behind a real guard.
 *
 * Throws rather than proceeding when no other guard is in place — this deletes
 * the only unprotected copy, and getting it wrong costs the user every note
 * they have.
 */
export function dropPlaintextSeed(): void {
  if (!hasPasswordGuard() && !hasBiometricGuard() && !hasPasskeyGuard()) throw new SeedWouldBeLostError();
  localStorage.removeItem(PLAIN_KEY);
}

/**
 * Store a password-wrapped seed (from `sealSeedWithPassword`, already proven to
 * read back) and retire the bare copy, which a password guards nothing against
 * while it sits beside it. Replaces any previous password blob — that is how a
 * password is changed. A biometric copy, if any, is left alone.
 */
export function setPasswordGuard(encryptedSeed: string, replacePasskey = false): void {
  if (!encryptedSeed) throw new Error('setPasswordGuard called without a blob');
  if (hasPasskeyGuard() && !replacePasskey) throw new Error('Сначала переключите вход с ключа доступа на пароль.');
  localStorage.setItem(ENCRYPTED_KEY, encryptedSeed);
  localStorage.setItem(HAS_PASSWORD_KEY, '1');
  if (localStorage.getItem(ENCRYPTED_KEY) !== encryptedSeed || !hasPasswordGuard()) throw new Error('Пароль не сохранён');
  if (hasPlaintextSeed()) dropPlaintextSeed();
  if (replacePasskey) clearPasskey();
}

/**
 * Put the bare copy back. Used when the last real guard is being removed —
 * without it, turning biometric off (with no password set) would wipe the only
 * remaining copy of the seed.
 */
export function restorePlaintextSeed(mnemonic: string): void {
  if (!mnemonic) throw new Error('restorePlaintextSeed called without a mnemonic');
  localStorage.setItem(PLAIN_KEY, mnemonic);
}

/**
 * True when removing `guard` would leave nothing able to recover the seed, so
 * the caller must restore the plaintext copy (or refuse) instead.
 */
export function isLastGuard(guard: 'password' | 'biometric' | 'passkey'): boolean {
  const others = seedGuards().filter((g) => g !== guard);
  return others.length === 0;
}

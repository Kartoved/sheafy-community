// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import {
  beginPasskeyEnrollment, confirmPasskeyEnrollment, unlockWithPasskey, hasPasskeyGuard,
  checkRecoveryWords, passkeyUnsupportedReason, finishPasskeyMigration, PASSKEY_STORAGE_KEY,
} from '../../crypto/passkey';
import { setPasswordGuard, seedGuards } from '../../crypto/seedStore';

vi.mock('../../crypto/biometric', () => ({ clearBiometric: vi.fn() }));
import { clearBiometric } from '../../crypto/biometric';

const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const create = vi.fn();
const get = vi.fn();
const id = new Uint8Array([1, 2, 3, 4]);
function credential(secret: number | null = 7, enabled = true, rawId = id) {
  const output = secret === null ? undefined : new Uint8Array(32).fill(secret).buffer;
  return { rawId: rawId.buffer, getClientExtensionResults: () => ({ prf: { enabled, results: output ? { first: output } : undefined } }) };
}
function oldGuards() {
  localStorage.setItem('sn_seed_plain', mnemonic);
  localStorage.setItem('sn_seed_encrypted', 'old-password-blob');
  localStorage.setItem('sn_has_password', '1');
  localStorage.setItem('sn_bio_cred_id', 'legacy');
  localStorage.setItem('sn_bio_seed_enc', 'old-bio-blob');
}
function expectOldGuards() {
  expect(localStorage.getItem('sn_seed_plain')).toBe(mnemonic);
  expect(localStorage.getItem('sn_seed_encrypted')).toBe('old-password-blob');
  expect(localStorage.getItem('sn_bio_seed_enc')).toBe('old-bio-blob');
  expect(hasPasskeyGuard()).toBe(false);
  expect(clearBiometric).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.stubGlobal('localStorage', new Storage());
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.spyOn(navigator, 'credentials', 'get').mockReturnValue({ create, get } as unknown as CredentialsContainer);
  create.mockReset().mockImplementation(async () => credential());
  get.mockReset().mockImplementation(async () => credential());
  vi.mocked(clearBiometric).mockReset().mockImplementation(async () => {
    localStorage.removeItem('sn_bio_cred_id');
    localStorage.removeItem('sn_bio_seed_enc');
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('PRF seed protection', () => {
  it('requires the saved recovery words, normalizes typing, and rejects incomplete confirmation', () => {
    expect(checkRecoveryWords(mnemonic, [' Abandon ', 'abandon', 'ABANDON'])).toBe(true);
    expect(checkRecoveryWords(mnemonic, ['abandon', 'abandon'])).toBe(false);
    expect(checkRecoveryWords(mnemonic, ['about', 'abandon', 'abandon'])).toBe(false);
  });

  it('does not require a local fingerprint sensor or gate Firefox Android by UA', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android Firefox/149.0');
    expect(passkeyUnsupportedReason()).toBeNull();
  });

  it('keeps all previous guards until a fresh assertion opens the seed; stores no secret', async () => {
    oldGuards();
    const pending = await beginPasskeyEnrollment(mnemonic);
    expectOldGuards();
    expect(JSON.stringify(pending)).not.toContain(mnemonic);
    expect(await confirmPasskeyEnrollment(pending, mnemonic)).toBeNull();
    expect(seedGuards()).toEqual(['passkey']);
    expect(clearBiometric).toHaveBeenCalledWith(true);
    expect(await unlockWithPasskey()).toBe(mnemonic);
    expect(await unlockWithPasskey()).toBe(mnemonic);
    const record = JSON.parse(localStorage.getItem(PASSKEY_STORAGE_KEY)!);
    expect(Object.keys(record).sort()).toEqual(['version', 'rpId', 'credentialId', 'salt', 'sealedSeed'].sort());
    expect(record).not.toHaveProperty('secret');
    const createOptions = create.mock.calls[0][0].publicKey;
    expect(createOptions.authenticatorSelection.userVerification).toBe('required');
    expect(createOptions.authenticatorSelection).not.toHaveProperty('authenticatorAttachment');
    const requests = get.mock.calls.map(call => call[0].publicKey);
    for (const request of requests) {
      expect(request.userVerification).toBe('required');
      expect(request.rpId).toBe(location.hostname);
      expect(request.allowCredentials[0].id).toEqual(id);
      expect(request.extensions.prf.eval.first).toEqual(createOptions.extensions.prf.eval.first);
    }
    expect(requests[0].challenge).not.toEqual(requests[1].challenge);
  });

  it('uses separate gestures when create supplies no secret, then verifies a second get', async () => {
    oldGuards();
    create.mockResolvedValueOnce(credential(null));
    const pending = await beginPasskeyEnrollment(mnemonic);
    expect(pending.sealedSeed).toBeNull();
    const sealed = await confirmPasskeyEnrollment(pending, mnemonic);
    expect(sealed?.sealedSeed).toBeTruthy();
    expectOldGuards();
    expect(await confirmPasskeyEnrollment(sealed!, mnemonic)).toBeNull();
    expect(await unlockWithPasskey()).toBe(mnemonic);
  });

  it.each(['cancel', 'no PRF', 'changed secret', 'wrong credential'])('preserves old guards on %s', async kind => {
    oldGuards();
    const pending = await beginPasskeyEnrollment(mnemonic);
    if (kind === 'cancel') get.mockRejectedValueOnce(new DOMException('cancel', 'NotAllowedError'));
    if (kind === 'no PRF') get.mockResolvedValueOnce(credential(null));
    if (kind === 'changed secret') get.mockResolvedValueOnce(credential(9));
    if (kind === 'wrong credential') get.mockResolvedValueOnce(credential(7, true, new Uint8Array([9])));
    await expect(confirmPasskeyEnrollment(pending, mnemonic)).rejects.toThrow();
    expectOldGuards();
  });

  it('rejects an explicitly unsupported authenticator without storing anything', async () => {
    oldGuards();
    create.mockResolvedValueOnce(credential(null, false));
    await expect(beginPasskeyEnrollment(mnemonic)).rejects.toThrow('PRF');
    expectOldGuards();
  });

  it('does not retire old guards when the PRF write fails or reads back incorrectly', async () => {
    oldGuards();
    const pending = await beginPasskeyEnrollment(mnemonic);
    const setItem = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === PASSKEY_STORAGE_KEY) throw new DOMException('full', 'QuotaExceededError');
      setItem(key, value);
    });
    await expect(confirmPasskeyEnrollment(pending, mnemonic)).rejects.toThrow();
    expectOldGuards();
    write.mockImplementation((key, value) => setItem(key, key === PASSKEY_STORAGE_KEY ? '{}' : value));
    await expect(confirmPasskeyEnrollment(pending, mnemonic)).rejects.toThrow('сохранение');
    expectOldGuards();
  });

  it('keeps the proven PRF copy if legacy cleanup fails, and can finish after reopening', async () => {
    oldGuards();
    const pending = await beginPasskeyEnrollment(mnemonic);
    vi.mocked(clearBiometric).mockRejectedValueOnce(new Error('IDB blocked'));
    await expect(confirmPasskeyEnrollment(pending, mnemonic)).rejects.toThrow('старую копию');
    expect(hasPasskeyGuard()).toBe(true);
    expect(localStorage.getItem('sn_seed_plain')).toBe(mnemonic);
    expect(await unlockWithPasskey()).toBe(mnemonic);
    await finishPasskeyMigration();
    expect(seedGuards()).toEqual(['passkey']);
  });

  it('an aborted dialog cannot enrol after logout, even if the browser returns a result', async () => {
    oldGuards();
    const controller = new AbortController();
    const pending = await beginPasskeyEnrollment(mnemonic, controller.signal);
    get.mockImplementationOnce(async () => { controller.abort(); return credential(); });
    await expect(confirmPasskeyEnrollment(pending, mnemonic, controller.signal)).rejects.toThrow();
    expectOldGuards();
  });

  it('detects tampering with ciphertext or salt and keeps the stored record for recovery', async () => {
    const pending = await beginPasskeyEnrollment(mnemonic);
    await confirmPasskeyEnrollment(pending, mnemonic);
    const original = localStorage.getItem(PASSKEY_STORAGE_KEY)!;
    for (const field of ['sealedSeed', 'salt']) {
      const record = JSON.parse(original);
      record[field] = (record[field][0] === 'A' ? 'B' : 'A') + record[field].slice(1);
      localStorage.setItem(PASSKEY_STORAGE_KEY, JSON.stringify(record));
      await expect(unlockWithPasskey()).rejects.toThrow();
      expect(hasPasskeyGuard()).toBe(true);
    }
  });

  it('fails closed on malformed storage and never enables a parallel password', async () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'broken');
    expect(hasPasskeyGuard()).toBe(true);
    await expect(unlockWithPasskey()).rejects.toThrow('повреждены');
    expect(get).not.toHaveBeenCalled();
    expect(() => setPasswordGuard('blob')).toThrow('переключите');
  });

  it('replaces PRF only after a password copy is stored successfully', () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'prf-blob');
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(() => setPasswordGuard('new-password-blob', true)).toThrow('quota');
    expect(hasPasskeyGuard()).toBe(true);
    write.mockRestore();
    setPasswordGuard('new-password-blob', true);
    expect(seedGuards()).toEqual(['password']);
  });

  it('zeroes authenticator output buffers after wrapping and unwrapping', async () => {
    const created = credential();
    create.mockResolvedValueOnce(created);
    const pending = await beginPasskeyEnrollment(mnemonic);
    expect(new Uint8Array(created.getClientExtensionResults().prf.results!.first)).toEqual(new Uint8Array(32));
    const assertion = credential();
    get.mockResolvedValueOnce(assertion);
    await confirmPasskeyEnrollment(pending, mnemonic);
    expect(new Uint8Array(assertion.getClientExtensionResults().prf.results!.first)).toEqual(new Uint8Array(32));
  });
});

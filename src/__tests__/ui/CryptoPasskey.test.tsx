// @vitest-environment happy-dom
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CryptoProvider, useCrypto } from '../../crypto/CryptoContext';
import { PASSKEY_STORAGE_KEY } from '../../crypto/passkey';

const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
vi.mock('../../db/DBContext', () => ({ prefetchDbWasm: vi.fn() }));
vi.mock('../../crypto/decryptWorker', () => ({ initDecryptWorker: vi.fn().mockResolvedValue(undefined), terminateDecryptWorker: vi.fn() }));
vi.mock('../../components/UnlockScreen', () => ({ default: (props: any) => (
  <div>Locked<button onClick={props.onRecover}>Recover</button>
    <button onClick={() => props.onUnlock('password')}>Password</button>
    <button onClick={() => props.onBiometricUnlock()}>Legacy</button>
    <button onClick={() => props.onPasskeyUnlock()}>Passkey</button>
  </div>
) }));
vi.mock('../../components/SeedRecover', () => ({ default: (props: any) => (
  <div>Recovery<button onClick={() => props.onComplete(mnemonic, null)}>Recover seed</button></div>
) }));
vi.mock('../../crypto/biometric', () => ({
  isBiometricEnrolled: () => !!localStorage.getItem('sn_bio_cred_id'),
  unlockWithBiometric: vi.fn(),
  clearBiometric: vi.fn(async () => { localStorage.removeItem('sn_bio_cred_id'); localStorage.removeItem('sn_bio_seed_enc'); }),
}));
vi.mock('../../crypto/passkey', async importOriginal => ({
  ...await importOriginal<typeof import('../../crypto/passkey')>(),
  unlockWithPasskey: vi.fn(),
  beginPasskeyEnrollment: vi.fn(),
}));
import { unlockWithPasskey, beginPasskeyEnrollment } from '../../crypto/passkey';
import { unlockWithBiometric } from '../../crypto/biometric';

let context: ReturnType<typeof useCrypto>;
function Session() {
  context = useCrypto();
  return <div>Unlocked<button onClick={context.logout}>Logout</button></div>;
}
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('sn_initialized', '1');
  vi.mocked(unlockWithPasskey).mockReset().mockResolvedValue(mnemonic);
  vi.mocked(beginPasskeyEnrollment).mockReset();
  vi.mocked(unlockWithBiometric).mockReset();
});

describe('password unlock compatibility', () => {
  // Fixed password wraps for the mnemonic above, made with 100k and 600k iterations.
  it.each([
    ['legacy', 'AQEBAQEBAQEBAQEBAQEBAQICAgICAgICAgICAgICAgICAgICAgICAniKlVr/Chj0z+wrXt3I/oJeafPJD8gb87uL5SngBFVX0xbCTEOilOXsZ4AV48suoU6rOJ5O6WnXB3/iFkmS+hzbDzy8Q8DtJMzx0nOVy2OUBXElqe0Gal95O/NkgalEQ4/EkpTI37NVF+hzc5Q='],
    ['v2', 'v2:AQEBAQEBAQEBAQEBAQEBAQICAgICAgICAgICAgICAgICAgICAgICAv6Yy16KZcygWCTDD3A4OuViTC8n4F6rPV9XhW9He9o7+MqOr53tdV6BOHqr4hPH3+gfqsihRK1sqlrtYIPijPRjoMwR8ibzLTkLSsSrEjKMlOng9nUIvmCgzhc+cLifqH9GBD2Wv11NegAOJQY='],
  ])('opens an existing %s wrap', async (_, blob) => {
    localStorage.setItem('sn_has_password', '1');
    localStorage.setItem('sn_seed_encrypted', blob);
    render(<CryptoProvider><Session /></CryptoProvider>);
    fireEvent.click(screen.getByText('Password'));
    await screen.findByText('Unlocked', {}, { timeout: 10000 });
    expect(localStorage.getItem('sn_seed_encrypted')).toMatch(/^v2:/);
  }, 15000);
});

describe('CryptoProvider PRF integration', () => {
  it('PRF blocks automatic, password and old biometric unlock even with stale copies present', async () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    localStorage.setItem('sn_seed_plain', mnemonic);
    localStorage.setItem('sn_has_password', '1');
    localStorage.setItem('sn_seed_encrypted', 'old');
    localStorage.setItem('sn_bio_cred_id', 'old');
    render(<CryptoProvider><Session /></CryptoProvider>);
    expect(screen.queryByText('Unlocked')).toBeNull();
    fireEvent.click(screen.getByText('Password'));
    fireEvent.click(screen.getByText('Legacy'));
    expect(unlockWithBiometric).not.toHaveBeenCalled();
    expect(screen.queryByText('Unlocked')).toBeNull();
    fireEvent.click(screen.getByText('Passkey'));
    await screen.findByText('Unlocked');
    expect(localStorage.getItem('sn_seed_plain')).toBeNull();
    expect(localStorage.getItem('sn_seed_encrypted')).toBeNull();
    expect(localStorage.getItem('sn_bio_cred_id')).toBeNull();
    expect(context.passkeyEnrolled).toBe(true);
  });

  it('recovery stores a replacement then removes PRF and legacy credentials', async () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    localStorage.setItem('sn_bio_cred_id', 'old');
    localStorage.setItem('sn_bio_seed_enc', 'old');
    render(<CryptoProvider><Session /></CryptoProvider>);
    fireEvent.click(screen.getByText('Recover'));
    fireEvent.click(screen.getByText('Recover seed'));
    await screen.findByText('Unlocked');
    expect(localStorage.getItem('sn_seed_plain')).toBe(mnemonic);
    expect(localStorage.getItem(PASSKEY_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('sn_bio_cred_id')).toBeNull();
    expect(context.passkeyEnrolled).toBe(false);
    expect(context.biometricEnrolled).toBe(false);
  });

  it('rejects incorrect recovery words before contacting the authenticator', async () => {
    localStorage.setItem('sn_seed_plain', mnemonic);
    render(<CryptoProvider><Session /></CryptoProvider>);
    await screen.findByText('Unlocked');
    await expect(context.beginPasskeySetup(['about', 'about', 'about'])).rejects.toThrow('Слова не совпадают');
    expect(beginPasskeyEnrollment).not.toHaveBeenCalled();
  });

  it('aborts a pending registration on logout and ignores its eventual response', async () => {
    localStorage.setItem('sn_seed_plain', mnemonic);
    render(<CryptoProvider><Session /></CryptoProvider>);
    await screen.findByText('Unlocked');
    let resolve!: (pending: any) => void;
    vi.mocked(beginPasskeyEnrollment).mockReturnValue(new Promise(r => { resolve = r; }));
    const setup = context.beginPasskeySetup(['abandon', 'abandon', 'abandon']);
    const rejected = expect(setup).rejects.toThrow();
    const signal = vi.mocked(beginPasskeyEnrollment).mock.calls[0][1]!;
    fireEvent.click(screen.getByText('Logout'));
    expect(signal.aborted).toBe(true);
    await act(async () => { resolve({ version: 1 }); await rejected; });
    expect(localStorage.getItem(PASSKEY_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('sn_seed_plain')).toBeNull();
  });

  it('switching to a password requires PRF authentication and cannot run after logout', async () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    render(<CryptoProvider><Session /></CryptoProvider>);
    fireEvent.click(screen.getByText('Passkey'));
    await screen.findByText('Unlocked');
    let resolve!: (seed: string) => void;
    vi.mocked(unlockWithPasskey).mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const switching = context.replacePasskeyWithPassword('long random password');
    const rejected = expect(switching).rejects.toThrow('Сессия изменилась');
    fireEvent.click(screen.getByText('Logout'));
    await act(async () => { resolve(mnemonic); await rejected; });
    await waitFor(() => expect(localStorage.getItem('sn_seed_encrypted')).toBeNull());
  });
});

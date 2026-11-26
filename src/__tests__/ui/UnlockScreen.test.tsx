// @vitest-environment happy-dom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
vi.mock('../../lazyApp', () => ({ prefetchApp: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../db/DBContext', () => ({ prefetchDbWasm: vi.fn() }));
import UnlockScreen from '../../components/UnlockScreen';
import { PASSKEY_STORAGE_KEY } from '../../crypto/passkey';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.spyOn(navigator, 'credentials', 'get').mockReturnValue({ create: vi.fn(), get: vi.fn() } as unknown as CredentialsContainer);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function renderIt() {
  const actions = { onUnlock: vi.fn(), onBiometricUnlock: vi.fn(), onPasskeyUnlock: vi.fn(), onRecover: vi.fn() };
  render(<UnlockScreen {...actions} />);
  return actions;
}
describe('unlock methods', () => {
  it('shows no password field for PRF, even if interrupted cleanup left old copies', () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    localStorage.setItem('sn_has_password', '1');
    localStorage.setItem('sn_seed_encrypted', 'old');
    localStorage.setItem('sn_bio_cred_id', 'old');
    localStorage.setItem('sn_bio_seed_enc', 'old');
    const actions = renderIt();
    expect(screen.queryByLabelText('Пароль')).toBeNull();
    expect(screen.queryByText('Войти по отпечатку')).toBeNull();
    expect(screen.getByText('Войти по ключу доступа')).toBeTruthy();
    expect(actions.onPasskeyUnlock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Войти по сид-фразе'));
    expect(actions.onRecover).toHaveBeenCalledTimes(1);
  });

  it('keeps retry and recovery available after a cancelled PRF prompt', async () => {
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    const actions = renderIt();
    actions.onPasskeyUnlock.mockRejectedValueOnce(new DOMException('cancel', 'NotAllowedError'));
    fireEvent.click(screen.getByText('Войти по ключу доступа'));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('отменено');
    await waitFor(() => expect(screen.getByText('Войти по сид-фразе')).not.toBeDisabled());
    expect(screen.queryByLabelText('Пароль')).toBeNull();
  });

  it('shows immediate feedback, ignores a second submit and allows retry', async () => {
    localStorage.setItem('sn_has_password', '1'); localStorage.setItem('sn_seed_encrypted', 'blob');
    const actions = renderIt();
    let finish!: (ok: boolean) => void;
    actions.onUnlock.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    fireEvent.change(screen.getByLabelText('Пароль'), { target: { value: 'password' } });
    fireEvent.submit(screen.getByLabelText('Пароль').closest('form')!);
    expect(screen.getByRole('button', { name: 'Разблокируем…' })).toBeDisabled();
    fireEvent.submit(screen.getByLabelText('Пароль').closest('form')!);
    expect(actions.onUnlock).toHaveBeenCalledTimes(1);
    expect(actions.onUnlock).toHaveBeenCalledWith('password');
    finish(false);
    expect(await screen.findByRole('alert')).toHaveTextContent('Неверный пароль');
    expect(screen.getByRole('button', { name: 'Разблокировать' })).toBeEnabled();
  });

  it('does not offer a password when none is configured', () => {
    renderIt();
    expect(screen.queryByLabelText('Пароль')).toBeNull();
    expect(screen.getByText('Войти по сид-фразе')).toBeTruthy();
  });
});

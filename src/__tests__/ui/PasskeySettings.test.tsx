// @vitest-environment happy-dom
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const actions = vi.hoisted(() => ({
  beginPasskeySetup: vi.fn(), confirmPasskeySetup: vi.fn(), cancelPasskeySetup: vi.fn(),
  replacePasskeyWithPassword: vi.fn(), finishPasskeySetup: vi.fn(), disableBiometric: vi.fn(),
}));
const state = { passkeyEnrolled: false, biometricEnrolled: false };
vi.mock('../../crypto/CryptoContext', () => ({ useCrypto: () => ({ ...state, ...actions }) }));
import PasskeySettings from '../../components/PasskeySettings';
import { PASSKEY_STORAGE_KEY } from '../../crypto/passkey';

function renderIt() {
  return render(<PasskeySettings styles={{ btn: {}, btnAccent: {}, input: {} }} onChanged={vi.fn()} />);
}
beforeEach(() => {
  localStorage.clear();
  state.passkeyEnrolled = false; state.biometricEnrolled = false;
  Object.values(actions).forEach(action => action.mockReset());
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.spyOn(navigator, 'credentials', 'get').mockReturnValue({ create: vi.fn(), get: vi.fn() } as unknown as CredentialsContainer);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('PasskeySettings', () => {
  it('checks saved words before creating, and each verification needs a separate click', async () => {
    renderIt();
    fireEvent.click(screen.getByText('Настроить ключ доступа'));
    for (const position of [3, 7, 11]) fireEvent.change(screen.getByLabelText(`Слово ${position}`), { target: { value: 'abandon' } });
    expect(actions.beginPasskeySetup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Создать ключ доступа'));
    await waitFor(() => expect(actions.beginPasskeySetup).toHaveBeenCalledWith(['abandon', 'abandon', 'abandon']));
    await screen.findByText('Проверить вход и включить');
    expect(screen.queryByLabelText('Слово 3')).toBeNull();
    expect(actions.confirmPasskeySetup).not.toHaveBeenCalled();
    actions.confirmPasskeySetup.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    fireEvent.click(screen.getByText('Проверить вход и включить'));
    await screen.findByText(/Секрет получен/);
    expect(actions.confirmPasskeySetup).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('Проверить вход и включить'));
    await screen.findByText(/Ключ доступа включён/);
    expect(actions.confirmPasskeySetup).toHaveBeenCalledTimes(2);
  });

  it('shows recovery-word errors and allows correcting them', async () => {
    actions.beginPasskeySetup.mockRejectedValueOnce(new Error('Слова не совпадают'));
    renderIt();
    fireEvent.click(screen.getByText('Настроить ключ доступа'));
    fireEvent.submit(screen.getByLabelText('Слово 3').closest('form')!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Слова не совпадают');
    expect(screen.getByText('Создать ключ доступа')).not.toBeDisabled();
    expect(actions.confirmPasskeySetup).not.toHaveBeenCalled();
  });

  it('cancels pending work when settings close', async () => {
    const view = renderIt();
    fireEvent.click(screen.getByText('Настроить ключ доступа'));
    fireEvent.submit(screen.getByLabelText('Слово 3').closest('form')!);
    await screen.findByText('Проверить вход и включить');
    view.unmount();
    expect(actions.cancelPasskeySetup).toHaveBeenCalled();
  });

  it('offers migration and removal to legacy users, and never offers new legacy enrolment', () => {
    state.biometricEnrolled = true;
    renderIt();
    expect(screen.getByText('Обновить защиту')).toBeTruthy();
    expect(screen.getByText('Отключить старый отпечаток')).toBeTruthy();
    expect(screen.queryByText('Включить')).toBeNull();
  });

  it('shows interrupted migration before claiming protection is enabled', async () => {
    state.passkeyEnrolled = true;
    localStorage.setItem(PASSKEY_STORAGE_KEY, 'record');
    localStorage.setItem('sn_seed_plain', 'old copy');
    renderIt();
    expect(screen.getByText(/Нужно завершить переход/)).toBeTruthy();
    fireEvent.click(screen.getByText('Завершить переход'));
    await waitFor(() => expect(actions.finishPasskeySetup).toHaveBeenCalled());
  });

  it('requires a valid password and repeat before authorizing the replacement', async () => {
    state.passkeyEnrolled = true;
    renderIt();
    fireEvent.click(screen.getByText('Перейти на пароль'));
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: '123' } });
    fireEvent.submit(screen.getByLabelText('Новый пароль').closest('form')!);
    expect(actions.replacePasskeyWithPassword).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Новый пароль'), { target: { value: 'long random password' } });
    fireEvent.change(screen.getByLabelText('Повторите пароль'), { target: { value: 'long random password' } });
    fireEvent.submit(screen.getByLabelText('Новый пароль').closest('form')!);
    await waitFor(() => expect(actions.replacePasskeyWithPassword).toHaveBeenCalledWith('long random password'));
    await screen.findByText(/Вход переключён на пароль/);
  });
});

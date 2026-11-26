// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const setSeedPassword = vi.fn();
const changeSeedPassword = vi.fn();
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({ setSeedPassword, changeSeedPassword }),
  decryptSeedWithPassword: () => null,
}));

import SeedPasswordSettings from '../../components/SeedPasswordSettings';

const styles = { btn: {}, btnAccent: {}, input: {} };

function renderIt(props: Partial<React.ComponentProps<typeof SeedPasswordSettings>> = {}) {
  const onChanged = vi.fn();
  render(<SeedPasswordSettings hasPassword={false} onChanged={onChanged} biometricEnrolled={false} styles={styles} {...props} />);
  return { onChanged };
}

const type = (placeholder: string, value: string) =>
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });

describe('SeedPasswordSettings', () => {
  beforeEach(() => {
    localStorage.clear();
    setSeedPassword.mockReset();
    changeSeedPassword.mockReset();
  });

  it('lets someone who skipped the password at setup put one on', async () => {
    localStorage.setItem('sn_seed_plain', 'seed words');
    const { onChanged } = renderIt();
    fireEvent.click(screen.getByText('Поставить'));
    type('Новый пароль', 'correct horse battery');
    type('Повторите пароль', 'correct horse battery');
    fireEvent.click(screen.getByText('Поставить пароль'));
    await waitFor(() => expect(setSeedPassword).toHaveBeenCalledWith('correct horse battery'));
    expect(onChanged).toHaveBeenCalledWith(true);
  });

  it('says out loud that without a password the seed sits in plaintext', () => {
    localStorage.setItem('sn_seed_plain', 'seed words');
    renderIt();
    expect(screen.getByText(/открытым текстом/)).toBeTruthy();
  });

  it('turns down a password below the floor', () => {
    renderIt();
    fireEvent.click(screen.getByText('Поставить'));
    type('Новый пароль', 'abc');
    type('Повторите пароль', 'abc');
    fireEvent.click(screen.getByText('Поставить пароль'));
    expect(screen.getByText(/Не короче 4/)).toBeTruthy();
    expect(setSeedPassword).not.toHaveBeenCalled();
  });

  it('takes a short password, and says what it does not stop', async () => {
    renderIt();
    fireEvent.click(screen.getByText('Поставить'));
    type('Новый пароль', '4821');
    type('Повторите пароль', '4821');
    expect(screen.getByText(/не от того, кто будет подбирать/)).toBeTruthy();
    fireEvent.click(screen.getByText('Поставить пароль'));
    await waitFor(() => expect(setSeedPassword).toHaveBeenCalledWith('4821'));
  });

  it('is a form the password manager can read: a username, new-password fields, Enter submits', async () => {
    renderIt();
    fireEvent.click(screen.getByText('Поставить'));
    const username = document.querySelector('input[autocomplete="username"]') as HTMLInputElement;
    expect(username.value).toMatch(/^Sheafy · /);
    expect(screen.getByPlaceholderText('Новый пароль').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByPlaceholderText('Повторите пароль').getAttribute('autocomplete')).toBe('new-password');
    type('Новый пароль', 'correct horse battery');
    type('Повторите пароль', 'correct horse battery');
    fireEvent.submit(screen.getByPlaceholderText('Новый пароль').closest('form')!);
    await waitFor(() => expect(setSeedPassword).toHaveBeenCalledWith('correct horse battery'));
  });

  it('catches a mismatched repeat', () => {
    renderIt();
    fireEvent.click(screen.getByText('Поставить'));
    type('Новый пароль', 'correct horse battery');
    type('Повторите пароль', 'correct horse batterx');
    fireEvent.click(screen.getByText('Поставить пароль'));
    expect(screen.getByText('Пароли не совпадают')).toBeTruthy();
  });

  it('changing needs the current password', async () => {
    changeSeedPassword.mockReturnValue(false);
    renderIt({ hasPassword: true });
    fireEvent.click(screen.getByText('Сменить'));
    type('Текущий пароль', 'wrong one');
    type('Новый пароль', 'correct horse battery');
    type('Повторите пароль', 'correct horse battery');
    fireEvent.click(screen.getByText('Сменить пароль'));
    await waitFor(() => expect(screen.getByText('Неверный текущий пароль')).toBeTruthy());
    expect(changeSeedPassword).toHaveBeenCalledWith('wrong one', 'correct horse battery');
  });

  it('is honest that a biometric copy undercuts the password at rest', () => {
    renderIt({ hasPassword: true, biometricEnrolled: true });
    expect(screen.getByText(/от доступа к файлам браузера пароль не защищает/)).toBeTruthy();
  });
});

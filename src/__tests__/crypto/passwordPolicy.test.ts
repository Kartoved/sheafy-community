// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { newPasswordError, shortPasswordNote, passwordManagerLabel, MIN_PASSWORD_LENGTH } from '../../crypto/passwordPolicy';

describe('newPasswordError — one rule for setup, recovery and Settings', () => {
  it('lets a PIN-length password through: a high floor pushes people to no password at all', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(4);
    expect(newPasswordError('4821', '4821')).toBeNull();
  });

  it('stops anything shorter, before checking the repeat', () => {
    expect(newPasswordError('482', '482')).toMatch(/Не короче 4/);
    expect(newPasswordError('482', '')).toMatch(/Не короче 4/);
  });

  it('catches a mismatched repeat', () => {
    expect(newPasswordError('correct horse', 'correct hors')).toBe('Пароли не совпадают');
  });
});

describe('shortPasswordNote', () => {
  it('is honest about a short password and quiet about a long one', () => {
    expect(shortPasswordNote('4821')).toMatch(/не от того, кто будет подбирать/);
    expect(shortPasswordNote('correct horse battery')).toBeNull();
    expect(shortPasswordNote('')).toBeNull();
  });
});

describe('passwordManagerLabel', () => {
  beforeEach(() => localStorage.clear());

  it('is stable on a device — unlock must look up the entry setup saved', () => {
    const first = passwordManagerLabel();
    expect(first).toMatch(/^Sheafy · .+ · [0-9a-f]{4}$/);
    expect(passwordManagerLabel()).toBe(first);
  });

  it('differs between devices, so a second device never overwrites the first one\'s entry', () => {
    const a = passwordManagerLabel();
    localStorage.clear();
    // Two random bytes: a collision is possible but rare; retry once to keep the test honest, not flaky.
    let b = passwordManagerLabel();
    if (b === a) { localStorage.clear(); b = passwordManagerLabel(); }
    expect(b).not.toBe(a);
  });
});

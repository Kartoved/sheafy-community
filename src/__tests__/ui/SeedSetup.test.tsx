// @vitest-environment happy-dom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const MNEMONIC = 'ocean brisk lantern echo velvet orbit maple quartz harbor tiger canvas drift';
vi.mock('../../crypto', () => ({ generateMnemonic: () => MNEMONIC }));

import SeedSetup from '../../components/SeedSetup';

function setReducedMotion(on: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true, configurable: true,
    value: (query: string) => ({
      matches: on && query.includes('reduce'), media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

function toGenerate() {
  const r = render(<SeedSetup onComplete={vi.fn()} onRecover={vi.fn()} />);
  fireEvent.click(screen.getByText('Начать'));
  return r;
}

describe('SeedSetup', () => {
  beforeEach(() => setReducedMotion(true));
  afterEach(() => setReducedMotion(false));

  it('keeps the words out of the DOM until revealed — the blur covers noise, not letters', () => {
    const { container } = toGenerate();
    for (const w of MNEMONIC.split(' ')) expect(container.textContent).not.toContain(w);
    fireEvent.click(screen.getByText('Нажми, чтобы показать'));
    for (const w of MNEMONIC.split(' ')) expect(container.textContent).toContain(w);
  });

  it('copies the phrase from state, not from whatever the scramble shows', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    toGenerate();
    fireEvent.click(screen.getByText('Скопировать фразу'));
    expect(writeText).toHaveBeenCalledWith(MNEMONIC);
  });

  it('with reduced motion, finishing hands the mnemonic over immediately', () => {
    const onComplete = vi.fn();
    render(<SeedSetup onComplete={onComplete} onRecover={vi.fn()} />);
    fireEvent.click(screen.getByText('Начать'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Продолжить'));
    fireEvent.click(screen.getByText('Войти без пароля'));
    expect(onComplete).toHaveBeenCalledWith(MNEMONIC, null);
  });

  it('plays the key frame first, then completes once — and never shows the words in it', async () => {
    setReducedMotion(false);
    const onComplete = vi.fn();
    const { container } = render(<SeedSetup onComplete={onComplete} onRecover={vi.fn()} />);
    fireEvent.click(screen.getByText('Начать'));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Продолжить'));
    fireEvent.click(screen.getByText('Войти без пароля'));
    expect(onComplete).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeTruthy();
    for (const w of MNEMONIC.split(' ')) expect(container.textContent).not.toContain(w);
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(MNEMONIC, null), { timeout: 3000 });
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});

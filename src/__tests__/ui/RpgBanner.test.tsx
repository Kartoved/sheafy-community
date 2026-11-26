// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { RpgBanner, bumpDoneCount } from '../../components/RpgBanner';

const DONE_KEY = 'sn_total_done_count';
const DISMISS_KEY = 'sn_rpg_banner_dismissed';
const RPG_KEY = 'sn_rpg_mode';

function clearAll() {
  localStorage.removeItem(DONE_KEY);
  localStorage.removeItem(DISMISS_KEY);
  localStorage.removeItem(RPG_KEY);
}

describe('bumpDoneCount', () => {
  beforeEach(clearAll);

  it('starts at zero and increments', () => {
    bumpDoneCount();
    expect(localStorage.getItem(DONE_KEY)).toBe('1');
    bumpDoneCount();
    expect(localStorage.getItem(DONE_KEY)).toBe('2');
  });

  it('continues from existing count', () => {
    localStorage.setItem(DONE_KEY, '7');
    bumpDoneCount();
    expect(localStorage.getItem(DONE_KEY)).toBe('8');
  });

  it('fires the change event so banners can re-read live', () => {
    let fired = 0;
    const listener = () => { fired++; };
    window.addEventListener('sn_done_count_change', listener);
    bumpDoneCount();
    bumpDoneCount();
    window.removeEventListener('sn_done_count_change', listener);
    expect(fired).toBe(2);
  });
});

describe('<RpgBanner />', () => {
  beforeEach(clearAll);

  it('does not render when RPG mode is already on', () => {
    localStorage.setItem(RPG_KEY, '1');
    localStorage.setItem(DONE_KEY, '10');
    render(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();
  });

  it('does not render when done count is below threshold', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '4');
    render(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();
  });

  it('does not render when dismissed even with high count', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '100');
    localStorage.setItem(DISMISS_KEY, '1');
    render(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();
  });

  it('renders when RPG off + threshold reached + not dismissed', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '5');
    render(<RpgBanner />);
    expect(screen.getByText('Включить RPG режим?')).toBeInTheDocument();
  });

  it('"Включить" turns RPG on and dismisses the banner', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '5');
    const { rerender } = render(<RpgBanner />);
    expect(screen.getByText('Включить RPG режим?')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Включить'));
    expect(localStorage.getItem(RPG_KEY)).toBe('1');
    expect(localStorage.getItem(DISMISS_KEY)).toBe('1');

    rerender(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();
  });

  it('"Не сейчас" dismisses without enabling RPG', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '5');
    const { rerender } = render(<RpgBanner />);

    fireEvent.click(screen.getByText('Не сейчас'));
    expect(localStorage.getItem(DISMISS_KEY)).toBe('1');
    expect(localStorage.getItem(RPG_KEY)).toBe('0'); // unchanged

    rerender(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();
  });

  it('appears when threshold is crossed via bumpDoneCount event', () => {
    localStorage.setItem(RPG_KEY, '0');
    localStorage.setItem(DONE_KEY, '4');
    render(<RpgBanner />);
    expect(screen.queryByText('Включить RPG режим?')).not.toBeInTheDocument();

    act(() => { bumpDoneCount(); }); // → 5, threshold met
    expect(screen.getByText('Включить RPG режим?')).toBeInTheDocument();
  });
});

// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRpgMode, readRpgMode, setRpgMode } from '../../hooks/useRpgMode';

const KEY = 'sn_rpg_mode';

describe('readRpgMode (default behaviour)', () => {
  beforeEach(() => {
    localStorage.removeItem(KEY);
  });

  it('defaults to ON when no flag set (existing-user fallback)', () => {
    expect(readRpgMode()).toBe(true);
  });

  it('returns true for explicit "1"', () => {
    localStorage.setItem(KEY, '1');
    expect(readRpgMode()).toBe(true);
  });

  it('returns false for explicit "0" (new user)', () => {
    localStorage.setItem(KEY, '0');
    expect(readRpgMode()).toBe(false);
  });

  it('treats garbage as ON (fall through to default)', () => {
    localStorage.setItem(KEY, 'maybe');
    expect(readRpgMode()).toBe(true);
  });
});

describe('setRpgMode persistence', () => {
  beforeEach(() => {
    localStorage.removeItem(KEY);
  });

  it('writes "1" for true', () => {
    setRpgMode(true);
    expect(localStorage.getItem(KEY)).toBe('1');
  });

  it('writes "0" for false', () => {
    setRpgMode(false);
    expect(localStorage.getItem(KEY)).toBe('0');
  });

  it('overwrites previous value', () => {
    setRpgMode(true);
    setRpgMode(false);
    expect(localStorage.getItem(KEY)).toBe('0');
  });
});

describe('useRpgMode hook', () => {
  beforeEach(() => {
    localStorage.removeItem(KEY);
  });

  it('reflects current flag on mount', () => {
    localStorage.setItem(KEY, '0');
    const { result } = renderHook(() => useRpgMode());
    expect(result.current[0]).toBe(false);
  });

  it('updates flag and re-renders on setter', () => {
    const { result } = renderHook(() => useRpgMode());
    expect(result.current[0]).toBe(true); // default
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('0');
  });

  it('reacts to external change via custom event', () => {
    const { result } = renderHook(() => useRpgMode());
    expect(result.current[0]).toBe(true);
    act(() => { setRpgMode(false); });
    expect(result.current[0]).toBe(false);
  });

  it('two instances stay in sync via event bridge', () => {
    const a = renderHook(() => useRpgMode());
    const b = renderHook(() => useRpgMode());
    expect(a.result.current[0]).toBe(true);
    expect(b.result.current[0]).toBe(true);
    act(() => a.result.current[1](false));
    expect(a.result.current[0]).toBe(false);
    expect(b.result.current[0]).toBe(false);
  });
});

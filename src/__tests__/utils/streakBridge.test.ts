import { describe, it, expect, beforeEach } from 'vitest';
import { setStreakMultiplier, getStreakMultiplier } from '../../utils/streakBridge';

describe('streakBridge', () => {
  beforeEach(() => {
    setStreakMultiplier(0);
  });

  it('defaults to 0 before any set', () => {
    expect(getStreakMultiplier()).toBe(0);
  });

  it('reads back what was set', () => {
    setStreakMultiplier(42);
    expect(getStreakMultiplier()).toBe(42);
  });

  it('updates on subsequent writes', () => {
    setStreakMultiplier(10);
    setStreakMultiplier(25);
    expect(getStreakMultiplier()).toBe(25);
  });

  it('accepts 0 to clear', () => {
    setStreakMultiplier(50);
    setStreakMultiplier(0);
    expect(getStreakMultiplier()).toBe(0);
  });
});

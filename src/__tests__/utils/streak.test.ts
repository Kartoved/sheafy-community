import { describe, it, expect } from 'vitest';
import {
  EMPTY_STREAK, EMPTY_LOG, LOG_WINDOW_DAYS, MAX_FREEZES,
  recomputeStreak, deriveStreak, addLoginDay, logDays, logFromLegacyState,
  shiftDateKey, dateKey, streakMultiplier,
} from '../../utils/streak';

describe('recomputeStreak', () => {
  it('starts a streak on the first ever login', () => {
    const s = recomputeStreak(EMPTY_STREAK, '2026-08-26');
    expect(s).toMatchObject({ lastLogin: '2026-08-26', current: 1, longest: 1 });
  });

  it('is a no-op on the same day', () => {
    const a = recomputeStreak(EMPTY_STREAK, '2026-08-26');
    expect(recomputeStreak(a, '2026-08-26')).toBe(a);
  });

  it('advances on a consecutive day and tracks the record', () => {
    let s = recomputeStreak(EMPTY_STREAK, '2026-08-25');
    s = recomputeStreak(s, '2026-08-26');
    expect(s).toMatchObject({ current: 2, longest: 2 });
  });

  it('earns a freeze every seventh day, capped', () => {
    let s = EMPTY_STREAK;
    for (let i = 0; i < 7; i++) s = recomputeStreak(s, shiftDateKey('2026-01-01', i));
    expect(s.current).toBe(7);
    expect(s.freezes).toBe(1);

    for (let i = 7; i < 28; i++) s = recomputeStreak(s, shiftDateKey('2026-01-01', i));
    expect(s.freezes).toBe(MAX_FREEZES);
  });

  it('spends freezes to cover a gap and keeps going', () => {
    let s = EMPTY_STREAK;
    for (let i = 0; i < 7; i++) s = recomputeStreak(s, shiftDateKey('2026-01-01', i));
    expect(s.freezes).toBe(1);

    // Skip one day, then return — the banked freeze covers it.
    s = recomputeStreak(s, shiftDateKey('2026-01-01', 8));
    expect(s.current).toBe(8);
    expect(s.freezes).toBe(0);
  });

  it('resets when the gap outruns the freezes', () => {
    let s = recomputeStreak(EMPTY_STREAK, '2026-01-01');
    s = recomputeStreak(s, '2026-01-02');
    s = recomputeStreak(s, '2026-01-20');
    expect(s).toMatchObject({ current: 1, longest: 2, freezes: 0 });
  });

  it('holds state when the clock runs backwards rather than corrupting it', () => {
    const s = recomputeStreak(EMPTY_STREAK, '2026-08-26');
    expect(recomputeStreak(s, '2026-08-20')).toBe(s);
  });
});

describe('login log', () => {
  it('round-trips the days it was given', () => {
    let log = EMPTY_LOG;
    for (const d of ['2026-08-20', '2026-08-21', '2026-08-26']) log = addLoginDay(log, d);
    expect(logDays(log)).toEqual(['2026-08-20', '2026-08-21', '2026-08-26']);
  });

  it('is idempotent — re-recording a day changes nothing', () => {
    const once = addLoginDay(addLoginDay(EMPTY_LOG, '2026-08-20'), '2026-08-26');
    const twice = addLoginDay(once, '2026-08-26');
    expect(twice).toEqual(once);
  });

  it('accepts days earlier than the anchor by re-anchoring', () => {
    let log = addLoginDay(EMPTY_LOG, '2026-08-26');
    log = addLoginDay(log, '2026-08-01');
    expect(log.since).toBe('2026-08-01');
    expect(logDays(log)).toEqual(['2026-08-01', '2026-08-26']);
  });

  it('stays compact — a year of daily logins costs well under 200 bytes', () => {
    let log = EMPTY_LOG;
    for (let i = 0; i < 365; i++) log = addLoginDay(log, shiftDateKey('2026-01-01', i));
    const encoded = JSON.stringify(log);
    expect(logDays(log)).toHaveLength(365);
    expect(encoded.length).toBeLessThan(200);
  });

  it('slides the window instead of growing without bound', () => {
    let log = EMPTY_LOG;
    for (let i = 0; i < LOG_WINDOW_DAYS + 50; i++) {
      log = addLoginDay(log, shiftDateKey('2026-01-01', i));
    }
    expect(logDays(log).length).toBeLessThanOrEqual(LOG_WINDOW_DAYS);
    // The newest day is always kept; the oldest is what falls off.
    const kept = logDays(log);
    expect(kept[kept.length - 1]).toBe(shiftDateKey('2026-01-01', LOG_WINDOW_DAYS + 49));
    expect(logDays(log)).not.toContain('2026-01-01');
  });

  it('survives a corrupt mask without throwing', () => {
    expect(() => logDays({ since: '2026-01-01', mask: 'zzzz', longest: 0 })).not.toThrow();
  });

  it('unfolds a legacy summary into the days it implies', () => {
    const log = logFromLegacyState({ lastLogin: '2026-08-26', current: 3, longest: 14, freezes: 1 });
    expect(logDays(log)).toEqual(['2026-08-24', '2026-08-25', '2026-08-26']);
    expect(log.longest).toBe(14);
  });

  it('unfolds an empty legacy summary to nothing', () => {
    expect(logDays(logFromLegacyState(EMPTY_STREAK))).toEqual([]);
  });
});

describe('deriveStreak', () => {
  const days = (n: number, from = '2026-08-01') =>
    Array.from({ length: n }, (_, i) => shiftDateKey(from, i));

  it('matches what a single device would have computed live', () => {
    const today = shiftDateKey('2026-08-01', 9);
    let live = EMPTY_STREAK;
    for (const d of days(10)) live = recomputeStreak(live, d);
    expect(deriveStreak(days(10), today)).toEqual(live);
  });

  it('is order-independent — the whole point of the union', () => {
    const today = shiftDateKey('2026-08-01', 9);
    const shuffled = [...days(10)].reverse();
    expect(deriveStreak(shuffled, today)).toEqual(deriveStreak(days(10), today));
  });

  it('ignores duplicates across devices', () => {
    const today = shiftDateKey('2026-08-01', 4);
    expect(deriveStreak([...days(5), ...days(5)], today)).toEqual(deriveStreak(days(5), today));
  });

  it('joins days split across two devices into one streak', () => {
    // Laptop logged the first three days, phone the next three. Neither device
    // alone sees a 6-day streak; the union does.
    const laptop = days(3);
    const phone = days(3, shiftDateKey('2026-08-01', 3));
    const today = shiftDateKey('2026-08-01', 5);
    expect(deriveStreak([...laptop, ...phone], today).current).toBe(6);
  });

  it('does not let a stale device shorten the streak', () => {
    // The regression this model exists for: the phone only knows about day 1,
    // but the union still carries the laptop's later days.
    const laptopKnows = days(10);
    const phoneKnows = ['2026-08-01'];
    const today = shiftDateKey('2026-08-01', 9);
    expect(deriveStreak([...phoneKnows, ...laptopKnows], today).current).toBe(10);
  });

  it('still breaks the streak when nobody logged in', () => {
    const today = shiftDateKey('2026-08-01', 30);
    expect(deriveStreak(days(5), today).current).toBe(1);
  });

  it('ignores days from a device whose clock runs ahead', () => {
    const today = '2026-08-05';
    const withFuture = [...days(5), '2027-01-01'];
    expect(deriveStreak(withFuture, today)).toEqual(deriveStreak(days(5), today));
  });

  it('returns the empty state for no days at all', () => {
    // Today itself counts as a login — the user is here.
    expect(deriveStreak([], '2026-08-26').current).toBe(1);
  });
});

describe('streakMultiplier', () => {
  it('tracks the streak and caps at +100%', () => {
    expect(streakMultiplier(0)).toBe(0);
    expect(streakMultiplier(35)).toBe(35);
    expect(streakMultiplier(500)).toBe(100);
  });
});

describe('dateKey', () => {
  it('formats local calendar days zero-padded', () => {
    expect(dateKey(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
  });

  it('shifts across month and year boundaries', () => {
    expect(shiftDateKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDateKey('2026-03-01', -1)).toBe('2026-02-28');
  });
});

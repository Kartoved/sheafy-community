import { describe, it, expect } from 'vitest';
import { bucketize } from '../../db/useInbox';

// Anchor "today" at a fixed local-midnight date so the test isn't time-zone
// or wall-clock dependent.
function todayAt(y: number, m: number, d: number): Date {
  return new Date(y, m - 1, d);
}

describe('inbox bucketize', () => {
  const today = todayAt(2026, 5, 22);

  it('returns nodate for null', () => {
    expect(bucketize(null, today)).toBe('nodate');
  });

  it('returns nodate for malformed strings', () => {
    expect(bucketize('not-a-date', today)).toBe('nodate');
    expect(bucketize('2026/05/22', today)).toBe('nodate');
    expect(bucketize('', today)).toBe('nodate');
  });

  it('classifies overdue (any date before today)', () => {
    expect(bucketize('2026-05-21', today)).toBe('overdue');
    expect(bucketize('2025-12-31', today)).toBe('overdue');
    expect(bucketize('2020-01-01', today)).toBe('overdue');
  });

  it('classifies today', () => {
    expect(bucketize('2026-05-22', today)).toBe('today');
  });

  it('classifies tomorrow', () => {
    expect(bucketize('2026-05-23', today)).toBe('tomorrow');
  });

  it('classifies thisWeek for diff 2..7', () => {
    expect(bucketize('2026-05-24', today)).toBe('thisWeek'); // +2
    expect(bucketize('2026-05-25', today)).toBe('thisWeek'); // +3
    expect(bucketize('2026-05-29', today)).toBe('thisWeek'); // +7 (boundary)
  });

  it('classifies later for diff > 7', () => {
    expect(bucketize('2026-05-30', today)).toBe('later'); // +8
    expect(bucketize('2026-06-22', today)).toBe('later'); // +31
    expect(bucketize('2027-01-01', today)).toBe('later');
  });

  it('handles month/year rollover correctly', () => {
    const endOfMonth = todayAt(2026, 5, 31);
    expect(bucketize('2026-06-01', endOfMonth)).toBe('tomorrow');
    expect(bucketize('2026-06-07', endOfMonth)).toBe('thisWeek');
    expect(bucketize('2026-06-08', endOfMonth)).toBe('later');

    const endOfYear = todayAt(2026, 12, 31);
    expect(bucketize('2027-01-01', endOfYear)).toBe('tomorrow');
  });
});

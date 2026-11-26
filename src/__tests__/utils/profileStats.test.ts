import { describe, it, expect } from 'vitest';
import { computeProfileStats, weekStartOf, earnedXp, HEATMAP_WEEKS, FLOW_WEEKS, type StatNote } from '../../utils/profileStats';

const ME = 'npub-me';
const OTHER = 'npub-other';
// Wednesday 2026-10-14, midday.
const NOW = new Date(2026, 9, 14, 12);
const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 10).getTime();

const shif = (createdAt: number, props: any = { status: 'note' }, authorId: string | null = ME): StatNote => ({ props, createdAt, authorId });
const closed = (completed_at: string, extra: any = {}, authorId: string | null = ME): StatNote =>
  ({ props: { status: 'done', completed_at, done_by: ME, ...extra }, createdAt: 0, authorId });
const session = (completed_at: string, minutes: number): StatNote =>
  ({ props: { status: 'done', pomodoro: true, completed_at, done_by: ME, skill: { name: 'фокус', xp: minutes } }, createdAt: 0, authorId: ME });

describe('profile stats', () => {
  it('weeks are calendar weeks starting Monday', () => {
    expect(weekStartOf('2026-10-14')).toBe('2026-10-12'); // Wed → Mon
    expect(weekStartOf('2026-10-12')).toBe('2026-10-12'); // Mon
    expect(weekStartOf('2026-10-18')).toBe('2026-10-12'); // Sun
  });

  it('compares this week with the same span of last week, not the whole of it', () => {
    const s = computeProfileStats([
      shif(at(2026, 10, 13)),                 // this Tue
      shif(at(2026, 10, 6)),                  // last Tue — inside the same span
      shif(at(2026, 10, 9)),                  // last Fri — after the span, full week only
    ], ME, [], NOW);
    expect(s.week.daysElapsed).toBe(3);
    expect(s.week.current.shifs).toBe(1);
    expect(s.week.previous.shifs).toBe(1);
    expect(s.week.previousFull.shifs).toBe(2);
  });

  it('counts only what I did in a shared feed', () => {
    const s = computeProfileStats([
      shif(at(2026, 10, 13), { status: 'note' }, OTHER),
      { props: { status: 'done', completed_at: '2026-10-13', done_by: OTHER }, createdAt: 0, authorId: ME },
      closed('2026-10-13'),
      // legacy row without done_by falls back to the author
      { props: { status: 'done', completed_at: '2026-10-13' }, createdAt: 0, authorId: OTHER },
    ], ME, [], NOW);
    expect(s.week.current.shifs).toBe(0);
    expect(s.week.current.closed).toBe(1);
  });

  it('session logs are focus time and XP — never шифы or closed tasks', () => {
    const s = computeProfileStats([session('2026-10-13', 25), session('2026-10-14', 40)], ME, [], NOW);
    expect(s.week.current).toEqual({ shifs: 0, closed: 0, focusMin: 65, xp: 65 });
  });

  it('XP is base plus the streak bonus frozen at completion', () => {
    expect(earnedXp({ skill: { name: 'x', xp: 20, streakBonus: 10 } })).toBe(22);
    const s = computeProfileStats([closed('2026-10-13', { skill: { name: 'English', xp: 20, streakBonus: 10 } })], ME, [], NOW);
    expect(s.week.current.xp).toBe(22);
    expect(s.skillXpThisWeek.get('English')).toBe(22);
  });

  it('heatmap: a lit day is a login; intensity is what got done; the future is empty', () => {
    const s = computeProfileStats([closed('2026-10-13'), shif(at(2026, 10, 13))], ME, ['2026-10-12', '2026-10-13'], NOW);
    expect(s.heatmap.days).toHaveLength(HEATMAP_WEEKS);
    const thisWeek = s.heatmap.days[HEATMAP_WEEKS - 1];
    expect(s.heatmap.weekStarts[HEATMAP_WEEKS - 1]).toBe('2026-10-12');
    expect(thisWeek[0]).toEqual({ login: true, count: 0 });  // Mon: opened, did nothing
    expect(thisWeek[1]).toEqual({ login: true, count: 2 });  // Tue
    expect(thisWeek[2]).toEqual({ login: false, count: 0 }); // Wed (today), not logged yet
    expect(thisWeek[3]).toBeNull();                           // Thu: future
    expect(s.heatmap.max).toBe(2);
  });

  it('flow: tasks created vs closed per week, notes are not tasks', () => {
    const s = computeProfileStats([
      shif(at(2026, 10, 13), { status: 'todo' }),
      shif(at(2026, 10, 13), { status: 'note' }),
      closed('2026-10-13'),
      closed('2026-10-06'),
    ], ME, [], NOW);
    expect(s.flow).toHaveLength(FLOW_WEEKS);
    expect(s.flow[FLOW_WEEKS - 1]).toEqual({ weekStart: '2026-10-12', created: 1, closed: 1 });
    expect(s.flow[FLOW_WEEKS - 2]).toMatchObject({ weekStart: '2026-10-05', closed: 1 });
  });

  it('all time counts active days from logins and activity alike', () => {
    const s = computeProfileStats([closed('2026-09-01'), shif(at(2026, 10, 13))], ME, ['2026-10-13', '2026-10-01'], NOW);
    expect(s.allTime.activeDays).toBe(3);
    expect(s.allTime.closed).toBe(1);
    expect(s.allTime.shifs).toBe(1);
  });
});

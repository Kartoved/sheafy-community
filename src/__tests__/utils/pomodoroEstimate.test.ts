import { describe, it, expect } from 'vitest';
import { parseEstimate, countSessionsByTask, formatFocusTime, planFor } from '../../utils/pomodoroEstimate';

describe('pomodoro estimates', () => {
  it('accepts only whole sessions in range — props come from sync and the AI', () => {
    expect(parseEstimate(4)).toBe(4);
    expect(parseEstimate('4')).toBe(4);
    for (const bad of [0, -1, 1.5, 100, '', '  ', 'много', null, undefined, {}, NaN]) {
      expect(parseEstimate(bad)).toBeNull();
    }
  });

  it('counts session logs under their task only', () => {
    const m = countSessionsByTask([
      { parentId: 't1', props: { pomodoro: true } },
      { parentId: 't1', props: { pomodoro: true } },
      { parentId: 't1', props: { status: 'todo' } },     // a reply, not a session
      { parentId: 't2', props: { pomodoro: true } },
      { parentId: null, props: { pomodoro: true } },     // orphan: free-running timer
      { parentId: 't3', props: undefined },
    ]);
    expect(m.get('t1')).toBe(2);
    expect(m.get('t2')).toBe(1);
    expect(m.has('t3')).toBe(false);
  });

  it('formats focus time', () => {
    expect(formatFocusTime(0)).toBe('0 мин');
    expect(formatFocusTime(2)).toBe('50 мин');
    expect(formatFocusTime(9)).toBe('3 ч 45 мин');
    expect(formatFocusTime(12)).toBe('5 ч');
  });

  it('plans the day: overrun tasks never go negative, unestimated ones are ignored', () => {
    expect(planFor([
      { estimate: 4, sessions: 1 },   // 3 to go
      { estimate: 2, sessions: 5 },   // over — 0 to go
      { estimate: null, sessions: 3 },
    ])).toEqual({ planned: 6, done: 6, remaining: 3 });
  });
});

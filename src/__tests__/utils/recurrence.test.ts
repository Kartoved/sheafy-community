import { describe, it, expect } from 'vitest';
import { nextRecurrenceProps } from '../../utils/recurrence';

const today = new Date(2026, 9, 17);

describe('nextRecurrenceProps — one rule for the card and the kanban', () => {
  it('does not recur without a recurrence', () => {
    expect(nextRecurrenceProps({ status: 'done' }, today)).toBeNull();
    expect(nextRecurrenceProps({ status: 'done', recurrence: '' }, today)).toBeNull();
    expect(nextRecurrenceProps({ status: 'done', recurrence: '-2' }, today)).toBeNull();
  });

  it("'0' means right away, with no date — not «in one day»", () => {
    const next = nextRecurrenceProps({ status: 'done', recurrence: '0' }, today)!;
    expect(next.status).toBe('todo');
    expect(next).not.toHaveProperty('date');
  });

  it("'N' dates the next instance N days out", () => {
    expect(nextRecurrenceProps({ recurrence: '7' }, today)!.date).toBe('2026-10-24');
  });

  it('carries the skill (without the frozen streak bonus) and the estimate over', () => {
    const next = nextRecurrenceProps({
      status: 'done', recurrence: '1', type: 'sheaf',
      skill: { name: 'English', xp: 20, streakBonus: 12 },
      estimate: 3, completed_at: '2026-10-17', done_by: 'npub',
    }, today)!;
    expect(next.skill).toEqual({ name: 'English', xp: 20 });
    expect(next.estimate).toBe(3);
    expect(next).not.toHaveProperty('completed_at');
    expect(next).not.toHaveProperty('done_by');
  });
});

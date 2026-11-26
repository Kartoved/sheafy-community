import { parseEstimate } from './pomodoroEstimate';

// Properties of the next instance of a recurring task, given the props it was
// completed with — or null when it doesn't recur.
//
//   recurrence ''  → no recurrence
//   recurrence '0' → next instance right away, with no date (lands in «Входящие»)
//   recurrence 'N' → next instance dated N days from today
//
// One place for both completion paths (the card's status chip and the kanban
// drop). The kanban once kept its own copy, which read '0' as "in 1 day" and
// dropped the skill.

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function nextRecurrenceProps(done: any, today: Date = new Date()): Record<string, unknown> | null {
  const rec = done?.recurrence;
  const days = typeof rec === 'string' && rec !== '' ? parseInt(rec, 10) : NaN;
  if (Number.isNaN(days) || days < 0) return null;

  const next: Record<string, unknown> = { status: 'todo', type: done.type, recurrence: rec };
  // The skill carries over, not the streak bonus snapshot taken at completion.
  if (done.skill && typeof done.skill.name === 'string') {
    next.skill = { name: done.skill.name, xp: done.skill.xp };
  }
  if (parseEstimate(done.estimate)) next.estimate = done.estimate;
  if (days > 0) {
    const d = new Date(today);
    d.setDate(d.getDate() + days);
    next.date = ymd(d);
  }
  return next;
}

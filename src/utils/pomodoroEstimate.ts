// Pomodoro estimates (GLOSSARY.md → «Сессия», «Оценка»).
//
// A task's estimate is `props.estimate`: how many sessions the user expects
// it to take. Sessions done are not stored on the task — each finished
// pomodoro is already a child note with `pomodoro: true` under the task it
// ran for (App.handlePomodoroSessionComplete), so they're counted, never
// kept in a second place that could drift.

export const SESSION_MINUTES = 25;
export const MAX_ESTIMATE = 99;

/** A valid estimate, or null. Props come from sync and the AI — never trust the shape. */
export function parseEstimate(raw: unknown): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_ESTIMATE ? n : null;
}

/** taskId → number of finished sessions recorded under it. */
export function countSessionsByTask(
  notes: Iterable<{ parentId: string | null | undefined; props: any }>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of notes) {
    if (!n.parentId || n.props?.pomodoro !== true) continue;
    out.set(n.parentId, (out.get(n.parentId) ?? 0) + 1);
  }
  return out;
}

/** 9 → '3 ч 45 мин', 2 → '50 мин', 0 → '0 мин'. */
export function formatFocusTime(sessions: number): string {
  const total = sessions * SESSION_MINUTES;
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} мин`;
  return m === 0 ? `${h} ч` : `${h} ч ${m} мин`;
}

export interface DayPlan {
  /** Sessions estimated across the day's open tasks. */
  planned: number;
  /** Sessions already done on those tasks. */
  done: number;
  /** Sessions still to go — over-run tasks count as zero, not negative. */
  remaining: number;
}

export function planFor(tasks: Iterable<{ estimate?: number | null; sessions: number }>): DayPlan {
  let planned = 0, done = 0, remaining = 0;
  for (const t of tasks) {
    if (!t.estimate) continue;
    planned += t.estimate;
    done += t.sessions;
    remaining += Math.max(t.estimate - t.sessions, 0);
  }
  return { planned, done, remaining };
}

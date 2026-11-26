// Module-level bridge for the current streak multiplier.
//
// Pure functions live deep in the virtualizer (NoteCard's status-transition
// path) and can't take the streak hook value through props cleanly — re-render
// would be costly and the value rarely changes. Instead, App.tsx writes the
// current multiplier on every streak change, and callers read it synchronously
// at the moment a done-transition is committed.
//
// Previously this lived on window.__streakMultiplier. Same constraints, less
// global namespace pollution.

let currentMultiplier = 0;

export function setStreakMultiplier(v: number): void {
  currentMultiplier = v;
}

export function getStreakMultiplier(): number {
  return currentMultiplier;
}

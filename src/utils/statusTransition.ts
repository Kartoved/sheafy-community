import { getStreakMultiplier } from './streakBridge';

// Status transitions mutate properties beyond just the `status` field:
// - to 'done': stamp completed_at, done_by, snapshot streak bonus into skill
// - off 'done': strip completed_at, done_by, streakBonus snapshot
// - to 'note': also strip task-only fields (date, recurrence, skill, estimate)
//
// Returns the mutated props plus flags telling the caller whether to fire
// side effects (sound, confetti, lifetime counter). Side effects are not
// applied here — they belong to the UI layer.

interface ApplyResult {
  props: any;
  /** True when status transitioned from non-done to done in this call. */
  freshlyDone: boolean;
}

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function applyStatusTransition(
  prevProps: any,
  newStatus: string,
  prevStatus: string,
  nostrPubKey: string | null,
): ApplyResult {
  const props = { ...prevProps, status: newStatus };
  delete props.kind; // remove legacy kind field

  if (newStatus === 'note') {
    // Switching to note: strip task-only metadata.
    props.date = '';
    props.recurrence = '';
    delete props.skill;
    delete props.estimate;
    delete props.completed_at;
    delete props.done_by;
    return { props, freshlyDone: false };
  }

  if (newStatus === 'done') {
    props.completed_at = todayYmd();
    props.done_by = nostrPubKey;
    // Snapshot streak multiplier at done-transition. Frozen here so future
    // streak changes don't retroactively rescale historical XP.
    if (props.skill && typeof props.skill.xp === 'number') {
      props.skill = { ...props.skill, streakBonus: getStreakMultiplier() };
    }
    return { props, freshlyDone: prevStatus !== 'done' };
  }

  // Leaving done for any other task status.
  if (prevStatus === 'done' || prevProps.completed_at) {
    delete props.completed_at;
    delete props.done_by;
    // Strip streak bonus snapshot — applies again on re-done.
    if (props.skill && props.skill.streakBonus !== undefined) {
      const { streakBonus: _drop, ...rest } = props.skill;
      props.skill = rest;
    }
  }
  return { props, freshlyDone: false };
}

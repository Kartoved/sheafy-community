import { useMemo } from 'react';
import { useDecryptedNotes } from './useDecryptedNotes';

export interface DashboardStats {
  todoToday: number;
  doingToday: number;
  doneToday: number;
  totalToday: number;
  somedayCount: number;
  futureCount: number;
}

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const EMPTY: DashboardStats = {
  todoToday: 0, doingToday: 0, doneToday: 0,
  totalToday: 0, somedayCount: 0, futureCount: 0,
};

// Derived from the shared decrypted-note stream (cached + debounced in
// useDecryptedNotes), so this pays no extra AES/JSON cost — it reuses the
// same materialised array that useInbox/useSkillStats consume.
export function useDashboardStats(feedId: string | null): DashboardStats {
  const notes = useDecryptedNotes();

  return useMemo(() => {
    if (!notes.length) return EMPTY;
    const today = todayStr();

    let todoToday = 0, doingToday = 0, doneToday = 0;
    let somedayCount = 0, futureCount = 0;

    for (const note of notes) {
      if (feedId && note.feedId !== feedId) continue;
      const props = note.props;
      if (props.status === 'note' || props.kind === 'note') continue;
      // Legacy entries may carry status='none' — fold into 'todo' for stats.
      const status = (!props.status || props.status === 'none') ? 'todo' : props.status;
      if (status === 'archived') continue;

      if (status === 'todo') {
        const noteDate = props.date ? props.date.slice(0, 10) : null;
        if (!noteDate) {
          somedayCount++;
        } else if (noteDate <= today) {
          todoToday++;
        } else {
          futureCount++;
        }
      } else if (status === 'doing') {
        doingToday++;
      } else if (status === 'done') {
        const completedAt = props.completed_at ? props.completed_at.slice(0, 10) : null;
        if (completedAt === today) doneToday++;
      }
    }

    return {
      todoToday,
      doingToday,
      doneToday,
      totalToday: todoToday + doingToday + doneToday,
      somedayCount,
      futureCount,
    };
  }, [notes, feedId]);
}

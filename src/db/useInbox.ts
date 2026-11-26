import { useMemo } from 'react';
import { useDecryptedNotes } from './useDecryptedNotes';
import { extractPlainText } from './notesCache';
import { parseEstimate, countSessionsByTask } from '../utils/pomodoroEstimate';

export interface InboxItem {
  id: string;
  text: string;       // first line of plaintext
  status: string;     // 'todo' | 'doing'
  date: string | null;
  feedId: string | null;
  skill?: string;     // skill name if a skill chip is attached
  estimate?: number | null; // sessions the user expects the task to take
  sessions?: number;  // sessions already done on it
}

export type InboxBucket =
  | 'overdue'
  | 'today'
  | 'tomorrow'
  | 'thisWeek'
  | 'later'
  | 'nodate';

export interface InboxGroup {
  bucket: InboxBucket;
  label: string;
  items: InboxItem[];
}

export interface InboxData {
  groups: InboxGroup[];
  totalCount: number;
}

const EMPTY: InboxData = { groups: [], totalCount: 0 };

function ymdToDate(s: string): Date | null {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

// Exported for tests. Today should be the start-of-day Date for the user's
// local TZ; callers pass it in so the calculation is deterministic.
export function bucketize(targetDate: string | null, today: Date): InboxBucket {
  if (!targetDate) return 'nodate';
  const d = ymdToDate(targetDate);
  if (!d) return 'nodate';
  const dayMs = 24 * 60 * 60 * 1000;
  const diff = Math.round((d.getTime() - today.getTime()) / dayMs);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff <= 7) return 'thisWeek';
  return 'later';
}

const BUCKET_ORDER: InboxBucket[] = ['overdue', 'today', 'tomorrow', 'thisWeek', 'later', 'nodate'];
const BUCKET_LABEL: Record<InboxBucket, string> = {
  overdue:  'Просрочено',
  today:    'Сегодня',
  tomorrow: 'Завтра',
  thisWeek: 'На неделе',
  later:    'Позже',
  nodate:   'Без даты',
};

// All non-done tasks across all feeds, grouped by due-date bucket.
export function useInbox(enabled = true): InboxData {
  const notes = useDecryptedNotes(enabled);

  return useMemo(() => {
    if (!notes.length) return EMPTY;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const buckets: Record<InboxBucket, InboxItem[]> = {
      overdue: [], today: [], tomorrow: [], thisWeek: [], later: [], nodate: [],
    };
    const sessionsByTask = countSessionsByTask(notes);

    for (const note of notes) {
      const p = note.props;
      if (p.status === 'note' || p.kind === 'note') continue;
      if (p.status !== 'todo' && p.status !== 'doing') continue;
      const plain = note.content ? extractPlainText(note.content).split('\n')[0].trim() : '';
      const text = plain || '(без названия)';
      const date = typeof p.date === 'string' && p.date ? p.date : null;
      const bucket = bucketize(date, today);
      const skill = p.skill && typeof p.skill.name === 'string' ? (p.skill.name as string) : undefined;
      buckets[bucket].push({
        id: note.id,
        text: text.length > 80 ? text.slice(0, 77) + '…' : text,
        status: p.status,
        date,
        feedId: note.feedId,
        skill,
        estimate: parseEstimate(p.estimate),
        sessions: sessionsByTask.get(note.id) ?? 0,
      });
    }

    const groups: InboxGroup[] = BUCKET_ORDER
      .map(b => ({ bucket: b, label: BUCKET_LABEL[b], items: buckets[b] }))
      .filter(g => g.items.length > 0);
    const totalCount = groups.reduce((s, g) => s + g.items.length, 0);

    return { groups, totalCount };
  }, [notes]);
}

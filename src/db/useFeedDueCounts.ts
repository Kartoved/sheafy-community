import { useMemo } from 'react';
import { useDecryptedNotes, type DecryptedNote } from './useDecryptedNotes';
import { bucketize } from './useInbox';

export interface FeedDue {
  today: number;
  overdue: number;
}

// Open tasks (todo/doing) due today or earlier, per feed — the badge on a feed's
// icon. Same filter and buckets as useInbox, so the badge and «Дела» agree.
export function countDueByFeed(notes: DecryptedNote[], today: Date): Map<string, FeedDue> {
  const out = new Map<string, FeedDue>();
  for (const note of notes) {
    if (!note.feedId) continue;
    const p = note.props;
    if (p.status === 'note' || p.kind === 'note') continue;
    if (p.status !== 'todo' && p.status !== 'doing') continue;
    const bucket = bucketize(typeof p.date === 'string' && p.date ? p.date : null, today);
    if (bucket !== 'overdue' && bucket !== 'today') continue;
    const cur = out.get(note.feedId) ?? { today: 0, overdue: 0 };
    cur[bucket]++;
    out.set(note.feedId, cur);
  }
  return out;
}

export function useFeedDueCounts(enabled = true): Map<string, FeedDue> {
  const notes = useDecryptedNotes(enabled);
  return useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return countDueByFeed(notes, today);
  }, [notes]);
}

import { describe, it, expect } from 'vitest';
import { countDueByFeed } from '../../db/useFeedDueCounts';
import type { DecryptedNote } from '../../db/useDecryptedNotes';

const TODAY = new Date(2026, 9, 17); // 2026-10-17, local midnight

function note(id: string, feedId: string | null, props: Record<string, unknown>): DecryptedNote {
  return {
    id, feedId, props,
    updatedAt: 0, createdAt: 0, content: '', properties: JSON.stringify(props), text: '',
    authorId: null, parentId: null,
  };
}

describe('countDueByFeed', () => {
  it('counts open tasks due today and overdue, per feed', () => {
    const counts = countDueByFeed([
      note('a', 'work', { status: 'todo', date: '2026-10-17' }),
      note('b', 'work', { status: 'doing', date: '2026-10-10' }),
      note('c', 'work', { status: 'todo', date: '2026-10-18' }), // tomorrow
      note('d', 'home', { status: 'todo', date: '2026-10-17' }),
    ], TODAY);
    expect(counts.get('work')).toEqual({ today: 1, overdue: 1 });
    expect(counts.get('home')).toEqual({ today: 1, overdue: 0 });
  });

  it('ignores done tasks, plain notes, undated tasks and feedless rows', () => {
    const counts = countDueByFeed([
      note('a', 'work', { status: 'done', date: '2026-10-17' }),
      note('b', 'work', { status: 'note', date: '2026-10-17' }),
      note('c', 'work', { status: 'todo', kind: 'note', date: '2026-10-17' }),
      note('d', 'work', { status: 'todo' }),
      note('e', null, { status: 'todo', date: '2026-10-17' }),
    ], TODAY);
    expect(counts.size).toBe(0);
  });
});

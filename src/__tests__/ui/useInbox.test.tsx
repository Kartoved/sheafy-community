// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { DecryptedNote } from '../../db/useDecryptedNotes';

let mockNotes: DecryptedNote[] = [];
vi.mock('../../db/useDecryptedNotes', () => ({
  useDecryptedNotes: () => mockNotes,
}));

// notesCache.extractPlainText needs to roundtrip the test "content" we feed.
// Easiest: have content be raw text (not real TipTap JSON). The mock makes
// extractPlainText return the content as-is.
vi.mock('../../db/notesCache', () => ({
  extractPlainText: (s: string) => s,
}));

import { useInbox } from '../../db/useInbox';

function note(partial: Partial<DecryptedNote> & { props: any; content?: string }): DecryptedNote {
  return {
    id: 'n' + Math.random().toString(36).slice(2),
    updatedAt: Date.now(),
    content: partial.content ?? 'task text',
    properties: JSON.stringify(partial.props),
    text: '',
    feedId: null,
    authorId: null,
    parentId: null,
    createdAt: 0,
    ...partial,
  };
}

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function ymdOffset(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

beforeEach(() => { mockNotes = []; });

describe('useInbox — basics', () => {
  it('returns empty when no notes', () => {
    const { result } = renderHook(() => useInbox());
    expect(result.current.groups).toEqual([]);
    expect(result.current.totalCount).toBe(0);
  });

  it('includes only todo/doing notes', () => {
    mockNotes = [
      note({ props: { status: 'todo' }, content: 'a' }),
      note({ props: { status: 'doing' }, content: 'b' }),
      note({ props: { status: 'done' }, content: 'should not appear' }),
      note({ props: { status: 'note' }, content: 'plain note ignored' }),
      note({ props: { kind: 'note' }, content: 'legacy kind ignored' }),
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.totalCount).toBe(2);
  });

  it('first-line text is captured', () => {
    mockNotes = [
      note({ props: { status: 'todo' }, content: 'first line\nsecond line' }),
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.groups[0].items[0].text).toBe('first line');
  });

  it('falls back to placeholder when content is empty', () => {
    mockNotes = [
      note({ props: { status: 'todo' }, content: '' }),
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.groups[0].items[0].text).toBe('(без названия)');
  });

  it('truncates long single-line text to ~80 chars with ellipsis', () => {
    const long = 'x'.repeat(200);
    mockNotes = [note({ props: { status: 'todo' }, content: long })];
    const { result } = renderHook(() => useInbox());
    const text = result.current.groups[0].items[0].text;
    expect(text.length).toBeLessThanOrEqual(80);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('useInbox — grouping by date', () => {
  it('groups today, tomorrow, and no-date correctly', () => {
    mockNotes = [
      note({ props: { status: 'todo', date: todayYmd() }, content: 'today task' }),
      note({ props: { status: 'todo', date: ymdOffset(1) }, content: 'tomorrow task' }),
      note({ props: { status: 'todo' }, content: 'no date task' }),
    ];
    const { result } = renderHook(() => useInbox());

    const buckets = Object.fromEntries(result.current.groups.map(g => [g.bucket, g.items.length]));
    expect(buckets.today).toBe(1);
    expect(buckets.tomorrow).toBe(1);
    expect(buckets.nodate).toBe(1);
  });

  it('groups overdue, this-week, and later correctly', () => {
    mockNotes = [
      note({ props: { status: 'todo', date: ymdOffset(-3) }, content: 'past' }),
      note({ props: { status: 'todo', date: ymdOffset(4) }, content: 'this week' }),
      note({ props: { status: 'todo', date: ymdOffset(30) }, content: 'later' }),
    ];
    const { result } = renderHook(() => useInbox());

    const buckets = Object.fromEntries(result.current.groups.map(g => [g.bucket, g.items.length]));
    expect(buckets.overdue).toBe(1);
    expect(buckets.thisWeek).toBe(1);
    expect(buckets.later).toBe(1);
  });

  it('group order: overdue → today → tomorrow → thisWeek → later → nodate', () => {
    mockNotes = [
      note({ props: { status: 'todo' } }), // nodate
      note({ props: { status: 'todo', date: ymdOffset(30) } }), // later
      note({ props: { status: 'todo', date: ymdOffset(-1) } }), // overdue
      note({ props: { status: 'todo', date: ymdOffset(1) } }), // tomorrow
      note({ props: { status: 'todo', date: todayYmd() } }), // today
      note({ props: { status: 'todo', date: ymdOffset(3) } }), // thisWeek
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.groups.map(g => g.bucket)).toEqual([
      'overdue', 'today', 'tomorrow', 'thisWeek', 'later', 'nodate',
    ]);
  });

  it('empty buckets are omitted from the result', () => {
    mockNotes = [
      note({ props: { status: 'todo' } }), // nodate only
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.groups).toHaveLength(1);
    expect(result.current.groups[0].bucket).toBe('nodate');
  });

  it('preserves feedId on items so click can switch feed', () => {
    mockNotes = [
      note({ feedId: 'work', props: { status: 'todo' } }),
      note({ feedId: null,   props: { status: 'todo' } }),
    ];
    const { result } = renderHook(() => useInbox());
    const items = result.current.groups[0].items;
    const feedIds = items.map(i => i.feedId).sort();
    expect(feedIds).toEqual([null, 'work']);
  });

  it('totalCount sums across all buckets', () => {
    mockNotes = [
      note({ props: { status: 'todo', date: ymdOffset(-1) } }),
      note({ props: { status: 'doing', date: todayYmd() } }),
      note({ props: { status: 'todo' } }),
      note({ props: { status: 'todo', date: ymdOffset(10) } }),
    ];
    const { result } = renderHook(() => useInbox());
    expect(result.current.totalCount).toBe(4);
  });
});

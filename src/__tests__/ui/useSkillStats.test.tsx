// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { DecryptedNote } from '../../db/useDecryptedNotes';

// Mock the central decrypt layer so we can feed deterministic note arrays
// into useSkillStats and assert its aggregation/attribution logic only.
let mockNotes: DecryptedNote[] = [];
vi.mock('../../db/useDecryptedNotes', () => ({
  useDecryptedNotes: () => mockNotes,
}));

// useCrypto only needs to expose nostrPubKey for attribution.
const MY_PUB = 'npub-me';
vi.mock('../../crypto/CryptoContext', () => ({
  useCrypto: () => ({ nostrPubKey: MY_PUB }),
}));

import { useSkillStats, PERSONAL_FEED_KEY } from '../../db/useSkillStats';

function note(partial: Partial<DecryptedNote> & { props: any }): DecryptedNote {
  return {
    id: 'n' + Math.random(),
    updatedAt: Date.now(),
    content: '',
    properties: JSON.stringify(partial.props),
    text: '',
    feedId: null,
    authorId: MY_PUB,
    parentId: null,
    createdAt: 0,
    ...partial,
  };
}

beforeEach(() => { mockNotes = []; });

describe('useSkillStats — basic aggregation', () => {
  it('returns empty stats when no notes', () => {
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals).toEqual([]);
    expect(result.current.grandTotalXp).toBe(0);
    expect(result.current.feedIds).toEqual([]);
  });

  it('sums XP across multiple done notes with same skill', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'reading', xp: 10 } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'reading', xp: 15 } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'reading', xp: 5 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals).toHaveLength(1);
    expect(result.current.totals[0].name).toBe('reading');
    expect(result.current.totals[0].totalXp).toBe(30);
    expect(result.current.totals[0].doneCount).toBe(3);
    expect(result.current.grandTotalXp).toBe(30);
  });

  it('sorts skills by total XP descending', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'a', xp: 5 } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'b', xp: 30 } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'c', xp: 15 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals.map(t => t.name)).toEqual(['b', 'c', 'a']);
  });
});

describe('useSkillStats — filtering', () => {
  it('ignores notes that are not status="done"', () => {
    mockNotes = [
      note({ props: { status: 'todo', skill: { name: 'reading', xp: 10 } } }),
      note({ props: { status: 'doing', skill: { name: 'reading', xp: 20 } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'reading', xp: 5 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.grandTotalXp).toBe(5);
  });

  it('ignores notes with status="note" or legacy kind="note"', () => {
    mockNotes = [
      note({ props: { status: 'note', done_by: MY_PUB, skill: { name: 'x', xp: 50 } } }),
      note({ props: { kind: 'note', done_by: MY_PUB, skill: { name: 'x', xp: 50 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals).toEqual([]);
  });

  it('ignores notes missing skill or with non-number xp', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'a' } } }),
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'b', xp: 'ten' } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals).toEqual([]);
  });
});

describe('useSkillStats — attribution (shared-feed XP leak fix)', () => {
  it('counts XP when done_by matches me', () => {
    mockNotes = [
      note({
        feedId: 'work',
        authorId: 'npub-other',
        props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 10 } },
      }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.grandTotalXp).toBe(10);
  });

  it('ignores notes done by another user (shared-feed leak prevented)', () => {
    mockNotes = [
      note({
        feedId: 'work',
        authorId: MY_PUB,
        props: { status: 'done', done_by: 'npub-alice', skill: { name: 'x', xp: 10 } },
      }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.grandTotalXp).toBe(0);
  });

  it('legacy notes without done_by fall back to author_id', () => {
    mockNotes = [
      note({
        authorId: MY_PUB,
        props: { status: 'done', skill: { name: 'x', xp: 10 } },
      }),
      note({
        authorId: 'npub-other',
        props: { status: 'done', skill: { name: 'x', xp: 50 } },
      }),
    ];
    const { result } = renderHook(() => useSkillStats());
    // Only the first (authored by me) counts.
    expect(result.current.grandTotalXp).toBe(10);
  });
});

describe('useSkillStats — streak bonus', () => {
  it('applies streakBonus snapshot stored in skill', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 100, streakBonus: 25 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals[0].totalXp).toBe(125); // 100 * 1.25
  });

  it('treats negative streakBonus as 0', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 100, streakBonus: -50 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals[0].totalXp).toBe(100);
  });

  it('treats missing streakBonus as 0', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 100 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.totals[0].totalXp).toBe(100);
  });

  it('floors fractional bonus contribution', () => {
    mockNotes = [
      note({ props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 10, streakBonus: 7 } } }),
    ];
    // 10 * 1.07 = 10.7 → floor = 10
    expect(renderHook(() => useSkillStats()).result.current.totals[0].totalXp).toBe(10);
  });
});

describe('useSkillStats — byFeed breakdown', () => {
  it('groups XP by feed id with personal under PERSONAL_FEED_KEY', () => {
    mockNotes = [
      note({ feedId: null,   props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 10 } } }),
      note({ feedId: null,   props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 5 } } }),
      note({ feedId: 'work', props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 20 } } }),
      note({ feedId: 'home', props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 7 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    const x = result.current.totals[0];
    expect(x.totalXp).toBe(42);
    expect(x.byFeed[PERSONAL_FEED_KEY]).toBe(15);
    expect(x.byFeed['work']).toBe(20);
    expect(x.byFeed['home']).toBe(7);
  });

  it('populates feedIds list with non-personal feeds only', () => {
    mockNotes = [
      note({ feedId: null,   props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 1 } } }),
      note({ feedId: 'work', props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 1 } } }),
      note({ feedId: 'work', props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 1 } } }),
      note({ feedId: 'home', props: { status: 'done', done_by: MY_PUB, skill: { name: 'x', xp: 1 } } }),
    ];
    const { result } = renderHook(() => useSkillStats());
    expect(result.current.feedIds.sort()).toEqual(['home', 'work']);
  });
});

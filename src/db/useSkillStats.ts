import { useMemo } from 'react';
import { useCrypto } from '../crypto/CryptoContext';
import { useDecryptedNotes } from './useDecryptedNotes';

export interface SkillTotal {
  name: string;
  totalXp: number;
  doneCount: number;
  // XP attributed per feed (null key = personal/no-feed). Used by overview to
  // filter skill aggregation to a single feed without re-querying.
  byFeed: Record<string, number>; // keyed by feedId, '__personal__' for null
}

export interface SkillStats {
  totals: SkillTotal[];
  grandTotalXp: number;
  // List of feed ids present in skills aggregation (excluding personal).
  feedIds: string[];
}

const EMPTY: SkillStats = { totals: [], grandTotalXp: 0, feedIds: [] };

export const PERSONAL_FEED_KEY = '__personal__';

// Aggregates total XP per skill across all non-deleted notes whose status is 'done'
// AND were marked done by the local user (props.done_by === my npub, with author_id
// fallback for legacy notes pre-dating attribution).
// XP is derived from current state — toggling done off subtracts immediately,
// editing XP applies retroactively. No ledger, no historical record.
export function useSkillStats(enabled = true): SkillStats {
  const notes = useDecryptedNotes(enabled);
  const { nostrPubKey } = useCrypto();

  return useMemo(() => {
    if (!notes.length) return EMPTY;

    const map = new Map<string, { totalXp: number; doneCount: number; byFeed: Record<string, number> }>();
    const feedSet = new Set<string>();

    for (const note of notes) {
      const p = note.props;
      if (p.status === 'note' || p.kind === 'note') continue;
      if (p.status !== 'done') continue;
      // Attribution: only count XP for done-by-me. Legacy notes without
      // done_by fall back to author_id — safe in personal feeds, ignores
      // cross-user XP leak in shared feeds.
      const doneBy = typeof p.done_by === 'string' ? p.done_by : null;
      if (doneBy !== null) {
        if (doneBy !== nostrPubKey) continue;
      } else if (note.authorId && note.authorId !== nostrPubKey) {
        continue;
      }
      const skill = p.skill;
      if (!skill || typeof skill.name !== 'string' || typeof skill.xp !== 'number') continue;
      const name = skill.name;
      const cur = map.get(name) || { totalXp: 0, doneCount: 0, byFeed: {} as Record<string, number> };
      const baseXp = Math.max(0, Math.floor(skill.xp));
      const bonusPct = typeof skill.streakBonus === 'number' ? Math.max(0, skill.streakBonus) : 0;
      const earned = Math.floor(baseXp * (1 + bonusPct / 100));
      cur.totalXp += earned;
      cur.doneCount += 1;
      const feedKey = note.feedId || PERSONAL_FEED_KEY;
      cur.byFeed[feedKey] = (cur.byFeed[feedKey] || 0) + earned;
      if (note.feedId) feedSet.add(note.feedId);
      map.set(name, cur);
    }

    const totals: SkillTotal[] = [...map.entries()]
      .map(([name, v]) => ({ name, totalXp: v.totalXp, doneCount: v.doneCount, byFeed: v.byFeed }))
      .sort((a, b) => b.totalXp - a.totalXp);
    const grandTotalXp = totals.reduce((s, t) => s + t.totalXp, 0);
    const feedIds = [...feedSet];

    return { totals, grandTotalXp, feedIds };
  }, [notes, nostrPubKey]);
}

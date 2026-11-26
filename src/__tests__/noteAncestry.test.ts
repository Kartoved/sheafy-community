import { describe, it, expect, vi } from 'vitest';
import { isInBranchOf } from '../utils/noteAncestry';

/** Stub DB whose `notes` table is just a child → parent map. */
function dbFor(parents: Record<string, string | null>) {
  const execA = vi.fn(async (_sql: string, params: any[]) => {
    const id = params[0] as string;
    return id in parents ? [[parents[id]]] : [];
  });
  return { db: { execA }, execA };
}

describe('isInBranchOf', () => {
  it('finds a direct child', async () => {
    const { db } = dbFor({ kid: 'root', root: null });
    expect(await isInBranchOf(db, 'root', 'kid')).toBe(true);
  });

  it('finds a deep descendant', async () => {
    const { db } = dbFor({ grandkid: 'kid', kid: 'root', root: null });
    expect(await isInBranchOf(db, 'root', 'grandkid')).toBe(true);
  });

  it('says no for an unrelated note', async () => {
    const { db } = dbFor({ a: null, b: null });
    expect(await isInBranchOf(db, 'a', 'b')).toBe(false);
  });

  it('says no when the chain runs out', async () => {
    const { db } = dbFor({ orphan: 'missing-parent' });
    expect(await isInBranchOf(db, 'root', 'orphan')).toBe(false);
  });

  // The regression this exists for: the drag-drop guard walked the parent chain
  // with no `seen` set. On a CRDT-produced cycle it never terminated — and every
  // iteration awaited a query, so the tab hung while flooding the database.
  it('terminates on a cyclic parent chain instead of hanging', async () => {
    const { db, execA } = dbFor({ a: 'b', b: 'a' });

    expect(await isInBranchOf(db, 'unrelated', 'a')).toBe(false);
    // Two nodes in the cycle, so at most two lookups before the guard trips.
    expect(execA.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('still reports a real ancestor that sits on a cycle', async () => {
    const { db } = dbFor({ kid: 'a', a: 'b', b: 'a' });
    expect(await isInBranchOf(db, 'b', 'kid')).toBe(true);
  });
});

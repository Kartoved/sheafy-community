/** Minimal surface of the DB this module needs — keeps it testable. */
export interface AncestryDb {
  execA: (sql: string, params: any[]) => Promise<any[]>;
}

/**
 * Is `candidateId` somewhere under `ancestorId` in the parent chain?
 *
 * Used to reject a drop that would move a note inside its own branch. Walks up
 * from `candidateId`, so the cost is the depth of the tree, not its size.
 *
 * The `seen` set is the cycle guard, and it is not theoretical: CRDT sync from
 * two devices can produce A.parent=B alongside B.parent=A. Without it this walk
 * never terminates — and unlike a pure in-memory loop, every iteration awaits a
 * query, so it also floods the database while the tab hangs. `collectDeleteSet`
 * and `deleteWithChildren` guard the same case on their side.
 */
export async function isInBranchOf(
  db: AncestryDb,
  ancestorId: string,
  candidateId: string,
): Promise<boolean> {
  const seen = new Set<string>();
  let curr: string | null = candidateId;
  while (curr) {
    if (seen.has(curr)) return false; // cycle: not a real ancestry link
    seen.add(curr);
    const [row] = await db.execA(`SELECT parent_id FROM notes WHERE id = ?`, [curr]);
    if (!row) return false;
    const parent: string | null = row[0];
    if (parent === ancestorId) return true;
    curr = parent;
  }
  return false;
}

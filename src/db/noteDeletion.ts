// Deleting a shif: soft-delete the branch AND overwrite its text.
//
// `is_deleted = 1` alone hid the shif but left its ciphertext on disk and in
// the sync history, readable by anyone holding the seed phrase — «удалено»
// that wasn't. So the delete also overwrites content/properties with an
// encrypted empty value, in the same UPDATE as the flag.
//
// Undo («Вернуть») needs the old text back, so deleteBranches returns the
// ciphertext it overwrote and restoreNotes writes it back. That copy lives only
// in memory: once the toast is gone, the text is gone.
//
// A delete wins over an edit made on another device: is_deleted is just
// another LWW column. Guarded against real CR-SQLite by noteDeletion.test.ts.

export interface DeletedNote {
  id: string;
  encContent: string;
  encProps: string;
}

/** Encryptor for a row of the given feed (null = personal, master key). */
export type EncryptorFor = (feedId: string | null) => (plain: string) => string;

/** Soft-delete `rootIds` with all their live descendants and wipe their text.
 *  Returns what was overwritten, for `restoreNotes`. Already-deleted rows in the
 *  branch are left alone, so an undo never resurrects them. */
export async function deleteBranches(db: any, rootIds: string[], encFor: EncryptorFor): Promise<DeletedNote[]> {
  if (!rootIds.length) return [];
  // UNION, not UNION ALL: it dedupes, which is what terminates the walk on a
  // cyclic parent chain (A.parent=B, B.parent=A — reachable via CRDT sync).
  const rows = await db.execO(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM notes WHERE id IN (${rootIds.map(() => '?').join(',')})
       UNION
       SELECT n.id FROM notes n JOIN subtree s ON n.parent_id = s.id
     )
     SELECT id, content, properties, feed_id FROM notes
     WHERE id IN (SELECT id FROM subtree) AND is_deleted = 0`,
    rootIds,
  ) as { id: string; content: string | null; properties: string | null; feed_id: string | null }[];

  const deleted: DeletedNote[] = [];
  for (const r of rows) {
    const enc = encFor(r.feed_id);
    await db.exec(
      `UPDATE notes SET is_deleted = 1, content = ?, properties = ? WHERE id = ?`,
      [enc(''), enc('{}'), r.id],
    );
    deleted.push({ id: r.id, encContent: r.content ?? '', encProps: r.properties ?? '' });
  }
  return deleted;
}

/** Undo `deleteBranches`: put the ciphertext back and clear the flag. */
export async function restoreNotes(db: any, deleted: DeletedNote[]): Promise<void> {
  for (const { id, encContent, encProps } of deleted) {
    await db.exec(
      `UPDATE notes SET is_deleted = 0, content = ?, properties = ? WHERE id = ?`,
      [encContent, encProps, id],
    );
  }
}

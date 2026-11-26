// What an invite is allowed to write on import.
//
// An invite's snapshot is attacker-controllable: the signature deliberately
// covers only flow_id / fek / name / role / author_npub, so that attaching or
// stripping a snapshot does not invalidate it. Whatever arrives in `notes`
// therefore has to be treated as hostile input, not as data.
//
// Two fields decided where the data landed, and both were taken at face value:
//   - `feed_id` said which feed the note belongs to, so a crafted invite could
//     drop notes into the importer's OTHER feeds, personal ones included.
//   - `parent_id` said where in the tree it hangs, so it could graft the
//     imported feed onto a thread elsewhere.
// Both are now decided by us, not by the payload.

export interface ImportedNote {
  id: string;
  parent_id: string | null;
  author_id: string | null;
  content: string;
  sort_key: string;
  properties: string;
  feed_id: string;
  created_at: number;
  updated_at: number;
}

/**
 * Confine an invite's notes to the feed being imported.
 *
 * Rows without an id are dropped — they cannot be addressed, deduplicated or
 * cleaned up later. Everything else keeps its content (which only the feed key
 * can open anyway) but is re-filed under `flowId`.
 */
export function sanitizeImportedNotes(notes: unknown[], flowId: string): ImportedNote[] {
  const rows = notes.filter((n): n is Record<string, unknown> =>
    !!n && typeof n === 'object' && typeof (n as Record<string, unknown>).id === 'string'
    && (n as Record<string, unknown>).id !== '');

  const own = new Set(rows.map((n) => n.id as string));

  return rows.map((n) => ({
    id: n.id as string,
    // A parent outside this snapshot would attach the feed to a tree the
    // sender does not own; such a note becomes a root of the imported feed.
    parent_id: typeof n.parent_id === 'string' && own.has(n.parent_id) && n.parent_id !== n.id
      ? n.parent_id
      : null,
    author_id: typeof n.author_id === 'string' ? n.author_id : null,
    content: typeof n.content === 'string' ? n.content : '',
    sort_key: typeof n.sort_key === 'string' ? n.sort_key : String(n.sort_key ?? ''),
    properties: typeof n.properties === 'string' ? n.properties : '',
    feed_id: flowId,
    created_at: Number.isFinite(n.created_at) ? (n.created_at as number) : Date.now(),
    updated_at: Number.isFinite(n.updated_at) ? (n.updated_at as number) : Date.now(),
  }));
}

/**
 * Keep only the links whose two endpoints are both notes this invite carried,
 * so an invite cannot assert edges touching notes it never sent.
 */
export function sanitizeImportedLinks(
  links: unknown[],
  importedNoteIds: ReadonlySet<string>,
): Array<{ source_id: string; target_id: string }> {
  const out: Array<{ source_id: string; target_id: string }> = [];
  for (const l of links) {
    if (!l || typeof l !== 'object') continue;
    const { source_id: s, target_id: t } = l as Record<string, unknown>;
    if (typeof s !== 'string' || typeof t !== 'string') continue;
    if (!importedNoteIds.has(s) || !importedNoteIds.has(t)) continue;
    out.push({ source_id: s, target_id: t });
  }
  return out;
}

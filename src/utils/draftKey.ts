/**
 * localStorage slot for an unsent composer draft.
 *
 * One slot per composing context (feed + thread being replied to). Every
 * composer that writes into the same context shares the slot deliberately: the
 * inline editor, its expand-to-fullscreen button, the `note.new` hotkey and the
 * mobile FAB are all the same logical draft, so a draft started in one has to
 * come back in another.
 */
export function draftKeyFor(feedId: string | null, parentId: string | null): string {
  return `sn_draft_${feedId ?? 'none'}_${parentId ?? 'root'}`;
}

/**
 * localStorage slot for an unsaved edit of an existing note.
 *
 * Separate from the composer slots above because an edit draft behaves
 * differently: it competes with the note's own saved text, so it is stored
 * alongside the `updated_at` it was branched from and is discarded the moment
 * the note itself moves on (edited on another device). Note ids are unique, so
 * the feed isn't part of the key.
 */
export function editDraftKeyFor(noteId: string): string {
  return `sn_draft_edit_${noteId}`;
}

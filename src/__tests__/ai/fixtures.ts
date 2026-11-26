import type { Note } from '../../db/hooks';

const doc = (text: string) =>
  JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

let clock = 1_700_000_000_000;

export function note(id: string, text: string, opts: Partial<Note> & { status?: string } = {}): Note {
  const { status = 'note', ...rest } = opts;
  clock += 1000;
  return {
    id,
    parent_id: null,
    author_id: 'me',
    content: doc(text),
    sort_key: String(clock),
    properties: JSON.stringify({ status }),
    view_mode: 'list',
    feed_id: 'feed-a',
    created_at: clock,
    updated_at: clock,
    is_deleted: 0,
    is_pinned: 0,
    depth: 0,
    ...rest,
  };
}

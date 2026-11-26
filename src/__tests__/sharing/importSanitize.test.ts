import { describe, it, expect } from 'vitest';
import { sanitizeImportedNotes, sanitizeImportedLinks } from '../../sharing/importSanitize';

/**
 * An invite's snapshot is attacker-controllable: the signature covers
 * flow_id / fek / name / role / author_npub and deliberately NOT the notes, so
 * attaching or swapping a snapshot leaves a valid-looking invite. The importer
 * used to take `feed_id` and `parent_id` from that payload at face value, which
 * let a crafted invite write notes into the importer's other feeds — personal
 * ones included — and hang them off threads elsewhere.
 */

const FEED = 'feed-invited';

const note = (over: Record<string, unknown> = {}) => ({
  id: 'n1', parent_id: null, author_id: 'npub-a', content: 'enc2:x',
  sort_key: '1', properties: '{}', feed_id: FEED,
  created_at: 1, updated_at: 1, ...over,
});

describe('sanitizeImportedNotes', () => {
  it('files every note under the invited feed, whatever the payload asked for', () => {
    // THE attack: the invite claims its notes belong in the victim's own feed.
    const out = sanitizeImportedNotes([
      note({ id: 'n1', feed_id: 'feed-victims-private' }),
      note({ id: 'n2', feed_id: null }),
      note({ id: 'n3' }),
    ], FEED);

    expect(out.map(n => n.feed_id)).toEqual([FEED, FEED, FEED]);
  });

  it('drops a parent that is not part of this snapshot', () => {
    const out = sanitizeImportedNotes([
      note({ id: 'n1', parent_id: 'note-in-another-feed' }),
    ], FEED);

    expect(out[0].parent_id).toBeNull();
  });

  it('keeps a parent that the same snapshot carries', () => {
    const out = sanitizeImportedNotes([
      note({ id: 'root' }),
      note({ id: 'child', parent_id: 'root' }),
    ], FEED);

    expect(out.find(n => n.id === 'child')!.parent_id).toBe('root');
  });

  it('refuses a note that claims itself as its own parent', () => {
    const out = sanitizeImportedNotes([note({ id: 'n1', parent_id: 'n1' })], FEED);
    expect(out[0].parent_id).toBeNull();
  });

  it('drops rows with no usable id rather than inventing one', () => {
    const out = sanitizeImportedNotes([
      note({ id: '' }), note({ id: 123 }), { nonsense: true }, null, note({ id: 'ok' }),
    ], FEED);

    expect(out.map(n => n.id)).toEqual(['ok']);
  });

  it('coerces hostile field types instead of passing them to SQL', () => {
    const out = sanitizeImportedNotes([
      note({ id: 'n1', content: { evil: true }, properties: 42, author_id: {}, created_at: 'soon' }),
    ], FEED);

    expect(typeof out[0].content).toBe('string');
    expect(typeof out[0].properties).toBe('string');
    expect(out[0].author_id).toBeNull();
    expect(Number.isFinite(out[0].created_at)).toBe(true);
  });

  it('leaves content untouched — only the feed key can open it anyway', () => {
    const out = sanitizeImportedNotes([note({ content: 'enc2:payload' })], FEED);
    expect(out[0].content).toBe('enc2:payload');
  });

  it('handles an absent snapshot', () => {
    expect(sanitizeImportedNotes([], FEED)).toEqual([]);
  });
});

describe('sanitizeImportedLinks', () => {
  const ids = new Set(['a', 'b']);

  it('keeps a link between two notes the invite carried', () => {
    expect(sanitizeImportedLinks([{ source_id: 'a', target_id: 'b' }], ids))
      .toEqual([{ source_id: 'a', target_id: 'b' }]);
  });

  it('drops a link reaching a note the invite never sent', () => {
    // Otherwise an invite could assert edges touching the importer's own notes.
    expect(sanitizeImportedLinks([{ source_id: 'a', target_id: 'victims-note' }], ids)).toEqual([]);
    expect(sanitizeImportedLinks([{ source_id: 'victims-note', target_id: 'b' }], ids)).toEqual([]);
  });

  it('ignores malformed entries', () => {
    expect(sanitizeImportedLinks([null, 'x', {}, { source_id: 'a' }], ids)).toEqual([]);
  });
});

describe('sharing feature flag', () => {
  it('is off — collaboration is future work', async () => {
    // The multi-party attack surface should be absent, not merely hardened,
    // until the feature is actually offered. Flipping this to true re-opens
    // the gaps listed in THREAT_MODEL.md appendix B.
    const { SHARING_ENABLED } = await import('../../featureFlags');
    expect(SHARING_ENABLED).toBe(false);
  });
});

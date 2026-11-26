import { describe, it, expect, vi } from 'vitest';
import { applyChanges } from '../../sync/changeset';
import type { ChangeRow, Changeset } from '../../sync/types';

/**
 * Authorization for changesets arriving on a shared feed's channel.
 *
 * Everyone holding a feed's key can publish on that channel, so such an event
 * is only entitled to touch rows OF THAT FEED. The guard used to inspect the
 * `feed_id` column and nothing else, which left every other column — content,
 * is_deleted, parent_id — writable against whatever primary key the sender
 * named. A member of one shared feed could therefore overwrite or delete a note
 * in the recipient's PERSONAL feed, needing only its id; ids leak into shared
 * content whenever a shared note backlinks a private one.
 */

const VICTIM_PRIVATE = 'note-private-xyz';
const SHARED_NOTE = 'note-shared-abc';
const FEED = 'feed-shared';

/** Stand-in for CR-SQLite's packed pk blob. */
const pk = (...ids: string[]) => btoa(`\x01\x0b${ids.join('\x00\x0b')}\x00`);

function makeDb() {
  const applied: ChangeRow[] = [];
  const db = {
    exec: vi.fn(async (sql: string, params?: any[]) => {
      if (sql.includes('INSERT INTO crsql_changes') && params) {
        applied.push({
          table: params[0], pk: '', cid: params[2], val: params[3],
          col_version: params[4], db_version: params[5], site_id: '', cl: params[7], seq: params[8],
        } as ChangeRow);
      }
    }),
    execO: vi.fn(async (sql: string) => {
      if (sql.includes('FROM notes')) {
        return [
          { id: VICTIM_PRIVATE, feed_id: 'feed-personal' },
          { id: SHARED_NOTE, feed_id: FEED },
        ];
      }
      return [];
    }),
  };
  return { db, applied };
}

const row = (over: Partial<ChangeRow>): ChangeRow => ({
  table: 'notes', pk: pk(SHARED_NOTE), cid: 'content', val: 'x',
  col_version: 1, db_version: 1, site_id: btoa('\x01\x02'), cl: 1, seq: 0,
  ...over,
});

const apply = async (rows: ChangeRow[], feedId = FEED) => {
  const { db, applied } = makeDb();
  const changeset: Changeset = { v: 1, rows };
  await applyChanges(db as never, changeset, { channel: 'feed', feedId });
  return applied;
};

describe('feed-scoped changesets', () => {
  it('applies an edit to a note that is in the feed', async () => {
    const applied = await apply([row({ cid: 'content', val: 'legit edit' })]);
    expect(applied).toHaveLength(1);
  });

  it('refuses to edit a note that lives in another feed', async () => {
    // THE attack: the sender names the victim's private note and rewrites it.
    const applied = await apply([
      row({ pk: pk(VICTIM_PRIVATE), cid: 'content', val: 'overwritten' }),
    ]);
    expect(applied).toEqual([]);
  });

  it('refuses to DELETE a note in another feed', async () => {
    const applied = await apply([
      row({ pk: pk(VICTIM_PRIVATE), cid: 'is_deleted', val: 1, col_version: 9999 }),
    ]);
    expect(applied).toEqual([]);
  });

  it('is not fooled by a high column version', async () => {
    // CR-SQLite resolves by column version, so an inflated one would otherwise
    // win against anything the victim has written locally.
    const applied = await apply([
      row({ pk: pk(VICTIM_PRIVATE), cid: 'content', val: 'clobber', col_version: 2 ** 30 }),
    ]);
    expect(applied).toEqual([]);
  });

  it('accepts a brand-new note when the same changeset files it under this feed', async () => {
    const fresh = pk('note-brand-new');
    const applied = await apply([
      row({ pk: fresh, cid: 'feed_id', val: FEED }),
      row({ pk: fresh, cid: 'content', val: 'hello' }),
    ]);
    expect(applied).toHaveLength(2);
  });

  it('rejects a note it has never seen that is not filed under this feed', async () => {
    // Without the accompanying feed_id assignment there is nothing tying the
    // row to this feed, so it could be seeding a row in any scope.
    const applied = await apply([row({ pk: pk('note-unheard-of'), cid: 'content', val: 'hello' })]);
    expect(applied).toEqual([]);
  });

  it('still blocks moving a feed note into another feed', async () => {
    const applied = await apply([row({ cid: 'feed_id', val: 'feed-somewhere-else' })]);
    expect(applied).toEqual([]);
  });

  it('still blocks moving a feed note into the personal scope', async () => {
    const applied = await apply([row({ cid: 'feed_id', val: null })]);
    expect(applied).toEqual([]);
  });

  it('rejects a links row that reaches outside the feed', async () => {
    const applied = await apply([
      row({ table: 'links', pk: pk(SHARED_NOTE, VICTIM_PRIVATE), cid: 'cl', val: 1 }),
    ]);
    expect(applied).toEqual([]);
  });

  it('accepts a links row wholly inside the feed', async () => {
    const applied = await apply([
      row({ table: 'links', pk: pk(SHARED_NOTE), cid: 'cl', val: 1 }),
    ]);
    expect(applied).toHaveLength(1);
  });

  it('still refuses tables a feed member may never write', async () => {
    const applied = await apply([
      row({ table: 'feeds', cid: 'encryption_key', val: 'stolen' }),
      row({ table: 'user_settings', cid: 'value', val: 'x' }),
      row({ table: 'feed_members', cid: 'role', val: 'admin' }),
    ]);
    expect(applied).toEqual([]);
  });
});

describe('personal changesets are unaffected', () => {
  it('applies rows across the whole personal table set', async () => {
    const { db, applied } = makeDb();
    await applyChanges(db as never, {
      v: 1,
      rows: [
        row({ pk: pk(VICTIM_PRIVATE), cid: 'content', val: 'my own edit' }),
        row({ table: 'user_settings', cid: 'value', val: 'nickname' }),
      ],
    }, { channel: 'personal' });
    expect(applied).toHaveLength(2);
  });
});

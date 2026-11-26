// The receive cursor (`sync_relays.last_event_at`) becomes the `since` of the
// next subscription, so anything it skips past is lost for good. Relays replay
// stored history NEWEST-FIRST, which means the very first event of a backfill
// already carries a near-"now" timestamp. Persisting it right away — what the
// engine used to do — meant a backfill cut short (tab hidden, socket dropped,
// relay event cap) left the cursor beyond older events that never arrived.
//
// These tests pin the fix: during backfill the mark is held in memory, and it
// reaches the DB only once EOSE confirms the relays finished replaying.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import type { Event } from 'nostr-tools/core';
import type { Filter } from 'nostr-tools/filter';
import { encrypt, decrypt } from '../../crypto/cipher';
import { SyncEngine, type SyncCryptoAdapter } from '../../sync/syncEngine';
import { encodeEvent } from '../../sync/eventCodec';
import type { ChangeRow } from '../../sync/types';

interface SubEntry {
  filter: Filter;
  cb: (e: Event) => void;
  handlers: { onEose?: () => void; onClose?: () => void };
}

/** Relay whose EOSE is fired by hand, so a test can act mid-backfill. */
class ManualRelay {
  subs: SubEntry[] = [];

  async publish(_e: Event) { return { accepted: 1, total: 1 }; }

  subscribe(
    filter: Filter,
    cb: (e: Event) => void,
    handlers: { onEose?: () => void; onClose?: () => void } = {},
  ): () => void {
    const entry: SubEntry = { filter, cb, handlers };
    // An older-history page (the engine pages with `until` after EOSE): this
    // relay stores nothing beyond what a test delivers by hand, so it answers
    // with an empty page. Paging itself is covered in backfillPaging.test.ts.
    if (filter.until !== undefined) {
      setTimeout(() => handlers.onEose?.(), 0);
      return () => {};
    }
    this.subs.push(entry);
    return () => { this.subs = this.subs.filter((s) => s !== entry); };
  }

  setRelays(_u: string[]) { /* noop */ }
  getRelays() { return ['wss://fake']; }
  destroy() { /* noop */ }

  /** Push a stored event down every matching subscription. */
  deliver(event: Event): void {
    for (const s of this.subs) {
      const { kinds, authors } = s.filter;
      if (kinds && !kinds.includes(event.kind)) continue;
      if (authors && !authors.includes(event.pubkey)) continue;
      s.cb(event);
    }
  }

  fireEose(): void { for (const s of this.subs) s.handlers.onEose?.(); }
  fireClose(): void { for (const s of this.subs) s.handlers.onClose?.(); }
}

function makeFakeDB(storedEventAt = 0) {
  const exec = vi.fn().mockResolvedValue(undefined);
  const execO = vi.fn(async (sql: string) => {
    if (sql.includes('FROM sync_relays')) {
      return [{ url: 'wss://fake', is_active: 1, last_db_version: 0, last_event_at: storedEventAt, added_at: 0 }];
    }
    return [];
  });
  const execA = vi.fn(async (sql: string) => {
    if (sql.includes('FROM crsql_changes')) return [];
    if (sql.includes('crsql_site_id')) return [[new Uint8Array([1, 2, 3, 4])]];
    if (sql.includes('MIN(last_db_version)')) return [[0]];
    return [];
  });
  return {
    exec,
    execA,
    execO,
    onUpdate: vi.fn(() => () => {}),
    /** Timestamps the engine actually persisted, in order. */
    cursorWrites(): number[] {
      return exec.mock.calls
        .filter(([sql]) => typeof sql === 'string' && sql.includes('SET last_event_at'))
        .map(([, params]) => (params as number[])[0]);
    },
  };
}

const masterKey = new Uint8Array(32).fill(0xAA);
const secretKey = generateSecretKey();

function makeCrypto(): SyncCryptoAdapter {
  return {
    encrypt: (s) => encrypt(s, masterKey),
    decrypt: (s) => decrypt(s, masterKey),
    encryptForFeed: (s) => encrypt(s, masterKey),
    decryptForFeed: (s) => decrypt(s, masterKey),
    nostrPubKey: getPublicKey(secretKey),
    nostrPrivKey: secretKey,
  };
}

/**
 * A personal-channel event carrying one `feeds` row. `feeds` (not `notes`)
 * keeps the apply path off the delete/edit-conflict rescue, which isn't what
 * these tests are about.
 */
function makeIncoming(createdAt: number, feedId: string): Event {
  const row: ChangeRow = {
    table: 'feeds',
    pk: btoa(feedId),
    cid: 'name',
    val: 'enc:whatever',
    col_version: 1,
    db_version: 1,
    site_id: btoa('\x09\x09\x09\x09'),
    cl: 1,
    seq: 0,
  };
  const ev = encodeEvent({
    changeset: { v: 1, rows: [row] },
    channel: 'personal',
    encrypt: (pt) => encrypt(pt, masterKey),
    secretKey,
  });
  return { ...ev, created_at: createdAt };
}

/** Let the engine's apply chain (promise-based) drain. */
// A few turns: after EOSE the engine asks for one (empty) older page before
// it commits the cursor.
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('SyncEngine receive cursor', () => {
  let relay: ManualRelay;
  let db: ReturnType<typeof makeFakeDB>;
  let engine: SyncEngine;

  const boot = async (storedEventAt = 0) => {
    relay = new ManualRelay();
    db = makeFakeDB(storedEventAt);
    engine = new SyncEngine({
      db: db as never,
      crypto: makeCrypto(),
      relayClient: relay as never,
    });
    await engine.start();
    await settle();
  };

  beforeEach(async () => { await boot(); });

  it('does not persist the cursor while history is still replaying', async () => {
    relay.deliver(makeIncoming(5000, 'feed-a'));
    await settle();

    expect(db.cursorWrites()).toEqual([]);
  });

  it('persists the high-water mark once EOSE lands', async () => {
    // Newest-first replay, exactly how a relay sends it.
    relay.deliver(makeIncoming(5000, 'feed-a'));
    relay.deliver(makeIncoming(4000, 'feed-b'));
    await settle();
    expect(db.cursorWrites()).toEqual([]);

    relay.fireEose();
    await settle();

    expect(db.cursorWrites()).toEqual([5000]);
  });

  it('leaves the cursor untouched when the socket drops mid-backfill', async () => {
    relay.deliver(makeIncoming(5000, 'feed-a'));
    await settle();

    // A dropped relay is reported as EOSE'd by nostr-tools; the close veto is
    // what keeps the cursor from jumping past history that never arrived.
    relay.fireClose();
    relay.fireEose();
    await settle();

    expect(db.cursorWrites()).toEqual([]);
  });

  it('persists each event individually once live', async () => {
    relay.fireEose();
    await settle();
    expect(db.cursorWrites()).toEqual([]); // nothing replayed, nothing to save

    relay.deliver(makeIncoming(7000, 'feed-a'));
    await settle();
    relay.deliver(makeIncoming(8000, 'feed-b'));
    await settle();

    expect(db.cursorWrites()).toEqual([7000, 8000]);
  });

  it('re-requests unfinished history after a stop/start cycle', async () => {
    await boot(3000);
    relay.deliver(makeIncoming(9000, 'feed-a'));
    await settle();

    engine.stop();          // backfill never completed
    await engine.start();   // reloads the cursor from the DB
    await settle();

    // since = stored 3000 minus the clock-skew slack — NOT the 9000 that was
    // in flight when we stopped.
    const since = relay.subs[0]?.filter.since;
    expect(since).toBeLessThanOrEqual(3000);
    expect(db.cursorWrites()).toEqual([]);
  });
});

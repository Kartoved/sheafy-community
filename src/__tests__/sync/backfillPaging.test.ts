// A relay caps how many stored events one REQ returns (strfry ships with 500)
// and then sends EOSE as if that were everything. A new device used to believe
// it: on an account with 1854 events it received the newest 500, never the
// oldest — where the feeds rows and their keys live — and every shif showed
// "[Ошибка расшифровки]". These tests run the engine against a relay with a cap
// and pin that the whole history arrives, page by page, before the cursor moves.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import type { Event } from 'nostr-tools/core';
import type { Filter } from 'nostr-tools/filter';
import { encrypt, decrypt } from '../../crypto/cipher';
import { SyncEngine, SyncEvents, type SyncCryptoAdapter } from '../../sync/syncEngine';
import { encodeEvent } from '../../sync/eventCodec';
import type { ChangeRow } from '../../sync/types';

interface Sub {
  filter: Filter;
  cb: (e: Event) => void;
  handlers: { onEose?: () => void; onClose?: () => void };
}

/** Stored history, served newest-first, at most `cap` events per REQ. */
class CappedRelay {
  stored: Event[] = [];
  reqs: Filter[] = [];
  private subs: Sub[] = [];
  /** 1-based REQ number whose socket drops right after replaying. */
  dropOnReq = 0;

  constructor(private cap: number) {}

  async publish(_e: Event) { return { accepted: 1, total: 1 }; }
  setRelays(_u: string[]) { /* noop */ }
  getRelays() { return ['wss://fake']; }
  destroy() { /* noop */ }

  subscribe(filter: Filter, cb: (e: Event) => void, handlers: Sub['handlers'] = {}): () => void {
    this.reqs.push(filter);
    const n = this.reqs.length;
    const entry: Sub = { filter, cb, handlers };
    this.subs.push(entry);
    const page = this.stored
      .filter((e) =>
        (!filter.kinds || filter.kinds.includes(e.kind)) &&
        (!filter.authors || filter.authors.includes(e.pubkey)) &&
        (filter.since === undefined || e.created_at >= filter.since) &&
        (filter.until === undefined || e.created_at <= filter.until))
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, this.cap);
    setTimeout(() => {
      if (!this.subs.includes(entry)) return;
      for (const e of page) entry.cb(e);
      handlers.onEose?.();
      // nostr-tools' order on a dropped socket: EOSE first, then close — synchronously.
      if (n === this.dropOnReq) handlers.onClose?.();
    }, 0);
    return () => { this.subs = this.subs.filter((s) => s !== entry); };
  }
}

const masterKey = new Uint8Array(32).fill(0xBB);
const secretKey = generateSecretKey();
const pubkey = getPublicKey(secretKey);

function makeCrypto(): SyncCryptoAdapter {
  return {
    encrypt: (s) => encrypt(s, masterKey),
    decrypt: (s) => decrypt(s, masterKey),
    encryptForFeed: (s) => encrypt(s, masterKey),
    decryptForFeed: (s) => decrypt(s, masterKey),
    nostrPubKey: pubkey,
    nostrPrivKey: secretKey,
  };
}

/** One personal event carrying one `feeds` row whose value names the event. */
function makeEvent(createdAt: number, tag: string): Event {
  const row: ChangeRow = {
    table: 'feeds', pk: btoa('feed-' + tag), cid: 'name', val: tag,
    col_version: 1, db_version: 1, site_id: btoa('\x09\x09\x09\x09'), cl: 1, seq: 0,
  };
  const ev = encodeEvent({
    changeset: { v: 1, rows: [row] },
    channel: 'personal',
    encrypt: (pt) => encrypt(pt, masterKey),
    secretKey,
  });
  return { ...ev, created_at: createdAt };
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
    if (sql.includes('MIN(last_db_version)')) return [[0]];
    return [];
  });
  return {
    exec, execA, execO,
    onUpdate: vi.fn(() => () => {}),
    /** Distinct events whose row reached crsql_changes. */
    applied(): Set<string> {
      return new Set(exec.mock.calls
        .filter(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO crsql_changes'))
        .map(([, params]) => String((params as unknown[])[3])));
    },
    cursorWrites(): number[] {
      return exec.mock.calls
        .filter(([sql]) => typeof sql === 'string' && sql.includes('SET last_event_at'))
        .map(([, params]) => (params as number[])[0]);
    },
  };
}

/** Pages chain setTimeouts, applies chain promises — give them room to finish. */
async function drain(turns = 300) {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
}

// Small numbers keep event signing fast; the paging logic doesn't care about scale.
const CAP = 50;

let engine: SyncEngine | null = null;
async function boot(relay: CappedRelay, db: ReturnType<typeof makeFakeDB>) {
  engine = new SyncEngine({ db: db as never, crypto: makeCrypto(), relayClient: relay as never });
  await engine.start();
  await drain();
}

afterEach(() => {
  engine?.stop();
  engine = null;
  vi.unstubAllGlobals();
});

describe('SyncEngine backfill paging', { timeout: 20_000 }, () => {
  it('pulls history older than the relay cap — the feeds rows a new device needs', async () => {
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 130; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
    const db = makeFakeDB();

    await boot(relay, db);

    expect(db.applied().size).toBe(130);
    expect(db.applied().has('e0')).toBe(true); // the oldest event
    expect(db.cursorWrites()).toEqual([1129]);
  });

  it('does not lose a crowded second the cap cuts through', async () => {
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 40; i++) relay.stored.push(makeEvent(2000 + i, 'a' + i));
    for (let i = 0; i < 20; i++) relay.stored.push(makeEvent(1999, 'b' + i)); // one second, split by the cap
    for (let i = 0; i < 10; i++) relay.stored.push(makeEvent(1000 + i, 'c' + i));
    const db = makeFakeDB();

    await boot(relay, db);

    expect(db.applied().size).toBe(70);
  });

  it('holds the cursor when a page’s socket drops — EOSE then close, as nostr-tools reports it', async () => {
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 130; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
    relay.dropOnReq = 2; // the first older page
    const db = makeFakeDB();

    await boot(relay, db);

    expect(db.cursorWrites()).toEqual([]);
  });

  it('holds the cursor when the live replay itself drops', async () => {
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 30; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
    relay.dropOnReq = 1;
    const db = makeFakeDB();

    await boot(relay, db);

    expect(db.cursorWrites()).toEqual([]);
  });

  it('re-reads the whole history once on a device whose cursor already skipped it', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 130; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
    // Synced before paging existed: got the newest 500, cursor at the newest.
    const db = makeFakeDB(1129);

    await boot(relay, db);

    expect(relay.reqs[0].since).toBe(0);
    expect(db.applied().size).toBe(130);
    expect(storage.getItem('sn_history_paged_v1')).toBe('1');

    // Next start trusts the cursor again.
    engine!.stop();
    const relay2 = new CappedRelay(CAP);
    await boot(relay2, makeFakeDB(1129));
    expect(relay2.reqs[0].since).toBeGreaterThan(0);
  });

  it('does not mark the history repaired when the repair pass failed', async () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const relay = new CappedRelay(CAP);
    for (let i = 0; i < 130; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
    relay.dropOnReq = 2;

    await boot(relay, makeFakeDB(1129));

    expect(storage.getItem('sn_history_paged_v1')).toBeNull();
  });

  it('coalesces UI refreshes while history streams in', async () => {
    let refreshes = 0;
    const onSync = () => { refreshes++; };
    SyncEvents.addEventListener('sync', onSync);
    try {
      const relay = new CappedRelay(CAP);
      for (let i = 0; i < 130; i++) relay.stored.push(makeEvent(1000 + i, 'e' + i));
      await boot(relay, makeFakeDB());
    } finally {
      SyncEvents.removeEventListener('sync', onSync);
    }
    expect(refreshes).toBeGreaterThan(0);
    expect(refreshes).toBeLessThan(10);
  });
});

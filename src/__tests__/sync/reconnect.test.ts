import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import type { Event as NostrEvent } from 'nostr-tools/core';
import type { Filter } from 'nostr-tools/filter';
import { encrypt, decrypt } from '../../crypto/cipher';
import { encodeEvent } from '../../sync/eventCodec';
import { SyncEngine } from '../../sync/syncEngine';

type Subscription = {
  filter: Filter;
  event: (event: NostrEvent) => void;
  handlers: { onEose?: () => void; onClose?: () => void };
};

class DisconnectableRelay {
  requests: Subscription[] = [];
  active = new Set<Subscription>();
  failConnect = false;

  setRelays(_urls: string[]) {}
  getRelays() { return ['wss://fake']; }
  async publish(_event: NostrEvent) { return { accepted: 1, total: 1 }; }

  subscribe(filter: Filter, event: Subscription['event'], handlers: Subscription['handlers'] = {}) {
    const sub = { filter, event, handlers };
    this.requests.push(sub);
    this.active.add(sub);
    if (filter.until !== undefined) {
      queueMicrotask(() => handlers.onEose?.());
    } else if (this.failConnect) {
      queueMicrotask(() => this.close(sub));
    }
    return () => {
      if (this.active.delete(sub)) handlers.onClose?.();
    };
  }

  private close(sub: Subscription) {
    if (!this.active.delete(sub)) return;
    // nostr-tools reports EOSE immediately before a transport-close callback.
    sub.handlers.onEose?.();
    sub.handlers.onClose?.();
  }

  drop() { for (const sub of [...this.active]) this.close(sub); }
  eose() { for (const sub of this.active) sub.handlers.onEose?.(); }
  deliver(event: NostrEvent) { for (const sub of this.active) sub.event(event); }
}

const master = new Uint8Array(32).fill(0x42);
const secret = generateSecretKey();
const crypto = {
  encrypt: (value: string) => encrypt(value, master),
  decrypt: (value: string) => decrypt(value, master),
  encryptForFeed: (value: string) => encrypt(value, master),
  decryptForFeed: (value: string) => decrypt(value, master),
  nostrPubKey: getPublicKey(secret),
  nostrPrivKey: secret,
};

function incoming(createdAt: number) {
  const event = encodeEvent({
    changeset: {
      v: 1,
      rows: [{
        table: 'feeds', pk: btoa('feed-recovered'), cid: 'name',
        val: 'received after reconnect', col_version: 1, db_version: 1,
        site_id: btoa('peer'), cl: 1, seq: 0,
      }],
    },
    channel: 'personal',
    encrypt: crypto.encrypt,
    secretKey: secret,
  });
  return { ...event, created_at: createdAt };
}

function fakeDB() {
  return {
    exec: vi.fn().mockResolvedValue(undefined),
    execO: vi.fn(async (sql: string) => sql.includes('FROM sync_relays')
      ? [{ url: 'wss://fake', is_active: 1, last_db_version: 0, last_event_at: 3000 }]
      : []),
    execA: vi.fn(async (sql: string) => sql.includes('MIN(last_db_version)') ? [[0]] : []),
    onUpdate: vi.fn(() => () => {}),
  };
}

describe('SyncEngine reconnect after transport loss', () => {
  let relay: DisconnectableRelay;
  let db: ReturnType<typeof fakeDB>;
  let engine: SyncEngine;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', { getItem: () => '1', setItem: () => {} });
    relay = new DisconnectableRelay();
    db = fakeDB();
    engine = new SyncEngine({ db: db as never, crypto, relayClient: relay as never });
    await engine.start();
    await vi.advanceTimersByTimeAsync(0);
  });

  afterEach(() => {
    engine.stop();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('reopens the subscription and applies events after a transport disconnect', async () => {
    relay.eose();
    await vi.advanceTimersByTimeAsync(0);
    relay.drop();
    await vi.advanceTimersByTimeAsync(3000);

    expect(relay.requests).toHaveLength(2);
    relay.deliver(incoming(5000));
    await vi.advanceTimersByTimeAsync(0);
    expect(db.exec.mock.calls.some(([sql]) => String(sql).includes('INSERT INTO crsql_changes'))).toBe(true);
  });

  it('replays from the committed cursor after a drop during newest-first backfill', async () => {
    relay.deliver(incoming(9000));
    await vi.advanceTimersByTimeAsync(0);
    relay.drop();
    await vi.advanceTimersByTimeAsync(3000);

    expect(relay.requests[relay.requests.length - 1]?.filter.since).toBe(2400);
    expect(db.exec.mock.calls.filter(([sql]) => String(sql).includes('SET last_event_at'))).toEqual([]);
  });

  it('backs off instead of spinning when the relay stays unavailable', async () => {
    relay.failConnect = true;
    relay.drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.requests.length).toBeGreaterThanOrEqual(3);
    expect(relay.requests.length).toBeLessThan(8);
  });

  it('does not reconnect after the engine is stopped', async () => {
    relay.drop();
    engine.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.requests).toHaveLength(1);
  });

  it('does not mistake intentional subscription replacement for a network failure', async () => {
    await engine.refreshRelays();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.requests).toHaveLength(2);
  });

  it('a manual refresh cannot leave a stale timer that suppresses the next recovery', async () => {
    relay.drop();
    await engine.refreshRelays();
    relay.eose();
    await vi.advanceTimersByTimeAsync(0);
    relay.drop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(relay.requests).toHaveLength(3);
  });
});


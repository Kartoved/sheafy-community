// Top-level sync orchestrator.
export { SyncEvents } from './events';
import { SyncEvents, BACKFILL_DONE } from './events';
//
// Lifecycle:
//   const engine = new SyncEngine({ db, crypto, relayClient });
//   await engine.start();
//   ...
//   engine.stop();
//
// On start:
//   - load relay list from sync_relays
//   - configure relayClient
//   - subscribe to (a) own pubkey personal events, (b) per-feed events for any
//     shared feed we hold
//   - hook db.onUpdate to capture+publish local changes (debounced)
//
// MVP routing: ALL captured changes are published via the personal channel
// (master-key encrypted, addressed to our own pubkey). This covers cross-device
// sync — the primary use case. Per-feed publishing for shared collaboration
// requires decoding CR-SQLite's pk blob format to look up which feed a note
// belongs to; that's a follow-up. The receive path already handles per-feed
// events from collaborators that DO publish them, so collaboration is unblocked
// as soon as either side ships per-feed publishing.

import type { DB } from '@vlcn.io/crsqlite-wasm';
import type { Event } from 'nostr-tools/core';
import type { Filter } from 'nostr-tools/filter';
import type { RelayState } from './types';
import { captureChanges, applyChanges } from './changeset';
import { encodeEvent, decodeEvent, type KeyResolver } from './eventCodec';
import { makePkFeedResolver } from './pkRouting';
import { RelayClient } from './relayClient';
import { SYNC_EVENT_KIND } from './types';

export interface SyncCryptoAdapter {
  encrypt: (plaintext: string) => string;
  decrypt: (ciphertext: string) => string;
  encryptForFeed: (plaintext: string, feedId: string) => string;
  /** Decrypt with a specific feed's FEK. May fall back to master key. */
  decryptForFeed: (ciphertext: string, feedId: string) => string;
  nostrPubKey: string;
  nostrPrivKey: Uint8Array;
}

export interface SyncEngineOptions {
  db: DB;
  crypto: SyncCryptoAdapter;
  relayClient: RelayClient;
  /** Debounce window for batching local changes (ms). Default 1500. */
  batchWindowMs?: number;
  /** Maximum number of recently-seen event ids to remember. */
  seenCacheLimit?: number;
}

const DEFAULT_BATCH_MS = 300;
// Slack subtracted from the persisted receive cursor when re-subscribing, to
// absorb clock skew between devices (peers stamp their own created_at).
const CLOCK_SKEW_BUFFER_SEC = 10 * 60;
const DEFAULT_SEEN_LIMIT = 1024;

// Keep each published changeset well under typical relay event-size limits
// (many public relays cap event JSON around 64–128 KB). We budget the
// *plaintext* changeset; encryption + base64 inflate it, so stay conservative.
const MAX_CHANGESET_BYTES = 32 * 1024;
// Backoff for re-publishing when relays reject/drop events (e.g. rate-limited).
const RETRY_BASE_MS = 3_000;
const RETRY_MAX_MS = 60_000;
// Re-subscribe from the persisted receive cursor after a transport disconnect.
const RECONNECT_BASE_MS = 3_000;
const RECONNECT_MAX_MS = 60_000;

// Backfill paging. A relay caps how many stored events one REQ returns (strfry:
// 500 by default) and still sends EOSE, so EOSE means "that's all you get", not
// "that's all there is". A new device used to stop there: it got the newest 500
// of 1854 events, never the oldest ones — which hold the feeds rows and their
// keys — and showed "[Ошибка расшифровки]" on every shif. See backfillOlder().
const PAGE_TIMEOUT_MS = 30_000;
/** A guard against a misbehaving relay, not a tuning knob: 1000 × 500 events. */
const MAX_BACKFILL_PAGES = 1000;
/** Coalescing window for UI refreshes while history streams in. */
const BACKFILL_NOTIFY_MS = 250;
/**
 * Set once this device has completed a paged backfill of its whole history.
 * Devices that synced before paging existed may have advanced their cursor past
 * history the relay never sent them; without the flag they re-read everything
 * once (re-applying is idempotent — CR-SQLite keeps the higher column version).
 */
const FULL_HISTORY_FLAG = 'sn_history_paged_v1';

function hasFullHistory(): boolean {
  try { return typeof localStorage === 'undefined' || localStorage.getItem(FULL_HISTORY_FLAG) === '1'; }
  catch { return true; }
}
function markFullHistory(): void {
  try { localStorage.setItem(FULL_HISTORY_FLAG, '1'); } catch { /* private mode — repeat next start */ }
}

/** Split changeset rows into chunks whose serialized size stays under `maxBytes`. */
function chunkRows<T>(rows: T[], maxBytes: number): T[][] {
  if (!rows.length) return [];
  const chunks: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const row of rows) {
    const rowSize = JSON.stringify(row).length + 1;
    if (current.length && size + rowSize > maxBytes) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(row);
    size += rowSize;
  }
  if (current.length) chunks.push(current);
  return chunks;
}

export class SyncEngine {
  private db: DB;
  private crypto: SyncCryptoAdapter;
  private relay: RelayClient;
  private batchWindowMs: number;
  private seenCacheLimit: number;

  private started = false;
  private cleanupOnUpdate: (() => void) | null = null;
  private cleanupSubs: Array<() => void> = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInFlight = false;
  private flushRequestedDuringPush = false;
  /** Backoff timer + current delay for re-publishing after relay rejection. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelayMs = RECONNECT_BASE_MS;
  /** Promise of the currently-running flush (if any). Lets flushNow() wait on it. */
  private inFlightFlush: Promise<void> | null = null;

  /** Highest local db_version we've already pushed. */
  private lastPushedVersion = 0;
  /** Recently-seen event ids — both ones we published and ones we received. */
  private seenEventIds = new Set<string>();
  /** feedId -> isShared (cached so routing decisions are sync). */
  private sharedFeedIds = new Set<string>();
  /** Unix timestamp of the most-recently processed incoming event (persisted in sync_relays). */
  private lastReceivedAt = 0;
  /**
   * Receive-cursor state. Relays replay stored history newest-first, so the
   * first event of a backfill already carries a near-"now" timestamp.
   * Persisting it immediately (as we used to) meant that if the stream was cut
   * short — tab hidden, socket dropped, relay event cap — the next
   * subscription's `since` had already jumped past every older event that never
   * arrived, losing them permanently.
   *
   * So during backfill we only accumulate the high-water mark in memory, and
   * persist it once EOSE says the relays are done replaying. After EOSE we're
   * live: events arrive in order, and each one persists its own timestamp.
   */
  private historyComplete = false;
  private pendingReceivedAt = 0;
  /** An apply failed during backfill — don't persist the cursor past it. */
  private backfillHadFailure = false;
  /** Bumped by every (re)subscribe so stale EOSE callbacks are ignored. */
  private subGeneration = 0;
  /** Read the whole history this session regardless of the cursor (see FULL_HISTORY_FLAG). */
  private repairHistory = false;
  private syncNotifyTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Serializes DB-mutating apply work. Incoming relay events fire their
   * handlers concurrently; `applyChanges` opens a transaction (`BEGIN`) with
   * `await`s inside, so two overlapping applies on the single WASM connection
   * would nest BEGINs ("cannot start a transaction within a transaction") and
   * the loser's ROLLBACK would abort the winner's transaction. This chain
   * forces applies to run strictly one at a time.
   */
  private applyChain: Promise<void> = Promise.resolve();

  constructor(opts: SyncEngineOptions) {
    this.db = opts.db;
    this.crypto = opts.crypto;
    this.relay = opts.relayClient;
    this.batchWindowMs = opts.batchWindowMs ?? DEFAULT_BATCH_MS;
    this.seenCacheLimit = opts.seenCacheLimit ?? DEFAULT_SEEN_LIMIT;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    await this.loadRelays();
    await this.loadFeeds();
    this.repairHistory = !hasFullHistory();
    this.lastPushedVersion = await this.computeStartingVersion();
    console.log('[sync] start — relays:', this.relay.getRelays(), '| starting from db_version:', this.lastPushedVersion);

    this.subscribeAll();

    this.cleanupOnUpdate = this.db.onUpdate((_type, _dbName, tblName) => {
      if (tblName === 'sync_relays') return; // device-local
      this.scheduleFlush();
    });

    // Catch up on anything that piled up while sync was off
    this.scheduleFlush(/* immediate */ true);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.clearReconnectTimer();
    this.reconnectDelayMs = RECONNECT_BASE_MS;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.syncNotifyTimer) {
      clearTimeout(this.syncNotifyTimer);
      this.syncNotifyTimer = null;
    }
    this.cleanupOnUpdate?.();
    this.cleanupOnUpdate = null;
    for (const c of this.cleanupSubs) c();
    this.cleanupSubs = [];
    // Deliberately drop any un-committed backfill high-water mark: whatever
    // history hadn't finished replaying must be re-requested on next start.
    this.historyComplete = false;
    this.pendingReceivedAt = 0;
    this.backfillHadFailure = false;
    this.subGeneration++;
  }

  /** Re-read relay list & feeds from DB and reconnect. */
  async refreshRelays(): Promise<void> {
    await this.loadRelays();
    await this.loadFeeds();
    if (!this.started) return;
    this.clearReconnectTimer();
    // Intentional unsubscribe callbacks must not schedule recovery.
    this.subGeneration++;
    for (const c of this.cleanupSubs) c();
    this.cleanupSubs = [];
    this.subscribeAll();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private scheduleReconnect(generation: number): void {
    if (!this.started || generation !== this.subGeneration || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(delay * 2, RECONNECT_MAX_MS);
    console.warn('[sync] relay subscription closed; reconnecting in', delay, 'ms');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.started || generation !== this.subGeneration) return;
      // Re-open the complete filter from its committed cursor. Enabling the
      // pool's automatic reconnect instead would advance since to the newest
      // event seen, which can skip older history after an interrupted replay.
      void this.refreshRelays().catch((err) => {
        console.warn('[sync] reconnect failed', err);
        this.scheduleReconnect(this.subGeneration);
      });
    }, delay);
  }

  // ─── Internals ────────────────────────────────────────────────────────

  /** Queue `fn` to run after all previously-queued apply work, one at a time. */
  private enqueueApply(fn: () => Promise<void>): Promise<void> {
    const run = this.applyChain.then(fn, fn);
    // Keep the chain alive even if a step throws, so one bad event doesn't
    // wedge all later events.
    this.applyChain = run.then(() => {}, () => {});
    return run;
  }

  private async loadRelays(): Promise<void> {
    const rows = (await this.db.execO(
      `SELECT url, is_active, last_db_version, last_event_at, added_at
       FROM sync_relays WHERE is_active = 1`,
    )) as RelayState[];
    this.relay.setRelays(rows.map((r) => r.url));
    // Use the minimum last_event_at across active relays as the subscription
    // cursor — ensures we don't miss events that one relay has but another hasn't.
    const minAt = rows.reduce((m, r) => Math.min(m, r.last_event_at ?? 0), Infinity);
    this.lastReceivedAt = isFinite(minAt) ? minAt : 0;
  }

  private async loadFeeds(): Promise<void> {
    const rows = (await this.db.execO(
      `SELECT id, is_shared FROM feeds`,
    )) as Array<{ id: string; is_shared: number }>;
    this.sharedFeedIds.clear();
    for (const r of rows) {
      if (r.is_shared === 1) this.sharedFeedIds.add(r.id);
    }
  }

  private async computeStartingVersion(): Promise<number> {
    // Use the stored cursor so existing notes get published on first sync (cursor = 0).
    // On subsequent starts the cursor reflects what was already pushed, so no re-publish.
    const rows = (await this.db.execA(
      `SELECT MIN(last_db_version) FROM sync_relays WHERE is_active = 1`,
    )) as Array<[number | bigint | null]>;
    const min = rows[0]?.[0];
    if (min === null || min === undefined) {
      // If we have no relays, we should probably start from 0 for the future when we DO have one
      return 0;
    }
    return typeof min === 'bigint' ? Number(min) : Number(min);
  }

  private subscribeAll(): void {
    // On first sync lastReceivedAt=0 → since=0 (full history).
    // On restart after a session, lastReceivedAt is loaded from DB → only
    // recent events are fetched, making tab-switch reconnect near-instant.
    // The skew buffer covers clocks that disagree between devices — peers stamp
    // created_at themselves, so a peer running a few minutes behind would fall
    // below a tight cursor and be skipped. Re-delivered events are idempotent
    // (CR-SQLite merges by column version), so the buffer is nearly free.
    const since = this.repairHistory || this.lastReceivedAt <= 0
      ? 0
      : Math.max(0, this.lastReceivedAt - CLOCK_SKEW_BUFFER_SEC);

    this.historyComplete = false;
    this.pendingReceivedAt = 0;
    this.backfillHadFailure = false;
    const generation = ++this.subGeneration;

    const bases: Filter[] = [{ kinds: [SYNC_EVENT_KIND], authors: [this.crypto.nostrPubKey] }];
    const sharedIds = Array.from(this.sharedFeedIds);
    if (sharedIds.length) bases.push({ kinds: [SYNC_EVENT_KIND], '#t': sharedIds });

    // Every subscription must finish replaying — its live REQ up to EOSE, then
    // the older pages — before the cursor is trusted. A closed socket vetoes:
    // a relay that dropped mid-replay has NOT delivered its history.
    let pending = bases.length;
    let aborted = false;
    const finished = (ok: boolean) => {
      if (!ok) aborted = true;
      if (aborted || generation !== this.subGeneration) return;
      if (--pending > 0) return;
      this.commitBackfillCursor(generation);
    };

    for (const base of bases) {
      // The live REQ returns the newest events since the cursor — as many as the
      // relay's cap allows. Remember what it brought, so paging knows where to
      // continue and can drop the overlap at the boundary second.
      const replayed = new Set<string>();
      let oldest = Infinity;
      let eosed = false;
      const unsub = this.relay.subscribe(
        { ...base, since },
        (event) => {
          if (!eosed) {
            replayed.add(event.id);
            if (event.created_at < oldest) oldest = event.created_at;
          }
          void this.handleIncoming(event);
        },
        {
          // nostr-tools fires oneose *before* onclose when a socket drops (its
          // handleClose marks the relay EOSE'd first, synchronously). Wait a
          // microtask so a close that comes with this EOSE gets to veto it.
          onEose: () => {
            if (eosed) return;
            eosed = true;
            queueMicrotask(() => {
              if (aborted || generation !== this.subGeneration) return;
              void this.backfillOlder(base, since, replayed, oldest, generation).then(finished);
            });
          },
          onClose: () => {
            aborted = true;
            this.scheduleReconnect(generation);
          },
        },
      );
      this.cleanupSubs.push(unsub);
    }
  }

  /**
   * Page backwards from the oldest event the live REQ returned, down to `since`.
   * `until` is inclusive, so each page re-sends its boundary second; those are
   * dropped by id. A page of nothing new means everything at or after `until` is
   * here: step one second past it. An empty page means history is exhausted.
   * Returns false if a page failed — then the cursor must not move.
   *
   * Events sharing one second beyond the relay's cap can still be missed; a
   * second holds a handful of our events, not hundreds.
   */
  private async backfillOlder(
    base: Filter,
    since: number,
    seen: Set<string>,
    oldest: number,
    generation: number,
  ): Promise<boolean> {
    if (!seen.size) return true; // nothing at all since the cursor
    let until = oldest;
    for (let page = 0; page < MAX_BACKFILL_PAGES; page++) {
      if (generation !== this.subGeneration) return false;
      const events = await this.fetchPage({ ...base, since, until });
      if (!events) return false;
      if (!events.length) return true;
      let fresh = 0;
      let pageOldest = until;
      for (const ev of events) {
        if (ev.created_at < pageOldest) pageOldest = ev.created_at;
        if (seen.has(ev.id)) continue;
        seen.add(ev.id);
        fresh++;
        void this.handleIncoming(ev);
      }
      if (fresh > 0) {
        until = pageOldest;
      } else {
        if (until - 1 < since) return true;
        until -= 1;
      }
    }
    console.warn('[sync] backfill stopped after', MAX_BACKFILL_PAGES, 'pages — holding the receive cursor');
    return false;
  }

  /** One stored-history REQ: everything up to its EOSE, or null if it failed. */
  private fetchPage(filter: Filter): Promise<Event[] | null> {
    return new Promise((resolve) => {
      const events: Event[] = [];
      let settled = false;
      let closed = false;
      let unsub: () => void = () => {};
      const finish = (result: Event[] | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), PAGE_TIMEOUT_MS);
      unsub = this.relay.subscribe(filter, (ev) => { events.push(ev); }, {
        // Same EOSE-before-close ordering as in subscribeAll.
        onEose: () => queueMicrotask(() => finish(closed ? null : events)),
        onClose: () => { closed = true; finish(null); },
      });
      if (settled) unsub();
    });
  }

  /**
   * Tell the UI rows landed. Live events notify at once; during backfill
   * thousands can stream in and every listener refetches on 'sync', so they are
   * coalesced into one notification per window.
   */
  private notifySync(): void {
    if (this.historyComplete) {
      SyncEvents.dispatchEvent(new Event('sync'));
      return;
    }
    if (this.syncNotifyTimer) return;
    this.syncNotifyTimer = setTimeout(() => {
      this.syncNotifyTimer = null;
      SyncEvents.dispatchEvent(new Event('sync'));
    }, BACKFILL_NOTIFY_MS);
  }

  /**
   * Backfill finished: persist the high-water mark we accumulated, then switch
   * to live mode where each event persists its own timestamp. Runs through the
   * apply chain so it lands after every already-queued apply — otherwise the
   * cursor could advance past rows still waiting to be written.
   */
  private commitBackfillCursor(generation: number): void {
    void this.enqueueApply(async () => {
      if (generation !== this.subGeneration) return;
      this.reconnectDelayMs = RECONNECT_BASE_MS;
      this.historyComplete = true;
      // Every replayed row is committed by now (we run behind them in the chain).
      SyncEvents.dispatchEvent(new Event('sync'));
      SyncEvents.dispatchEvent(new Event(BACKFILL_DONE));
      if (this.backfillHadFailure) {
        console.warn('[sync] backfill done but an apply failed — holding receive cursor at', this.lastReceivedAt);
        return;
      }
      if (this.repairHistory) {
        this.repairHistory = false;
        markFullHistory();
      }
      if (this.pendingReceivedAt <= this.lastReceivedAt) {
        console.log('[sync] backfill done — receive cursor unchanged at', this.lastReceivedAt);
        return;
      }
      try {
        await this.persistReceivedAt(this.pendingReceivedAt);
        console.log('[sync] backfill done — receive cursor advanced to', this.pendingReceivedAt);
      } catch (err) {
        console.error('[sync] failed to persist receive cursor', err);
      }
    });
  }

  /** Write the receive cursor to sync_relays (monotonic) and mirror it in memory. */
  private async persistReceivedAt(createdAt: number): Promise<void> {
    await this.db.exec(
      `UPDATE sync_relays SET last_event_at = MAX(last_event_at, ?) WHERE is_active = 1`,
      [createdAt],
    );
    if (createdAt > this.lastReceivedAt) this.lastReceivedAt = createdAt;
  }

  private scheduleFlush(immediate = false): void {
    if (this.flushInFlight) {
      this.flushRequestedDuringPush = true;
      return;
    }
    if (this.flushTimer) clearTimeout(this.flushTimer);
    const delay = immediate ? 0 : this.batchWindowMs;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, delay);
  }

  private async flush(): Promise<void> {
    if (this.flushInFlight) return;
    this.flushInFlight = true;
    this.inFlightFlush = (async () => {
      try { await this._doFlush(); }
      catch (err) { console.error('[sync] flush failed', err); }
    })();
    try {
      await this.inFlightFlush;
    } finally {
      this.flushInFlight = false;
      this.inFlightFlush = null;
      if (this.flushRequestedDuringPush) {
        this.flushRequestedDuringPush = false;
        this.scheduleFlush();
      }
    }
  }

  /**
   * Force an immediate flush and wait for publish completion.
   * Unlike `flush()`, this propagates errors to the caller — useful for
   * "must sync before destructive local op" sequences (e.g. hard delete).
   */
  public async flushNow(): Promise<void> {
    if (!this.started) throw new Error('[sync] flushNow called before start()');
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    // If a flush is already running (which swallows errors), wait for it to
    // settle. Then run a fresh pass so any changes that arrived during it are
    // captured, and this pass propagates errors.
    if (this.inFlightFlush) {
      try { await this.inFlightFlush; } catch { /* previous pass logged already */ }
    }
    this.flushInFlight = true;
    try {
      await this._doFlush();
    } finally {
      this.flushInFlight = false;
      if (this.flushRequestedDuringPush) {
        this.flushRequestedDuringPush = false;
        this.scheduleFlush();
      }
    }
  }

  private async _doFlush(): Promise<void> {
    {
      const { changeset, newVersion } = await captureChanges(this.db, this.lastPushedVersion);
      if (!changeset.rows.length) return;

      console.log('[sync] capturing', changeset.rows.length, 'rows, new db_version:', newVersion);

      // We need to route changes either to 'personal' (master key) or 'feed' (FEK).
      // Find feed_id for each note by full-text searching the binary PK blob.
      const rowsDb = await this.db.execO(`SELECT id, feed_id FROM notes`);
      const notesMap = new Map<string, string>();
      for (const r of rowsDb as any[]) {
        if (r.feed_id) notesMap.set(r.id, r.feed_id);
      }

      // Resolves a row's feed, or null when ambiguous — see pkRouting.ts.
      const getFeedId = makePkFeedResolver(notesMap);

      const personalRows: typeof changeset.rows = [];
      const feedGroups = new Map<string, typeof changeset.rows>();

      for (const row of changeset.rows) {
        let feedId: string | null = null;
        if (row.table === 'notes') {
          feedId = getFeedId(row.pk);
          // If the cid itself is feed_id and val is string, it might be the initial creation
          if (!feedId && row.cid === 'feed_id' && typeof row.val === 'string' && row.val.startsWith('feed-')) {
            feedId = row.val;
          }
        } else if (row.table === 'feeds') {
          // The PK for feeds table is feed_id itself
          const bin = atob(row.pk);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const text = new TextDecoder().decode(bytes);
          
          const match = text.match(/feed-[\w-]+/);
          if (match) feedId = match[0];
          else if (row.cid === 'id' && typeof row.val === 'string' && row.val.startsWith('feed-')) {
            feedId = row.val;
          }
        }
        
        // Ensure we actually treat this feed as shared!
        // But ONLY 'notes' and 'links' (feed data) should go to the shared channel!
        // 'feeds' table is encrypted with Master Key and is personal.
        if (feedId && this.sharedFeedIds.has(feedId) && row.table !== 'feeds') {
          let rows = feedGroups.get(feedId);
          if (!rows) { rows = []; feedGroups.set(feedId, rows); }
          rows.push(row);
        } else {
          personalRows.push(row);
        }
      }

      // Build events, chunking each channel so a single event never exceeds
      // relay size limits (a full re-publish or a large burst would otherwise
      // produce one oversized event that relays reject).
      const events: Event[] = [];
      for (const chunk of chunkRows(personalRows, MAX_CHANGESET_BYTES)) {
        events.push(encodeEvent({
          changeset: { v: changeset.v, rows: chunk },
          channel: 'personal',
          encrypt: this.crypto.encrypt,
          secretKey: this.crypto.nostrPrivKey,
        }));
      }
      for (const [feedId, rows] of feedGroups.entries()) {
        for (const chunk of chunkRows(rows, MAX_CHANGESET_BYTES)) {
          events.push(encodeEvent({
            changeset: { v: changeset.v, rows: chunk },
            channel: 'feed',
            feedId,
            encrypt: (pt) => this.crypto.encryptForFeed(pt, feedId),
            secretKey: this.crypto.nostrPrivKey,
          }));
        }
      }

      // Publish sequentially (gentler on rate-limited relays) and track whether
      // every event reached at least one relay.
      let allAccepted = true;
      for (const ev of events) {
        this.markSeen(ev.id);
        const { accepted } = await this.relay.publish(ev);
        if (accepted === 0) allAccepted = false;
      }

      if (!allAccepted) {
        // At least one event was rejected/dropped by every relay (commonly a
        // rate-limit). Do NOT advance the cursor — otherwise those rows would
        // be skipped forever. Hold the cursor and retry the whole window with
        // exponential backoff.
        this.retryDelayMs = Math.min(this.retryDelayMs ? this.retryDelayMs * 2 : RETRY_BASE_MS, RETRY_MAX_MS);
        console.warn(`[sync] some events not accepted by any relay — holding cursor at ${this.lastPushedVersion}, retry in ${this.retryDelayMs}ms`);
        this.scheduleRetry();
        return;
      }

      console.log('[sync] published', events.length, 'event(s)');
      this.retryDelayMs = 0;

      this.lastPushedVersion = newVersion;
      await this.db.exec(
        `UPDATE sync_relays SET last_db_version = ? WHERE is_active = 1`,
        [newVersion],
      );
    }
  }

  /** Re-publish with exponential backoff after a relay rejection. */
  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.scheduleFlush(/* immediate */ true);
    }, this.retryDelayMs);
  }

  /**
   * Reset the push cursor and re-publish ALL local changes. Recovers notes that
   * a prior rejected/rate-limited publish skipped past (the cursor had already
   * advanced beyond them, so normal flushing won't retry them). Run this on the
   * device that HOLDS the missing notes; the peer picks them up on receive.
   */
  public async republishAll(): Promise<void> {
    if (!this.started) throw new Error('[sync] republishAll called before start()');
    this.lastPushedVersion = 0;
    await this.db.exec(`UPDATE sync_relays SET last_db_version = 0 WHERE is_active = 1`);
    await this.flushNow();
  }

  private async handleIncoming(event: Event): Promise<void> {
    if (this.seenEventIds.has(event.id)) return;
    this.markSeen(event.id);

    const resolver: KeyResolver = (channel, feedId) => {
      if (channel === 'personal') {
        // Only accept personal events from ourselves
        if (event.pubkey !== this.crypto.nostrPubKey) return null;
        return this.crypto.decrypt;
      }
      if (channel === 'feed' && feedId) {
        return (ct: string) => this.crypto.decryptForFeed(ct, feedId);
      }
      return null;
    };

    const decoded = decodeEvent(event, resolver);
    if (!decoded) {
      console.warn('[sync] could not decode event', event.id.slice(0, 12), '— wrong key or channel?');
      return;
    }

    console.log('[sync] applying', decoded.changeset.rows.length, 'rows from event', event.id.slice(0, 12));
    // Run through the apply chain so concurrent incoming events can't open
    // nested transactions on the single WASM connection.
    await this.enqueueApply(async () => {
      try {
        await applyChanges(this.db, decoded.changeset, { channel: decoded.channel, feedId: decoded.feedId });
        // A delete wins over an edit made elsewhere: is_deleted is just another
        // LWW column. There used to be an "edit beats delete" rescue here; it
        // compared per-column col_version counters (meaningless across columns)
        // and looked notes up by the clock's internal `key` instead of their id,
        // so it never fired. Doing it right needs a delete timestamp.
        if (this.historyComplete) {
          // Live: events arrive in order, so this event's timestamp is a safe
          // cursor the moment its rows are committed.
          await this.persistReceivedAt(event.created_at);
        } else {
          // Backfill: hold the mark in memory until EOSE (see field docs above).
          if (event.created_at > this.pendingReceivedAt) this.pendingReceivedAt = event.created_at;
        }
        // Hack to guarantee onUpdate triggers if MAX didn't change the value:
        await this.db.exec(`UPDATE sync_relays SET added_at = added_at WHERE is_active = 1`);

        // Foolproof UI refresh by emitting standard JS event
        this.notifySync();
      } catch (err) {
        console.error('[sync] applyChanges failed', err);
        // Un-see it so a re-delivery this session gets another shot, and hold
        // the backfill cursor back from rows that never landed.
        this.seenEventIds.delete(event.id);
        if (!this.historyComplete) this.backfillHadFailure = true;
      }
    });
  }

  public async resyncFeed(feedId: string): Promise<void> {
    if (!this.started) return;

    // If sharedFeedIds doesn't yet contain this feed, reload feeds first
    if (!this.sharedFeedIds.has(feedId)) {
      await this.loadFeeds();
      if (!this.sharedFeedIds.has(feedId)) {
        console.warn(`[sync] resyncFeed: feed ${feedId} is not shared, skipping`);
        return;
      }
    }

    try {
      const { changeset } = await captureChanges(this.db, -1); // -1 fetches everything
      console.log(`[sync] resyncFeed: captured ${changeset.rows.length} total rows`);

      const rowsDb = await this.db.execO(`SELECT id, feed_id FROM notes`);
      const notesMap = new Map<string, string>();
      for (const r of rowsDb as any[]) if ((r as any).feed_id) notesMap.set((r as any).id, (r as any).feed_id);

      const getFeedId = makePkFeedResolver(notesMap);

      // A links row names two notes; getFeedId returns null unless BOTH sit in
      // this feed, so a cross-feed backlink is never published to either side.
      const feedRows = changeset.rows.filter(row => {
        if (row.table === 'notes' || row.table === 'links') return getFeedId(row.pk) === feedId;
        return false;
      });

      console.log(`[sync] resyncFeed: ${feedRows.length} rows belong to feed ${feedId}`);
      if (feedRows.length === 0) {
        console.log('[sync] resyncFeed: nothing to publish (no local notes in this feed)');
        return;
      }

      // Split into chunks of 200 rows to stay under relay size limits
      const CHUNK = 200;
      for (let i = 0; i < feedRows.length; i += CHUNK) {
        const chunk = feedRows.slice(i, i + CHUNK);
        const ev = encodeEvent({
          changeset: { v: changeset.v, rows: chunk },
          channel: 'feed',
          feedId,
          encrypt: (pt) => this.crypto.encryptForFeed(pt, feedId),
          secretKey: this.crypto.nostrPrivKey,
        });
        this.markSeen(ev.id);
        await this.relay.publish(ev);
        console.log(`[sync] resync published chunk ${Math.floor(i / CHUNK) + 1} (${chunk.length} rows) for feed ${feedId}`);
      }
    } catch (e) {
      console.error('[sync] failed to resync feed', e);
    }
  }

  private markSeen(id: string): void {
    this.seenEventIds.add(id);
    if (this.seenEventIds.size > this.seenCacheLimit) {
      // Drop oldest ~10% (Set iteration order is insertion order)
      const drop = Math.ceil(this.seenCacheLimit * 0.1);
      const it = this.seenEventIds.values();
      for (let i = 0; i < drop; i++) {
        const next = it.next();
        if (next.done) break;
        this.seenEventIds.delete(next.value);
      }
    }
  }
}

// An empty development profile stays local until its owner configures a relay.
const defaultRelay = import.meta.env.VITE_DEFAULT_RELAY
  ?? (import.meta.env.DEV || import.meta.env.VITE_SHEAFY_TEST === '1' ? '' : 'wss://relay.sheafy.space:9443');
export const DEFAULT_RELAYS = defaultRelay ? [defaultRelay] : [];

/** Insert default relays if the table is empty. Returns true if seeded. */
export async function seedDefaultRelays(db: DB): Promise<boolean> {
  if (!DEFAULT_RELAYS.length) return false;
  const existing = (await db.execA(`SELECT COUNT(*) FROM sync_relays`)) as Array<[number | bigint]>;
  const count = existing[0]?.[0];
  const n = typeof count === 'bigint' ? Number(count) : Number(count ?? 0);
  if (n > 0) return false;
  const now = Date.now();
  for (const url of DEFAULT_RELAYS) {
    await db.exec(
      `INSERT OR IGNORE INTO sync_relays (url, is_active, last_db_version, last_event_at, added_at)
       VALUES (?, 1, 0, 0, ?)`,
      [url, now],
    );
  }
  return true;
}

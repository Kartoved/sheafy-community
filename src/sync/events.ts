// Lightweight EventTarget split out of syncEngine.ts so consumers (db/hooks,
// nickname listener) can subscribe without pulling in nostr-tools at module
// init. The engine itself is dynamically imported on idle.
export const SyncEvents = new EventTarget();

/** Dispatched once every relay has finished replaying history (EOSE) and the
 *  replayed rows are committed. Lets first-run code tell "this device has no
 *  feeds" apart from "the feeds haven't arrived yet". */
export const BACKFILL_DONE = 'backfill';

let backfillSeen = false;
SyncEvents.addEventListener(BACKFILL_DONE, () => { backfillSeen = true; });

let deliveredSeen = false;
SyncEvents.addEventListener('sync', () => { deliveredSeen = true; });

/** Has any remote row landed on this page yet — i.e. is a relay answering? */
export function syncHasDelivered(): boolean { return deliveredSeen; }

/**
 * Resolves when the first backfill of this page has finished, or after
 * `timeoutMs` — offline, or with an unreachable relay, it never does. Resolves
 * `true` only for a real backfill.
 */
export function whenFirstBackfill(timeoutMs: number): Promise<boolean> {
  if (backfillSeen) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onDone = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => {
      SyncEvents.removeEventListener(BACKFILL_DONE, onDone);
      resolve(false);
    }, timeoutMs);
    SyncEvents.addEventListener(BACKFILL_DONE, onDone, { once: true });
  });
}

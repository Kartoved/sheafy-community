// Ask the browser to mark our origin's storage as *persistent*.
//
// Why this matters: the live database (OPFS) and the auto-backups (IndexedDB)
// live in the same origin storage bucket. By default that bucket is "best
// effort" — the browser may evict it under storage pressure, and iOS Safari
// wipes it after ~7 days of no interaction (ITP). For an E2EE app where the
// only key is the user's seed phrase, an eviction with no synced/exported copy
// means real data loss. `navigator.storage.persist()` opts the origin out of
// automatic eviction.
//
// Behavior across browsers: Chrome grants silently based on engagement
// heuristics (no prompt). Firefox may show a permission prompt. Safari decides
// heuristically. The call is idempotent and cheap, so we run it once on
// startup; if already persisted we skip the request.

export interface PersistResult {
  /** Whether the origin's storage is persistent after this call. */
  persisted: boolean;
  /** True if this environment doesn't expose the Storage Persistence API. */
  unsupported: boolean;
}

const ASKED_KEY = 'sn_persist_asked';

/**
 * @param force  Re-request even if we've asked once before. Pass `true` from an
 *               explicit user action (e.g. a Settings button); the startup call
 *               leaves it `false` so we never nag.
 */
export async function requestPersistentStorage(force = false): Promise<PersistResult> {
  try {
    if (!('storage' in navigator) || !navigator.storage?.persist) {
      return { persisted: false, unsupported: true };
    }

    // Don't re-request if we already have it — avoids any repeat prompt.
    if (await navigator.storage.persisted()) {
      return { persisted: true, unsupported: false };
    }

    // Firefox shows a permission doorhanger for persist(). If we've already
    // asked once and weren't granted, don't re-prompt on every page load —
    // that's just nagging. The user can re-enable explicitly (force = true).
    if (!force && localStorage.getItem(ASKED_KEY)) {
      return { persisted: false, unsupported: false };
    }
    try { localStorage.setItem(ASKED_KEY, '1'); } catch { /* ignore */ }

    const persisted = await navigator.storage.persist();
    if (!persisted) {
      // Not fatal — the app still works, data is just evictable. We warn so
      // it shows up in console diagnostics; the beta notice already tells
      // users to keep backups.
      console.warn(
        '[storage] persistent storage was not granted — local data may be ' +
        'evicted by the browser under storage pressure. Keep exports/backups.'
      );
    }
    return { persisted, unsupported: false };
  } catch {
    return { persisted: false, unsupported: true };
  }
}

// Coordination between useFeeds (which registers per-feed FEKs on first load)
// and the decrypt consumers (useNotes + the decrypted-notes store).
//
// On a cold load the feeds query and the notes query race: if notes decrypt
// before useFeeds has registered the per-feed FEKs, rows from FEK-encrypted
// feeds briefly render as "[Ошибка расшифровки]" until a later refetch finds
// the keys present. The consumers await `whenFeedsReady()` before their *first*
// decrypt so this never happens. Warm refetches skip the wait (settled === true),
// so there's zero steady-state cost. Reset on logout.

let resolveReady: () => void = () => {};
let readyPromise: Promise<void> = new Promise((r) => { resolveReady = r; });
let settled = false;

export function whenFeedsReady(): Promise<void> { return readyPromise; }

export function feedsReadySettled(): boolean { return settled; }

/** Called by useFeeds once its first load has registered every startup FEK. */
export function markFeedsReady(): void {
  if (settled) return;
  settled = true;
  resolveReady();
}

/** Re-arm for a fresh session (logout → login without a page reload). */
export function resetFeedsReady(): void {
  settled = false;
  readyPromise = new Promise((r) => { resolveReady = r; });
}

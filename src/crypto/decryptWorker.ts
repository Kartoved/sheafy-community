// Main-thread orchestrator for the decrypt worker.
//
// Singleton: created on first init, terminated on logout.
// Falls back to no-worker mode (useNotes will keep using sync decrypt)
// if the worker fails to spin up — never breaks the app.

let worker: Worker | null = null;
let nextReqId = 1;
const pending = new Map<number, (data: any) => void>();
let initialised = false;
let initFailed = false;
// Resolves once init() acks (true) or gives up (false). useNotes awaits this on a
// cold load so it uses the off-thread worker instead of freezing the main thread
// with a synchronous decrypt of thousands of notes. Resolved-false until init
// starts, so callers never hang when there's no worker (tests / pre-unlock).
let readyPromise: Promise<boolean> = Promise.resolve(false);

// Safety net: if the worker crashes or never answers, a request would otherwise
// leave its awaiter hanging forever (and block feed render). Resolve to null
// after this window so callers fall back to sync decrypt. Generous enough for
// large cold-load batches (~600–1800 ms for 3k rows).
const REQUEST_TIMEOUT_MS = 15_000;

/** Resolve every in-flight request with null and clear the map. */
function settleAllPending(): void {
  for (const resolve of pending.values()) resolve(null);
  pending.clear();
}

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (initFailed) return null;
  try {
    // Vite handles ?worker imports; module type avoids transpile of imports.
    const mod = new Worker(
      new URL('../workers/decrypt.worker.ts', import.meta.url),
      { type: 'module' },
    );
    mod.onmessage = (e) => {
      const cb = pending.get(e.data.reqId);
      if (cb) {
        pending.delete(e.data.reqId);
        cb(e.data);
      }
    };
    mod.onerror = () => { initFailed = true; settleAllPending(); };
    worker = mod;
    return mod;
  } catch {
    initFailed = true;
    return null;
  }
}

function post(msg: any): Promise<any> | null {
  const w = ensureWorker();
  if (!w) return null;
  const reqId = nextReqId++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pending.delete(reqId)) resolve(null); // worker hung/crashed
    }, REQUEST_TIMEOUT_MS);
    pending.set(reqId, (data) => { clearTimeout(timer); resolve(data); });
    w.postMessage({ ...msg, reqId });
  });
}

// FEK / shared-feed registrations that arrive before the worker has acked its
// init. They must NOT be dropped: useFeeds decrypts and registers FEKs on a cold
// load while the worker chunk is still downloading, and losing them leaves the
// worker unable to decrypt feed content — producing a brief "[Ошибка
// расшифровки]" flash until some later refetch happens to find the key present.
// We queue them and flush in-order right after the ack.
const pendingFeedKeys: Array<[string, Uint8Array]> = [];
const pendingShared: string[] = [];

export async function initDecryptWorker(
  master: Uint8Array,
  perFeed: Map<string, Uint8Array>,
  shared: Set<string>,
): Promise<boolean> {
  let resolveReady: (v: boolean) => void = () => {};
  readyPromise = new Promise<boolean>((r) => { resolveReady = r; });
  const p = post({
    type: 'init',
    master,
    perFeed: Array.from(perFeed.entries()),
    shared: Array.from(shared),
  });
  if (!p) { resolveReady(false); return false; }
  const ack = await p;
  if (!ack) { resolveReady(false); return false; } // worker failed to ack (timeout/crash)
  initialised = true;
  // Flush registrations that queued during init BEFORE unblocking awaiters, so
  // the worker has every FEK in its message queue ahead of any decrypt batch.
  for (const id of pendingShared.splice(0)) post({ type: 'markShared', feedId: id });
  for (const [feedId, fek] of pendingFeedKeys.splice(0)) post({ type: 'addFeedKey', feedId, fek });
  resolveReady(true);
  return true;
}

export function isWorkerReady(): boolean {
  return initialised && !initFailed;
}

/** Resolves when the worker has finished initialising (true) or won't (false).
    Await before deciding to sync-decrypt, so a cold load uses the worker. */
export function whenWorkerReady(): Promise<boolean> {
  return readyPromise;
}

export function pushFeedKey(feedId: string, fek: Uint8Array): void {
  // Queue until init acks, then flush (see pendingFeedKeys). Otherwise a key
  // registered during the init window would be silently lost.
  if (!initialised) { pendingFeedKeys.push([feedId, fek]); return; }
  post({ type: 'addFeedKey', feedId, fek });
}

export function pushSharedFeed(feedId: string): void {
  if (!initialised) { pendingShared.push(feedId); return; }
  post({ type: 'markShared', feedId });
}

export interface DecryptRequest {
  id: string;
  encContent: string;
  encProperties: string;
  feedId: string | null;
}

export interface DecryptResult {
  id: string;
  content: string;
  properties: string;
  ok: boolean;
}

export async function decryptBatchInWorker(rows: DecryptRequest[]): Promise<DecryptResult[] | null> {
  if (!initialised || rows.length === 0) return null;
  const p = post({ type: 'decrypt', rows });
  if (!p) return null;
  const result = await p;
  if (!result) return null; // timeout/crash — caller falls back to sync decrypt
  return result.rows as DecryptResult[];
}

export interface DecryptPropsRequest {
  id: string;
  encProperties: string;
  feedId: string | null;
}

export interface DecryptPropsResult {
  id: string;
  properties: string;
  ok: boolean;
}

/** Properties-only batch decrypt (skips the heavy `content` field). Used by the
 *  aggregation stream for its full-table pass. Returns null on timeout/crash so
 *  the caller can fall back to a synchronous main-thread decrypt. */
export async function decryptPropsBatchInWorker(rows: DecryptPropsRequest[]): Promise<DecryptPropsResult[] | null> {
  if (!initialised || rows.length === 0) return null;
  const p = post({ type: 'decryptProps', rows });
  if (!p) return null;
  const result = await p;
  if (!result) return null;
  return result.rows as DecryptPropsResult[];
}

export function terminateDecryptWorker(): void {
  if (worker) {
    try { worker.terminate(); } catch { /* ignore */ }
    worker = null;
  }
  settleAllPending();
  initialised = false;
  initFailed = false;
  readyPromise = Promise.resolve(false);
  pendingFeedKeys.length = 0;
  pendingShared.length = 0;
}

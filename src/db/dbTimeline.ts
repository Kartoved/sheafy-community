/**
 * Dev-only timeline of every query on the single OPFS connection.
 *
 * Why it exists: crsqlite funnels every call through one `async-mutex`
 * (see `serialize()` in @vlcn.io/crsqlite-wasm), because wa-sqlite deadlocks if
 * hit concurrently. So a `performance.now()` taken around `db.execO(...)`
 * measures "waited for everything already in the queue" PLUS "actually ran",
 * with nothing to separate them — which is the whole open question about the
 * cold dashboard scan: is it the scan, or is it standing in line behind
 * useNotes/useFeeds?
 *
 * The mutex is FIFO and runs strictly one task at a time, so the start of query
 * i is `max(call_i, end_{i-1})`: the moment it was asked for, or the moment the
 * queue reached it, whichever came later. That splits wait from run without
 * patching the library or perturbing the timings we are trying to read.
 *
 * Caveat worth knowing before trusting a row: this only sees calls made through
 * the connection object we patch. Anything the engine issues internally (CRR
 * triggers, statements run through a prepared `Stmt`) still occupies the mutex
 * while being invisible here, and shows up as inflated `run` on whichever query
 * happens to straddle it.
 */

const MAX_ENTRIES = 500;

interface Entry {
  label: string;
  /** ms since page load, when the call was made */
  call: number;
  /** ms since page load, when its promise settled */
  end: number;
  rows?: number;
  failed?: boolean;
}

const entries: Entry[] = [];

/** First line of the statement, squashed — enough to recognise it in a table. */
function labelOf(sql: unknown): string {
  const text = typeof sql === 'string' ? sql : Array.isArray(sql) ? sql.join('; ') : String(sql);
  return text.replace(/\s+/g, ' ').trim().slice(0, 72);
}

type AnyFn = (...args: any[]) => Promise<any>;

/**
 * Patch the query methods on the connection instance. Methods are replaced as
 * own properties bound to the original receiver — deliberately not a Proxy,
 * which would make `this` the proxy inside the class and blow up on its private
 * (`#`) fields.
 */
export function instrumentDb(db: any): void {
  if (db.__timelineInstrumented) return;
  db.__timelineInstrumented = true;

  for (const method of ['exec', 'execO', 'execA', 'execMany', 'tx'] as const) {
    const original = db[method] as AnyFn | undefined;
    if (typeof original !== 'function') continue;
    const bound = original.bind(db) as AnyFn;

    db[method] = (...args: any[]) => {
      const call = performance.now();
      const label = method === 'tx' ? 'tx(...)' : labelOf(args[0]);
      const record = (end: number, rows?: number, failed?: boolean) => {
        if (entries.length < MAX_ENTRIES) entries.push({ label, call, end, rows, failed });
      };
      return bound(...args).then(
        result => {
          record(performance.now(), Array.isArray(result) ? result.length : undefined);
          return result;
        },
        err => {
          record(performance.now(), undefined, true);
          throw err;
        },
      );
    };
  }

  if (typeof window !== 'undefined') (window as any).__dbTimeline = dbTimeline;
}

/** Test seam — clears the recorded queue so each test starts empty. */
export function __resetTimelineForTests(): void {
  entries.length = 0;
}

/**
 * Print the queue as a table: when each query was asked for, how long it then
 * sat waiting for the connection, and how long it actually took.
 */
export function dbTimeline(): void {
  if (entries.length === 0) {
    console.log('[db] timeline empty — instrumentDb() runs in dev builds only');
    return;
  }

  // Settle order is queue order: the mutex hands the connection over one task
  // at a time, so whatever finished first was served first.
  const inOrder = [...entries].sort((a, b) => a.end - b.end);

  let previousEnd = 0;
  let waited = 0;
  let ran = 0;

  const rows = inOrder.map(entry => {
    const start = Math.max(entry.call, previousEnd);
    const wait = start - entry.call;
    const run = entry.end - start;
    previousEnd = entry.end;
    waited += wait;
    ran += run;
    return {
      'called@': +entry.call.toFixed(0),
      wait: +wait.toFixed(0),
      run: +run.toFixed(0),
      'done@': +entry.end.toFixed(0),
      rows: entry.rows ?? '',
      sql: entry.failed ? `FAILED ${entry.label}` : entry.label,
    };
  });

  console.table(rows);
  const span = inOrder[inOrder.length - 1].end - inOrder[0].call;
  console.log(
    `[db] ${inOrder.length} queries over ${span.toFixed(0)}ms: ` +
    `${ran.toFixed(0)}ms running, ${waited.toFixed(0)}ms queued` +
    (entries.length >= MAX_ENTRIES ? ` (capped at ${MAX_ENTRIES})` : ''),
  );
}

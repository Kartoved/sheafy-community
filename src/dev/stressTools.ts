import type { DB } from '@vlcn.io/crsqlite-wasm';

let running = false;
let stressAbort = false;

export function installStressTools(db: DB, activeFeedId: string,
  encryptForFeed: (value: string, feedId: string) => string, nostrPubKey: string) {
  const target = window as Window & {
    __syncEngine?: { stop(): void; start(): Promise<void> };
    __stressTest?: (count?: number) => Promise<void>;
    __stressClean?: () => Promise<void>;
    __stressAbort?: () => void;
    __benchAggregate?: (runs?: number) => Promise<number[]>;
  };
  async function withSyncPaused(action: () => Promise<void>) {
    if (running) throw new Error('A stress command is already running');
    running = true;
    const engine = target.__syncEngine;
    try {
      engine?.stop();
      await db.exec('CREATE TABLE IF NOT EXISTS dev_stress_notes (id TEXT PRIMARY KEY)');
      await action();
    } finally {
      try { await engine?.start(); } finally { running = false; }
    }
  }

  target.__stressAbort = () => { stressAbort = true; };
  target.__stressTest = (n = 10000) => withSyncPaused(async () => {
    stressAbort = false;
    const STATUSES = ['none', 'todo', 'doing', 'done'];
    const TAGS = ['#идея', '#мфт', '#coding', '#ницше', '#школа', '#bookmark'];
    const WORDS = ['разум', 'предсказывать', 'события', 'умнее', 'варианты', 'решения', 'поток', 'идея', 'задача', 'мысль', 'план', 'фокус', 'цель', 'день', 'время'];
    const rand = (arr: string[]) => arr[Math.floor(Math.random() * arr.length)];
    const randText = () => Array.from({ length: 6 + Math.floor(Math.random() * 10) }, () => rand(WORDS)).join(' ');

    const BATCH = 200;
    let inserted = 0;
    const parentIds: string[] = [];

    for (let b = 0; b < Math.ceil(n / BATCH); b++) {
      const batchSize = Math.min(BATCH, n - b * BATCH);
      await db.tx(async tx => {
        for (let i = 0; i < batchSize; i++) {
          const id = globalThis.crypto.randomUUID();
          const isChild = parentIds.length > 50 && Math.random() < 0.2;
          const parentId = isChild ? parentIds[Math.floor(Math.random() * Math.min(parentIds.length, 200))] : null;
          const status = rand(STATUSES);
          const tag = Math.random() < 0.4 ? rand(TAGS) : '';
          const text = randText() + (tag ? ' ' + tag : '');
          // Encrypt with the feed's FEK (the default feed has one) — not the
          // master key — so the worker, which decrypts FEK feeds strictly with
          // the FEK, can read these back.
          const enc = (s: string) => encryptForFeed(s, activeFeedId);
          const encContent = enc(JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }));
          const encProps = enc(JSON.stringify({ status }));
          const now = Date.now();
          const sortKey = String(now + inserted + i).padStart(20, '0');
          await tx.exec(
            `INSERT INTO notes (id, parent_id, author_id, content, sort_key, properties, feed_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`,
            [id, parentId, nostrPubKey || 'local-user', encContent, sortKey, encProps, activeFeedId, now, now]
          );
          await tx.exec('INSERT INTO dev_stress_notes (id) VALUES (?)', [id]);
          if (!isChild) parentIds.push(id);
        }
      });
      inserted += batchSize;
      console.log(`inserted ${inserted}/${n}`);
      if (stressAbort) break;
    }
  });

  // Times the dashboard aggregator's scan against the real OPFS-backed DB.
  // Read the number it prints as WARM only: the first run is dropped on
  // purpose, and by the time you can type into a console the page cache is
  // hot anyway. The cold scan — the one that shows up as startup latency, and
  // the one where the covering index turned out to be 6x slower — is only
  // visible in the `[aggregate] scan` line that useDecryptedNotes logs on
  // boot. This helper is for comparing query shapes, not for judging startup.
  target.__benchAggregate = async (runs = 5) => {
    const QUERY = `SELECT id, updated_at, properties, feed_id, author_id
       FROM notes WHERE is_deleted = 0 AND properties IS NOT NULL`;
    const plan = await db.execA(`EXPLAIN QUERY PLAN ${QUERY}`) as any[][];
    console.log('plan:', plan.map(r => r[r.length - 1]).join(' | '));
    const times: number[] = [];
    for (let i = 0; i <= runs; i++) {
      const t0 = performance.now();
      const rows = await db.execO(QUERY);
      const dt = performance.now() - t0;
      if (i === 0) console.log(`rows: ${rows.length} (first run warms the cache, not counted)`);
      else times.push(dt);
    }
    times.sort((a, b) => a - b);
    console.log(`median ${times[Math.floor(times.length / 2)].toFixed(1)}ms`, times.map(t => +t.toFixed(1)));
    return times;
  };
  target.__stressClean = () => withSyncPaused(async () => {
    await db.tx(async tx => {
      await tx.exec(`DELETE FROM notes WHERE feed_id = ?
        AND id IN (SELECT id FROM dev_stress_notes)`, [activeFeedId]);
      await tx.exec('DELETE FROM dev_stress_notes WHERE NOT EXISTS (SELECT 1 FROM notes WHERE notes.id = dev_stress_notes.id)');
    });
  });
  return () => {
    delete target.__stressAbort;
    delete target.__stressTest;
    delete target.__stressClean;
    delete target.__benchAggregate;
  };
}

import React, { createContext, useContext, useEffect, useState } from 'react';
import initWasm, { DB } from '@vlcn.io/crsqlite-wasm';
// Важно: мы пробрасываем URL до бинарника, чтобы сборщик правильно его отдал браузеру
import wasmUrl from '@vlcn.io/crsqlite-wasm/crsqlite.wasm?url';
import { schema, migrations } from './schema';
import { instrumentDb } from './dbTimeline';

// Прогреваем WASM-бинарник в фоне, чтобы initWasm() позже забрал его из кэша
// вместо ожидания сети. Раньше это стояло на верхнем уровне модуля и стартовало
// ещё до отрисовки экрана пароля, отъедая ~1.7 МБ канала у первого кадра на
// мобиле. Теперь вызывается из потока разблокировки (CryptoContext/UnlockScreen)
// уже после первого paint. Идемпотентно.
let wasmPrefetched = false;
export function prefetchDbWasm(): void {
  if (wasmPrefetched || typeof window === 'undefined') return;
  wasmPrefetched = true;
  fetch(wasmUrl).catch(() => {});
}

export const DBContext = createContext<DB | null>(null);

export const useDB = () => {
    const db = useContext(DBContext);
    if (!db) throw new Error("useDB должно использоваться внутри AppDBProvider");
    return db;
};

const DB_FILENAME = 'sheafy_v1.db';

// Both failure modes we've seen are transient: the OPFS file is held
// exclusively, so a reload racing the previous page's handle release loses;
// and the wasm binary is fetched over the network. Neither deserves a dead
// screen on the first miss, so we back off and try again.
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = [250, 750];

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Open the OPFS database and bring its schema up to date. */
async function openAndMigrate(): Promise<DB> {
    // Инициализация WASM движка SqLite
    const sqlite = await initWasm(() => wasmUrl);

    // Подключение к БД (сохраняется в Origin Private File System)
    console.log("Открываем БД в OPFS...");
    const database = await sqlite.open(DB_FILENAME);

    // Every query on this connection is serialized behind one mutex, so a timer
    // around any single query cannot tell "slow query" from "queued behind the
    // other boot queries". Patch it before the schema runs, so the timeline
    // covers startup from the first statement. Dev builds only — the whole
    // module drops out of the production bundle. Read it with __dbTimeline().
    if (import.meta.env.DEV) instrumentDb(database);

    try {
        // Накатываем структуру таблиц. Время логируется, потому что почти всё
        // здесь — no-op через IF NOT EXISTS, кроме одного случая: создание
        // недостающего индекса. Оно читает таблицу целиком и на большой базе
        // занимает секунды, задерживая всё, что стоит за ним в очереди к
        // единственному соединению. Без этой строки такой разовый старт
        // неотличим от медленного запроса.
        const schemaStart = performance.now();
        for (const query of schema) {
           await database.exec(query);
        }
        console.debug(`[db] schema ${(performance.now() - schemaStart).toFixed(1)}ms`);

        // Helper: add a column through CR-SQLite's alter API so triggers stay in sync.
        // crsql_alter_begin/commit update the CRDT metadata; if the table isn't CRR yet
        // those calls throw and are ignored — the column is still added correctly.
        const safeAddColumnCRR = async (table: string, col: string, type: string) => {
          try { await database.exec(`SELECT crsql_alter_begin('${table}')`); } catch { /* not yet CRR or already in alter */ }
          try { await database.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); } catch { /* already exists */ }
          try { await database.exec(`SELECT crsql_alter_commit('${table}')`); } catch { /* ignore */ }
        };

        // Migrations: add missing columns (wrapped with crsql_alter so triggers update).
        // We pre-check existing columns PER TABLE and skip ALTERs that already ran.
        // Attempting a duplicate ADD COLUMN not only logs a noisy "duplicate column
        // name" error — it throws *between* crsql_alter_begin and crsql_alter_commit,
        // leaving an alter session open on every startup.
        const columnCache = new Map<string, Set<string>>();
        const existingColumns = async (table: string): Promise<Set<string>> => {
          let cols = columnCache.get(table);
          if (!cols) {
            const info = await database.execO<{ name: string }>(`PRAGMA table_info(${table})`);
            cols = new Set(info.map((r) => r.name));
            columnCache.set(table, cols);
          }
          return cols;
        };

        for (const mig of migrations) {
          const match = mig.match(/ALTER TABLE (\w+) ADD COLUMN\s+([A-Za-z0-9_]+)/i);
          const tblName = match ? match[1].toLowerCase() : null;
          const colName = match ? match[2] : null;

          if (tblName && colName && (await existingColumns(tblName)).has(colName)) {
            continue; // already present — don't re-attempt
          }

          try {
            if (tblName) { try { await database.exec(`SELECT crsql_alter_begin('${tblName}')`); } catch { } }
            await database.exec(mig);
            if (tblName) { try { await database.exec(`SELECT crsql_alter_commit('${tblName}')`); } catch { } }
            if (tblName && colName) (await existingColumns(tblName)).add(colName);
          } catch { /* column already exists — skip */ }
        }

        // Safety: ensure is_archived exists on older DBs (uses crsql_alter so triggers stay valid)
        if (!(await existingColumns('feeds')).has('is_archived')) {
          await safeAddColumnCRR('feeds', 'is_archived', 'BOOLEAN DEFAULT 0');
        }

        // One-time CRR trigger repair (gated by flag — not run on every startup).
        // Needed after ALTER TABLE columns were added without crsql_alter wrappers,
        // which caused "expected N values, got M" errors. Safe to run once and skip.
        if (!localStorage.getItem('sn_crr_v1')) {
          for (const table of ['feeds', 'notes', 'links', 'user_settings', 'feed_members']) {
            try {
              const triggers = await database.execO<{name: string}>(
                `SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?`,
                [table]
              );
              for (const t of triggers) {
                try { await database.exec(`DROP TRIGGER IF EXISTS "${t.name}"`); } catch { }
              }
              await database.exec(`SELECT crsql_as_crr('${table}')`);
            } catch (e) { console.warn(`[db] CRR rebuild ${table}:`, e); }
          }
          localStorage.setItem('sn_crr_v1', '1');
        }

        return database;
    } catch (err) {
        // Opened, but the schema work failed. Hand the OPFS handle back before
        // retrying — otherwise the next attempt queues behind our own lock.
        try { await database.close(); } catch { /* already gone */ }
        throw err;
    }
}

async function openWithRetry(): Promise<DB> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        try {
            return await openAndMigrate();
        } catch (err) {
            lastErr = err;
            console.warn(`[db] init attempt ${attempt + 1}/${MAX_ATTEMPTS} failed:`, err);
            if (attempt < MAX_ATTEMPTS - 1) await sleep(RETRY_DELAY_MS[attempt]);
        }
    }
    throw lastErr;
}

// One connection per document, shared by every caller. Without this,
// StrictMode's double-invoked effect (and any remount) starts a second
// sqlite.open() on the same OPFS file while the first is still in flight —
// and OPFS hands out that file exclusively.
let dbPromise: Promise<DB> | null = null;

export function getDb(): Promise<DB> {
    if (!dbPromise) {
        dbPromise = openWithRetry().catch(err => {
            // Don't cache a rejection: a later retry must start clean.
            dbPromise = null;
            throw err;
        });
    }
    return dbPromise;
}

/** Test seam — drops the cached connection so the next getDb() re-opens. */
export function __resetDbForTests(): void {
    dbPromise = null;
}

function describeError(err: unknown): string {
    if (err instanceof Error) return err.name ? `${err.name}: ${err.message}` : err.message;
    return String(err);
}

export const AppDBProvider: React.FC<{children: React.ReactNode}> = ({ children }) => {
    const [db, setDb] = useState<DB | null>(null);
    const [error, setError] = useState<unknown>(null);
    // Bumped by the retry button to re-run the effect.
    const [retryCount, setRetryCount] = useState(0);

    useEffect(() => {
        let isMounted = true;
        setError(null);
        getDb().then(
            database => {
                if (!isMounted) return;
                setDb(database);
                console.log("БД успешно инициализирована! 🚀");
            },
            err => {
                if (!isMounted) return;
                setError(err);
                console.error("Критическая ошибка инициализации БД:", err);
            },
        );
        return () => { isMounted = false; };
    }, [retryCount]);

    if (error) {
        return (
            <div style={{ padding: '2rem', maxWidth: '32rem', margin: '0 auto', color: 'var(--text, #e8ecf4)', fontFamily: 'var(--font-body, system-ui, sans-serif)', lineHeight: 1.5 }}>
                <h2 style={{ fontSize: '1.1rem', marginBottom: '0.75rem' }}>❌ Не удалось открыть базу данных</h2>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-sub, #99a3ba)', marginBottom: '0.75rem' }}>
                    Шифы на месте — не открылось только соединение с базой. Чаще всего помогает одно из двух:
                </p>
                <ul style={{ fontSize: '0.85rem', color: 'var(--text-sub, #99a3ba)', marginBottom: '1rem', paddingLeft: '1.25rem' }}>
                    <li>Закрыть другие вкладки Sheafy — база открывается только в одной.</li>
                    <li>Проверить связь: при первом запуске догружается движок базы.</li>
                </ul>
                <button
                    onClick={() => setRetryCount(c => c + 1)}
                    style={{
                        padding: '0.5rem 1rem', cursor: 'pointer',
                        background: 'var(--bg-hover, #1f2636)', color: 'var(--text, #e8ecf4)',
                        border: '1px solid var(--line-strong, rgba(255,255,255,0.18))',
                        borderRadius: '8px', fontFamily: 'inherit', fontSize: '0.85rem',
                    }}
                >
                    Попробовать снова
                </button>
                <details style={{ marginTop: '1.25rem', fontSize: '0.75rem', color: 'var(--text-faint, #565f78)' }}>
                    <summary style={{ cursor: 'pointer' }}>Подробности ошибки</summary>
                    <code style={{ display: 'block', marginTop: '0.5rem', wordBreak: 'break-word' }}>
                        {describeError(error)}
                    </code>
                </details>
            </div>
        );
    }
    if (!db) return <div style={{ padding: "2rem", color: "#f8fafc", textAlign: "center" }}>⏳ Загрузка OPFS базы данных и WebAssembly...</div>;

    return <DBContext.Provider value={db}>{children}</DBContext.Provider>;
};

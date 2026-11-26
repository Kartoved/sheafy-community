import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { schema } from '../../db/schema';
import { deleteBranches, restoreNotes } from '../../db/noteDeletion';
import { captureChanges, applyChanges } from '../../sync/changeset';

// Real CR-SQLite (wasm), not a mock: what's under test is how the delete
// behaves as CRDT columns. initWasm fetches the wasm and registers an
// IndexedDB VFS up front; `:memory:` needs neither, so both are stubbed.
let sqlite: any;
beforeAll(async () => {
  const bytes = readFileSync(createRequire(import.meta.url).resolve('@vlcn.io/crsqlite-wasm/crsqlite.wasm'));
  const realFetch = globalThis.fetch;
  (globalThis as any).fetch = async () => new Response(bytes, { headers: { 'content-type': 'application/wasm' } });
  (globalThis as any).indexedDB ??= { open: () => ({ addEventListener() {} }) };
  try {
    const initWasm = (await import('@vlcn.io/crsqlite-wasm')).default;
    sqlite = await initWasm(() => 'http://local/crsqlite.wasm');
  } finally {
    globalThis.fetch = realFetch;
  }
});

async function openDb() {
  const db = await sqlite.open(':memory:');
  for (const stmt of schema) await db.exec(stmt);
  return db;
}

const encFor = (feedId: string | null) => (s: string) => `enc[${feedId ?? 'master'}]:${s}`;

async function insert(db: any, id: string, parent: string | null, text: string, feedId: string | null = null) {
  await db.exec(
    `INSERT INTO notes (id, parent_id, content, properties, feed_id) VALUES (?, ?, ?, ?, ?)`,
    [id, parent, encFor(feedId)(text), encFor(feedId)('{"status":"todo"}'), feedId],
  );
}

const row = async (db: any, id: string) =>
  (await db.execO(`SELECT is_deleted, content, properties FROM notes WHERE id = ?`, [id]))[0];

/** Push everything `from` authored since `since` into `to`; returns the new mark. */
async function sync(from: any, to: any, since: number) {
  const { changeset, newVersion } = await captureChanges(from, since);
  await applyChanges(to, changeset);
  return newVersion;
}

describe('deleteBranches', () => {
  it('deletes the branch and overwrites its text with an encrypted empty value', async () => {
    const db = await openDb();
    await insert(db, 'root', null, 'secret root', 'f1');
    await insert(db, 'child', 'root', 'secret child', 'f1');
    await insert(db, 'other', null, 'untouched');

    const deleted = await deleteBranches(db, ['root'], encFor);

    expect(deleted.map(d => d.id).sort()).toEqual(['child', 'root']);
    for (const id of ['root', 'child']) {
      expect(await row(db, id)).toEqual({ is_deleted: 1, content: 'enc[f1]:', properties: 'enc[f1]:{}' });
    }
    expect((await row(db, 'other')).is_deleted).toBe(0);
  });

  it('restoreNotes brings back the exact ciphertext, and never an earlier delete', async () => {
    const db = await openDb();
    await insert(db, 'root', null, 'root text');
    await insert(db, 'gone', 'root', 'deleted before');
    await deleteBranches(db, ['gone'], encFor);

    const deleted = await deleteBranches(db, ['root'], encFor);
    await restoreNotes(db, deleted);

    expect(await row(db, 'root')).toEqual({
      is_deleted: 0, content: 'enc[master]:root text', properties: 'enc[master]:{"status":"todo"}',
    });
    expect((await row(db, 'gone')).is_deleted).toBe(1);
  });

  it('terminates on a cyclic parent chain', async () => {
    const db = await openDb();
    await insert(db, 'a', 'b', 'a');
    await insert(db, 'b', 'a', 'b');
    expect((await deleteBranches(db, ['a'], encFor)).length).toBe(2);
  });
});

describe('delete vs. an edit on another device (real CR-SQLite sync)', () => {
  it('the delete wins: an edited-then-deleted shif stays deleted on both devices', async () => {
    const a = await openDb();
    const b = await openDb();
    await insert(a, 'n', null, 'v0');
    const markA = await sync(a, b, 0);

    // B edits offline several times — content's col_version climbs well above
    // is_deleted's. The old "edit beats delete" rule compared exactly those.
    for (let i = 1; i <= 5; i++) {
      await b.exec(`UPDATE notes SET content = ? WHERE id = 'n'`, [encFor(null)(`v${i}`)]);
    }
    await deleteBranches(a, ['n'], encFor);

    await sync(a, b, markA);
    await sync(b, a, 0);

    expect((await row(a, 'n')).is_deleted).toBe(1);
    expect((await row(b, 'n')).is_deleted).toBe(1);
  });

  it('an undo reaches the other device', async () => {
    const a = await openDb();
    const b = await openDb();
    await insert(a, 'n', null, 'keep me');
    let markA = await sync(a, b, 0);

    const deleted = await deleteBranches(a, ['n'], encFor);
    markA = await sync(a, b, markA);
    expect((await row(b, 'n')).is_deleted).toBe(1);

    await restoreNotes(a, deleted);
    await sync(a, b, markA);
    expect(await row(b, 'n')).toEqual({
      is_deleted: 0, content: 'enc[master]:keep me', properties: 'enc[master]:{"status":"todo"}',
    });
  });
});

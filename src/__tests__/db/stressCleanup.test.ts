// @vitest-environment happy-dom
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import type { DB } from '@vlcn.io/crsqlite-wasm';
import { installStressTools } from '../../dev/stressTools';

it('cleans only generated IDs in the selected feed, including after reinstalling the tools', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE notes (id TEXT PRIMARY KEY, parent_id, author_id, content, sort_key,
    properties, feed_id, created_at, updated_at)`);
  const exec = async (sql: string, params: string[] = []) => sqlite.prepare(sql).run(...params);
  const db = { exec, tx: async (write: (tx: { exec: typeof exec }) => Promise<void>) => write({ exec }) } as unknown as DB;
  const tools = window as Window & { __stressTest?: (n: number) => Promise<void>; __stressClean?: () => Promise<void> };
  const install = (feed: string) => installStressTools(db, feed, String, 'test-user');
  let dispose = install('a');
  try {
    await exec("INSERT INTO notes (id,feed_id) VALUES ('real','a')");
    await tools.__stressTest!(3);
    dispose();
    dispose = install('b');
    await tools.__stressTest!(2);
    dispose();
    dispose = install('a');
    await tools.__stressClean!();
    expect(sqlite.prepare("SELECT id FROM notes WHERE feed_id='a'").all()).toEqual([{ id: 'real' }]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM notes WHERE feed_id='b'").get()).toEqual({ n: 2 });
  } finally {
    dispose();
    sqlite.close();
  }
});

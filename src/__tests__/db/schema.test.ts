/**
 * Schema & migration shape tests (static, no WASM needed).
 * Validates that all SQL strings are well-formed and that the migration
 * list is additive (no DROPs, no destructive changes).
 */
import { describe, it, expect } from 'vitest';
import { schema, migrations } from '../../db/schema';

describe('schema array', () => {
  it('is non-empty', () => {
    expect(schema.length).toBeGreaterThan(0);
  });

  it('contains CREATE TABLE for feeds', () => {
    const hasFeedsTable = schema.some(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('feeds')
    );
    expect(hasFeedsTable).toBe(true);
  });

  it('contains CREATE TABLE for notes', () => {
    const hasNotesTable = schema.some(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('notes')
    );
    expect(hasNotesTable).toBe(true);
  });

  it('contains CREATE TABLE for links', () => {
    const hasLinksTable = schema.some(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('links')
    );
    expect(hasLinksTable).toBe(true);
  });

  it('enables CRDT on all core tables', () => {
    const crr = schema.filter(s => s.includes('crsql_as_crr'));
    expect(crr.length).toBeGreaterThanOrEqual(3); // feeds, notes, links
  });

  it('feeds table has encryption columns', () => {
    const feedsDDL = schema.find(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('feeds')
    )!;
    expect(feedsDDL).toContain('encryption_key');
    expect(feedsDDL).toContain('key_index');
    expect(feedsDDL).toContain('is_shared');
  });

  it('notes table has author_id column', () => {
    const notesDDL = schema.find(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('notes')
    )!;
    expect(notesDDL).toContain('author_id');
  });

  it('notes table has feed_id column', () => {
    const notesDDL = schema.find(s =>
      s.includes('CREATE TABLE') && s.toLowerCase().includes('notes')
    )!;
    expect(notesDDL).toContain('feed_id');
  });

  it('all queries end with semicolon', () => {
    for (const q of schema) {
      expect(q.trim().endsWith(';')).toBe(true);
    }
  });
});

describe('migrations array', () => {
  it('is defined and is an array', () => {
    expect(Array.isArray(migrations)).toBe(true);
  });

  // Migrations must never destroy user data. ALTER TABLE ... ADD COLUMN is the
  // normal shape; DROP INDEX is also allowed because an index holds no data of
  // its own — dropping one is reversible by rebuilding it. Nothing else.
  it('contains only additive statements (or index drops)', () => {
    for (const m of migrations) {
      const upper = m.trim().toUpperCase();
      const ok = upper.startsWith('ALTER TABLE') || upper.startsWith('DROP INDEX');
      expect(ok, `unexpected migration shape: ${m.slice(0, 60)}`).toBe(true);
    }
  });

  it('never drops columns (no DROP COLUMN)', () => {
    for (const m of migrations) {
      expect(m.toUpperCase()).not.toContain('DROP COLUMN');
      expect(m.toUpperCase()).not.toContain('DROP TABLE');
    }
  });

  it('adds the encryption columns to feeds', () => {
    const addsEncKey = migrations.some(m =>
      m.includes('feeds') && m.includes('encryption_key')
    );
    const addsKeyIndex = migrations.some(m =>
      m.includes('feeds') && m.includes('key_index')
    );
    const addsIsShared = migrations.some(m =>
      m.includes('feeds') && m.includes('is_shared')
    );
    expect(addsEncKey).toBe(true);
    expect(addsKeyIndex).toBe(true);
    expect(addsIsShared).toBe(true);
  });
});

/**
 * The covering index for the aggregator scan was tried, measured, and removed —
 * it made the cold query 6x slower (670ms → 4025ms on 1620 notes). The reason
 * it looked attractive is still there in the code, so guard against a rerun.
 */
describe('aggregator covering index stays removed', () => {
  it('is not created by the schema', () => {
    const creates = schema.filter(s =>
      /CREATE\s+INDEX/i.test(s) && s.includes('idx_notes_aggregate'));
    expect(creates, 'see the v5 migration for why this index is a pessimisation').toEqual([]);
  });

  it('is dropped for databases that already have it', () => {
    const drops = migrations.some(m => /DROP\s+INDEX/i.test(m) && m.includes('idx_notes_aggregate'));
    expect(drops).toBe(true);
  });

  it('no index carries the encrypted properties column', () => {
    // `properties` is a ~200-byte ciphertext. Indexing it bloats the index and
    // sorts on noise; that is what made the covering index a pessimisation.
    for (const stmt of schema.filter(s => /CREATE\s+INDEX/i.test(s))) {
      const cols = /ON\s+\w+\s*\(([^)]+)\)/i.exec(stmt)?.[1] ?? '';
      expect(cols, stmt).not.toMatch(/\bproperties\b/);
    }
  });
});

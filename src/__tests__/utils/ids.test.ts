import { describe, it, expect } from 'vitest';
import { newId, newNoteId, newFeedId } from '../../utils/ids';

/**
 * These ids are the primary keys CR-SQLite merges on: two notes that share an
 * id are not two notes, they are one, and the other is gone without a trace.
 * So collision resistance here is a data-loss property, not a nicety.
 */

describe('newId', () => {
  it('is URL-safe — ids travel in invite links and sync payloads', () => {
    for (let i = 0; i < 200; i++) {
      expect(newId()).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it('is a fixed length, never truncated short', () => {
    // The old generator could emit a 6-character id when Math.random() happened
    // to produce a short decimal expansion.
    const lengths = new Set(Array.from({ length: 5000 }, () => newId().length));
    expect(lengths.size).toBe(1);
  });

  it('carries at least 128 bits, so collisions stay negligible at any note count', () => {
    // 64-character alphabet = 6 bits per char.
    expect(newId().length * 6).toBeGreaterThanOrEqual(128);
  });

  it('produces no duplicates across a large batch', () => {
    const n = 200_000;
    const seen = new Set<string>();
    for (let i = 0; i < n; i++) seen.add(newId());
    // At 200k the old 7-char base36 generator had a ~22% chance of colliding.
    expect(seen.size).toBe(n);
  });

  it('uses the whole alphabet rather than a predictable subset', () => {
    const chars = new Set<string>();
    for (let i = 0; i < 2000; i++) for (const c of newId()) chars.add(c);
    expect(chars.size).toBeGreaterThan(50);
  });
});

describe('newNoteId / newFeedId', () => {
  it('gives feeds the prefix the sync engine recognises', () => {
    expect(newFeedId()).toMatch(/^feed-[A-Za-z0-9_-]+$/);
  });

  it('does not let a note id be mistaken for a feed id', () => {
    for (let i = 0; i < 500; i++) expect(newNoteId().startsWith('feed-')).toBe(false);
  });

  it('keeps note and feed namespaces disjoint', () => {
    const notes = new Set(Array.from({ length: 2000 }, () => newNoteId()));
    const feeds = Array.from({ length: 2000 }, () => newFeedId());
    expect(feeds.some(f => notes.has(f))).toBe(false);
  });

  it('is long enough that a 7-character substring cannot be confused for one', () => {
    // Sync routing looks for note ids as substrings of CR-SQLite's pk blob;
    // short ids made accidental matches conceivable, which would have routed a
    // row to the wrong feed's key.
    expect(newNoteId().length).toBeGreaterThan(15);
  });
});

describe('newId encoding', () => {
  it('uses the full alphabet in every position — no wasted or biased slot', () => {
    // The first cut packed 128 bits across 22 six-bit slots, which left the
    // last character able to take only 4 of the 64 values. Entropy was intact
    // but the arithmetic was the fragile kind; each character now comes from
    // its own byte.
    const width = newId().length;
    const perPosition = Array.from({ length: width }, () => new Set<string>());
    for (let n = 0; n < 20000; n++) {
      const id = newId();
      for (let i = 0; i < width; i++) perPosition[i].add(id[i]);
    }
    for (const seen of perPosition) expect(seen.size).toBe(64);
  });

  it('draws characters uniformly — 64 divides 256, so masking has no bias', () => {
    const counts = new Map<string, number>();
    const samples = 200_000;
    for (let n = 0; n < samples / 22; n++) {
      for (const c of newId()) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const expected = [...counts.values()].reduce((a, b) => a + b, 0) / 64;
    for (const n of counts.values()) {
      expect(Math.abs(n - expected) / expected).toBeLessThan(0.15);
    }
  });
});

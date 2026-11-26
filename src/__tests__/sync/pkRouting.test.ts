import { describe, it, expect } from 'vitest';
import {
  feedsReferencedByPk, soleFeedForPk, pkBelongsToFeed, makePkFeedResolver,
} from '../../sync/pkRouting';

/**
 * Routing decides WHICH KEY a row is encrypted with before it leaves the
 * device, so a wrong answer here is a disclosure, not a glitch. The rule these
 * pin down: a row goes to a feed channel only when every note it names lives in
 * that feed — otherwise it goes nowhere.
 */

/** Stand-in for CR-SQLite's packed pk blob: framing bytes around the ids. */
const pk = (...ids: string[]) => btoa(`\x01\x0b${ids.join('\x00\x0b')}\x00`);

const feeds = new Map<string, string>([
  ['note-aaa', 'feed-work'],
  ['note-bbb', 'feed-work'],
  ['note-zzz', 'feed-private'],
]);

describe('feedsReferencedByPk', () => {
  it('finds the feed of the single note a notes-row names', () => {
    expect(feedsReferencedByPk(pk('note-aaa'), feeds)).toEqual(new Set(['feed-work']));
  });

  it('finds BOTH feeds a links-row names', () => {
    // links has a composite pk (source_id, target_id) — two notes in one blob.
    expect(feedsReferencedByPk(pk('note-aaa', 'note-zzz'), feeds))
      .toEqual(new Set(['feed-work', 'feed-private']));
  });

  it('collapses two notes from the same feed to one entry', () => {
    expect(feedsReferencedByPk(pk('note-aaa', 'note-bbb'), feeds)).toEqual(new Set(['feed-work']));
  });

  it('returns nothing for ids it does not know', () => {
    expect(feedsReferencedByPk(pk('note-unknown'), feeds).size).toBe(0);
  });

  it('returns nothing instead of throwing on an undecodable blob', () => {
    expect(feedsReferencedByPk('!!!not-base64!!!', feeds).size).toBe(0);
  });
});

describe('soleFeedForPk', () => {
  it('resolves an unambiguous row', () => {
    expect(soleFeedForPk(pk('note-bbb'), feeds)).toBe('feed-work');
  });

  it('refuses to guess when a row straddles two feeds', () => {
    // THE regression: this used to return whichever feed was found first, and
    // the row was then published under that feed's key — exposing the other
    // note's id to people outside its feed.
    expect(soleFeedForPk(pk('note-aaa', 'note-zzz'), feeds)).toBeNull();
  });

  it('is not swayed by the order the notes appear in', () => {
    expect(soleFeedForPk(pk('note-zzz', 'note-aaa'), feeds)).toBeNull();
  });

  it('refuses when nothing is recognised', () => {
    expect(soleFeedForPk(pk('note-unknown'), feeds)).toBeNull();
  });
});

describe('pkBelongsToFeed', () => {
  it('accepts a row entirely inside the feed', () => {
    expect(pkBelongsToFeed(pk('note-aaa', 'note-bbb'), feeds, 'feed-work')).toBe(true);
  });

  it('rejects a cross-feed row for BOTH feeds, not just one', () => {
    const blob = pk('note-aaa', 'note-zzz');
    expect(pkBelongsToFeed(blob, feeds, 'feed-work')).toBe(false);
    expect(pkBelongsToFeed(blob, feeds, 'feed-private')).toBe(false);
  });

  it('rejects a row belonging to a different feed', () => {
    expect(pkBelongsToFeed(pk('note-zzz'), feeds, 'feed-work')).toBe(false);
  });
});

describe('makePkFeedResolver', () => {
  it('agrees with the uncached function', () => {
    const resolve = makePkFeedResolver(feeds);
    expect(resolve(pk('note-aaa'))).toBe('feed-work');
    expect(resolve(pk('note-aaa', 'note-zzz'))).toBeNull();
  });

  it('returns the same answer on repeat lookups', () => {
    const resolve = makePkFeedResolver(feeds);
    const blob = pk('note-bbb');
    expect(resolve(blob)).toBe('feed-work');
    expect(resolve(blob)).toBe('feed-work');
  });

  it('caches a null verdict rather than re-resolving it as a hit', () => {
    const resolve = makePkFeedResolver(feeds);
    const blob = pk('note-aaa', 'note-zzz');
    expect(resolve(blob)).toBeNull();
    expect(resolve(blob)).toBeNull();
  });
});

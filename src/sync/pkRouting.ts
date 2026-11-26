// Deciding which feed a CRDT row belongs to, from CR-SQLite's primary-key blob.
//
// The blob is CR-SQLite's own packed encoding. We deliberately don't parse it:
// we decode it as text and look for note ids we already know. That is enough,
// and it keeps us off an undocumented binary format.
//
// The rule that matters is that we collect EVERY id the blob names, never just
// the first. `links` has a composite primary key (source_id, target_id), so its
// blob names TWO notes — and backlinks may point across feeds. Stopping at the
// first match published a cross-feed link into whichever feed happened to be
// found first, encrypted with THAT feed's key, handing its members the id of a
// note in a feed they are not part of.
//
// Everything here is fail-closed: when a row's feed cannot be established
// unambiguously, it is not published to any feed channel.

/** feedId of every note whose id appears in the blob. */
export function feedsReferencedByPk(
  pkBase64: string,
  noteFeeds: ReadonlyMap<string, string>,
): Set<string> {
  const found = new Set<string>();
  let text: string;
  try {
    const bin = atob(pkBase64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    text = new TextDecoder().decode(bytes);
  } catch {
    return found; // undecodable blob — treat as "unknown", i.e. don't publish
  }
  for (const [id, feedId] of noteFeeds) {
    if (id && text.includes(id)) found.add(feedId);
  }
  return found;
}

/**
 * The feed a row belongs to, or null when that is not unambiguous — the blob
 * names notes from several feeds, or none we recognise.
 */
export function soleFeedForPk(
  pkBase64: string,
  noteFeeds: ReadonlyMap<string, string>,
): string | null {
  const feeds = feedsReferencedByPk(pkBase64, noteFeeds);
  if (feeds.size !== 1) return null;
  return feeds.values().next().value ?? null;
}

/** True only when every note the row names lives in `feedId`. */
export function pkBelongsToFeed(
  pkBase64: string,
  noteFeeds: ReadonlyMap<string, string>,
  feedId: string,
): boolean {
  return soleFeedForPk(pkBase64, noteFeeds) === feedId;
}

/** Memoized wrapper — one note row yields many column-rows sharing a pk. */
export function makePkFeedResolver(noteFeeds: ReadonlyMap<string, string>) {
  const cache = new Map<string, string | null>();
  return (pkBase64: string): string | null => {
    const hit = cache.get(pkBase64);
    if (hit !== undefined) return hit;
    const resolved = soleFeedForPk(pkBase64, noteFeeds);
    cache.set(pkBase64, resolved);
    return resolved;
  };
}

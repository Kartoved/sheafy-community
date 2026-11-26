/**
 * Identifier generation for notes and feeds.
 *
 * These ids are the primary keys CR-SQLite merges on. Two rows that happen to
 * share an id are not two rows — they are one, silently merged, and the loser's
 * content is gone. So the only thing that matters here is that a collision must
 * be impossible in practice, across every device the user syncs and every
 * member of a shared feed generating ids independently.
 *
 * The previous generator was `Math.random().toString(36).substring(2, 9)`:
 * seven base-36 characters, a space of 7.8e10. By the birthday bound that is a
 * ~1.6% chance of a collision at 50k notes and ~22% at 200k — far too close for
 * something whose failure mode is losing a note without a trace. It also drew
 * from `Math.random()`, whose internal state is recoverable from a few outputs,
 * making future ids predictable to anyone who sees a handful of them (a shared
 * feed member does).
 *
 * `crypto.getRandomValues` removes both problems: collisions stay
 * negligible past any plausible note count, and ids carry no predictable
 * structure. Existing short ids keep working — ids are opaque, nothing parses
 * them, and nothing needs migrating.
 */

/**
 * 22 characters, one drawn from each random byte. 64 divides 256 exactly, so
 * masking a byte to 6 bits is uniform — no modulo bias, no rejection sampling,
 * and no bit-packing arithmetic to get subtly wrong. It spends more randomness
 * than it strictly needs, which costs nothing and keeps the code auditable.
 */
const ID_LENGTH = 22;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** A random, URL-safe id carrying 132 bits of entropy. */
export function newId(): string {
  const bytes = new Uint8Array(ID_LENGTH);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < ID_LENGTH; i++) out += ALPHABET[bytes[i] & 0x3f];
  return out;
}

/** Id for a new note. */
export const newNoteId = (): string => newId();

/**
 * Id for a new feed. Keeps the `feed-` prefix, which the sync engine uses to
 * recognise a feed id inside a changeset row.
 *
 * Feed ids are the one identifier that travels in CLEARTEXT: shared-feed events
 * carry it in the Nostr `t` tag, because the relay has to index it to route
 * subscriptions. A predictable feed id would let someone subscribe to a feed's
 * traffic and collect its ciphertext — they still could not read it without the
 * key, but they should not get the chance to try.
 */
export const newFeedId = (): string => `feed-${newId()}`;

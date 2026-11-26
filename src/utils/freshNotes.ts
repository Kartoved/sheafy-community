// Ids of шифы the user created moments ago, so their card can animate in.
//
// Keyed by id and consumed on first sight — never "animate on mount": the
// virtualizer remounts cards on every scroll, and the whole feed would keep
// sliding in. A mark nobody consumes (the card is off-screen, or in another
// feed) just expires.

const TTL_MS = 3000;
const fresh = new Map<string, number>();

export function markFresh(id: string): void {
  fresh.set(id, Date.now());
}

/** True once for a just-created id, then false forever. */
export function takeFresh(id: string): boolean {
  const at = fresh.get(id);
  if (at === undefined) return false;
  fresh.delete(id);
  return Date.now() - at < TTL_MS;
}

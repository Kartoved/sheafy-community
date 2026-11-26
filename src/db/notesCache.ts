// Module-level caches for decrypted + parsed note data.
//
// Both caches are keyed by note id and validated against `updated_at`.
// On a refetch, only rows whose `updated_at` changed pay the AES-GCM /
// JSON parse / TipTap traversal cost. Switching feeds or views reuses
// everything from previous loads.
//
// Caches are cleared on key rotation / logout via `clearNotesCache()`.
//
// `updated_at` alone is NOT a sound validator for synced rows. CR-SQLite merges
// column by column: when two devices touch the same note, `properties` can come
// from one and `updated_at` from the other, so the ciphertext changes while
// `updated_at` stays put — and a cache keyed on it serves the old plaintext (the
// "status didn't sync" bug). Rows also arrive split across events, so the
// properties column can land before or after its updated_at. So every entry also
// pins a fingerprint of the ciphertext it was decrypted from. Each encryption
// draws a fresh random nonce, which sits at the front of the encoded string, so
// a short prefix identifies one specific ciphertext.

/** Prefix + base64 of the 24-byte nonce = 5 + 32 chars. */
const FINGERPRINT_LEN = 37;

export function cipherFingerprint(s: string | null | undefined): string {
  if (typeof s !== 'string') return '';
  // Legacy plaintext rows have no nonce — the whole value is its own identity.
  return s.startsWith('enc') ? s.slice(0, FINGERPRINT_LEN) : s;
}

/**
 * A stored fingerprint is undefined when the entry was pre-seeded by a local
 * writer, which knows the plaintext but not (at that point) the row it is about
 * to read back. The first read pins it; from then on it is checked.
 */
function fingerprintMatches(stored: string | undefined, enc: string | undefined): boolean {
  return stored === undefined || enc === undefined || stored === cipherFingerprint(enc);
}

interface DecryptedEntry {
  updated_at: number;
  content: string;
  properties: string;
  contentFp?: string;
  propsFp?: string;
}

interface ParsedEntry {
  updated_at: number;
  content: string;
  properties: string;
  parsed: { props: any; text: string };
}

interface PropsEntry {
  updated_at: number;
  properties: string;
  propsFp?: string;
}

interface ParsedPropsEntry {
  updated_at: number;
  /** The plaintext it was parsed from — the parse is only as fresh as that. */
  properties: string;
  props: any;
}

const decryptCache = new Map<string, DecryptedEntry>();
const parseCache = new Map<string, ParsedEntry>();
// Properties-only caches for the aggregation stream, which decrypts/parses just
// `properties` for the whole table (content is decrypted lazily for tasks only).
const propsCache = new Map<string, PropsEntry>();
const parsedPropsCache = new Map<string, ParsedPropsEntry>();

export function getOrDecrypt(
  id: string,
  updated_at: number,
  encContent: string,
  encProperties: string,
  dec: (s: string) => string,
): { content: string; properties: string } {
  const hit = peekDecryptCache(id, updated_at, encContent, encProperties);
  if (hit) return hit;

  let content = '[Ошибка расшифровки]';
  let properties = '{}';
  let contentOk = false;
  let propsOk = false;
  try { content = dec(encContent); contentOk = true; } catch { /* keep fallback */ }
  try { properties = dec(encProperties); propsOk = true; } catch { /* keep fallback */ }

  // Don't cache failures — a missing FEK may arrive later (e.g. via invite import),
  // and we'd otherwise serve the stale error string until updated_at changes.
  if (contentOk && propsOk) {
    putDecryptCache(id, updated_at, content, properties, encContent, encProperties);
  }
  return { content, properties };
}

/** Sync cache lookup without invoking the fallback decrypt. Used by the
 *  worker path to separate hits from misses before posting a batch. */
export function peekDecryptCache(
  id: string,
  updated_at: number,
  encContent?: string,
  encProperties?: string,
): { content: string; properties: string } | null {
  const hit = decryptCache.get(id);
  if (!hit || hit.updated_at !== updated_at) return null;
  if (!fingerprintMatches(hit.contentFp, encContent) || !fingerprintMatches(hit.propsFp, encProperties)) {
    return null;
  }
  if (hit.contentFp === undefined && encContent !== undefined) hit.contentFp = cipherFingerprint(encContent);
  if (hit.propsFp === undefined && encProperties !== undefined) hit.propsFp = cipherFingerprint(encProperties);
  return { content: hit.content, properties: hit.properties };
}

/** Populate the cache — from a decrypt result (pass the ciphertext it came
 *  from), or from a local writer pre-seeding plaintext (omit it). */
export function putDecryptCache(
  id: string,
  updated_at: number,
  content: string,
  properties: string,
  encContent?: string,
  encProperties?: string,
): void {
  decryptCache.set(id, {
    updated_at, content, properties,
    contentFp: encContent === undefined ? undefined : cipherFingerprint(encContent),
    propsFp: encProperties === undefined ? undefined : cipherFingerprint(encProperties),
  });
}

/** Properties-only cache lookup. Reuses a full decrypt-cache entry when present
 *  (e.g. the feed view already decrypted this note) before falling back to the
 *  props-only cache. Returns null on miss. */
export function peekPropsCache(id: string, updated_at: number, encProperties?: string): string | null {
  const full = decryptCache.get(id);
  if (full && full.updated_at === updated_at && fingerprintMatches(full.propsFp, encProperties)) {
    if (full.propsFp === undefined && encProperties !== undefined) full.propsFp = cipherFingerprint(encProperties);
    return full.properties;
  }
  const p = propsCache.get(id);
  if (p && p.updated_at === updated_at && fingerprintMatches(p.propsFp, encProperties)) return p.properties;
  return null;
}

/** Populate the props-only cache from a decryptProps result. */
export function putPropsCache(id: string, updated_at: number, properties: string, encProperties?: string): void {
  propsCache.set(id, {
    updated_at, properties,
    propsFp: encProperties === undefined ? undefined : cipherFingerprint(encProperties),
  });
}

/** Parse + cache a note's `properties` JSON, keyed by updated_at. */
export function getOrParseProps(id: string, updated_at: number, properties: string): any {
  const hit = parsedPropsCache.get(id);
  if (hit && hit.updated_at === updated_at && hit.properties === properties) return hit.props;
  let props: any = {};
  try { props = JSON.parse(properties || '{}'); } catch { /* keep empty */ }
  parsedPropsCache.set(id, { updated_at, properties, props });
  return props;
}

export function getOrParse(
  id: string,
  updated_at: number,
  content: string,
  properties: string,
): { props: any; text: string } {
  const hit = parseCache.get(id);
  if (hit && hit.updated_at === updated_at && hit.content === content && hit.properties === properties) {
    return hit.parsed;
  }

  let props: any = {};
  try { props = JSON.parse(properties || '{}'); } catch { /* keep empty */ }
  const text = extractPlainText(content).toLocaleLowerCase();
  const parsed = { props, text };
  // Don't cache when decryption failed — the same updated_at may later be
  // served with correct data (e.g. after the FEK for a shared feed loads).
  if (content !== '[Ошибка расшифровки]') parseCache.set(id, { updated_at, content, properties, parsed });
  return parsed;
}

/** Walk the decrypt cache and return a sorted list of unique skill names
 *  used across notes the user has already loaded. Lowercase by convention. */
export function getAllSkillNames(): string[] {
  const names = new Set<string>();
  const collect = (propsJson: string) => {
    try {
      const n = JSON.parse(propsJson)?.skill?.name;
      if (typeof n === 'string' && n.length > 0) names.add(n);
    } catch { /* skip */ }
  };
  // Scan both the full decrypt cache (feed view) and the props-only cache
  // (aggregation stream covers all feeds), so autocomplete sees every skill.
  for (const entry of decryptCache.values()) collect(entry.properties);
  for (const entry of propsCache.values()) collect(entry.properties);
  return [...names].sort();
}

export function clearNotesCache(): void {
  decryptCache.clear();
  parseCache.clear();
  propsCache.clear();
  parsedPropsCache.clear();
}

export function dropFromNotesCache(id: string): void {
  decryptCache.delete(id);
  parseCache.delete(id);
  propsCache.delete(id);
  parsedPropsCache.delete(id);
}

// ── Plain-text + tag extraction (lives here to avoid Feed↔hooks circular import) ──

export function extractPlainText(content: string, skipCode = false): string {
  try {
    const doc = JSON.parse(content);
    const getText = (node: any): string => {
      if (skipCode) {
        if (node.type === 'codeBlock') return '';
        if (node.marks?.some((m: any) => m.type === 'code')) return '';
      }
      if (node.type === 'text') return node.text || '';
      return (node.content || []).map(getText).join(' ');
    };
    return getText(doc);
  } catch {
    return content;
  }
}

export function extractTags(content: string): string[] {
  const text = extractPlainText(content, true);
  const matches = text.match(/#[\w\u0400-\u04FF][\w\u0400-\u04FF0-9_]*/gi) || [];
  return [...new Set(matches.map((t: string) => t.toLocaleLowerCase()))];
}

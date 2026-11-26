// Streak / daily-login tracking — pure logic, no side effects.
//
// Model:
// - User opens app → recomputeStreak() is called with today's local date.
// - Same day as last login: no-op.
// - Day after last login: streak +1, possibly earn a freeze (every 7th day).
// - Multiple days gap: spend freezes 1-per-missed-day. If freezes cover the
//   gap → streak +1 (continues). If not enough → streak resets to 1.
//
// Freezes: max 3 in inventory. Earned every 7 consecutive days.
// Multiplier: streak% bonus to skill XP, capped at +100% (i.e. 2× max).

export const MAX_FREEZES = 3;
export const FREEZE_EARN_INTERVAL = 7; // every Nth streak day
export const MULTIPLIER_CAP = 100;     // percent

export interface StreakState {
  lastLogin: string;   // 'YYYY-MM-DD' (device local time)
  current: number;
  longest: number;
  freezes: number;
}

export const EMPTY_STREAK: StreakState = {
  lastLogin: '',
  current: 0,
  longest: 0,
  freezes: 0,
};

// Local-time date in YYYY-MM-DD. Pure: takes Date for testability.
export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// Whole-day diff between two YYYY-MM-DD strings (b - a). DST-safe via UTC
// midnight comparison — both dates represent local calendar days, we just
// need the number of calendar days between them.
function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const at = Date.UTC(ay, am - 1, ad);
  const bt = Date.UTC(by, bm - 1, bd);
  return Math.round((bt - at) / 86400000);
}

export function recomputeStreak(state: StreakState, today: string): StreakState {
  // First-ever login
  if (!state.lastLogin) {
    return {
      lastLogin: today,
      current: 1,
      longest: Math.max(state.longest, 1),
      freezes: state.freezes,
    };
  }

  const diff = dayDiff(state.lastLogin, today);

  // Same day → no change
  if (diff === 0) return state;

  // Clock skew or manually set date in the past — keep state, just don't crash
  if (diff < 0) return state;

  // Consecutive day
  if (diff === 1) {
    const next = state.current + 1;
    const earnFreeze = next > 0 && next % FREEZE_EARN_INTERVAL === 0;
    return {
      lastLogin: today,
      current: next,
      longest: Math.max(state.longest, next),
      freezes: earnFreeze ? Math.min(state.freezes + 1, MAX_FREEZES) : state.freezes,
    };
  }

  // Gap of N missed days (between yesterday's slot and today)
  const missed = diff - 1;

  if (missed <= state.freezes) {
    // Freezes cover the gap — streak continues, today counts as +1
    const next = state.current + 1;
    const usedFreezes = state.freezes - missed;
    const earnFreeze = next > 0 && next % FREEZE_EARN_INTERVAL === 0;
    return {
      lastLogin: today,
      current: next,
      longest: Math.max(state.longest, next),
      freezes: earnFreeze ? Math.min(usedFreezes + 1, MAX_FREEZES) : usedFreezes,
    };
  }

  // Streak broken — reset to 1 (today counts as start of new streak)
  return {
    lastLogin: today,
    current: 1,
    longest: state.longest,
    freezes: 0,
  };
}

// Percent multiplier applied to skill XP on done-task transitions.
// Returns the percent value (e.g. 50 means +50% → 1.5× XP).
export function streakMultiplier(streak: number): number {
  return Math.min(Math.max(0, streak), MULTIPLIER_CAP);
}

// Milliseconds until next local-time midnight + 1 second buffer.
// Used by the React hook to schedule the daily recompute.
export function msUntilNextMidnight(now: Date = new Date()): number {
  const next = new Date(now);
  next.setHours(24, 0, 1, 0); // tomorrow 00:00:01 local
  return next.getTime() - now.getTime();
}

// ─── Login log ────────────────────────────────────────────────────────────
//
// Why a log instead of the summary above: the summary is a single opaque value,
// and two summaries cannot be merged — from "I have 10" and "I have 1" there is
// no way to recover the truth, only to pick one. CR-SQLite picks by column
// version, effectively at random, so a device coming back after a break could
// overwrite a live streak with its own stale reset.
//
// A log of which calendar days the app was opened merges by union instead, and
// union has no losing side. Each device owns its own log row and only ever
// writes that one, so devices never contend for the same value at all; the
// streak is derived from the union of every device's log.
//
// Storage is a bitmask — one bit per day — so a year of history costs ~46 bytes
// encoded, less than the four-field summary it replaces.

/**
 * Days kept per device. Beyond this the window slides and the oldest days fall
 * off, capping a reported streak at this length — far past any real one, and it
 * buys the model complete freedom from carry-over bookkeeping.
 */
export const LOG_WINDOW_DAYS = 400;

export interface LoginLog {
  /** 'YYYY-MM-DD' that bit 0 refers to. Empty for a log with no days yet. */
  since: string;
  /** Hex, 4 days per character, little-endian within each: bit i => since + i. */
  mask: string;
  /**
   * Longest streak this device has ever observed. Kept explicitly because a
   * record older than the window can't be re-derived from the log. Monotonic
   * per device and merged by max across devices, so it can only ever grow.
   */
  longest: number;
}

export const EMPTY_LOG: LoginLog = { since: '', mask: '', longest: 0 };

/** Calendar-day arithmetic on a date key. Noon avoids DST midnight edges. */
export function shiftDateKey(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + days, 12));
}

function decodeMask(mask: string): boolean[] {
  const bits: boolean[] = [];
  for (const ch of mask) {
    const v = parseInt(ch, 16);
    if (Number.isNaN(v)) return bits; // truncate at the first bad char
    bits.push(!!(v & 1), !!(v & 2), !!(v & 4), !!(v & 8));
  }
  return bits;
}

function encodeMask(bits: boolean[]): string {
  let last = -1;
  for (let i = bits.length - 1; i >= 0; i--) if (bits[i]) { last = i; break; }
  if (last < 0) return '';
  let out = '';
  for (let i = 0; i <= last; i += 4) {
    let v = 0;
    if (bits[i]) v |= 1;
    if (bits[i + 1]) v |= 2;
    if (bits[i + 2]) v |= 4;
    if (bits[i + 3]) v |= 8;
    out += v.toString(16);
  }
  return out;
}

/** Every day recorded in the log, ascending. */
export function logDays(log: LoginLog): string[] {
  if (!log.since) return [];
  const bits = decodeMask(log.mask);
  const days: string[] = [];
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) days.push(shiftDateKey(log.since, i));
  }
  return days;
}

/** Record one day. Idempotent — re-adding a day already present changes nothing. */
export function addLoginDay(log: LoginLog, day: string): LoginLog {
  if (!log.since) return { ...log, since: day, mask: encodeMask([true]) };

  let since = log.since;
  let bits = decodeMask(log.mask);
  let offset = dayDiff(since, day);

  if (offset < 0) {
    // Earlier than anything recorded — re-anchor and pad the gap.
    const pad = new Array(-offset).fill(false);
    bits = pad.concat(bits);
    since = day;
    offset = 0;
  }

  if (offset >= bits.length) bits.length = offset + 1;
  for (let i = 0; i < bits.length; i++) if (bits[i] === undefined) bits[i] = false;
  bits[offset] = true;

  // Slide the window forward once it outgrows the cap.
  if (bits.length > LOG_WINDOW_DAYS) {
    const drop = bits.length - LOG_WINDOW_DAYS;
    bits = bits.slice(drop);
    since = shiftDateKey(since, drop);
  }

  return { since, mask: encodeMask(bits), longest: log.longest };
}

/**
 * Fold a legacy summary into a log: a streak of N means the N days ending at
 * `lastLogin` were all logins, which is exactly what the summary asserts.
 */
export function logFromLegacyState(state: StreakState): LoginLog {
  let log: LoginLog = { ...EMPTY_LOG, longest: Math.max(0, state.longest || 0) };
  if (!state.lastLogin) return log;
  const span = Math.max(1, Math.min(state.current || 1, LOG_WINDOW_DAYS));
  for (let i = span - 1; i >= 0; i--) {
    log = addLoginDay(log, shiftDateKey(state.lastLogin, -i));
  }
  return log;
}

/**
 * Rebuild the streak by replaying the union of every device's days through the
 * same day-by-day rules a single device applies live, so freezes are earned and
 * spent identically no matter how the days were split across devices.
 */
export function deriveStreak(days: string[], today: string): StreakState {
  const sorted = Array.from(new Set(days)).filter(d => d && d <= today).sort();
  let state = EMPTY_STREAK;
  for (const d of sorted) state = recomputeStreak(state, d);
  // No-op when today is already in the set; otherwise it ages the streak to
  // today, which is what breaks it after a gap.
  return recomputeStreak(state, today);
}

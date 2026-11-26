import { useEffect, useRef, useState, useCallback } from 'react';
import { useDB } from '../db/DBContext';
import { useCrypto } from '../crypto/CryptoContext';
import { getSiteId } from '../sync/changeset';
import { SyncEvents } from '../sync/events';
import { showToast } from '../components/Toast';
import {
  StreakState, EMPTY_STREAK, LoginLog, EMPTY_LOG,
  dateKey, deriveStreak, addLoginDay, logDays, logFromLegacyState,
  streakMultiplier, msUntilNextMidnight,
} from '../utils/streak';

// Each device owns exactly one row, keyed by its CR-SQLite site id, and only
// ever writes that row. Devices therefore never contend for the same value, so
// there is no last-writer-wins race to lose a day to; the streak is derived
// from the union of every row. See the model notes in utils/streak.ts.
const LOG_KEY_PREFIX = 'streak_log_';
const LEGACY_KEY = 'streak';

// Streak day thresholds that trigger a celebratory toast on advance.
const MILESTONES = [7, 30, 100];

function statesEqual(a: StreakState, b: StreakState): boolean {
  return a.lastLogin === b.lastLogin
    && a.current === b.current
    && a.longest === b.longest
    && a.freezes === b.freezes;
}

function logsEqual(a: LoginLog, b: LoginLog): boolean {
  return a.since === b.since && a.mask === b.mask && a.longest === b.longest;
}

export interface StreakInfo {
  state: StreakState;
  multiplier: number; // percent — applied to skill XP at done-transition
  /** Every day the app was opened, any device, sorted 'YYYY-MM-DD' (the log window: ~400 days). */
  days: string[];
}

const EMPTY_INFO: StreakInfo = { state: EMPTY_STREAK, multiplier: 0, days: [] };

export function useStreak(): StreakInfo {
  const db = useDB();
  const { encrypt, decrypt } = useCrypto();
  const [info, setInfo] = useState<StreakInfo>(EMPTY_INFO);
  const stateRef = useRef<StreakState>(EMPTY_STREAK);
  const daysRef = useRef<string[]>([]);
  const ownKeyRef = useRef<string | null>(null);
  const ownLogRef = useRef<LoginLog>(EMPTY_LOG);
  const midnightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Suppresses the milestone toast for the first computation. Otherwise merely
   * opening the app, or a peer's history arriving over sync, would congratulate
   * the user on a milestone they crossed days ago.
   */
  const hydratedRef = useRef(false);

  const cryptoRef = useRef({ encrypt, decrypt });
  cryptoRef.current = { encrypt, decrypt };

  /** Write this device's own row. Never touches any other device's. */
  const persistOwn = useCallback(async (log: LoginLog) => {
    const key = ownKeyRef.current;
    if (!key) return;
    try {
      const encLog = cryptoRef.current.encrypt(JSON.stringify(log));
      await db.exec(
        `INSERT OR REPLACE INTO user_settings (key, value) VALUES (?, ?)`,
        [key, encLog]
      );
    } catch (err) {
      console.warn('[streak] persist failed', err);
    }
  }, [db]);

  /**
   * Read every device's log, union the days, and derive the streak. Also
   * records today into our own log — the user is here, that is what a login is.
   */
  const sync = useCallback(async () => {
    const ownKey = ownKeyRef.current;
    if (!ownKey) return;

    let rows: Array<{ key: string; value: string }> = [];
    try {
      rows = await db.execO(
        `SELECT key, value FROM user_settings WHERE key LIKE ?`,
        [`${LOG_KEY_PREFIX}%`]
      ) as Array<{ key: string; value: string }>;
    } catch (err) {
      console.warn('[streak] load failed', err);
      return;
    }

    const allDays: string[] = [];
    let bestLongest = 0;
    let ownLog: LoginLog = EMPTY_LOG;

    for (const row of rows) {
      if (!row.value) continue;
      let log: LoginLog;
      try {
        const parsed = JSON.parse(cryptoRef.current.decrypt(row.value));
        if (!parsed || typeof parsed.mask !== 'string') continue;
        log = {
          since: typeof parsed.since === 'string' ? parsed.since : '',
          mask: parsed.mask,
          longest: typeof parsed.longest === 'number' ? parsed.longest : 0,
        };
      } catch { continue; } // corrupt row — the other devices still carry the days
      allDays.push(...logDays(log));
      bestLongest = Math.max(bestLongest, log.longest);
      if (row.key === ownKey) ownLog = log;
    }

    // Fold in the pre-log summary this device used to keep. Done on EVERY pass,
    // not once behind a flag: adding days is idempotent, so re-reading costs one
    // small query and nothing else.
    //
    // The flag was a real bug. useStreak is mounted twice (App and
    // OverviewScreen), so two syncs run at once over one shared flag: the first
    // claimed the migration while the second — having already read an empty log
    // set — skipped it, computed a streak of just today, and wrote that over the
    // migrated log. A streak of any length collapsed to 1.
    try {
      const legacy = await db.execO(
        `SELECT value FROM user_settings WHERE key = ?`, [LEGACY_KEY]
      ) as Array<{ value: string }>;
      if (legacy.length > 0 && legacy[0].value) {
        const old = JSON.parse(cryptoRef.current.decrypt(legacy[0].value));
        if (old && typeof old.current === 'number') {
          const migrated = logFromLegacyState({
            lastLogin: old.lastLogin || '',
            current: old.current || 0,
            longest: old.longest || 0,
            freezes: old.freezes || 0,
          });
          for (const d of logDays(migrated)) ownLog = addLoginDay(ownLog, d);
          ownLog = { ...ownLog, longest: Math.max(ownLog.longest, migrated.longest) };
          allDays.push(...logDays(migrated));
          bestLongest = Math.max(bestLongest, migrated.longest);
        }
      }
    } catch { /* nothing usable to migrate */ }

    const today = dateKey(new Date());
    const withToday = addLoginDay(ownLog, today);
    allDays.push(today);

    const derived = deriveStreak(allDays, today);
    const next: StreakState = {
      ...derived,
      longest: Math.max(derived.longest, bestLongest),
    };

    // Record our own contribution, and carry the record forward so it survives
    // the log window sliding past it.
    const nextOwn: LoginLog = { ...withToday, longest: Math.max(withToday.longest, next.longest) };
    if (!logsEqual(nextOwn, ownLog)) {
      ownLogRef.current = nextOwn;
      await persistOwn(nextOwn);
    }

    const days = [...new Set(allDays)].sort();
    if (statesEqual(stateRef.current, next) && days.length === daysRef.current.length) { hydratedRef.current = true; return; }
    const prev = stateRef.current;
    stateRef.current = next;
    daysRef.current = days;
    setInfo({ state: next, multiplier: streakMultiplier(next.current), days });

    if (hydratedRef.current && next.current > prev.current) {
      const crossed = MILESTONES.find(m => prev.current < m && next.current >= m);
      if (crossed) {
        showToast(`🔥 ${crossed} дней подряд! Бонус к XP: +${Math.min(crossed, 100)}%`, 'success');
      }
    }
    hydratedRef.current = true;
  }, [db, persistOwn]);

  // Resolve this device's row key, then load. Everything else waits on the key.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const siteId = await getSiteId(db);
        if (cancelled) return;
        ownKeyRef.current = `${LOG_KEY_PREFIX}${siteId}`;
      } catch (err) {
        console.warn('[streak] site id unavailable — streak disabled', err);
        return;
      }
      await sync();
    })();

    // Reload on local writes to user_settings and on applied remote changesets.
    const cleanupUpdate = db.onUpdate((_: any, __: any, tblName: string) => {
      if (tblName === 'user_settings') void sync();
    });
    const syncListener = () => { void sync(); };
    SyncEvents.addEventListener('sync', syncListener);

    return () => {
      cancelled = true;
      cleanupUpdate?.();
      SyncEvents.removeEventListener('sync', syncListener);
    };
  }, [db, sync]);

  // Midnight scheduler — fires once at next 00:00:01 local, then reschedules.
  useEffect(() => {
    const schedule = () => {
      midnightTimerRef.current = setTimeout(() => {
        void sync();
        schedule();
      }, msUntilNextMidnight());
    };
    schedule();
    return () => {
      if (midnightTimerRef.current) clearTimeout(midnightTimerRef.current);
    };
  }, [sync]);

  // Wake-up triggers — visibility / focus pull current date and reconcile.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void sync();
    };
    const onFocus = () => { void sync(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [sync]);

  return info;
}

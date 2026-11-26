// Numbers for the profile's «расту ли я» blocks. Pure: notes in, figures out.
//
// Attribution mirrors useSkillStats — in a shared feed only what *I* did
// counts: шифы I wrote, tasks I closed (done_by, author_id for legacy rows),
// sessions I ran. Session logs (props.pomodoro) are records of focus time,
// never «шифы» or «закрытые задачи».
//
// Weeks are calendar weeks, Monday first. "This week" is compared with the
// same span of last week (Mon..today vs Mon..same weekday), so a Monday
// morning isn't measured against a whole finished week.

import { dateKey, shiftDateKey } from './streak';
import { getNoteKind } from './noteKind';

export interface StatNote {
  props: any;
  createdAt: number;
  authorId: string | null;
}

export interface Totals {
  shifs: number;     // шифы written
  closed: number;    // tasks closed
  focusMin: number;  // pomodoro minutes
  xp: number;        // XP earned (tasks + sessions)
}

export interface DayActivity { login: boolean; count: number }

export interface ProfileStats {
  week: { current: Totals; previous: Totals; previousFull: Totals; daysElapsed: number };
  /** HEATMAP_WEEKS × 7 days, oldest week first, Monday first. Future days are null. */
  heatmap: { weekStarts: string[]; days: (DayActivity | null)[][]; max: number };
  /** FLOW_WEEKS weeks, oldest first: tasks created vs tasks closed. */
  flow: { weekStart: string; created: number; closed: number }[];
  /** XP per skill earned this calendar week. */
  skillXpThisWeek: Map<string, number>;
  allTime: Totals & { activeDays: number };
}

export const HEATMAP_WEEKS = 26;
export const FLOW_WEEKS = 8;

const EMPTY_TOTALS = (): Totals => ({ shifs: 0, closed: 0, focusMin: 0, xp: 0 });

/** Monday of the week containing `day` ('YYYY-MM-DD'). */
export function weekStartOf(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const dow = (new Date(y, m - 1, d).getDay() + 6) % 7; // Mon=0
  return shiftDateKey(day, -dow);
}

const isMine = (authorId: string | null, me: string | null) =>
  !authorId || authorId === 'local-user' || authorId === me;

function doneByMe(p: any, authorId: string | null, me: string | null): boolean {
  if (typeof p.done_by === 'string') return p.done_by === me;
  return isMine(authorId, me);
}

/** XP a done entry earned — the same sum useSkillStats counts. */
export function earnedXp(p: any): number {
  const skill = p.skill;
  if (!skill || typeof skill.xp !== 'number') return 0;
  const base = Math.max(0, Math.floor(skill.xp));
  const bonus = typeof skill.streakBonus === 'number' ? Math.max(0, skill.streakBonus) : 0;
  return Math.floor(base * (1 + bonus / 100));
}

interface Event { day: string; kind: 'shif' | 'task' | 'closed' | 'session'; minutes?: number; xp?: number; skill?: string }

/** Flatten notes into dated events. */
function eventsOf(notes: Iterable<StatNote>, me: string | null): Event[] {
  const out: Event[] = [];
  for (const n of notes) {
    const p = n.props ?? {};
    const session = p.pomodoro === true;
    if (!session && n.createdAt > 0 && isMine(n.authorId, me)) {
      const day = dateKey(new Date(n.createdAt));
      out.push({ day, kind: 'shif' });
      if (getNoteKind(p) === 'task') out.push({ day, kind: 'task' });
    }
    if (p.status === 'done' && typeof p.completed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.completed_at)
        && doneByMe(p, n.authorId, me)) {
      const skill = typeof p.skill?.name === 'string' ? p.skill.name : undefined;
      if (session) {
        out.push({ day: p.completed_at, kind: 'session', minutes: Math.max(0, Math.floor(p.skill?.xp ?? 0)), xp: earnedXp(p), skill });
      } else {
        out.push({ day: p.completed_at, kind: 'closed', xp: earnedXp(p), skill });
      }
    }
  }
  return out;
}

function add(t: Totals, e: Event): void {
  if (e.kind === 'shif') t.shifs++;
  else if (e.kind === 'closed') { t.closed++; t.xp += e.xp ?? 0; }
  else if (e.kind === 'session') { t.focusMin += e.minutes ?? 0; t.xp += e.xp ?? 0; }
}

export function computeProfileStats(
  notes: Iterable<StatNote>,
  me: string | null,
  loginDays: Iterable<string>,
  now: Date = new Date(),
): ProfileStats {
  const today = dateKey(now);
  const thisWeek = weekStartOf(today);
  const lastWeek = shiftDateKey(thisWeek, -7);
  const daysElapsed = Math.round((Date.parse(today) - Date.parse(thisWeek)) / 86_400_000) + 1;
  const lastWeekSameDay = shiftDateKey(lastWeek, daysElapsed - 1);

  const events = eventsOf(notes, me);
  const logins = new Set(loginDays);

  const week = { current: EMPTY_TOTALS(), previous: EMPTY_TOTALS(), previousFull: EMPTY_TOTALS(), daysElapsed };
  const allTime = { ...EMPTY_TOTALS(), activeDays: 0 };
  const skillXpThisWeek = new Map<string, number>();
  const perDay = new Map<string, number>();
  const activeDays = new Set<string>(logins);

  for (const e of events) {
    if (e.kind !== 'task') {
      add(allTime, e);
      perDay.set(e.day, (perDay.get(e.day) ?? 0) + 1);
      activeDays.add(e.day);
    }
    if (e.kind === 'task') continue;
    if (e.day >= thisWeek && e.day <= today) {
      add(week.current, e);
      if (e.skill && e.xp) skillXpThisWeek.set(e.skill, (skillXpThisWeek.get(e.skill) ?? 0) + e.xp);
    }
    if (e.day >= lastWeek && e.day < thisWeek) {
      add(week.previousFull, e);
      if (e.day <= lastWeekSameDay) add(week.previous, e);
    }
  }
  allTime.activeDays = activeDays.size;

  // Heatmap: a lit cell is a day the app was opened; its intensity is what got done.
  const heatStart = shiftDateKey(thisWeek, -7 * (HEATMAP_WEEKS - 1));
  const weekStarts: string[] = [];
  const days: (DayActivity | null)[][] = [];
  let max = 0;
  for (let w = 0; w < HEATMAP_WEEKS; w++) {
    const ws = shiftDateKey(heatStart, 7 * w);
    weekStarts.push(ws);
    const col: (DayActivity | null)[] = [];
    for (let d = 0; d < 7; d++) {
      const day = shiftDateKey(ws, d);
      if (day > today) { col.push(null); continue; }
      const count = perDay.get(day) ?? 0;
      // Activity implies presence even if the login log predates the day.
      col.push({ login: logins.has(day) || count > 0, count });
      if (count > max) max = count;
    }
    days.push(col);
  }

  // Flow: tasks created vs closed per week.
  const flowStart = shiftDateKey(thisWeek, -7 * (FLOW_WEEKS - 1));
  const flow = Array.from({ length: FLOW_WEEKS }, (_, i) => ({ weekStart: shiftDateKey(flowStart, 7 * i), created: 0, closed: 0 }));
  for (const e of events) {
    if (e.kind !== 'task' && e.kind !== 'closed') continue;
    if (e.day < flowStart || e.day > today) continue;
    const idx = Math.floor((Date.parse(weekStartOf(e.day)) - Date.parse(flowStart)) / (7 * 86_400_000));
    const slot = flow[idx];
    if (!slot) continue;
    if (e.kind === 'task') slot.created++; else slot.closed++;
  }

  return { week, heatmap: { weekStarts, days, max }, flow, skillXpThisWeek, allTime };
}

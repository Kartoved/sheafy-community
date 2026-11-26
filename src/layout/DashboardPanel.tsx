import React, { useState, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Play, Pause, SkipForward, Coffee, RotateCcw, X } from 'lucide-react';
import type { DashboardStats } from '../db/useDashboardStats';
import { PomodoroState, PomodoroActions, formatPomodoroTime } from '../hooks/usePomodoro';
import type { StreakInfo } from '../hooks/useStreak';
import { useRpgMode } from '../hooks/useRpgMode';
import { IconChevronRight, StreakFlame, FreezeCrystal, XpBolt } from '../components/icons';
import { formatFocusTime, type DayPlan } from '../utils/pomodoroEstimate';
import { statusLabel } from '../utils/statusLabels';
import { pluralRu } from '../utils/pluralRu';

// ── Tooltip ───────────────────────────────────────────────────────────
// Only on hover-capable (non-touch) devices. On touch, a tap fires
// mouseenter but mouseleave often never does, so the tooltip would stick
// ("Пауза" hangs forever). Skip it entirely there.
const CAN_HOVER = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(hover: hover)').matches;

const Tip = ({ text, children }: { text: string; children: React.ReactElement }) => {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback((e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    timerRef.current = setTimeout(() => {
      setPos({ top: r.top + r.height / 2, left: r.right + 8 });
    }, 300);
  }, []);

  const hide = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setPos(null);
  }, []);

  if (!CAN_HOVER) return children;

  return (
    <>
      {React.cloneElement(children, { onMouseEnter: show, onMouseLeave: hide })}
      {pos && createPortal(
        <div
          className="sn-portal-tooltip"
          style={{
            position: 'fixed',
            top: pos.top,
            left: pos.left,
            transform: 'translateY(-50%)',
            background: 'var(--bg)',
            border: '1px solid var(--line-strong)',
            borderRadius: '5px',
            padding: '4px 8px',
            fontSize: '0.72rem',
            color: 'var(--text)',
            whiteSpace: 'nowrap',
            pointerEvents: 'none',
            zIndex: 9000,
            boxShadow: '0 2px 8px rgba(0,0,0,0.28)',
            fontFamily: 'var(--font-body)',
          }}
        >
          {text}
        </div>,
        document.body
      )}
    </>
  );
};

// ── Phase color palette ───────────────────────────────────────────────
const PHASE_COLOR: Record<string, string> = {
  idle:         'var(--accent)',
  work:         'var(--sn-orange, #f97316)',
  overtime:     'var(--sn-warn, #f59e0b)',
  readyForBreak:'var(--sn-success, #60b888)',
  break:        'var(--sn-success, #60b888)',
  longBreak:    'var(--sn-success, #60b888)',
};
const PHASE_GLOW: Record<string, string> = {
  idle:         'transparent',
  work:         'rgba(249,115,22,0.20)',
  overtime:     'rgba(245,158,11,0.22)',
  readyForBreak:'rgba(96,184,136,0.20)',
  break:        'rgba(96,184,136,0.20)',
  longBreak:    'rgba(96,184,136,0.20)',
};

// ── Pomodoro Ring ─────────────────────────────────────────────────────
const PomodoroRing = ({ secondsLeft, totalSecs, size = 120, phase }: {
  secondsLeft: number; totalSecs: number; size?: number; phase: string;
}) => {
  const sw = 6;
  const r = (size - sw * 2) / 2;
  const circ = 2 * Math.PI * r;
  const isOvertime = phase === 'overtime';
  const isReady = phase === 'readyForBreak';
  const pct = (isOvertime || isReady) ? 0 : (totalSecs > 0 ? secondsLeft / totalSecs : 1);
  const dash = pct * circ;
  const color = PHASE_COLOR[phase] ?? 'var(--text-faint)';
  // Calligraphic taper — multiple overlapping arcs of decreasing length+width to fake a continuous brush thickness gradient.
  // Each layer covers progressively less of the arc and is thicker, so the stack reads thick→thin from start to end.
  const taperLayers = [
    { frac: 1.00, w: 3 },
    { frac: 0.70, w: 4.2 },
    { frac: 0.46, w: 5.6 },
    { frac: 0.28, w: 7.2 },
    { frac: 0.14, w: 9 },
    { frac: 0.05, w: 10.5 },
  ];

  return (
    <svg className="sn-pomodoro-ring" width={size} height={size} style={{ transform: 'rotate(-90deg)', flexShrink: 0, overflow: 'visible' }}>
      {/* Enso brush filter — smooth low-frequency displacement + soft ink bleed */}
      <defs>
        <filter id="sn-enso-brush" x="-25%" y="-25%" width="150%" height="150%">
          <feTurbulence type="fractalNoise" baseFrequency="0.009" numOctaves="3" seed="7" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="3.5" xChannelSelector="R" yChannelSelector="G" result="warped" />
          <feGaussianBlur in="warped" stdDeviation="0.4" />
        </filter>
        <filter id="sn-enso-bleed" x="-25%" y="-25%" width="150%" height="150%">
          <feTurbulence type="fractalNoise" baseFrequency="0.012" numOctaves="2" seed="11" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="5" xChannelSelector="R" yChannelSelector="G" result="warped" />
          <feGaussianBlur in="warped" stdDeviation="2.4" />
        </filter>
      </defs>
      <g className="sn-enso-strokes">
        {/* Track */}
        <circle className="sn-enso-track" cx={size/2} cy={size/2} r={r} fill="none"
          stroke="var(--line)" strokeWidth={sw} />
        {/* Ink bleed halo — soft diffuse pass under the main stroke (helm only) */}
        <circle className="sn-enso-halo" cx={size/2} cy={size/2} r={r} fill="none"
          stroke={color}
          strokeDasharray={`${dash} ${circ - dash}`}
          strokeLinecap="round" />
        {/* Progress — main brush stroke (thin tail, full length) */}
        <circle className="sn-enso-progress" cx={size/2} cy={size/2} r={r} fill="none"
          stroke={color} strokeWidth={sw}
          strokeDasharray={`${dash} ${circ - dash}`}
          strokeLinecap="round"
          style={{ transition: 'stroke-dasharray 0.8s linear, stroke 0.5s ease' }} />
        {/* Calligraphic taper stack — each progressively shorter+thicker overlay simulates brush pressure */}
        {taperLayers.slice(1).map((layer, i) => {
          const layerDash = Math.min(dash, dash * layer.frac);
          if (layerDash <= 0) return null;
          return (
            <circle
              key={i}
              className="sn-enso-thick"
              data-taper-idx={i}
              cx={size/2} cy={size/2} r={r} fill="none"
              stroke={color}
              strokeWidth={layer.w}
              strokeDasharray={`${layerDash} ${circ - layerDash}`}
              strokeLinecap="round"
              style={{ transition: 'stroke-dasharray 0.8s linear, stroke 0.5s ease' }}
            />
          );
        })}
      </g>
    </svg>
  );
};

// ── Stat Row ──────────────────────────────────────────────────────────
const StatRow = ({
  label, count, active, onClick, accent, status,
}: {
  label: string; count: number; active?: boolean; onClick?: () => void; accent?: string; status?: string;
}) => (
  <div
    className="sn-dash-stat-row"
    data-status={status}
    data-active={active ? '1' : '0'}
    onClick={onClick}
    style={{
      display: 'flex', alignItems: 'center', gap: '7px',
      padding: '5px 8px', borderRadius: 'var(--radius)',
      cursor: onClick ? 'pointer' : 'default',
      background: active ? 'var(--bg-active)' : 'transparent',
      transition: 'background 0.1s',
      userSelect: 'none',
    }}
    onMouseEnter={e => { if (onClick) (e.currentTarget as HTMLElement).style.background = active ? 'var(--bg-active)' : 'var(--bg-hover)'; }}
    onMouseLeave={e => { (e.currentTarget as HTMLElement).style.background = active ? 'var(--bg-active)' : 'transparent'; }}
  >
    {accent && (
      <div style={{
        width: '6px', height: '6px', borderRadius: '50%', flexShrink: 0,
        background: count > 0 ? accent : 'var(--text-faint)',
        opacity: count > 0 ? 1 : 0.35,
        transition: 'background 0.2s',
      }} />
    )}
    <span style={{ flex: 1, fontSize: '0.75rem', color: 'var(--text-sub)', letterSpacing: '0.01em' }}>{label}</span>
    <span style={{
      fontSize: '0.88rem', fontWeight: 700,
      color: count > 0 && accent ? accent : active ? 'var(--text)' : 'var(--text-faint)',
      minWidth: '20px', textAlign: 'right', fontFamily: 'var(--font-mono)',
      transition: 'color 0.2s',
    }}>{count}</span>
  </div>
);

// ── Quest Log ─────────────────────────────────────────────────────────
// Compact list of actionable quests (overdue + today) above the Pomodoro
// section. Only rendered in RPG mode. Each row navigates to the note.

const BUCKET_LABEL: Record<'overdue' | 'today' | 'tomorrow', string> = {
  overdue: 'Просрочено',
  today: 'Сегодня',
  tomorrow: 'Завтра',
};

const BUCKET_DOT: Record<'overdue' | 'today' | 'tomorrow', string> = {
  overdue: 'var(--sn-orange, #f97316)',
  today: 'var(--accent)',
  tomorrow: 'var(--text-faint)',
};

const QuestLog = ({
  items, onOpen, onNavigate,
}: {
  items: ReadonlyArray<{ id: string; text: string; feedId: string | null; bucket: 'overdue' | 'today' | 'tomorrow' }>;
  onOpen?: () => void;
  onNavigate?: (id: string, feedId: string | null) => void;
}) => {
  const headerStyle: React.CSSProperties = {
    fontSize: '0.68rem', fontWeight: 600, color: 'var(--text)',
    letterSpacing: '0.06em', textTransform: 'uppercase',
  };
  return (
    <div style={{ padding: '4px 4px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px' }}>
        <span style={headerStyle}>Квесты</span>
        {onOpen && (
          <button
            onClick={onOpen}
            style={{
              background: 'none', border: 'none', color: 'var(--text-faint)',
              cursor: 'pointer', fontSize: '0.66rem', padding: 0,
              fontFamily: 'var(--font-body)',
            }}
            title="Открыть профиль"
          >
            все →
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <div style={{
          fontSize: '0.7rem', color: 'var(--text-faint)',
          fontStyle: 'italic', padding: '4px 2px 6px',
        }}>
          ✨ Все квесты на сегодня выполнены
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
          {items.map(q => (
            <button
              key={q.id}
              onClick={() => onNavigate?.(q.id, q.feedId)}
              style={{
                display: 'flex', alignItems: 'center', gap: '7px',
                background: 'transparent', border: 'none',
                borderRadius: 'var(--radius)',
                padding: '4px 6px', textAlign: 'left', cursor: 'pointer',
                color: 'var(--text)', fontFamily: 'var(--font-body)',
                fontSize: '0.72rem', lineHeight: 1.3,
              }}
              onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
              onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              title={q.text}
            >
              <span
                style={{
                  width: '6px', height: '6px', borderRadius: '50%',
                  background: BUCKET_DOT[q.bucket], flexShrink: 0,
                }}
                aria-label={BUCKET_LABEL[q.bucket]}
              />
              <span style={{
                flex: 1, minWidth: 0,
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>{q.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

// ── Dashboard Panel ───────────────────────────────────────────────────
interface DashboardPanelProps {
  activeStatusFilter: string | null;
  onStatusFilter: (status: string | null) => void;
  stats: DashboardStats;
  pomodoro: PomodoroState;
  pomodoroActions: PomodoroActions;
  streak: StreakInfo;
  onOpenSkills?: () => void;
  nickname?: string;
  grandTotalXp?: number;
  /** Quest log items (overdue + today) — only rendered when RPG mode is on. */
  questLog?: ReadonlyArray<{ id: string; text: string; feedId: string | null; bucket: 'overdue' | 'today' | 'tomorrow' }>;
  onOpenQuestLog?: () => void;
  onNavigateToNote?: (noteId: string, feedId: string | null) => void;
  /** Estimated sessions across today's + overdue open tasks. */
  dayPlan?: DayPlan;
  /** Estimate of the task attached to the timer, if it has one. */
  activeTaskEstimate?: { estimate: number; sessions: number } | null;
}

const PHASE_TOTAL: Record<string, number> = {
  work: 25 * 60,
  overtime: 25 * 60,
  readyForBreak: 25 * 60,
  break: 5 * 60,
  longBreak: 15 * 60,
  idle: 25 * 60,
};

const PHASE_LABEL: Record<string, string> = {
  work: 'Работа',
  overtime: '+Время',
  readyForBreak: 'Готово!',
  break: 'Перерыв',
  longBreak: 'Длинный перерыв',
  idle: '',
};

function levelFor(xp: number) {
  let level = 1, remaining = xp;
  while (true) {
    const cost = 100 * level;
    if (remaining < cost) return { level, intoLevel: remaining, nextCost: cost };
    remaining -= cost;
    level += 1;
  }
}

export const DashboardPanel = ({
  activeStatusFilter, onStatusFilter, stats,
  pomodoro, pomodoroActions, streak, onOpenSkills,
  nickname = 'you', grandTotalXp = 0,
  questLog, onOpenQuestLog, onNavigateToNote,
  dayPlan, activeTaskEstimate,
}: DashboardPanelProps) => {
  const [rpgEnabled] = useRpgMode();
  const { todoToday, doingToday, doneToday, totalToday, somedayCount, futureCount } = stats;


  const handleClick = (status: string) => {
    const next = activeStatusFilter === status ? null : status;
    onStatusFilter(next);
  };

  const totalSecs = PHASE_TOTAL[pomodoro.phase] ?? PHASE_TOTAL.idle;
  const isOvertime = pomodoro.phase === 'overtime';
  const isReadyForBreak = pomodoro.phase === 'readyForBreak';

  return (
    <div className="dashboard-panel" style={{
      width: '180px', flexShrink: 0,
      display: 'flex', flexDirection: 'column',
      borderRight: '1px solid var(--line)',
      background: 'var(--bg)',
      padding: '14px 10px',
      gap: '10px',
      overflowY: 'auto',
    }}>

      {/* ── 1. PROFILE ROW ── */}
      {(() => {
        const clickable = !!onOpenSkills;
        const rowStyle: React.CSSProperties = {
          background: 'transparent', border: 'none',
          borderRadius: 'var(--radius)', padding: '6px 8px',
          cursor: clickable ? 'pointer' : 'default', margin: '0 4px',
          display: 'flex', alignItems: 'center', gap: '9px',
          // Not width:100% — with the 4px side margins that overflowed the
          // panel and put a horizontal scrollbar under it.
          transition: 'background 0.1s', alignSelf: 'stretch', textAlign: 'left',
        };
        const body = (
          <>
            {/* Avatar circle */}
            <div style={{
              width: '28px', height: '28px', borderRadius: '50%', flexShrink: 0,
              background: 'var(--accent-bg)',
              border: '1px solid var(--line-strong)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '0.72rem', fontWeight: 700, color: 'var(--accent)',
              fontFamily: 'var(--font-mono)',
            }}>
              {nickname.slice(0, 2).toUpperCase()}
            </div>
            {/* Name + level */}
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1px' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--text)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {nickname}
              </span>
              {rpgEnabled && (
                <span style={{ fontSize: '0.62rem', color: 'var(--accent)', fontFamily: 'var(--font-mono)', fontWeight: 700, letterSpacing: '0.04em' }}>
                  LVL {levelFor(grandTotalXp).level}
                </span>
              )}
            </div>
            {/* Chevron (only when row leads somewhere) */}
            {clickable && <IconChevronRight size={13} />}
          </>
        );
        return clickable ? (
          <button
            className="sn-profile-row"
            onClick={onOpenSkills}
            style={rowStyle}
            onMouseEnter={e => (e.currentTarget.style.background = 'var(--bg-hover)')}
            onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
          >
            {body}
          </button>
        ) : (
          <div className="sn-profile-row" style={rowStyle}>{body}</div>
        );
      })()}

      {/* ── 2. STREAK CARD ── */}
      {rpgEnabled && (
      <button
        className="sn-streak-card"
        onClick={onOpenSkills}
        title={
          `Стрик: ${streak.state.current} дн.` +
          (streak.state.longest > streak.state.current ? ` · рекорд ${streak.state.longest}` : '') +
          `\nЗаморозок: ${streak.state.freezes}/3 (1 каждые 7 дней)` +
          `\nБонус к XP за задачи: +${streak.multiplier}%`
        }
        style={{
          background: 'var(--bg-hover)', border: '1px solid var(--line)',
          borderRadius: 'var(--radius)', color: 'var(--text-sub)',
          padding: '10px 12px',
          cursor: 'pointer', fontFamily: 'var(--font-body)',
          margin: '0 4px', transition: 'border-color 0.15s, background 0.15s',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px',
        }}
        onMouseEnter={e => (e.currentTarget.style.borderColor = 'var(--line-strong)')}
        onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--line)')}
      >
        {/* Flame + count */}
        <div
          title={`Стрик ${streak.state.current} ${streak.state.current === 1 ? 'день' : 'дней'} подряд${streak.state.longest > streak.state.current ? ` · рекорд ${streak.state.longest}` : ''}`}
          style={{ display: 'flex', alignItems: 'center', gap: '5px' }}
        >
          <StreakFlame size={16} active={streak.state.current > 0} />
          <span style={{ fontSize: '1rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text)', lineHeight: 1 }}>
            {streak.state.current}
          </span>
        </div>

        {/* Freeze */}
        <div
          title={`Заморозки: ${streak.state.freezes}/3 (+1 каждые 7 дней)`}
          style={{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-mono)' }}
        >
          <FreezeCrystal size={14} active={streak.state.freezes > 0} />
          <span style={{ fontSize: '1rem', color: 'var(--text)', fontWeight: 700, lineHeight: 1 }}>{streak.state.freezes}</span>
        </div>

        {/* XP bolt */}
        <div
          title={`Бонус к XP за задачи: +${streak.multiplier}%`}
          style={{ display: 'flex', alignItems: 'center', gap: '5px', fontFamily: 'var(--font-mono)' }}
        >
          <XpBolt size={14} active={streak.multiplier > 0} />
          <span style={{ fontSize: '1rem', color: streak.multiplier > 0 ? 'var(--sn-success, #4ade80)' : 'var(--text-faint)', fontWeight: 700, lineHeight: 1 }}>
            +{streak.multiplier}%
          </span>
        </div>

      </button>
      )}

      {/* ── 3. DIVIDER ── */}
      <div className="sn-dash-divider" style={{ height: '1px', background: 'var(--line)', margin: '0 4px' }} />

      {/* ── 4. TODAY HEADER + PROGRESS ── */}
      {/* The three rows below count today's tasks only — the header says so. */}
      <div className="sn-dash-progress" style={{ padding: '0 8px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 600, color: 'var(--text)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Сегодня
          </span>
          {totalToday > 0 && (
            <span style={{ fontSize: '0.62rem', fontFamily: 'var(--font-mono)', fontWeight: 600, color: doneToday === totalToday ? 'var(--note-accent-done)' : 'var(--text-faint)' }}>
              {doneToday}/{totalToday}
            </span>
          )}
        </div>
        {totalToday > 0 && (
          <div style={{ height: '3px', borderRadius: '2px', background: 'var(--line)', overflow: 'hidden' }}>
            <div style={{
              height: '100%',
              width: `${Math.round((doneToday / totalToday) * 100)}%`,
              borderRadius: '2px',
              background: doneToday === totalToday ? 'var(--note-accent-done)' : 'var(--text-faint)',
              transition: 'width 0.5s ease, background 0.3s',
            }} />
          </div>
        )}
      </div>

      {/* ── 5. STAT ROWS ── */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <StatRow label={statusLabel('todo')}  count={todoToday}  active={activeStatusFilter === 'todo'}  onClick={() => handleClick('todo')}  accent="var(--sn-orange, #f97316)" status="todo" />
        <StatRow label={statusLabel('doing')} count={doingToday} active={activeStatusFilter === 'doing'} onClick={() => handleClick('doing')} accent="var(--note-accent-doing)" status="doing" />
        <StatRow label={statusLabel('done')}  count={doneToday}  active={activeStatusFilter === 'done'}  onClick={() => handleClick('done')}  accent="var(--note-accent-done)" status="done" />
        <div className="sn-dash-divider" style={{ height: '1px', background: 'var(--line)', margin: '4px 4px 8px 4px' }} />
        <StatRow label="Входящие" count={somedayCount} active={activeStatusFilter === 'todo-no-date'} onClick={() => handleClick('todo-no-date')} accent="var(--sn-orange, #f97316)" status="someday" />
        <StatRow label="Позже"    count={futureCount}  active={activeStatusFilter === 'todo-future'}  onClick={() => handleClick('todo-future')} status="future" />
      </div>



      {/* ── 6. QUEST LOG (RPG mode only) ── */}
      {rpgEnabled && questLog && (
        <>
          <div style={{ height: '1px', background: 'var(--line)', margin: '4px 4px 0' }} />
          <QuestLog
            items={questLog}
            onOpen={onOpenQuestLog}
            onNavigate={onNavigateToNote}
          />
        </>
      )}

      {/* ── 7. SPACER ── */}
      <div style={{ flex: 1 }} />

      {/* ── 8. DIVIDER before pomodoro ── */}
      <div className="sn-dash-divider" style={{ height: '1px', background: 'var(--line)', margin: '0 4px' }} />

      {/* ── 9. POMODORO ── */}
      <div className="sn-dash-pomodoro" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', padding: '8px 4px 4px' }}>

        {/* Title + phase label */}
        <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 600, color: 'var(--text)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
            Помодоро
          </span>
          {pomodoro.phase !== 'idle' && (
            <span style={{ fontSize: '0.62rem', color: PHASE_COLOR[pomodoro.phase], fontWeight: 500, letterSpacing: '0.03em' }}>
              {pomodoro.isRunning ? PHASE_LABEL[pomodoro.phase] : 'Пауза'}
            </span>
          )}
        </div>

        {/* Active quest pin — prominent header above the ring while a task
            is attached to the timer. Replaces the small chip we used to show
            below the controls. */}
        {pomodoro.taskTitle && (
          <div style={{
            width: '100%', display: 'flex', alignItems: 'center', gap: '6px',
            background: 'var(--accent-bg)',
            border: '1px solid var(--line-strong)',
            borderRadius: 'var(--radius)',
            padding: '6px 8px',
          }}>
            <span aria-hidden="true" style={{ fontSize: '0.78rem', lineHeight: 1, flexShrink: 0 }}>🎯</span>
            <span
              style={{
                flex: 1, minWidth: 0,
                fontSize: '0.74rem', fontWeight: 600, color: 'var(--text)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                lineHeight: 1.25,
              }}
              title={pomodoro.taskTitle}
            >
              {pomodoro.taskTitle}
            </span>
            {activeTaskEstimate && (
              <span
                title="Сделано сессий / оценка"
                style={{ fontFamily: 'var(--font-mono)', fontSize: '0.68rem', flexShrink: 0, color: activeTaskEstimate.sessions > activeTaskEstimate.estimate ? 'var(--sn-warn, #f59e0b)' : 'var(--text-sub)' }}
              >{activeTaskEstimate.sessions}/{activeTaskEstimate.estimate}</span>
            )}
            <button
              onClick={() => pomodoroActions.reset()}
              style={{
                background: 'none', border: 'none', color: 'var(--text-faint)',
                cursor: 'pointer', padding: 0, lineHeight: 1, display: 'flex', flexShrink: 0,
              }}
              title="Отвязать задачу"
            >
              <X size={11} strokeWidth={2} />
            </button>
          </div>
        )}

        {/* Ring with glow */}
        <div style={{
          position: 'relative',
          borderRadius: '50%',
          boxShadow: pomodoro.phase !== 'idle' ? `0 0 28px 4px ${PHASE_GLOW[pomodoro.phase]}` : 'none',
          transition: 'box-shadow 0.6s ease',
        }}>
          <PomodoroRing secondsLeft={pomodoro.secondsLeft} totalSecs={totalSecs} size={120} phase={pomodoro.phase} />
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '2px',
          }}>
            {isReadyForBreak ? (
              <span style={{ fontSize: '1.6rem', color: 'var(--sn-success, #60b888)', lineHeight: 1 }}>✓</span>
            ) : (
              <>
                <span style={{
                  fontSize: '1.5rem', fontWeight: 700,
                  color: PHASE_COLOR[pomodoro.phase] ?? 'var(--text)',
                  fontFamily: 'var(--font-mono)',
                  letterSpacing: '-0.03em', lineHeight: 1,
                  transition: 'color 0.5s ease',
                }}>
                  {isOvertime ? '+' : ''}{formatPomodoroTime(pomodoro.secondsLeft)}
                </span>
                {rpgEnabled && pomodoro.accumulatedMinutes > 0 && (
                  <span style={{ fontSize: '0.62rem', color: 'var(--sn-warn, #f59e0b)', fontFamily: 'var(--font-mono)', fontWeight: 600, marginTop: '2px' }}>
                    +{pomodoro.accumulatedMinutes} XP
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Session pills (4 per cycle) */}
        <div style={{ display: 'flex', gap: '4px', alignItems: 'center', width: '100%', padding: '0 8px' }}>
          {[0, 1, 2, 3].map(i => {
            const filled = i < (pomodoro.sessionCount % 4) || (pomodoro.sessionCount > 0 && pomodoro.sessionCount % 4 === 0 && i < 4);
            return (
              <div key={i} style={{
                flex: 1, height: '4px', borderRadius: '2px',
                background: filled ? PHASE_COLOR[pomodoro.phase === 'idle' ? 'work' : pomodoro.phase] : 'var(--line)',
                transition: 'background 0.4s',
              }} />
            );
          })}
        </div>

        {/* Controls */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', justifyContent: 'center' }}>

          {pomodoro.phase === 'idle' && (
            <Tip text="Начать фокус-сессию">
              <button onClick={() => pomodoroActions.start()} style={primaryBtnStyle}>
                <Play size={18} strokeWidth={2} fill="currentColor" />
              </button>
            </Tip>
          )}

          {(pomodoro.phase === 'work' || isOvertime) && (
            <>
              <Tip text={pomodoro.isRunning ? 'Пауза' : 'Продолжить'}>
                <button onClick={pomodoro.isRunning ? pomodoroActions.pause : pomodoroActions.resume} style={primaryBtnStyle}>
                  {pomodoro.isRunning
                    ? <Pause size={18} strokeWidth={2} fill="currentColor" />
                    : <Play size={18} strokeWidth={2} fill="currentColor" />}
                </button>
              </Tip>
              <Tip text={isOvertime ? 'Закончить — уйти на отдых' : 'Закончить досрочно'}>
                <button
                  onClick={pomodoroActions.finish}
                  style={{
                    ...iconBtnStyle(isOvertime),
                    ...(isOvertime ? { background: 'var(--sn-warn, #f59e0b)', border: 'none', color: '#000' } : {}),
                    width: '36px', height: '36px',
                  }}
                >
                  <SkipForward size={15} strokeWidth={2} />
                </button>
              </Tip>
            </>
          )}

          {isReadyForBreak && (
            <>
              <Tip text="Начать перерыв">
                <button onClick={pomodoroActions.startBreak} style={{ ...secondaryBtnStyle, color: 'var(--sn-success, #60b888)', borderColor: 'rgba(96,184,136,0.4)' }}>
                  <Coffee size={14} strokeWidth={2} />
                  <span>Отдых</span>
                </button>
              </Tip>
              <Tip text="Пропустить перерыв — сразу в работу">
                <button onClick={() => pomodoroActions.start(pomodoro.taskId, pomodoro.taskTitle)} style={secondaryBtnStyle}>
                  <Play size={13} strokeWidth={2} />
                  <span>Ещё</span>
                </button>
              </Tip>
            </>
          )}

          {(pomodoro.phase === 'break' || pomodoro.phase === 'longBreak') && (
            <>
              <Tip text={pomodoro.isRunning ? 'Пауза' : 'Продолжить'}>
                <button onClick={pomodoro.isRunning ? pomodoroActions.pause : pomodoroActions.resume} style={primaryBtnStyle}>
                  {pomodoro.isRunning
                    ? <Pause size={18} strokeWidth={2} fill="currentColor" />
                    : <Play size={18} strokeWidth={2} fill="currentColor" />}
                </button>
              </Tip>
              <Tip text="Закончить перерыв досрочно">
                <button
                  onClick={pomodoroActions.skipBreak}
                  style={{ ...iconBtnStyle(false), width: '36px', height: '36px' }}
                >
                  <SkipForward size={15} strokeWidth={2} />
                </button>
              </Tip>
            </>
          )}

          {(pomodoro.phase !== 'idle' || pomodoro.sessionCount > 0) && (
            <Tip text={pomodoro.phase === 'idle' ? 'Завершить цикл (4 точки)' : 'Завершить сессию'}>
              <button onClick={pomodoroActions.reset} style={{ ...iconBtnStyle(false), width: '28px', height: '28px' }}>
                <RotateCcw size={12} strokeWidth={2} />
              </button>
            </Tip>
          )}
        </div>

        {/* Empty-state hint (only when idle with no task attached) */}
        {!pomodoro.taskTitle && pomodoro.phase === 'idle' && (
          <span style={{ fontSize: '0.65rem', color: 'var(--text-faint)', textAlign: 'center' }}>
            Начни фокус-сессию
          </span>
        )}

        {/* Sessions today + the plan from task estimates */}
        <div className="sn-dash-sessions" style={{ fontSize: '0.62rem', color: 'var(--text-faint)', textAlign: 'center', lineHeight: 1.5 }}>
          <div>
            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-sub)' }}>{pomodoro.completedToday}</span>
            {' '}{pluralRu(pomodoro.completedToday, ['сессия', 'сессии', 'сессий'])} сегодня
          </div>
          {dayPlan && dayPlan.planned > 0 && (
            <div
              className="sn-dash-dayplan"
              title={`По оценкам задач на сегодня и просроченных: сделано ${dayPlan.done} из ${dayPlan.planned}`}
            >
              {dayPlan.remaining > 0
                ? <>план: ещё <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--sn-orange, #f97316)' }}>{dayPlan.remaining}</span> ≈ {formatFocusTime(dayPlan.remaining)}</>
                : <span style={{ color: 'var(--sn-success, #60b888)' }}>план на сегодня выполнен</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

function iconBtnStyle(primary: boolean): React.CSSProperties {
  return {
    width: '32px', height: '32px',
    borderRadius: '50%',
    border: primary ? 'none' : '1px solid var(--line)',
    background: primary ? 'var(--text)' : 'transparent',
    color: primary ? 'var(--bg)' : 'var(--text-faint)',
    cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    transition: 'opacity 0.15s, transform 0.15s',
    flexShrink: 0,
  };
}

const primaryBtnStyle: React.CSSProperties = {
  width: '48px', height: '48px',
  borderRadius: '50%',
  border: 'none',
  background: 'var(--accent)',
  color: '#fff',
  cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  boxShadow: '0 4px 14px color-mix(in srgb, var(--accent) 35%, transparent)',
  transition: 'transform 0.15s, box-shadow 0.15s',
  flexShrink: 0,
};

const secondaryBtnStyle: React.CSSProperties = {
  height: '30px',
  borderRadius: '15px',
  border: '1px solid var(--line-strong)',
  background: 'transparent',
  color: 'var(--text-sub)',
  cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  gap: '5px',
  padding: '0 10px',
  fontSize: '0.72rem', fontWeight: 600,
  fontFamily: 'var(--font-body)',
  transition: 'border-color 0.15s, color 0.15s',
  flexShrink: 0,
};

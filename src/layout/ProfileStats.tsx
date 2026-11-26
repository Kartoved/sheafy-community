import React, { useState } from 'react';
import type { ProfileStats, Totals, DayActivity } from '../utils/profileStats';
import { formatShortDate, WEEKDAYS_RU } from '../utils/calendar';
import { shiftDateKey } from '../utils/streak';
import { pluralRu } from '../utils/pluralRu';

// The profile's «расту ли я» blocks. Colours: one validated pair for the flow
// chart (coral = created, teal = closed — dataviz validator, dark surface
// #1f2636: all checks pass, protan ΔE 13.3) and a single-hue teal ramp for the
// heatmap. Text never wears the data colour; identity rides a swatch beside it.

const C_CREATED = 'var(--sn-chart-created, #d1755e)';
const C_CLOSED = 'var(--sn-chart-closed, #1f9bba)';

const sectionTitle: React.CSSProperties = {
  margin: 0, fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--text-faint)',
};

const caption: React.CSSProperties = { fontSize: '0.66rem', color: 'var(--text-faint)', lineHeight: 1.5 };

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  if (h === 0) return `${m} мин`;
  return m === 0 ? `${h} ч` : `${h} ч ${m}`;
}

// ── This week ─────────────────────────────────────────────────────────

function Delta({ now, before, format }: { now: number; before: number; format?: (n: number) => string }) {
  if (now === before) return <span style={{ color: 'var(--text-faint)' }}>{now === 0 ? '—' : 'как тогда'}</span>;
  const up = now > before;
  const diff = Math.abs(now - before);
  // Up is good; down is just information — muted, never alarm red (no guilt).
  const text = before > 0 && !format
    ? `${Math.round((diff / before) * 100)}%`
    : (format ? format(diff) : String(diff));
  return (
    <span style={{ color: up ? 'var(--sn-success, #60b888)' : 'var(--text-faint)' }}>
      {up ? '↑' : '↓'} {text}
    </span>
  );
}

export function WeekTiles({ week, rpg }: { week: ProfileStats['week']; rpg: boolean }) {
  const { current: c, previous: p, previousFull: full, daysElapsed } = week;
  const tiles: { label: string; key: keyof Totals; fmt?: (n: number) => string }[] = [
    { label: 'Шифов', key: 'shifs' },
    { label: 'Закрыто задач', key: 'closed' },
    { label: 'Фокус', key: 'focusMin', fmt: formatMinutes },
    ...(rpg ? [{ label: 'XP', key: 'xp' as const }] : []),
  ];
  const span = daysElapsed === 7 ? 'всей' : `пн–${WEEKDAYS_RU[daysElapsed - 1].toLowerCase()}`;
  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '10px' }}>
        <h2 style={sectionTitle}>Эта неделя</h2>
        <span style={caption}>против {span} прошлой</span>
      </div>
      <div className="ov-week-grid" style={{
        display: 'grid', gridTemplateColumns: `repeat(${tiles.length}, 1fr)`,
        gap: '1px', background: 'var(--line)', border: '1px solid var(--line)', borderRadius: '8px', overflow: 'hidden',
      }}>
        {tiles.map(t => (
          <div key={t.key} style={{ background: 'var(--bg)', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
            <span style={{ fontSize: '0.66rem', color: 'var(--text-faint)' }}>{t.label}</span>
            <span style={{ fontSize: '1.35rem', fontWeight: 700, lineHeight: 1.1, color: 'var(--text)' }}>
              {t.fmt ? t.fmt(c[t.key]) : c[t.key]}
            </span>
            <span style={{ fontSize: '0.66rem', fontFamily: 'var(--font-mono)' }}>
              <Delta now={c[t.key]} before={p[t.key]} format={t.fmt} />
            </span>
          </div>
        ))}
      </div>
      {daysElapsed < 7 && (
        <div style={{ ...caption, marginTop: '6px' }}>
          Вся прошлая неделя: {full.shifs} {pluralRu(full.shifs, ['шиф', 'шифа', 'шифов'])} · закрыто {full.closed} · фокус {formatMinutes(full.focusMin)}{rpg ? ` · ${full.xp} XP` : ''}
        </div>
      )}
    </section>
  );
}

// ── Activity heatmap ──────────────────────────────────────────────────

// 12% = opened the app and did nothing; then four steps of what got done.
const LOGIN_ONLY = '12%';
const HEAT_STEPS = ['32%', '54%', '76%', '98%'];

function cellColor(a: DayActivity | null, max: number): string {
  if (!a) return 'transparent';
  if (!a.login && a.count === 0) return 'var(--line)';
  if (a.count === 0) return `color-mix(in srgb, ${C_CLOSED} ${LOGIN_ONLY}, var(--bg))`;
  const step = Math.min(3, Math.max(0, Math.ceil((a.count / Math.max(1, max)) * 4) - 1));
  return `color-mix(in srgb, ${C_CLOSED} ${HEAT_STEPS[step]}, var(--bg))`;
}

const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

export function ActivityHeatmap({ heatmap }: { heatmap: ProfileStats['heatmap'] }) {
  const [hover, setHover] = useState<{ day: string; a: DayActivity } | null>(null);
  const { weekStarts, days, max } = heatmap;
  const activeDays = days.flat().filter(d => d && (d.login || d.count > 0)).length;

  const describe = (day: string, a: DayActivity) => {
    const what = a.count > 0
      ? `${a.count} ${pluralRu(a.count, ['дело', 'дела', 'дел'])} — шифы, закрытые задачи, сессии`
      : a.login ? 'заходил, без дел' : 'не заходил';
    return `${formatShortDate(day)}: ${what}`;
  };

  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '10px' }}>
        <h2 style={sectionTitle}>Активность</h2>
        <span style={caption}>полгода · {activeDays} {pluralRu(activeDays, ['день', 'дня', 'дней'])}</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: `18px repeat(${weekStarts.length}, minmax(0, 1fr))`, gap: '2px', maxWidth: `${18 + weekStarts.length * 16}px` }}>
        {/* Month labels: on the first week that starts a month */}
        <span />
        {weekStarts.map((ws, i) => {
          const m = Number(ws.slice(5, 7)) - 1;
          const showMonth = i === 0 || ws.slice(5, 7) !== weekStarts[i - 1].slice(5, 7);
          return (
            <span key={ws} style={{ fontSize: '0.56rem', color: 'var(--text-faint)', whiteSpace: 'nowrap', overflow: 'visible', height: '12px' }}>
              {showMonth && i < weekStarts.length - 1 ? MONTHS_SHORT[m] : ''}
            </span>
          );
        })}
        {/* Rows: weekdays */}
        {WEEKDAYS_RU.map((wd, d) => (
          <React.Fragment key={wd}>
            <span style={{ fontSize: '0.56rem', color: 'var(--text-faint)', lineHeight: 1, alignSelf: 'center' }}>
              {d % 2 === 0 ? wd : ''}
            </span>
            {days.map((col, w) => {
              const a = col[d];
              const day = shiftDateKey(weekStarts[w], d);
              return (
                <span
                  key={day}
                  role={a ? 'img' : undefined}
                  aria-label={a ? describe(day, a) : undefined}
                  onMouseEnter={() => a && setHover({ day, a })}
                  onMouseLeave={() => setHover(null)}
                  onClick={() => a && setHover({ day, a })}
                  style={{
                    aspectRatio: '1', borderRadius: '3px',
                    background: cellColor(a, max),
                    outline: hover?.day === day ? '1px solid var(--text-sub)' : 'none',
                    cursor: a ? 'default' : undefined,
                  }}
                />
              );
            })}
          </React.Fragment>
        ))}
      </div>

      {/* Readout (works for tap as well as hover) + legend */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', marginTop: '8px', flexWrap: 'wrap' }}>
        <span style={{ ...caption, color: hover ? 'var(--text-sub)' : 'var(--text-faint)', minHeight: '1.5em' }}>
          {hover ? describe(hover.day, hover.a) : 'Наведи или нажми на день'}
        </span>
        <span style={{ ...caption, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: cellColor({ login: true, count: 0 }, 1) }} />
          <span style={{ marginRight: 8 }}>зашёл</span>
          меньше
          {[0.25, 0.5, 0.75, 1].map(f => (
            <span key={f} style={{ width: 10, height: 10, borderRadius: 2, background: cellColor({ login: true, count: Math.max(1, Math.round(f * Math.max(max, 4))) }, Math.max(max, 4)) }} />
          ))}
          больше
        </span>
      </div>
    </section>
  );
}

// ── Inflow / outflow ──────────────────────────────────────────────────

export function FlowChart({ flow }: { flow: ProfileStats['flow'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(1, ...flow.map(f => Math.max(f.created, f.closed)));
  const H = 96;
  const totalCreated = flow.reduce((s, f) => s + f.created, 0);
  const totalClosed = flow.reduce((s, f) => s + f.closed, 0);
  const weekLabel = (ws: string) => `${formatShortDate(ws)} – ${formatShortDate(shiftDateKey(ws, 6))}`;
  const shown = hover ?? flow.length - 1;

  const swatch = (color: string) => <span style={{ width: 8, height: 8, borderRadius: 2, background: color, display: 'inline-block' }} />;

  return (
    <section>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '6px', gap: '8px', flexWrap: 'wrap' }}>
        <h2 style={sectionTitle}>Приток и отток задач</h2>
        <span style={{ ...caption, display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>{swatch(C_CREATED)} создано</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>{swatch(C_CLOSED)} закрыто</span>
          <button
            onClick={() => setAsTable(v => !v)}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--text-faint)', fontSize: 'inherit', fontFamily: 'inherit', textDecoration: 'underline dotted' }}
          >{asTable ? 'график' : 'таблица'}</button>
        </span>
      </div>
      <div style={{ ...caption, marginBottom: '10px' }}>
        За 8 недель: создано {totalCreated}, закрыто {totalClosed}
        {totalCreated > totalClosed ? ' — бэклог растёт' : totalClosed > totalCreated ? ' — бэклог тает' : ''}
      </div>

      {asTable ? (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.72rem', fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr style={{ color: 'var(--text-faint)', textAlign: 'left' }}>
              <th style={{ fontWeight: 500, padding: '4px 0' }}>Неделя</th>
              <th style={{ fontWeight: 500, textAlign: 'right' }}>Создано</th>
              <th style={{ fontWeight: 500, textAlign: 'right' }}>Закрыто</th>
            </tr>
          </thead>
          <tbody>
            {flow.map(f => (
              <tr key={f.weekStart} style={{ borderTop: '1px solid var(--line)', color: 'var(--text-sub)' }}>
                <td style={{ padding: '4px 0' }}>{weekLabel(f.weekStart)}</td>
                <td style={{ textAlign: 'right' }}>{f.created}</td>
                <td style={{ textAlign: 'right' }}>{f.closed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <>
          <div
            style={{ position: 'relative', height: H, display: 'grid', gridTemplateColumns: `repeat(${flow.length}, 1fr)`, alignItems: 'end', borderBottom: '1px solid var(--line)' }}
            onMouseLeave={() => setHover(null)}
          >
            {/* Recessive top gridline carrying the scale */}
            <div style={{ position: 'absolute', left: 0, right: 0, top: 0, borderTop: '1px solid var(--line)', opacity: 0.6 }} />
            <span style={{ position: 'absolute', right: 0, top: -14, fontSize: '0.56rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>{max}</span>
            {flow.map((f, i) => (
              <div
                key={f.weekStart}
                onMouseEnter={() => setHover(i)}
                onClick={() => setHover(i)}
                style={{
                  height: '100%', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: '2px',
                  background: hover === i ? 'var(--bg-hover)' : 'transparent', borderRadius: '4px 4px 0 0',
                }}
              >
                {[{ v: f.created, c: C_CREATED }, { v: f.closed, c: C_CLOSED }].map((b, k) => (
                  <div key={k} style={{
                    width: 'min(10px, 30%)',
                    height: b.v === 0 ? 0 : `max(2px, ${(b.v / max) * 100}%)`,
                    background: b.c, borderRadius: '3px 3px 0 0',
                  }} />
                ))}
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${flow.length}, 1fr)`, marginTop: '4px' }}>
            {flow.map((f, i) => (
              <span key={f.weekStart} style={{ fontSize: '0.56rem', color: i === shown ? 'var(--text-sub)' : 'var(--text-faint)', textAlign: 'center', whiteSpace: 'nowrap' }}>
                {i === 0 || i === flow.length - 1 || i === shown ? formatShortDate(f.weekStart) : ''}
              </span>
            ))}
          </div>
          <div style={{ ...caption, marginTop: '6px', color: 'var(--text-sub)' }}>
            {hover === null && shown === flow.length - 1 ? 'Эта неделя' : weekLabel(flow[shown].weekStart)}: создано {flow[shown].created}, закрыто {flow[shown].closed}
          </div>
        </>
      )}
    </section>
  );
}

// ── All time ──────────────────────────────────────────────────────────

// No XP here on purpose: the hero carries the XP total (useSkillStats), which
// also counts legacy completions without a date — two totals would disagree.
export function AllTime({ allTime }: { allTime: ProfileStats['allTime'] }) {
  const items = [
    `${allTime.shifs} ${pluralRu(allTime.shifs, ['шиф', 'шифа', 'шифов'])}`,
    `${allTime.closed} ${pluralRu(allTime.closed, ['задача закрыта', 'задачи закрыты', 'задач закрыто'])}`,
    `${formatMinutes(allTime.focusMin)} фокуса`,
    `${allTime.activeDays} ${pluralRu(allTime.activeDays, ['активный день', 'активных дня', 'активных дней'])}`,
  ];
  return (
    <section>
      <h2 style={{ ...sectionTitle, marginBottom: '8px' }}>За всё время</h2>
      <div style={{ fontSize: '0.8rem', color: 'var(--text-sub)', lineHeight: 1.7 }}>
        {items.join(' · ')}
      </div>
    </section>
  );
}

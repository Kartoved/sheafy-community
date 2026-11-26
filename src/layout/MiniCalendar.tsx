import React, { useState } from 'react';
import { WEEKDAYS_RU as DAYS, MONTHS_RU as MONTHS, monthCells, mondayIndex, isoDate, toIso } from '../utils/calendar';

export const MiniCalendar = ({
  activeDays,
  selectedDate,
  onSelectDate,
}: {
  activeDays: Set<string>;
  selectedDate: string | null;
  onSelectDate: (d: string | null) => void;
}) => {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth());

  const firstDay = mondayIndex(new Date(year, month, 1));
  const todayStr = toIso(today);

  const prev = () => { if (month === 0) { setMonth(11); setYear(y => y - 1); } else setMonth(m => m - 1); };
  const next = () => { if (month === 11) { setMonth(0); setYear(y => y + 1); } else setMonth(m => m + 1); };

  const cells = monthCells(year, month);

  const btnBase: React.CSSProperties = {
    background: 'none', border: 'none', color: 'var(--text-sub)',
    cursor: 'pointer', fontSize: '1.17rem', padding: '2px 8px',
    lineHeight: 1,
  };

  return (
    <div className="sn-mini-calendar">
      {/* Hanko ink-edge filter (used by helm theme for today's seal) */}
      <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden>
        <defs>
          <filter id="sn-hanko-edge" x="-15%" y="-15%" width="130%" height="130%">
            <feTurbulence type="fractalNoise" baseFrequency="0.18" numOctaves="2" seed="3" result="noise" />
            <feDisplacementMap in="SourceGraphic" in2="noise" scale="2.2" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </defs>
      </svg>

      {/* Month header */}
      <div className="sn-cal-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
        <button className="sn-cal-nav" data-dir="prev" style={btnBase} onClick={prev}>‹</button>
        <span className="sn-cal-title" style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text)', letterSpacing: '0.01em' }}>
          <span className="sn-cal-month">{MONTHS[month]}</span>
          <span className="sn-cal-year"> {year}</span>
        </span>
        <button className="sn-cal-nav" data-dir="next" style={btnBase} onClick={next}>›</button>
      </div>

      {/* Day-of-week headers */}
      <div className="sn-cal-dow-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', textAlign: 'center', marginBottom: '4px' }}>
        {DAYS.map((d, i) => (
          <div key={d} className="sn-cal-dow" data-dow-idx={i} style={{ fontSize: '0.72rem', color: 'var(--text-faint)', padding: '3px 0', fontWeight: 600 }}>
            <span className="sn-cal-dow-latin">{d}</span>
          </div>
        ))}
      </div>

      {/* Day cells */}
      <div className="sn-cal-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' }}>
        {cells.map((day, i) => {
          if (!day) return <div key={`e${i}`} />;
          const iso = isoDate(year, month, day);
          const isToday = iso === todayStr;
          const isSelected = iso === selectedDate;
          const hasNotes = activeDays.has(iso);
          const dow = (firstDay + day - 1) % 7;
          return (
            <div
              key={iso}
              className="sn-cal-cell"
              data-today={isToday ? '1' : '0'}
              data-selected={isSelected ? '1' : '0'}
              data-has-notes={hasNotes ? '1' : '0'}
              data-weekday={dow}
              onClick={() => onSelectDate(isSelected ? null : iso)}
              style={{
                textAlign: 'center',
                padding: '6px 2px',
                borderRadius: '5px',
                cursor: hasNotes ? 'pointer' : 'default',
                fontSize: '0.85rem',
                background: isSelected
                  ? 'var(--accent)'
                  : isToday
                    ? 'var(--bg-hover)'
                    : 'transparent',
                color: isSelected
                  ? '#fff'
                  : isToday
                    ? 'var(--accent)'
                    : hasNotes
                      ? 'var(--text)'
                      : 'var(--text-faint)',
                fontWeight: isToday || isSelected ? 700 : hasNotes ? 500 : 400,
                opacity: hasNotes || isToday || isSelected ? 1 : 0.55,
                position: 'relative',
                transition: 'background 0.1s',
              }}
            >
              <span className="sn-cal-day-num">{day}</span>
              {hasNotes && !isSelected && (
                <div className="sn-cal-dot" style={{
                  position: 'absolute', bottom: '1px', left: '50%',
                  transform: 'translateX(-50%)',
                  width: '5px', height: '5px',
                  borderRadius: '50%',
                  background: isToday ? 'var(--accent)' : 'var(--text-sub)',
                }} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { CHIP_BASE } from './chipStyle';
import { IconCalendar } from './icons';
import { WEEKDAYS_RU, MONTHS_RU, monthCells, isoDate, toIso, formatShortDate } from '../utils/calendar';

// Due-date chip + Monday-first month popover. Replaces <input type="date">,
// whose picker follows the browser locale (Sunday-first, MM/DD/YYYY on en-US).
// The popover is portalled like SnSelect's dropdown: a card clips overflow and
// the virtualizer recycles its children, so it can't live inside the card.

const POP_W = 248;
const POP_H = 300;

const navBtn: React.CSSProperties = {
  background: 'none', border: 'none', color: 'var(--text-sub)', cursor: 'pointer',
  fontSize: '1.1rem', lineHeight: 1, padding: '2px 8px', borderRadius: '5px',
};

const footBtn: React.CSSProperties = {
  background: 'transparent', border: 'none', color: 'var(--text-sub)', cursor: 'pointer',
  fontSize: '0.75rem', fontFamily: 'var(--font-body)', padding: '4px 6px', borderRadius: '5px',
};

export function DatePicker({
  value, onChange, placeholder = 'Срок', style,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  style?: React.CSSProperties;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const [view, setView] = useState(() => ({ y: new Date().getFullYear(), m: new Date().getMonth() }));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const toggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (open) { setOpen(false); return; }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const openUp = window.innerHeight - rect.bottom < POP_H + 8 && rect.top > POP_H + 8;
    setPos({
      top: openUp ? rect.top - POP_H - 4 : rect.bottom + 4,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - POP_W - 8)),
    });
    const d = value ? new Date(`${value}T00:00:00`) : new Date();
    if (!Number.isNaN(d.getTime())) setView({ y: d.getFullYear(), m: d.getMonth() });
    setOpen(true);
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    // A fixed popover would float away from its chip when the feed scrolls.
    const onScroll = (e: Event) => { if (!popRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  const pick = (iso: string) => { onChange(iso); setOpen(false); };
  const shiftMonth = (delta: number) => setView(v => {
    const m = v.m + delta;
    return { y: v.y + Math.floor(m / 12), m: ((m % 12) + 12) % 12 };
  });

  const today = new Date();
  const todayIso = toIso(today);
  const tomorrowIso = toIso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1));
  const cells = monthCells(view.y, view.m);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="sn-chip"
        data-chip-kind="date"
        data-chip-value={value}
        onClick={toggle}
        onMouseDown={e => e.stopPropagation()}
        style={{ ...CHIP_BASE, ...(value ? {} : { color: 'var(--text-faint)' }), ...style }}
      >
        <IconCalendar size={11} /><span>{value ? formatShortDate(value) : placeholder}</span>
      </button>

      {open && createPortal(
        <div
          ref={popRef}
          className="sn-portal-date"
          role="dialog"
          aria-label="Выбор даты"
          // Keep focus where it was (the editor). React bubbles portal events up
          // the component tree, so without the stops a tap here would reach the
          // card's swipe / long-press handlers.
          onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
          onClick={e => e.stopPropagation()}
          onTouchStart={e => e.stopPropagation()}
          style={{
            position: 'fixed', top: pos.top, left: pos.left, width: POP_W, zIndex: 9999,
            background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '10px',
            padding: '10px', boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
            fontFamily: 'var(--font-body)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <button type="button" aria-label="Предыдущий месяц" style={navBtn} onClick={() => shiftMonth(-1)}>‹</button>
            <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text)' }}>
              {MONTHS_RU[view.m]} <span style={{ color: 'var(--text-sub)', fontWeight: 500 }}>{view.y}</span>
            </span>
            <button type="button" aria-label="Следующий месяц" style={navBtn} onClick={() => shiftMonth(1)}>›</button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', textAlign: 'center', marginBottom: '2px' }}>
            {WEEKDAYS_RU.map((d, i) => (
              <div key={d} style={{ fontSize: '0.68rem', fontWeight: 600, padding: '3px 0', color: 'var(--text-faint)', opacity: i >= 5 ? 0.7 : 1 }}>{d}</div>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: '2px' }}>
            {cells.map((day, i) => {
              if (!day) return <div key={`e${i}`} />;
              const iso = isoDate(view.y, view.m, day);
              const selected = iso === value;
              const isToday = iso === todayIso;
              return (
                <button
                  key={iso}
                  type="button"
                  data-date={iso}
                  aria-pressed={selected}
                  onClick={() => pick(iso)}
                  style={{
                    border: 'none', borderRadius: '6px', padding: '6px 0', cursor: 'pointer',
                    fontSize: '0.8rem', fontFamily: 'var(--font-body)',
                    fontWeight: selected || isToday ? 700 : 400,
                    background: selected ? 'var(--accent)' : 'transparent',
                    color: selected ? '#fff' : isToday ? 'var(--accent)' : 'var(--text)',
                    boxShadow: isToday && !selected ? 'inset 0 0 0 1px var(--accent)' : 'none',
                  }}
                  onMouseEnter={e => { if (!selected) e.currentTarget.style.background = 'var(--bg-hover)'; }}
                  onMouseLeave={e => { if (!selected) e.currentTarget.style.background = 'transparent'; }}
                >{day}</button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '2px', marginTop: '8px', paddingTop: '8px', borderTop: '1px solid var(--line)' }}>
            <button type="button" style={footBtn} onClick={() => pick(todayIso)}>Сегодня</button>
            <button type="button" style={footBtn} onClick={() => pick(tomorrowIso)}>Завтра</button>
            {value && (
              <button type="button" style={{ ...footBtn, marginLeft: 'auto', color: 'var(--text-faint)' }} onClick={() => pick('')}>Сбросить</button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { DatePicker } from '../../components/DatePicker';
import { monthCells, formatShortDate } from '../../utils/calendar';

describe('calendar grid', () => {
  it('starts weeks on Monday', () => {
    // 1 Oct 2026 is a Thursday → Mon, Tue, Wed are padding.
    expect(monthCells(2026, 9).slice(0, 4)).toEqual([null, null, null, 1]);
    // 1 Feb 2026 is a Sunday → the last column of the first week.
    expect(monthCells(2026, 1).indexOf(1)).toBe(6);
    // 1 Jun 2026 is a Monday → no padding.
    expect(monthCells(2026, 5)[0]).toBe(1);
  });

  it('formats short dates in Russian, with the year only when it differs', () => {
    const now = new Date(2026, 9, 17);
    expect(formatShortDate('2026-10-15', now)).toBe('15 окт');
    expect(formatShortDate('2026-05-01', now)).toBe('1 мая');
    expect(formatShortDate('2027-01-03', now)).toBe('3 янв 27');
  });
});

describe('DatePicker', () => {
  const open = () => fireEvent.click(document.querySelector('[data-chip-kind="date"]')!);

  it('shows a Monday-first week header and picks a day', () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-10-15" onChange={onChange} />);
    expect(screen.getByText('15 окт', { exact: false })).toBeInTheDocument();

    open();
    const headers = Array.from(document.querySelectorAll('.sn-portal-date div'))
      .map(d => d.textContent).filter(t => t && /^(Пн|Вт|Ср|Чт|Пт|Сб|Вс)$/.test(t));
    expect(headers).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
    expect(document.querySelector('[data-date="2026-10-15"]')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(document.querySelector('[data-date="2026-10-20"]')!);
    expect(onChange).toHaveBeenCalledWith('2026-10-20');
    expect(document.querySelector('.sn-portal-date')).toBeNull();
  });

  it('clears the date', () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-10-15" onChange={onChange} />);
    open();
    fireEvent.click(screen.getByText('Сбросить'));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('shows a placeholder when empty', () => {
    render(<DatePicker value="" onChange={() => {}} />);
    expect(screen.getByText('Срок')).toBeInTheDocument();
  });
});

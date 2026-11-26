// Month grids for every calendar in the app. Weeks start on Monday —
// in one place, so no picker can drift back to the US Sunday-first layout
// (the native <input type="date"> takes its week from the browser locale,
// which is why the app doesn't use it).

export const WEEKDAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const MONTHS_RU = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTHS_SHORT_RU = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

/** Monday=0 … Sunday=6. */
export const mondayIndex = (d: Date): number => (d.getDay() + 6) % 7;

export const isoDate = (year: number, month: number, day: number): string =>
  `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

export const toIso = (d: Date): string => isoDate(d.getFullYear(), d.getMonth(), d.getDate());

/** Leading nulls pad the first week so day 1 sits under its weekday. */
export function monthCells(year: number, month: number): (number | null)[] {
  const cells: (number | null)[] = Array(mondayIndex(new Date(year, month, 1))).fill(null);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);
  return cells;
}

/** 'YYYY-MM-DD' → '15 окт' (this year) or '15 окт 27'. Unparseable input comes back as is. */
export function formatShortDate(iso: string, now: Date = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const [, y, mo, d] = m;
  const base = `${Number(d)} ${MONTHS_SHORT_RU[Number(mo) - 1]}`;
  return Number(y) === now.getFullYear() ? base : `${base} ${y.slice(2)}`;
}

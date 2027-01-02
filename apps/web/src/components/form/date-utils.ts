export interface DateParts {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
  hour: number; // 0–23
  minute: number; // 0–59
}

export interface CalendarCell {
  iso: string; // YYYY-MM-DD
  year: number;
  month: number; // 1–12
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export function getTodayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function parseDateValue(value: string, withTime: boolean): DateParts | null {
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (withTime) {
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    if (month < 1 || month > 12) return null;
    if (day < 1 || day > getDaysInMonth(year, month)) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return { year, month, day, hour, minute };
  }

  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > getDaysInMonth(year, month)) return null;
  return { year, month, day, hour: 0, minute: 0 };
}

export function formatDateValue(
  parts: { year: number; month: number; day: number; hour?: number; minute?: number },
  withTime: boolean,
): string {
  const datePart = `${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)}`;
  if (!withTime) return datePart;
  return `${datePart}T${pad2(parts.hour ?? 0)}:${pad2(parts.minute ?? 0)}`;
}

export function formatDateDisplay(value: string, withTime: boolean): string {
  const parsed = parseDateValue(value, withTime);
  if (!parsed) return '';
  const datePart = `${String(parsed.year).padStart(4, '0')}-${pad2(parsed.month)}-${pad2(parsed.day)}`;
  if (!withTime) return datePart;
  return `${datePart} ${pad2(parsed.hour)}:${pad2(parsed.minute)}`;
}

export function shiftYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + deltaMonths;
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return { year: nextYear, month: nextMonth };
}

/**
 * Generates a fixed 42-cell (6 × 7) calendar grid aligned Monday–Sunday.
 */
export function buildCalendarCells(year: number, month: number, todayIso: string = getTodayIso()): CalendarCell[] {
  const firstDayJs = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
  const mondayOffset = (firstDayJs + 6) % 7; // 0=Mon..6=Sun
  const daysInCurrent = getDaysInMonth(year, month);
  const prev = shiftYearMonth(year, month, -1);
  const next = shiftYearMonth(year, month, 1);
  const daysInPrev = getDaysInMonth(prev.year, prev.month);

  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    let cellYear: number;
    let cellMonth: number;
    let cellDay: number;
    let inCurrentMonth: boolean;

    const dayIndex = i - mondayOffset + 1;
    if (dayIndex < 1) {
      cellYear = prev.year;
      cellMonth = prev.month;
      cellDay = daysInPrev + dayIndex;
      inCurrentMonth = false;
    } else if (dayIndex > daysInCurrent) {
      cellYear = next.year;
      cellMonth = next.month;
      cellDay = dayIndex - daysInCurrent;
      inCurrentMonth = false;
    } else {
      cellYear = year;
      cellMonth = month;
      cellDay = dayIndex;
      inCurrentMonth = true;
    }

    const iso = `${String(cellYear).padStart(4, '0')}-${pad2(cellMonth)}-${pad2(cellDay)}`;
    cells.push({
      iso,
      year: cellYear,
      month: cellMonth,
      day: cellDay,
      inCurrentMonth,
      isToday: iso === todayIso,
    });
  }

  return cells;
}

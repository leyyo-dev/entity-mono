import type { DateDimension } from '@leyyo/entity-types';

/** Breaks dates into the parts lists and reports group by. */
export interface DatePartsTool {
  /**
   * The UTC parts of an ISO 8601 text or a `Date`: `2026-11-06T09:30:00.000Z` →
   * `{ dateKey: 20261106, year: 2026, quarter: 4, month: 11, week: 45, weekYear: 2026, day: 6,
   * dayOfWeek: 5, hour: 9 }`; `undefined` for anything that is not a valid date.
   * @see ISO 8601
   */
  of(value: unknown): DateDimension | undefined;
  /**
   * The UTC day of an ISO 8601 text or a `Date` as `yyyy-mm-dd`; `undefined` when not a date.
   * @see ISO 8601
   */
  dayOf(value: unknown): string | undefined;
}

const DAY_MS = 86_400_000;

class DatePartsToolImpl implements DatePartsTool {
  of(value: unknown): DateDimension | undefined {
    const date = this._date(value);
    if (date === undefined) {
      return undefined;
    }
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const dayOfWeek = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
    // The ISO week is the week of its Thursday.
    const thursday = new Date(Date.UTC(year, month - 1, day + 4 - dayOfWeek));
    const weekYear = thursday.getUTCFullYear();
    const week = Math.floor((thursday.getTime() - Date.UTC(weekYear, 0, 1)) / DAY_MS / 7) + 1;
    return {
      dateKey: year * 10_000 + month * 100 + day,
      year,
      quarter: Math.ceil(month / 3),
      month,
      week,
      weekYear,
      day,
      dayOfWeek,
      hour: date.getUTCHours(),
    };
  }

  dayOf(value: unknown): string | undefined {
    return this._date(value)?.toISOString().slice(0, 10);
  }

  private _date(value: unknown): Date | undefined {
    const date =
      value instanceof Date ? value : typeof value === 'string' ? new Date(value) : undefined;
    return date === undefined || Number.isNaN(date.getTime()) ? undefined : date;
  }
}

/** Breaks dates into the parts lists and reports group by. */
export const datePartsTool: DatePartsTool = new DatePartsToolImpl();

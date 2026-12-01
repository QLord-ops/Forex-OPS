import { dayStartOf } from './daily-status.js';
import { berlinToday } from './order-dates.js';

export const MAX_PERIOD_DAYS = 366;
export const DEFAULT_PERIOD_DAYS = 7;

/** A report period of whole Berlin days, both ends included. */
export type Period = { from: string; to: string; start: Date; end: Date; days: string[] };

export function addDays(day: string, count: number): string {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + count)).toISOString().slice(0, 10);
}

/** Berlin days from `from` to `to`, both included; the last seven days up to today when nothing is given. */
export function periodOf(input: { from?: string; to?: string }, now = new Date()): Period {
  const today = berlinToday(now);
  const to = input.to ?? today;
  const from = input.from ?? addDays(to, -(DEFAULT_PERIOD_DAYS - 1));
  if (from > to) throw Object.assign(new Error('Начало периода позже конца.'), { statusCode: 400 });
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push(day);
    if (days.length > MAX_PERIOD_DAYS) throw Object.assign(new Error(`Период не длиннее ${MAX_PERIOD_DAYS} дней.`), { statusCode: 400 });
  }
  return { from, to, start: dayStartOf(from), end: dayStartOf(addDays(to, 1)), days };
}

/** The Berlin days a span touches inside the period. */
export function daysTouched(start: Date, end: Date, period: Period): string[] {
  const from = Math.max(start.getTime(), period.start.getTime());
  const to = Math.min(end.getTime(), period.end.getTime() - 1);
  if (to < from) return [];
  const first = berlinToday(new Date(from));
  const last = berlinToday(new Date(to));
  return period.days.filter((day) => day >= first && day <= last);
}

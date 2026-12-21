import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import type { Meal } from '../types/index.js';

/** When and how often each meal was entered in a plan (GET /api/meals/quick/usage, …/wok/usage). */
export type MealUsage = Record<string, { lastDate: string; count: number }>;

/** Date a meal was created, from its id ("meal_<ms>_…") — the fallback when it was never entered. */
export function createdDate(meal: Meal): string {
  const ms = Number(meal.id.split('_')[1]);
  return Number.isFinite(ms) && ms > 0 ? format(new Date(ms), 'yyyy-MM-dd') : '';
}

/** „heute“, „gestern“, „vor 3 Tagen“, „Sa 03.10.“ … — `date` relative to `today` (both YYYY-MM-DD). */
export function relativeDay(date: string, today: string): string {
  const diff = differenceInCalendarDays(parseISO(today), parseISO(date));
  if (diff === 0) return 'heute';
  if (diff === 1) return 'gestern';
  if (diff === -1) return 'morgen';
  if (diff > 1 && diff < 7) return `vor ${diff} Tagen`;
  return format(parseISO(date), date.slice(0, 4) === today.slice(0, 4) ? 'EEEEEE dd.MM.' : 'dd.MM.yyyy', { locale: de });
}

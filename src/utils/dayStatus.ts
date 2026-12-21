import type { DisabledSlot, MealPlanEntry, MealType } from '../types/index.js';

/**
 * Is a plan day finished? Only then its bars get a colour and it counts for the plan score — a day
 * with one of its meals planned is not „bad“, just not planned yet.
 *
 * Not everybody eats three meals a day, and breakfast is the one that gets skipped (decided with the
 * user, 2026-12-21): it never keeps a day open. A day is finished when
 *   - lunch and dinner are planned or marked „fällt aus“ (disabled slot), or
 *   - its meals reach 90 % of the calorie target, or
 *   - it is over: a past day, today from 20:00.
 * „Tag abschließen“ in the plan marks the open meals as „fällt aus“.
 */
export type DayState = 'empty' | 'open' | 'done';

const NEEDED_MEALS: MealType[] = ['lunch', 'dinner'];
const DONE_KCAL_PERCENT = 90;
/** Local hour from which today counts as eaten (day state and monthly report). */
export const TODAY_COUNTS_FROM_HOUR = 20;

type Slot = Pick<DisabledSlot, 'date' | 'mealType'>;

/** Lunch/dinner of the day, if neither planned nor marked „fällt aus“. */
export function openMeals(date: string, entries: MealPlanEntry[], disabled: Slot[]): MealType[] {
  const settled = new Set([...entries, ...disabled].filter(e => e.date === date).map(e => e.mealType));
  return NEEDED_MEALS.filter(m => !settled.has(m));
}

export function dayState({ date, entries, disabled, kcalPercent, today, hour }: {
  date: string;
  entries: MealPlanEntry[];
  disabled: Slot[];
  /** Planned calories in % of the day's target; null without nutrition data. */
  kcalPercent: number | null;
  today: string;
  hour: number;
}): DayState {
  // ☕ Personal cups alone are no planned day.
  if (!entries.some(e => e.date === date && !e.personal)) return 'empty';
  if (date < today || (date === today && hour >= TODAY_COUNTS_FROM_HOUR)) return 'done';
  if (kcalPercent !== null && kcalPercent >= DONE_KCAL_PERCENT) return 'done';
  return openMeals(date, entries, disabled).length === 0 ? 'done' : 'open';
}

import { addDays, format, parseISO } from 'date-fns';
import type { Meal, MealPlanEntry, MealType } from '../types/index.js';
import { listCallouts } from './recipeCallouts';
import { scaleQuantityMarkers } from './recipeQuantities';
import { recipeParts } from './subRecipes';

/**
 * „Vorab“ boxes of planned recipes (rule E2 in server/recipeStyle.js) as reminders in the plan:
 * a long lead time („über Nacht einweichen“) shows up on the day before, a short one („1 Std.
 * durchkühlen“) on the day itself.
 */

export interface PrepHint {
  mealId: string;
  mealName: string;
  text: string;
  /** Day the meal is planned for. */
  forDate: string;
}

const MAX_LEAD_DAYS = 7;
const DAYS_RE = /(\d{1,2})(?:\s?[–-]\s?(\d{1,2}))?\s?Tage?(?!\p{L})/gu;
const HOURS_RE = /(\d{1,3})(?:[.,]\d)?(?:\s?[–-]\s?(\d{1,3}))?\s?(?:Std\.?|Stunden?|h)(?!\p{L})/gu;
const DAY_BEFORE_RE = /über Nacht|Vortag|Vorabend|(?:am|den) (?:Abend|Tag) (?:davor|vorher|zuvor)/i;
/** From this many hours on the work belongs to the day before: nobody gets up at 4 for breakfast. */
const HOURS_FOR_DAY_BEFORE: Partial<Record<MealType, number>> = { breakfast: 1, lunch: 4 };
const DEFAULT_HOURS_FOR_DAY_BEFORE = 6;

const longest = (text: string, re: RegExp) =>
  Math.max(0, ...[...text.matchAll(re)].map(m => Math.max(Number(m[1]), Number(m[2] ?? 0))));

/** How many days before the meal the note is due (0 = same day). */
export function leadDays(text: string, mealType: MealType): number {
  const days = longest(text, DAYS_RE);
  if (days > 0) return Math.min(MAX_LEAD_DAYS, days);
  const hours = longest(text, HOURS_RE);
  if (hours > 24) return Math.min(MAX_LEAD_DAYS, Math.ceil(hours / 24));
  if (DAY_BEFORE_RE.test(text)) return 1;
  return hours >= (HOURS_FOR_DAY_BEFORE[mealType] ?? DEFAULT_HOURS_FOR_DAY_BEFORE) ? 1 : 0;
}

const shift = (date: string, days: number) => format(addDays(parseISO(date), days), 'yyyy-MM-dd');

/** Reminders by the plan day they are due, never before the plan's first day. */
export function prepHintsByDate(entries: MealPlanEntry[], mealsById: Map<string, Meal>, startDate?: string | null): Map<string, PrepHint[]> {
  const byDate = new Map<string, PrepHint[]>();
  const planned = new Set(entries.filter(e => e.enabled).map(e => `${e.mealId}|${e.date}`));
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.enabled || entry.personal) continue;
    const key = `${entry.mealId}|${entry.date}`;
    // Cooked once for several days in a row: only the first day needs the reminder.
    if (seen.has(key) || planned.has(`${entry.mealId}|${shift(entry.date, -1)}`)) continue;
    const meal = mealsById.get(entry.mealId);
    if (!meal || meal.isQuick) continue;
    seen.add(key);
    const scale = meal.defaultServings > 0 ? entry.servings / meal.defaultServings : 1;
    // Linked recipes too: the tandoori chicken in a butter chicken has to marinate overnight.
    for (const part of recipeParts(meal, mealsById, scale)) {
      const mealName = part.meal === meal ? meal.name : `${part.meal.name} (für ${meal.name})`;
      for (const callout of listCallouts(part.meal.recipeText)) {
        if (callout.label !== 'Vorab') continue;
        const due = shift(entry.date, -leadDays(callout.text, entry.mealType));
        const date = startDate && due < startDate ? startDate : due;
        const hint = { mealId: meal.id, mealName, text: scaleQuantityMarkers(callout.text, part.factor).replace(/\*\*/g, ''), forDate: entry.date };
        byDate.set(date, [...(byDate.get(date) ?? []), hint]);
      }
    }
  }
  return byDate;
}

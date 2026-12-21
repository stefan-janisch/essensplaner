import type { Meal } from '../types/index.js';

/** Numbers and times as shown in the app: German comma, no false precision. */

/** 843.7 → „844“, 1230.5 → „1.231“, 85.6 → „85,6“, 2 → „2“. */
export function formatValue(n: number): string {
  return n.toLocaleString('de-DE', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 });
}

/** 30 → „30 Min.“, 90 → „90 Min.“, 570 → „9 Std. 30 Min.“, 1440 → „24 Std.“ — hours from two hours on. */
export function formatMinutes(minutes: number): string {
  const total = Math.round(minutes);
  if (total < 120) return `${total} Min.`;
  const rest = total % 60;
  return `${Math.floor(total / 60)} Std.${rest ? ` ${rest} Min.` : ''}`;
}

/** Recipe card: „545 kcal · 30 Min.“ (total time; the recipe view splits off the work); empty without data. */
export function recipeFacts(meal: Meal, hideNutrition = false): string {
  const time = meal.totalTime || meal.prepTime;
  return [
    !hideNutrition && meal.nutritionPerServing && `${Math.round(meal.nutritionPerServing.kcal)} kcal`,
    time && formatMinutes(time),
  ].filter(Boolean).join(' · ');
}

/** Recipe name for narrow columns: may wrap after a slash („Paprikahendl/Paprikas“). */
export function wrappableName(name: string): string {
  return name.replace(/\/(?=\S)/g, '/\u200B');
}

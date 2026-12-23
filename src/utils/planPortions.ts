import type { Meal, MealPlan, MealPlanEntry, MealType } from '../types/index.js';

/**
 * „Für große Esser“: a plan's `portionFactor` cooks more of every recipe than one portion per
 * person, and buys more of the single ingredients planned beside them. Stored entries keep their
 * plain portions; MealPlanContext hands out plans with the factor applied (`scalePlan`), so table,
 * shopping list, recipe view, scores and optimizer all see what is really cooked and eaten. The
 * nutrition log applies the same rule in SQL (server/routes/nutritionLogs.js — keep in step). Checks: scripts/test-plan-status.js.
 */

/** Steps offered; the server accepts only these (server/routes/plans.js). */
export const PORTION_FACTORS = [1, 1.25, 1.5];
/** What a tap on „Für große Esser“ switches on. */
export const BIG_EATER_FACTOR = 1.25;

const round = (n: number, digits: number) => Number(n.toFixed(digits));

export const planPortionFactor = (plan: Pick<MealPlan, 'portionFactor'> | null | undefined): number => plan?.portionFactor || 1;

/** 1.25 → „+25 %“; '' without extra. */
export const portionFactorLabel = (factor: number): string => (factor > 1 ? `+${Math.round((factor - 1) * 100)} %` : '');

type ScaledMeal = Pick<Meal, 'isQuick' | 'isIngredient'>;

/**
 * Factor for one meal in the plan: recipes and single ingredients („6 Stück Semmelknödel“ beside the
 * roast) are scaled; QuickMeals (a plate from the canteen), drinks and „Zusätzlich einkaufen“ stay
 * as entered.
 */
export function mealPortionFactor(
  plan: Pick<MealPlan, 'portionFactor'> | null | undefined,
  mealType: MealType,
  meal: ScaledMeal | undefined,
): number {
  const asEntered = mealType === 'drinks' || mealType === 'misc' || (meal?.isQuick && !meal.isIngredient);
  return asEntered ? 1 : planPortionFactor(plan);
}

/** Portions as shown → as stored. Four digits, so that 5 at +50 % come back as 5 and not 4,99. */
export const toBaseServings = (servings: number, factor: number): number => (factor === 1 ? servings : round(servings / factor, 4));

/** The plan with its factor applied to the entries; `baseServings` keeps the stored portions. */
export function scalePlan(plan: MealPlan, mealOf: (mealId: string) => ScaledMeal | undefined): MealPlan {
  if (planPortionFactor(plan) === 1 || !plan.entries) return plan;
  const scaled = (entry: MealPlanEntry): MealPlanEntry => {
    const factor = entry.personal ? 1 : mealPortionFactor(plan, entry.mealType, mealOf(entry.mealId));
    return factor === 1 ? entry : { ...entry, servings: round(entry.servings * factor, 2), baseServings: entry.servings };
  };
  return { ...plan, entries: plan.entries.map(scaled) };
}

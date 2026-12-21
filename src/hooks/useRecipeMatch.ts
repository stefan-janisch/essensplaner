import { useMemo } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import type { Meal } from '../types/index.js';
import { computeAdditionalIngredients, computeMissingIngredients } from '../utils/ingredientMatch';
import type { MissingInfo } from '../utils/ingredientMatch';

/** „Passt zum Plan“ = least to buy on top of the plan, „Aus Vorrat“ = least missing at home. */
export type MatchMode = 'plan' | 'pantry';

/**
 * Orders recipes by how few ingredients they still need. `info` names them per recipe; null while
 * the mode is off or has nothing to compare with (empty pantry, empty plan).
 */
export function useRecipeMatch(mode: MatchMode | null, meals: Meal[]): { info: Map<string, MissingInfo> | null; sorted: Meal[] } {
  const { activePlan, allMealsForActivePlan, pantryStaples, freshIngredients } = useMealPlan();
  return useMemo(() => {
    let candidates = meals;
    let info: Map<string, MissingInfo> | null = null;
    if (mode === 'pantry' && pantryStaples.length + freshIngredients.length > 0) {
      info = computeMissingIngredients(meals, [...pantryStaples, ...freshIngredients], allMealsForActivePlan);
    } else if (mode === 'plan') {
      const planned = new Set((activePlan?.entries || []).filter(e => e.enabled).map(e => e.mealId));
      if (planned.size > 0) {
        candidates = meals.filter(m => !planned.has(m.id));
        // Looked up in all of the plan's meals: a 🥢 wok hidden from the recipe list still puts
        // its ingredients on the shopping list.
        info = computeAdditionalIngredients(candidates, allMealsForActivePlan.filter(m => planned.has(m.id)), allMealsForActivePlan);
      }
    }
    if (!info) return { info, sorted: meals };
    const count = (m: Meal) => info.get(m.id)?.missingCount ?? Infinity;
    return { info, sorted: [...candidates].sort((a, b) => count(a) - count(b) || a.name.localeCompare(b.name)) };
  }, [mode, meals, activePlan, allMealsForActivePlan, pantryStaples, freshIngredients]);
}

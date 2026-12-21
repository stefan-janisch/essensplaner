import { useMemo } from 'react';
import { INGREDIENT_GROUP_LABELS } from '../constants/ingredientGroups';
import { normalizeIngredientName } from '../utils/ingredientMatch';
import type { Meal } from '../types/index.js';

/**
 * Autocomplete vocabulary for ingredient chips: every ingredient name across `meals` (the
 * shopping names where a recipe has them), de-duplicated by normalized form — keeping the
 * first-seen spelling — and sorted. `withGroups` puts the pantry umbrella terms („Gewürze“,
 * „Öle“ …) on top; they only mean something to the pantry matching.
 */
export function useIngredientSuggestions(meals: Meal[], withGroups = true): string[] {
  return useMemo(() => {
    const byNorm = new Map<string, string>();
    for (const meal of meals) {
      const ings = meal.shoppingIngredients?.length ? meal.shoppingIngredients : meal.ingredients;
      for (const ing of ings) {
        if (ing.unit === 'NB' || ing.unit === 'Nach Belieben') continue;
        const norm = normalizeIngredientName(ing.name);
        if (norm && !byNorm.has(norm)) byNorm.set(norm, ing.name.trim());
      }
    }
    const names = [...byNorm.values()].sort((a, b) => a.localeCompare(b));
    return withGroups ? [...INGREDIENT_GROUP_LABELS, ...names] : names;
  }, [meals, withGroups]);
}

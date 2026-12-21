import type { Meal } from '../types/index.js';
import { parseTag } from '../constants/tags';
import { getCategoryLabel } from '../constants/categories';
import { computeNutritionScore, computeProteinDensity } from './nutritionScore';

export interface RecipeFilters {
  favorites: boolean;
  category: string;
  tags: string[];
  maxPrepTime: number | null;
  maxTotalTime: number | null;
  /** 3, 4, 5 = at least so many stars; 0 = not rated yet. */
  rating: number | null;
  minProtein: number | null;
}

export type SortBy = 'name' | 'rating' | 'newest' | 'kcal' | 'protein' | 'proteinDensity' | 'fiber' | 'sugar' | 'score';

/** Sort choices for recipe lists and the "Standard-Sortierung" setting (server validates the same keys). */
export const SORT_OPTIONS: { value: SortBy; label: string }[] = [
  { value: 'score', label: 'Nährwert-Score ↓' },
  { value: 'name', label: 'Name A-Z' },
  { value: 'rating', label: 'Bewertung' },
  { value: 'newest', label: 'Neueste' },
  { value: 'kcal', label: 'Kalorien ↑' },
  { value: 'protein', label: 'Protein ↓' },
  { value: 'proteinDensity', label: 'Proteindichte ↓' },
  { value: 'fiber', label: 'Ballaststoffe ↓' },
  { value: 'sugar', label: 'Zug. Zucker ↑' },
];

export const DEFAULT_SORT_BY: SortBy = 'score';

/** Recipes matching all filters and the search text; tags of one group are alternatives. */
export function filterMeals(meals: Meal[], filters: RecipeFilters, search: string): Meal[] {
  const tagGroups = new Map<string, string[]>();
  filters.tags.forEach(t => {
    const key = parseTag(t)?.key;
    if (key) tagGroups.set(key, [...(tagGroups.get(key) ?? []), t]);
  });
  const q = search.trim().toLowerCase();

  return meals.filter(meal => {
    if (filters.favorites && !meal.starred) return false;
    if (filters.category && meal.category !== filters.category) return false;
    if (![...tagGroups.values()].every(group => group.some(t => meal.tags?.includes(t)))) return false;
    if (filters.rating === 0 && meal.rating) return false;
    if (filters.rating && (meal.rating || 0) < filters.rating) return false;
    if (filters.minProtein && (meal.nutritionPerServing?.protein ?? 0) < filters.minProtein) return false;
    if (filters.maxPrepTime) {
      const prep = meal.prepTime ?? meal.totalTime;
      if (!prep || prep > filters.maxPrepTime) return false;
    }
    if (filters.maxTotalTime) {
      const total = meal.totalTime ?? meal.prepTime;
      if (!total || total > filters.maxTotalTime) return false;
    }
    return !q
      || meal.name.toLowerCase().includes(q)
      || meal.ingredients.some(ing => ing.name.toLowerCase().includes(q))
      || !!meal.tags?.some(t => t.toLowerCase().includes(q))
      || !!getCategoryLabel(meal.category)?.toLowerCase().includes(q);
  });
}

export function sortMeals(meals: Meal[], sortBy: SortBy, options?: { pinStarred?: boolean }): Meal[] {
  return [...meals].sort((a, b) => {
    if (options?.pinStarred) {
      if (a.starred && !b.starred) return -1;
      if (!a.starred && b.starred) return 1;
    }
    switch (sortBy) {
      case 'rating': return (b.rating || 0) - (a.rating || 0);
      case 'newest': return (b.id > a.id ? 1 : -1);
      case 'kcal': return (a.nutritionPerServing?.kcal ?? Infinity) - (b.nutritionPerServing?.kcal ?? Infinity);
      case 'protein': return (b.nutritionPerServing?.protein ?? 0) - (a.nutritionPerServing?.protein ?? 0);
      case 'proteinDensity': return (computeProteinDensity(b.nutritionPerServing) ?? -1) - (computeProteinDensity(a.nutritionPerServing) ?? -1);
      case 'fiber': return (b.nutritionPerServing?.fiber ?? 0) - (a.nutritionPerServing?.fiber ?? 0);
      case 'sugar': return (a.nutritionPerServing?.sugar ?? Infinity) - (b.nutritionPerServing?.sugar ?? Infinity);
      case 'score': return (computeNutritionScore(b.nutritionPerServing) ?? -1) - (computeNutritionScore(a.nutritionPerServing) ?? -1);
      case 'name':
      default: return a.name.localeCompare(b.name);
    }
  });
}

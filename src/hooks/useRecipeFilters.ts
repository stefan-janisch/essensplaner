import { useCallback, useMemo, useState } from 'react';
import { getCategoryLabel } from '../constants/categories';
import { getGroupLabel, parseTag, TAG_GROUPS } from '../constants/tags';
import { filterMeals } from '../utils/mealFilters';
import type { RecipeFilters } from '../utils/mealFilters';
import type { Meal } from '../types/index.js';

const NO_FILTERS: RecipeFilters = {
  favorites: false, category: '', tags: [], maxPrepTime: null, maxTotalTime: null, rating: null, minProtein: null,
};

export const PREP_TIMES = [15, 30, 60];
export const TOTAL_TIMES = [15, 30, 60, 90];
export const PROTEIN_STEPS = [20, 30, 40];
export const RATING_CHOICES: { value: number; label: string }[] = [
  { value: 3, label: 'ab 3 Sterne' },
  { value: 4, label: 'ab 4 Sterne' },
  { value: 5, label: '5 Sterne' },
  { value: 0, label: 'noch nicht bewertet' },
];

/** One active filter as shown above the list; `remove` = the filters without it. */
export interface ActiveFilter { key: string; label: string; remove: Partial<RecipeFilters> }

export interface FilterChoice { value: string; label: string; count: number }

/** Search text and filters of a recipe list, with everything RecipeFilterSheet and the chips need. */
export function useRecipeFilters(meals: Meal[]) {
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<RecipeFilters>(NO_FILTERS);
  const update = useCallback((patch: Partial<RecipeFilters>) => setFilters(f => ({ ...f, ...patch })), []);
  const reset = useCallback(() => setFilters(NO_FILTERS), []);

  const filtered = useMemo(() => filterMeals(meals, filters, search), [meals, filters, search]);

  const active = useMemo<ActiveFilter[]>(() => {
    const list: ActiveFilter[] = [];
    if (filters.favorites) list.push({ key: 'fav', label: 'Favoriten', remove: { favorites: false } });
    if (filters.category) list.push({ key: 'cat', label: getCategoryLabel(filters.category) ?? filters.category, remove: { category: '' } });
    if (filters.maxPrepTime) list.push({ key: 'prep', label: `bis ${filters.maxPrepTime} Min. Arbeit`, remove: { maxPrepTime: null } });
    if (filters.maxTotalTime) list.push({ key: 'total', label: `bis ${filters.maxTotalTime} Min. gesamt`, remove: { maxTotalTime: null } });
    if (filters.rating !== null) list.push({ key: 'rating', label: RATING_CHOICES.find(r => r.value === filters.rating)?.label ?? '', remove: { rating: null } });
    if (filters.minProtein) list.push({ key: 'protein', label: `ab ${filters.minProtein} g Protein`, remove: { minProtein: null } });
    filters.tags.forEach(tag => {
      const parsed = parseTag(tag);
      list.push({ key: tag, label: parsed ? (parsed.key === 'schwierigkeit' ? `${getGroupLabel(parsed.key)}: ${parsed.value}` : parsed.value) : tag, remove: { tags: filters.tags.filter(t => t !== tag) } });
    });
    return list;
  }, [filters]);

  // Only what occurs in the recipes, most frequent first.
  const choices = useMemo(() => {
    const count = new Map<string, number>();
    const add = (key: string) => count.set(key, (count.get(key) ?? 0) + 1);
    meals.forEach(m => { if (m.category) add(`cat:${m.category}`); new Set(m.tags).forEach(t => add(`tag:${t}`)); });
    const pick = (prefix: string, label: (v: string) => string): FilterChoice[] => [...count]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, n]) => ({ value: key.slice(4), label: label(key.slice(4)), count: n }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'de'));
    return {
      categories: pick('cat:', v => getCategoryLabel(v) ?? v),
      tagGroups: TAG_GROUPS
        .map(g => ({ key: g.key, label: g.label, values: pick(`tag:${g.key}:`, v => parseTag(v)?.value ?? v) }))
        .filter(g => g.values.length > 0),
    };
  }, [meals]);

  return { search, setSearch, filters, update, reset, filtered, active, choices };
}

export type RecipeFilterState = ReturnType<typeof useRecipeFilters>;

import React, { useState, useMemo, useCallback } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { useMealPlan } from '../context/MealPlanContext';
import { RecipeCard, RecipeDetailModal, EditRecipeModal, CreateRecipeModal } from './RecipeManagement';
import { QuickMealPicker } from './QuickMealPicker';
import { WokPicker } from './WokPicker';
import { RecipeRow } from './RecipeRow';
import { useIsMobile } from '../hooks/useIsMobile';
import { useIngredientSuggestions } from '../hooks/useIngredientSuggestions';
import { requiredDensity } from '../utils/proteinPlanning';
import { computeProteinDensity, formatProteinDensity } from '../utils/nutritionScore';
import { personsForDate } from '../utils/dayPersons';
import { getCategoryLabel } from '../constants/categories';
import { TAG_GROUPS } from '../constants/tags';
import { filterMeals, sortMeals, buildTagValuesByGroup, SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy, RatingComparator } from '../utils/mealFilters';
import { computeMissingIngredients } from '../utils/ingredientMatch';
import { deleteRecipeQuestion, mealLookup, shoppingIngredientsWithLinked } from '../utils/subRecipes';
import { IngredientChipInput } from './IngredientChipInput';
import type { Meal, MealType, MealPlanEntry, NutritionInfo } from '../types/index.js';
import { calculateOptimalMultiplier, getPerMealTargets, NUTRITION_KEYS } from '../utils/nutritionColors';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';

/**
 * For each meal, compute how many of its shopping ingredients are NOT
 * already covered by the current plan's shopping list.
 * Returns a Map<mealId, { extra: number, total: number, extraNames: string[] }>.
 */
function computeAdditionalIngredients(
  meals: Meal[],
  planEntries: MealPlanEntry[],
  allMeals: Meal[],
): Map<string, { extra: number; total: number; extraNames: string[] }> {
  const byId = mealLookup(allMeals);
  // Build set of normalized ingredient names already in the plan
  const planIngredientNames = new Set<string>();
  for (const entry of planEntries) {
    if (!entry.enabled || !entry.mealId) continue;
    const meal = byId.get(entry.mealId);
    if (!meal) continue;
    const ings = shoppingIngredientsWithLinked(meal, byId);
    for (const ing of ings) {
      planIngredientNames.add(ing.name.toLowerCase().trim());
    }
  }

  const result = new Map<string, { extra: number; total: number; extraNames: string[] }>();
  for (const meal of meals) {
    const ings = shoppingIngredientsWithLinked(meal, byId);
    // Filter out "nach Belieben" ingredients
    const meaningful = ings.filter(i => i.unit !== 'NB' && i.unit !== 'Nach Belieben');
    const extraNames: string[] = [];
    for (const ing of meaningful) {
      if (!planIngredientNames.has(ing.name.toLowerCase().trim())) {
        extraNames.push(ing.name);
      }
    }
    result.set(meal.id, { extra: extraNames.length, total: meaningful.length, extraNames });
  }
  return result;
}

function DraggableRecipeCard({ meal, onEdit, onSetRating, hideNutrition, asRow }: { meal: Meal; onEdit: () => void; onSetRating: (r: number) => void; hideNutrition?: boolean; asRow?: boolean }) {
  const { state, toggleMealStar, deleteMeal } = useMealPlan();
  const [showRecipe, setShowRecipe] = useState(false);

  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: meal.id,
    data: { meal },
  });

  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, opacity: isDragging ? 0.5 : 1 }
    : undefined;

  const handleDelete = () => {
    if (confirm(deleteRecipeQuestion(meal, state.meals))) {
      deleteMeal(meal.id);
    }
  };

  return (
    <div ref={setNodeRef} style={style}>
      {asRow ? (
        <RecipeRow
          meal={meal}
          onClick={() => setShowRecipe(true)}
          hideNutrition={hideNutrition}
          dragHandleProps={{ ...listeners, ...attributes }}
        />
      ) : (
      <RecipeCard
        meal={meal}
        compact
        onView={() => setShowRecipe(true)}
        onEdit={onEdit}
        onDelete={handleDelete}
        onToggleStar={() => toggleMealStar(meal.id)}
        onSetRating={onSetRating}
        dragHandleProps={{ ...listeners, ...attributes }}
        hideNutrition={hideNutrition}
      />
      )}
      {showRecipe && (
        <RecipeDetailModal
          meal={meal}
          onClose={() => setShowRecipe(false)}
          onEdit={() => { setShowRecipe(false); onEdit(); }}
          onToggleStar={() => toggleMealStar(meal.id)}
          onSetRating={onSetRating}
        />
      )}
    </div>
  );
}

interface MealHistoryProps {
  tapMode?: { date: string; mealType: MealType } | null;
  /** `servings` (total) only from the 🥢 wok builder; recipes get the slot's default portion. */
  onTapSelect?: (mealId: string, servings?: number) => void;
  onCancelTap?: () => void;
  nutritionGap?: NutritionInfo | null;
}

const VIEW_KEY = 'essensplaner_recipe_view';

const MEAL_TYPE_LABELS: Record<string, string> = {
  breakfast: 'Frühstück',
  lunch: 'Mittagessen',
  dinner: 'Abendessen',
  snacks: 'Snacks',
  drinks: 'Getränke',
  misc: 'Sonstiges',
};

export const MealHistory: React.FC<MealHistoryProps> = ({ tapMode, onTapSelect, onCancelTap, nutritionGap }) => {
  const { state, activePlan, allMealsForActivePlan, defaultServings, updateMeal, toggleMealStar, deleteMeal, targetsForDate, todayTargets, mealsPerDay, pantryStaples, setPantryStaples, freshIngredients, setFreshIngredients, defaultRecipeSort } = useMealPlan();
  const [showQuickMeal, setShowQuickMeal] = useState(false);
  const [showWok, setShowWok] = useState(false);
  const isMobile = useIsMobile();
  // Most recent quick meals, one per name, for one-click reuse.
  const [searchQuery, setSearchQuery] = useState('');
  const [starFilter, setStarFilter] = useState<'all' | 'starred'>('all');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [maxPrepTime, setMaxPrepTime] = useState<number | ''>('');
  const [maxTotalTime, setMaxTotalTime] = useState<number | ''>('');
  const [ratingFilter, setRatingFilter] = useState<number | ''>('');
  const [ratingComparator, setRatingComparator] = useState<RatingComparator>('gte');
  // null = follow the user's default sort setting until a sort is picked here.
  const [sortOverride, setSortBy] = useState<SortBy | null>(null);
  const sortBy = sortOverride ?? defaultRecipeSort;
  const [minProtein, setMinProtein] = useState<number | ''>('');
  const [showFilters, setShowFilters] = useState(false);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showNutritionIndicators, setShowNutritionIndicators] = useState(true);
  // Compact rows vs. big photo cards. Default follows the device (phone: rows); an explicit
  // choice is remembered per browser.
  const [viewPref, setViewPref] = useState<'rows' | 'cards' | null>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      return v === 'rows' || v === 'cards' ? v : null;
    } catch { return null; }
  });
  const rowView = (viewPref ?? (isMobile ? 'rows' : 'cards')) === 'rows';
  const toggleView = () => {
    const next = rowView ? 'cards' : 'rows';
    setViewPref(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* storage blocked */ }
  };
  const [smartMode, setSmartMode] = useState(false);
  const [nutriFitMode, setNutriFitMode] = useState(false);
  const [deficitFitMode, setDeficitFitMode] = useState(false);
  const [vorratMode, setVorratMode] = useState(false);
  const [showVorratEdit, setShowVorratEdit] = useState(false);
  const [randomIds, setRandomIds] = useState<string[] | null>(null);

  const activeFilterCount = (categoryFilter ? 1 : 0) + tagFilter.length
    + (maxPrepTime ? 1 : 0) + (maxTotalTime ? 1 : 0) + (sortBy !== defaultRecipeSort ? 1 : 0)
    + (starFilter !== 'all' ? 1 : 0) + (ratingFilter !== '' ? 1 : 0) + (minProtein !== '' ? 1 : 0);

  const categories = useMemo(() =>
    [...new Set(state.meals.map(m => m.category).filter(Boolean))] as string[],
    [state.meals]
  );

  const tagValuesByGroup = useMemo(() => buildTagValuesByGroup(state.meals), [state.meals]);

  const filteredMeals = useMemo(() =>
    filterMeals(state.meals, { starFilter, categoryFilter, tagFilter, maxPrepTime, maxTotalTime, searchQuery, ratingFilter, ratingComparator, minProtein }),
    [state.meals, starFilter, categoryFilter, tagFilter, maxPrepTime, maxTotalTime, searchQuery, ratingFilter, ratingComparator, minProtein]
  );

  const sortedMeals = useMemo(() =>
    sortMeals(filteredMeals, sortBy),
    [filteredMeals, sortBy]
  );

  // "Passt zum Plan" — compute additional ingredients for each meal
  const planEntries = activePlan?.entries || [];
  const planMealIds = useMemo(() => new Set(planEntries.filter(e => e.enabled).map(e => e.mealId)), [planEntries]);

  const additionalIngredientsMap = useMemo(() => {
    if (!smartMode || planEntries.length === 0) return null;
    // Exclude meals already in the plan. Plan entries are looked up in all of the plan's meals —
    // a 🥢 wok hidden from the recipe list still puts its ingredients on the shopping list.
    const candidates = filteredMeals.filter(m => !planMealIds.has(m.id));
    return computeAdditionalIngredients(candidates, planEntries, allMealsForActivePlan);
  }, [smartMode, filteredMeals, planEntries, planMealIds, allMealsForActivePlan]);

  // Nutrifit scoring: how well does a meal fill the day's nutrition gap?
  // Protein density the target day still needs to reach its protein target within the kcal budget.
  const proteinNeed = useMemo(
    () => (nutritionGap ? requiredDensity({ protein: nutritionGap.protein, kcal: nutritionGap.kcal }) : null),
    [nutritionGap],
  );
  const finiteNeed = typeof proteinNeed === 'number' && Number.isFinite(proteinNeed) ? proteinNeed : null;
  const deficitFilterActive = deficitFitMode && finiteNeed !== null;

  // Per-meal reference from the targets of the day being planned (today's without a target day).
  const tapDate = tapMode?.date;
  const perMeal = useMemo(
    () => getPerMealTargets(tapDate ? targetsForDate(tapDate) : todayTargets, mealsPerDay),
    [tapDate, targetsForDate, todayTargets, mealsPerDay],
  );

  const nutriFitScores = useMemo(() => {
    if (!nutriFitMode || !nutritionGap) return null;
    const scores = new Map<string, number>();
    for (const meal of state.meals) {
      if (!meal.nutritionPerServing) { scores.set(meal.id, Infinity); continue; }
      const M = calculateOptimalMultiplier(meal.nutritionPerServing, perMeal);
      let totalDev = 0;
      for (const key of NUTRITION_KEYS) {
        const scaled = meal.nutritionPerServing[key] * M;
        const gapVal = nutritionGap[key];
        const normalizer = Math.max(gapVal, perMeal[key], 1);
        totalDev += Math.abs(scaled - gapVal) / normalizer;
      }
      scores.set(meal.id, totalDev);
    }
    return scores;
  }, [nutriFitMode, nutritionGap, state.meals, perMeal]);

  // "Aus Vorrat" — ingredient vocabulary for autocomplete + missing-ingredient map
  const ingredientSuggestions = useIngredientSuggestions(state.meals);

  const haveNames = useMemo(() => [...pantryStaples, ...freshIngredients], [pantryStaples, freshIngredients]);

  const vorratMissingMap = useMemo(() => {
    if (!vorratMode || haveNames.length === 0) return null;
    return computeMissingIngredients(filteredMeals, haveNames, allMealsForActivePlan);
  }, [vorratMode, filteredMeals, haveNames, allMealsForActivePlan]);

  const displayMeals = useMemo(() => {
    if (randomIds) {
      return randomIds.map(id => state.meals.find(m => m.id === id)).filter(Boolean) as Meal[];
    }
    if (deficitFilterActive) {
      const density = (m: Meal) => computeProteinDensity(m.nutritionPerServing) ?? 0;
      return filteredMeals.filter(m => density(m) >= finiteNeed!).sort((a, b) => density(b) - density(a));
    }
    if (vorratMode && vorratMissingMap) {
      return [...filteredMeals].sort((a, b) => {
        const am = vorratMissingMap.get(a.id)?.missingCount ?? Infinity;
        const bm = vorratMissingMap.get(b.id)?.missingCount ?? Infinity;
        if (am !== bm) return am - bm;
        return a.name.localeCompare(b.name);
      });
    }
    if (nutriFitMode && nutriFitScores) {
      return [...filteredMeals].sort((a, b) => (nutriFitScores.get(a.id) ?? Infinity) - (nutriFitScores.get(b.id) ?? Infinity));
    }
    if (!smartMode || !additionalIngredientsMap) return sortedMeals;
    return filteredMeals
      .filter(m => !planMealIds.has(m.id) && additionalIngredientsMap.has(m.id))
      .sort((a, b) => {
        const aExtra = additionalIngredientsMap.get(a.id)!.extra;
        const bExtra = additionalIngredientsMap.get(b.id)!.extra;
        if (aExtra !== bExtra) return aExtra - bExtra;
        return a.name.localeCompare(b.name);
      });
  }, [randomIds, smartMode, nutriFitMode, nutriFitScores, vorratMode, vorratMissingMap, sortedMeals, filteredMeals, planMealIds, additionalIngredientsMap, state.meals, deficitFilterActive, finiteNeed]);

  const pickRandom = useCallback(() => {
    const pool = filteredMeals.length > 3 ? filteredMeals : state.meals;
    const shuffled = [...pool].sort(() => Math.random() - 0.5);
    setRandomIds(shuffled.slice(0, 3).map(m => m.id));
    setSmartMode(false);
  }, [filteredMeals, state.meals]);

  const handleSetRating = async (mealId: string, rating: number) => {
    const meal = state.meals.find(m => m.id === mealId);
    if (!meal) return;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id: _, ...mealWithoutId } = meal;
    await updateMeal(mealId, { ...mealWithoutId, rating: rating || undefined });
  };

  // Header line of the QuickMeal and 🥢 Wok windows, e.g. "Mittagessen · Samstag 03.10."
  const slotSubtitle = tapMode && !tapMode.date.startsWith('course_')
    ? `${MEAL_TYPE_LABELS[tapMode.mealType] || tapMode.mealType} · ${format(parseISO(tapMode.date), 'EEEE dd.MM.', { locale: de })}`
    : '';

  const resetFilters = () => {
    setCategoryFilter('');
    setTagFilter([]);
    setMaxPrepTime('');
    setMaxTotalTime('');
    setRatingFilter('');
    setRatingComparator('gte');
    setSortBy(null);
    setStarFilter('all');
    setMinProtein('');
  };

  return (
    <div className="panel" style={{ height: '100%', maxHeight: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {tapMode && (
        <div className="tap-mode-banner">
          <span>
            Rezept wählen für <strong>{MEAL_TYPE_LABELS[tapMode.mealType] || tapMode.mealType}</strong>
            {!tapMode.date.startsWith('course_') && (
              <>, {format(parseISO(tapMode.date), 'EEEE dd.MM.', { locale: de })}</>
            )}
          </span>
          <button className="btn btn-ghost btn-sm" onClick={onCancelTap}>Abbrechen</button>
        </div>
      )}
      {tapMode && nutritionGap && !tapMode.date.startsWith('course_') && (
        finiteNeed !== null ? (
          // One line; the whole row toggles "only fitting recipes".
          <button
            type="button"
            className={`tap-protein-hint tap-protein-hint-toggle${deficitFitMode ? ' is-active' : ''}`}
            onClick={() => { setDeficitFitMode(!deficitFitMode); setSmartMode(false); setVorratMode(false); setNutriFitMode(false); setRandomIds(null); }}
            aria-pressed={deficitFitMode}
            title={`Passt ins Defizit: mindestens ${formatProteinDensity(finiteNeed)} g Protein pro 100 kcal (noch ${nutritionGap.protein} g Protein · ${nutritionGap.kcal} kcal). Antippen: nur passende Rezepte, dichteste zuerst.`}
          >
            <span className="tap-protein-need">💪 ≥ {formatProteinDensity(finiteNeed)} g P/100 kcal</span>
            <span className="tap-protein-gap">noch {nutritionGap.protein} g P · {nutritionGap.kcal} kcal</span>
            <span className="tap-protein-switch" aria-hidden />
          </button>
        ) : (
          <div className="tap-protein-hint">
            {proteinNeed === null
              ? 'Proteinziel für diesen Tag erreicht ✓'
              : `Kalorienbudget ausgeschöpft – noch ${nutritionGap.protein} g Protein offen`}
          </div>
        )
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <h3 style={{ margin: 0, color: 'var(--text-h)' }}>Rezepte ({displayMeals.length})</h3>
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          <button
            className="btn btn-ghost btn-sm"
            onClick={toggleView}
            title={rowView ? 'Große Karten anzeigen' : 'Kompakte Liste anzeigen'}
            aria-label={rowView ? 'Große Karten anzeigen' : 'Kompakte Liste anzeigen'}
          >
            {rowView ? '▦' : '☰'}
          </button>
          <button className="btn btn-primary btn-sm" onClick={() => setShowCreate(true)}>+ Neu</button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '6px', marginBottom: '8px' }}>
        {planEntries.length > 0 && (
          <button
            className={`pill ${smartMode ? 'pill-active' : ''}`}
            onClick={() => { setSmartMode(!smartMode); setVorratMode(false); setNutriFitMode(false); setRandomIds(null); setDeficitFitMode(false); }}
            style={{ fontSize: '12px', padding: '3px 10px', flex: 1 }}
          >
            🧩 Passt zum Plan
          </button>
        )}
        <button
          className={`pill ${vorratMode ? 'pill-active' : ''}`}
          onClick={() => { setVorratMode(!vorratMode); setSmartMode(false); setNutriFitMode(false); setRandomIds(null); setDeficitFitMode(false); }}
          style={{ fontSize: '12px', padding: '3px 10px', flex: 1 }}
        >
          🥕 Aus Vorrat
        </button>
        <button
          className={`pill ${randomIds ? 'pill-active' : ''}`}
          onClick={() => { if (randomIds) { setRandomIds(null); } else { pickRandom(); setDeficitFitMode(false); } }}
          style={{ fontSize: '12px', padding: '3px 10px', flex: 1 }}
        >
          🎲 Zufällig
        </button>
        {nutritionGap && (
          <button
            className={`pill ${nutriFitMode ? 'pill-active' : ''}`}
            onClick={() => { setNutriFitMode(!nutriFitMode); setSmartMode(false); setVorratMode(false); setRandomIds(null); setDeficitFitMode(false); }}
            style={{ fontSize: '12px', padding: '3px 10px', flex: 1 }}
          >
            🎯 Nährstoff-Fit
          </button>
        )}
      </div>

      {vorratMode && (
        <div style={{ marginBottom: '8px' }}>
          {haveNames.length === 0 && (
            <div style={{ fontSize: '11px', color: 'var(--text-muted)', marginBottom: '4px' }}>
              Trage ein, was du daheim hast.
            </div>
          )}
          <button
            className="btn-ghost"
            onClick={() => setShowVorratEdit(!showVorratEdit)}
            style={{ fontSize: '12px', padding: '2px 6px', color: 'var(--accent)', width: '100%', textAlign: 'left' }}
          >
            {showVorratEdit ? '▾' : '▸'} Vorrat bearbeiten{haveNames.length > 0 ? ` (${haveNames.length})` : ''}
          </button>
          {showVorratEdit && (
            <div style={{ marginTop: '6px', padding: '8px', background: 'var(--surface-0)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-light)' }}>
              <IngredientChipInput
                label="Vorratskammer"
                icon="🥫"
                items={pantryStaples}
                suggestions={ingredientSuggestions}
                placeholder="Mehl, Zucker, Reis..."
                onChange={setPantryStaples}
              />
              <IngredientChipInput
                label="Frische Zutaten"
                icon="🥬"
                items={freshIngredients}
                suggestions={ingredientSuggestions}
                placeholder="Tomaten, Hähnchen..."
                onChange={setFreshIngredients}
              />
            </div>
          )}
        </div>
      )}

      <input
        className="input"
        type="text"
        placeholder="Rezept suchen..."
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        style={{ width: '100%', marginBottom: '8px' }}
      />

      {/* Scrollable area: QuickMeal, filters + recipe cards. Der QuickMeal-Einstieg steht
          bewusst MIT im Scrollbereich — fixiert kostete er auf dem Handy dauerhaft Platz über
          der Rezeptliste. */}
      <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
      {tapMode && onTapSelect && !tapMode.date.startsWith('course_') && (
        <div className="quick-meal-entry">
          <button className="btn btn-muted" onClick={() => setShowQuickMeal(true)} title="Kantine, Snack, Fertigprodukt …">
            🍽️ QuickMeal
          </button>
          <button className="btn btn-muted" onClick={() => setShowWok(true)} title="Wok aus Sauce, Beilage und Zutaten zusammenstellen">
            🥢 Wok
          </button>
          {showQuickMeal && (
            <QuickMealPicker
              date={tapMode.date}
              subtitle={slotSubtitle}
              onClose={() => setShowQuickMeal(false)}
              onSelect={m => { setShowQuickMeal(false); onTapSelect(m.id); }}
              requiredProteinDensity={finiteNeed ?? undefined}
            />
          )}
          {showWok && (
            <WokPicker
              date={tapMode.date}
              subtitle={slotSubtitle}
              persons={personsForDate(activePlan, tapMode.date, defaultServings)}
              onClose={() => setShowWok(false)}
              onSelect={(m, servings) => { setShowWok(false); onTapSelect(m.id, servings); }}
            />
          )}
        </div>
      )}
      {/* Collapsible filters */}
      <div style={{ marginBottom: '10px' }}>
        <button
          className="btn-ghost"
          onClick={() => setShowFilters(!showFilters)}
          style={{ fontSize: '12px', padding: '2px 6px', color: 'var(--accent)', width: '100%', textAlign: 'left' }}
        >
          {showFilters ? '▾' : '▸'} Filter{activeFilterCount > 0 ? ` (${activeFilterCount} aktiv)` : ''}
        </button>

        {showFilters && (
          <div style={{ marginTop: '6px', padding: '8px', background: 'var(--surface-0)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-light)' }}>
            <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
              <button className={`pill ${starFilter === 'all' ? 'pill-active' : ''}`} onClick={() => setStarFilter('all')} style={{ fontSize: '12px', padding: '2px 8px' }}>
                Alle
              </button>
              <button className={`pill ${starFilter === 'starred' ? 'pill-active' : ''}`} onClick={() => setStarFilter('starred')} style={{ fontSize: '12px', padding: '2px 8px' }}>
                ⭐ Favoriten
              </button>
              <button className={`pill ${showNutritionIndicators ? 'pill-active' : ''}`} onClick={() => setShowNutritionIndicators(!showNutritionIndicators)} style={{ fontSize: '12px', padding: '2px 8px' }} title="Nährwert-Ampel">
                🚦
              </button>
            </div>

            {categories.length > 0 && (
              <select
                className="input"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                style={{ width: '100%', marginBottom: '6px', fontSize: '12px', padding: '4px 8px' }}
              >
                <option value="">Alle Kategorien</option>
                {categories.map(cat => (
                  <option key={cat} value={cat}>{getCategoryLabel(cat) || cat}</option>
                ))}
              </select>
            )}

            <div style={{ display: 'flex', gap: '6px', marginBottom: '6px' }}>
              <select className="input" value={maxPrepTime} onChange={(e) => setMaxPrepTime(e.target.value ? Number(e.target.value) : '')} style={{ flex: 1, fontSize: '11px', padding: '4px 6px' }}>
                <option value="">Aktive Zeit</option>
                <option value="15">≤ 15 Min.</option>
                <option value="30">≤ 30 Min.</option>
                <option value="60">≤ 60 Min.</option>
              </select>
              <select className="input" value={maxTotalTime} onChange={(e) => setMaxTotalTime(e.target.value ? Number(e.target.value) : '')} style={{ flex: 1, fontSize: '11px', padding: '4px 6px' }}>
                <option value="">Gesamtzeit</option>
                <option value="30">≤ 30 Min.</option>
                <option value="60">≤ 60 Min.</option>
                <option value="90">≤ 90 Min.</option>
              </select>
              <select className="input" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)} style={{ flex: 1, fontSize: '11px', padding: '4px 6px' }}>
                {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>

            <div style={{ display: 'flex', gap: '4px', marginBottom: '6px', alignItems: 'center' }}>
              <span style={{ fontSize: '11px', color: 'var(--text)', flexShrink: 0 }}>Bewertung:</span>
              <select className="input" value={ratingComparator} onChange={(e) => setRatingComparator(e.target.value as RatingComparator)} style={{ width: '50px', fontSize: '11px', padding: '4px 4px' }}>
                <option value="gte">≥</option>
                <option value="eq">=</option>
                <option value="lte">≤</option>
              </select>
              <div style={{ display: 'flex', gap: '2px', alignItems: 'center' }}>
                <span
                  onClick={() => setRatingFilter(ratingFilter === 0 ? '' : 0)}
                  style={{ cursor: 'pointer', fontSize: '12px', opacity: ratingFilter === 0 ? 1 : 0.3, padding: '0 2px' }}
                  title="Ohne Bewertung"
                >
                  ∅
                </span>
                {[1, 2, 3, 4, 5].map(s => (
                  <span
                    key={s}
                    onClick={() => setRatingFilter(ratingFilter === s ? '' : s)}
                    style={{ cursor: 'pointer', fontSize: '16px', opacity: ratingFilter !== '' && s <= ratingFilter ? 1 : 0.3 }}
                  >
                    ★
                  </span>
                ))}
              </div>
              <span style={{ fontSize: '11px', color: 'var(--text)', flexShrink: 0, marginLeft: '6px' }}>P≥</span>
              <input className="input" type="number" min="0" placeholder="g" value={minProtein}
                onChange={e => setMinProtein(e.target.value ? Math.max(0, parseInt(e.target.value)) : '')}
                style={{ width: '40px', fontSize: '11px', padding: '4px 4px' }} />
            </div>

            {TAG_GROUPS.map(group => {
              const values = tagValuesByGroup[group.key];
              if (!values || values.size === 0) return null;
              return (
                <div key={group.key} style={{ marginBottom: '4px' }}>
                  <span style={{ fontSize: '11px', color: 'var(--text)', fontWeight: 500 }}>{group.label}:</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '2px' }}>
                    {[...values].sort().map(value => {
                      const tag = `${group.key}:${value}`;
                      return (
                        <button
                          key={tag}
                          className={`pill ${tagFilter.includes(tag) ? 'pill-active' : ''}`}
                          onClick={() => setTagFilter(prev =>
                            prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
                          )}
                          style={{ fontSize: '11px', padding: '1px 7px' }}
                        >
                          {value}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {activeFilterCount > 0 && (
              <button
                className="btn-ghost"
                onClick={resetFilters}
                style={{ fontSize: '11px', color: 'var(--color-danger)', marginTop: '4px' }}
              >
                Filter zurücksetzen
              </button>
            )}
          </div>
        )}
      </div>

      {/* Recipe cards */}
      <div>
        {displayMeals.length === 0 ? (
          <div style={{ textAlign: 'center', color: 'var(--text)', padding: '20px' }}>
            {randomIds ? 'Keine Rezepte vorhanden' : smartMode ? 'Keine passenden Rezepte gefunden' : searchQuery.trim() || activeFilterCount > 0 ? 'Keine Treffer' : 'Keine Rezepte vorhanden'}
          </div>
        ) : (
          <div className={`meal-history-list${rowView ? ' meal-history-list-rows' : ''}`}>
            {displayMeals.map(meal => {
              const info = additionalIngredientsMap?.get(meal.id);
              const vorratInfo = vorratMissingMap?.get(meal.id);
              return (
                <div key={meal.id}>
                  {vorratMode && vorratInfo && (
                    <div
                      style={{ fontSize: '11px', marginBottom: '3px', padding: '2px 8px', color: vorratInfo.missingCount === 0 ? 'var(--color-success)' : 'var(--text-muted)' }}
                      title={vorratInfo.missingCount > 0 ? `Fehlt: ${vorratInfo.missing.join(', ')}` : 'Alle Zutaten vorhanden'}
                    >
                      {vorratInfo.missingCount === 0
                        ? '✓ Kannst du kochen!'
                        : `+${vorratInfo.missingCount} ${vorratInfo.missingCount === 1 ? 'fehlt' : 'fehlen'} · ${vorratInfo.missing.slice(0, 3).join(', ')}${vorratInfo.missing.length > 3 ? ' …' : ''}`}
                    </div>
                  )}
                  {smartMode && info && (
                    <div
                      style={{ fontSize: '11px', marginBottom: '3px', padding: '2px 8px', color: info.extra === 0 ? 'var(--color-success)' : 'var(--text-muted)' }}
                      title={info.extra > 0 ? `Zusätzlich: ${info.extraNames.join(', ')}` : 'Alle Zutaten bereits auf der Einkaufsliste'}
                    >
                      {info.extra === 0
                        ? '✓ Alle Zutaten vorhanden'
                        : `+${info.extra} ${info.extra === 1 ? 'Zutat' : 'Zutaten'} · ${info.extraNames.slice(0, 3).join(', ')}${info.extraNames.length > 3 ? ` …` : ''}`}
                    </div>
                  )}
                  {nutriFitMode && nutritionGap && meal.nutritionPerServing && (() => {
                    const M = calculateOptimalMultiplier(meal.nutritionPerServing, perMeal);
                    const labels: Record<string, string> = { kcal: 'kcal', protein: 'P', carbs: 'KH', fat: 'F', fiber: 'B' };
                    const parts: string[] = [];
                    for (const key of NUTRITION_KEYS) {
                      if (key === 'sugar') continue;
                      const scaled = Math.round(meal.nutritionPerServing[key] * M);
                      const target = perMeal[key];
                      if (target <= 0) continue;
                      const pct = Math.round((scaled / target) * 100);
                      parts.push(`${labels[key]} ${pct}%`);
                    }
                    return (
                      <div style={{ fontSize: '11px', marginBottom: '3px', padding: '2px 8px', color: 'var(--text-muted)' }}>
                        🎯 {M.toFixed(1).replace('.', ',')}× · {parts.join(' · ')}
                      </div>
                    );
                  })()}
                  {rowView && tapMode && onTapSelect ? (
                    <RecipeRow
                      meal={meal}
                      onClick={() => onTapSelect(meal.id)}
                      hideNutrition={!showNutritionIndicators}
                      requiredProteinDensity={finiteNeed ?? undefined}
                    />
                  ) : tapMode && onTapSelect ? (
                    <div onClick={() => onTapSelect(meal.id)} style={{ cursor: 'pointer' }}>
                      <RecipeCard
                        meal={meal}
                        compact
                        requiredProteinDensity={finiteNeed ?? undefined}
                        onEdit={() => setEditingMeal(meal)}
                        onDelete={() => { if (confirm(deleteRecipeQuestion(meal, state.meals))) deleteMeal(meal.id); }}
                        onToggleStar={() => toggleMealStar(meal.id)}
                        onSetRating={(r) => handleSetRating(meal.id, r)}
                        hideNutrition={!showNutritionIndicators}
                      />
                    </div>
                  ) : (
                    <DraggableRecipeCard
                      meal={meal}
                      onEdit={() => setEditingMeal(meal)}
                      onSetRating={(r) => handleSetRating(meal.id, r)}
                      hideNutrition={!showNutritionIndicators}
                      asRow={rowView}
                    />
                  )}
                </div>
              );
            })}
            {randomIds && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={pickRandom}
                style={{ width: '100%', marginTop: '8px', fontSize: '12px' }}
              >
                🎲 Nochmal würfeln
              </button>
            )}
          </div>
        )}
      </div>
      </div>{/* end scrollable area */}

      {editingMeal && (
        <EditRecipeModal meal={editingMeal} onClose={() => setEditingMeal(null)} />
      )}
      {showCreate && (
        <CreateRecipeModal onClose={() => setShowCreate(false)} />
      )}
    </div>
  );
};

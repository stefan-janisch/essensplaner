import { useCallback, useMemo, useState } from 'react';
import type { FC } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { Carrot, LayoutGrid, List, Plus, Utensils, WandSparkles } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIngredientSuggestions } from '../hooks/useIngredientSuggestions';
import { useRecipeFilters } from '../hooks/useRecipeFilters';
import { useRecipeMatch } from '../hooks/useRecipeMatch';
import type { Meal, MealType, NutritionInfo } from '../types/index.js';
import { personsForDate } from '../utils/dayPersons';
import { formatValue } from '../utils/displayFormat';
import { sortMeals, SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy } from '../utils/mealFilters';
import { calculateOptimalMultiplier, getPerMealTargets, NUTRITION_KEYS } from '../utils/nutritionColors';
import { computeProteinDensity, formatProteinDensity } from '../utils/nutritionScore';
import { requiredDensity } from '../utils/proteinPlanning';
import { IngredientChipInput } from './IngredientChipInput';
import { MatchNote } from './MatchNote';
import { PlanIngredientDialog } from './PlanIngredientDialog';
import { QuickMealPicker } from './QuickMealPicker';
import { RecipeCard } from './RecipeCard';
import { RecipeDetailModal } from './RecipeDetail';
import { ActiveFilters, FilterButton, FilterChip, FilterSection, RecipeSearch } from './RecipeFilterBar';
import { CreateRecipeModal, EditRecipeModal } from './RecipeFormModals';
import { RecipeRow } from './RecipeRow';
import { WokPicker } from './WokPicker';

/** Recipe of the sidebar: drag it into the plan or click it to open. */
function DraggableRecipe({ meal, onEdit, asRow, note }: { meal: Meal; onEdit: () => void; asRow: boolean; note?: React.ReactNode }) {
  const { toggleMealStar, deleteMealWithUndo, duplicateMeal } = useMealPlan();
  const [showRecipe, setShowRecipe] = useState(false);
  const { listeners, setNodeRef, isDragging } = useDraggable({ id: meal.id, data: { meal } });
  // Mouse and touch only: Enter on the name opens the recipe, which can be planned from there.
  const { onKeyDown: _keyboard, ...pointer } = listeners ?? {};
  void _keyboard;

  return (
    <div ref={setNodeRef} style={isDragging ? { opacity: 0.5 } : undefined}>
      {asRow ? (
        <RecipeRow meal={meal} onClick={() => setShowRecipe(true)} dragHandleProps={pointer} note={note} />
      ) : (
        <RecipeCard meal={meal} compact onView={() => setShowRecipe(true)} onEdit={onEdit} onDelete={() => deleteMealWithUndo(meal.id)}
          onDuplicate={() => duplicateMeal(meal.id)} onToggleStar={() => toggleMealStar(meal.id)} dragHandleProps={pointer} note={note} />
      )}
      {showRecipe && <RecipeDetailModal meal={meal} onClose={() => setShowRecipe(false)} />}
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

/** Other ways to pick than the sorted list; one at a time. 'density' = only what reaches the day's protein goal. */
type Mode = 'plan' | 'pantry' | 'random' | 'fit' | 'density';

const VIEW_KEY = 'essensplaner_recipe_view';

const MEAL_TYPE_LABELS: Record<string, string> = {
  breakfast: 'Frühstück',
  lunch: 'Mittagessen',
  dinner: 'Abendessen',
  snacks: 'Snacks',
  drinks: 'Getränke',
  food: 'Essen',
  misc: 'Sonstiges',
};

/** Recipe list beside the plan; with `tapMode` it fills one slot (tap instead of drag). */
export const MealHistory: FC<MealHistoryProps> = ({ tapMode, onTapSelect, onCancelTap, nutritionGap }) => {
  const {
    state, activePlan, defaultServings, targetsForDate, todayTargets, mealsPerDay, defaultRecipeSort,
    pantryStaples, setPantryStaples, freshIngredients, setFreshIngredients, isLoading,
  } = useMealPlan();
  const filter = useRecipeFilters(state.meals);
  const { filtered } = filter;
  // null = follow the user's default sort setting until a sort is picked here.
  const [sortOverride, setSortBy] = useState<SortBy | null>(null);
  const sortBy = sortOverride ?? defaultRecipeSort;
  const [mode, setMode] = useState<Mode | null>(null);
  const [randomIds, setRandomIds] = useState<string[]>([]);
  const [showStock, setShowStock] = useState(false);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showQuickMeal, setShowQuickMeal] = useState(false);
  const [showWok, setShowWok] = useState(false);
  const [showIngredient, setShowIngredient] = useState(false);
  // Rows are the default, big photo cards a choice remembered per browser.
  const [rowView, setRowView] = useState(() => {
    try { return localStorage.getItem(VIEW_KEY) !== 'cards'; } catch { return true; }
  });
  const toggleView = () => {
    setRowView(!rowView);
    try { localStorage.setItem(VIEW_KEY, rowView ? 'cards' : 'rows'); } catch { /* storage blocked */ }
  };

  // Protein density the target day still needs to reach its protein target within the kcal budget.
  const proteinNeed = useMemo(
    () => (nutritionGap ? requiredDensity({ protein: nutritionGap.protein, kcal: nutritionGap.kcal }) : null),
    [nutritionGap],
  );
  const finiteNeed = typeof proteinNeed === 'number' && Number.isFinite(proteinNeed) ? proteinNeed : null;

  // Per-meal reference from the targets of the day being planned (today's without a target day).
  const tapDate = tapMode?.date;
  const perMeal = useMemo(
    () => getPerMealTargets(tapDate ? targetsForDate(tapDate) : todayTargets, mealsPerDay),
    [tapDate, targetsForDate, todayTargets, mealsPerDay],
  );

  const matchMode = mode === 'plan' || mode === 'pantry' ? mode : null;
  const match = useRecipeMatch(matchMode, filtered);

  const meals = useMemo(() => {
    if (mode === 'random') return randomIds.flatMap(id => state.meals.find(m => m.id === id) ?? []);
    if (mode === 'density' && finiteNeed !== null) {
      const density = (m: Meal) => computeProteinDensity(m.nutritionPerServing) ?? 0;
      return filtered.filter(m => density(m) >= finiteNeed).sort((a, b) => density(b) - density(a));
    }
    if (mode === 'fit' && nutritionGap) {
      // How far the meal at its best portion size is from what the day still needs.
      const distance = (m: Meal) => {
        const n = m.nutritionPerServing;
        if (!n) return Infinity;
        const factor = calculateOptimalMultiplier(n, perMeal);
        return NUTRITION_KEYS.reduce((sum, k) => sum + Math.abs(n[k] * factor - nutritionGap[k]) / Math.max(nutritionGap[k], perMeal[k], 1), 0);
      };
      const byMeal = new Map(filtered.map(m => [m.id, distance(m)]));
      return [...filtered].sort((a, b) => byMeal.get(a.id)! - byMeal.get(b.id)! || 0);
    }
    return match.info ? match.sorted : sortMeals(filtered, sortBy);
  }, [mode, randomIds, state.meals, filtered, finiteNeed, nutritionGap, perMeal, match, sortBy]);

  const toggleMode = (next: Mode) => setMode(mode === next ? null : next);
  const pickRandom = useCallback(() => {
    const pool = [...(filtered.length > 3 ? filtered : state.meals)].sort(() => Math.random() - 0.5);
    setRandomIds(pool.slice(0, 3).map(m => m.id));
    setMode('random');
  }, [filtered, state.meals]);

  const suggestions = useIngredientSuggestions(state.meals);
  const stockCount = pantryStaples.length + freshIngredients.length;
  const hasPlannedMeals = (activePlan?.entries || []).some(e => e.enabled);

  const isCourse = !!tapMode?.date.startsWith('course_');
  const slotName = tapMode ? MEAL_TYPE_LABELS[tapMode.mealType] || tapMode.mealType : '';
  const slotDay = tapMode && !isCourse ? format(parseISO(tapMode.date), 'EEEE, d. MMMM', { locale: de }) : '';

  const noteFor = (meal: Meal) => {
    if (matchMode && match.info) return <MatchNote mode={matchMode} info={match.info.get(meal.id)} />;
    if (mode === 'fit' && meal.nutritionPerServing) {
      const n = meal.nutritionPerServing;
      const factor = calculateOptimalMultiplier(n, perMeal);
      return <p className="match-note">{formatValue(factor)} Portionen: {formatValue(n.kcal * factor)} kcal, {formatValue(Math.round(n.protein * factor))} g Protein</p>;
    }
    return null;
  };

  return (
    <div className="panel recipe-side">
      {tapMode && (
        <div className="recipe-side-slot">
          <span><strong>{slotName}</strong>{slotDay && <small>{slotDay}</small>}</span>
          <button type="button" className="btn btn-outline" onClick={onCancelTap}>Abbrechen</button>
        </div>
      )}
      {tapMode && nutritionGap && !isCourse && (
        finiteNeed !== null ? (
          <label className="recipe-side-need" title={`Dafür braucht es mindestens ${formatProteinDensity(finiteNeed)} g Protein je 100 kcal.`}>
            <span>Noch {formatValue(nutritionGap.kcal)} kcal und {formatValue(nutritionGap.protein)} g Protein offen<small>Nur Rezepte, mit denen sich das ausgeht</small></span>
            <input type="checkbox" role="switch" className="switch" checked={mode === 'density'} onChange={() => toggleMode('density')} />
          </label>
        ) : (
          <p className="recipe-side-need">
            {proteinNeed === null ? 'Das Proteinziel für diesen Tag ist erreicht.' : `Die Kalorien für diesen Tag sind verplant, ${formatValue(nutritionGap.protein)} g Protein fehlen noch.`}
          </p>
        )
      )}

      <div className="recipe-side-head">
        <h3>Rezepte</h3>
        <button type="button" className="icon-btn is-outlined" onClick={toggleView}
          title={rowView ? 'Große Karten anzeigen' : 'Als Liste anzeigen'} aria-label={rowView ? 'Große Karten anzeigen' : 'Als Liste anzeigen'}>
          {rowView ? <LayoutGrid size={18} aria-hidden /> : <List size={18} aria-hidden />}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => setShowCreate(true)}><Plus size={18} aria-hidden /> Neu</button>
      </div>
      <div className="recipe-side-search">
        <RecipeSearch state={filter} count={state.meals.length} />
        <FilterButton state={filter} resultCount={meals.length} compact>
          <FilterSection title="Sortieren">
            <select className="input" value={sortBy} onChange={e => setSortBy(e.target.value as SortBy)} aria-label="Sortieren nach">
              {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </FilterSection>
        </FilterButton>
      </div>
      <div className="quick-chips">
        {hasPlannedMeals && <FilterChip on={mode === 'plan'} onClick={() => toggleMode('plan')}>Passt zum Plan</FilterChip>}
        <FilterChip on={mode === 'pantry'} onClick={() => { toggleMode('pantry'); setShowStock(stockCount === 0); }}>Aus Vorrat</FilterChip>
        {nutritionGap && <FilterChip on={mode === 'fit'} onClick={() => toggleMode('fit')}>Passt zum Tag</FilterChip>}
        <FilterChip on={mode === 'random'} onClick={() => (mode === 'random' ? setMode(null) : pickRandom())}>Zufällig</FilterChip>
      </div>
      {mode !== 'random' && <ActiveFilters state={filter} />}

      <div className="recipe-side-list">
        {tapMode && onTapSelect && !isCourse && (
          <div className="quick-meal-entry">
            <button type="button" className="btn btn-outline" onClick={() => setShowQuickMeal(true)} title="Kantine, Snack, Fertigprodukt …"><Utensils size={18} aria-hidden /> QuickMeal</button>
            <button type="button" className="btn btn-outline" onClick={() => setShowWok(true)} title="Wok aus Sauce, Beilage und Zutaten zusammenstellen"><WandSparkles size={18} aria-hidden /> Wok</button>
            <button type="button" className="btn btn-outline" onClick={() => setShowIngredient(true)} title="Einzelne Zutat, z. B. fertige Knödel – kommt auf die Einkaufsliste"><Carrot size={18} aria-hidden /> Zutat</button>
          </div>
        )}
        {mode === 'pantry' && (
          <div className="recipe-side-stock">
            <button type="button" className="link-btn" aria-expanded={showStock} onClick={() => setShowStock(v => !v)}>
              {showStock ? 'Vorrat ausblenden' : stockCount > 0 ? `Vorrat ändern (${stockCount} Zutaten)` : 'Vorrat eintragen'}
            </button>
            {showStock && (
              <>
                <IngredientChipInput label="Vorratskammer" icon="🥫" items={pantryStaples} suggestions={suggestions} placeholder="Mehl, Zucker, Reis" onChange={setPantryStaples} />
                <IngredientChipInput label="Frische Zutaten" icon="🥬" items={freshIngredients} suggestions={suggestions} placeholder="Tomaten, Huhn" onChange={setFreshIngredients} />
              </>
            )}
          </div>
        )}
        {meals.length === 0 ? (
          <div className="empty-hint">
            <p>{isLoading ? 'Rezepte werden geladen …' : state.meals.length === 0 ? 'Noch keine Rezepte.' : 'Kein Rezept passt zu Suche und Filtern.'}</p>
            {filter.active.length > 0 && <button type="button" className="btn btn-outline" onClick={filter.reset}>Filter zurücksetzen</button>}
          </div>
        ) : (
          <div className={rowView ? 'recipe-rows' : 'recipe-side-cards'}>
            {meals.map(meal => !tapMode || !onTapSelect ? (
              <DraggableRecipe key={meal.id} meal={meal} onEdit={() => setEditingMeal(meal)} asRow={rowView} note={noteFor(meal)} />
            ) : rowView ? (
              <RecipeRow key={meal.id} meal={meal} onClick={() => onTapSelect(meal.id)} requiredProteinDensity={finiteNeed ?? undefined} note={noteFor(meal)} />
            ) : (
              <TapCard key={meal.id} meal={meal} onSelect={() => onTapSelect(meal.id)} requiredProteinDensity={finiteNeed ?? undefined} note={noteFor(meal)} />
            ))}
            {mode === 'random' && <button type="button" className="btn btn-outline" onClick={pickRandom}>Noch einmal würfeln</button>}
          </div>
        )}
      </div>

      {tapMode && onTapSelect && showQuickMeal && (
        <QuickMealPicker date={tapMode.date} subtitle={`${slotName} · ${slotDay}`} onClose={() => setShowQuickMeal(false)}
          onSelect={m => { setShowQuickMeal(false); onTapSelect(m.id); }} requiredProteinDensity={finiteNeed ?? undefined} />
      )}
      {tapMode && onTapSelect && showWok && (
        <WokPicker date={tapMode.date} subtitle={`${slotName} · ${slotDay}`} persons={personsForDate(activePlan, tapMode.date, defaultServings)}
          onClose={() => setShowWok(false)} onSelect={(m, servings) => { setShowWok(false); onTapSelect(m.id, servings); }} />
      )}
      {tapMode && showIngredient && (
        <PlanIngredientDialog date={tapMode.date} mealType={tapMode.mealType} onClose={() => setShowIngredient(false)}
          onSaved={() => { setShowIngredient(false); onCancelTap?.(); }} />
      )}
      {editingMeal && <EditRecipeModal meal={editingMeal} onClose={() => setEditingMeal(null)} />}
      {showCreate && <CreateRecipeModal onClose={() => setShowCreate(false)} />}
    </div>
  );
};

/** Card that fills the slot on a tap; the actions of the normal card would be in the way here. */
function TapCard({ meal, onSelect, ...props }: { meal: Meal; onSelect: () => void; requiredProteinDensity?: number; note?: React.ReactNode }) {
  const { toggleMealStar } = useMealPlan();
  return <RecipeCard meal={meal} compact onView={onSelect} onToggleStar={() => toggleMealStar(meal.id)} {...props} />;
}

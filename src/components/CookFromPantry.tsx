import { useMemo, useState } from 'react';
import type { FC } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIngredientSuggestions } from '../hooks/useIngredientSuggestions';
import { useIsMobile } from '../hooks/useIsMobile';
import { useRecipeFilters } from '../hooks/useRecipeFilters';
import { useRecipeMatch } from '../hooks/useRecipeMatch';
import type { Meal } from '../types/index.js';
import { sortMeals, SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy } from '../utils/mealFilters';
import { IngredientChipInput } from './IngredientChipInput';
import { MatchNote } from './MatchNote';
import { RecipeCard } from './RecipeCard';
import { RecipeDetailModal } from './RecipeDetail';
import { ActiveFilters, FilterButton, FilterChip, RecipeSearch } from './RecipeFilterBar';
import { EditRecipeModal } from './RecipeFormModals';
import { RecipeRow } from './RecipeRow';
import { SlotPickerModal } from './SlotPickerModal';

/** „Was kann ich kochen?“: the recipes ordered by how little is missing for them at home. */
export const CookFromPantry: FC = () => {
  const { state, pantryStaples, setPantryStaples, freshIngredients, setFreshIngredients, toggleMealStar, deleteMealWithUndo, duplicateMeal, isLoading } = useMealPlan();
  const isMobile = useIsMobile();
  const filter = useRecipeFilters(state.meals);
  const [onlyCookable, setOnlyCookable] = useState(false);
  // Default 'match' = fewest missing ingredients first.
  const [sortBy, setSortBy] = useState<SortBy | 'match'>('match');
  const [viewingMeal, setViewingMeal] = useState<Meal | null>(null);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [addToPlanMeal, setAddToPlanMeal] = useState<Meal | null>(null);

  // Autocomplete vocabulary: all ingredient names across the user's recipes, umbrella terms
  // ("Gewürze", "Öle", ...) on top for discovery.
  const suggestions = useIngredientSuggestions(state.meals);
  const hasIngredients = pantryStaples.length + freshIngredients.length > 0;

  const { info, sorted } = useRecipeMatch('pantry', filter.filtered);
  const isCookable = (m: Meal) => info?.get(m.id)?.missingCount === 0;
  const cookableCount = filter.filtered.filter(isCookable).length;
  const meals = useMemo(() => {
    const list = sortBy === 'match' ? (info ? sorted : sortMeals(sorted, 'name')) : sortMeals(filter.filtered, sortBy);
    return onlyCookable && info ? list.filter(m => info.get(m.id)?.missingCount === 0) : list;
  }, [filter.filtered, info, sorted, sortBy, onlyCookable]);

  return (
    <div className="recipe-page">
      <header className="cook-page-head">
        <h2 className="page-title">Was kann ich kochen?</h2>
        <p>Trag ein, was du daheim hast. Rezepte, für die am wenigsten fehlt, kommen zuerst.</p>
      </header>

      <div className="cook-page-stock">
        <div>
          <IngredientChipInput label="Vorratskammer" icon="🥫" items={pantryStaples} suggestions={suggestions}
            placeholder="z. B. Mehl, Zucker, Gewürze, Öl" onChange={setPantryStaples} />
          <p>Was du immer da hast, bleibt gespeichert. Sammelbegriffe wie „Gewürze“ oder „Öle“ decken alle passenden Zutaten ab.</p>
        </div>
        <div>
          <IngredientChipInput label="Frische Zutaten" icon="🥬" items={freshIngredients} suggestions={suggestions}
            placeholder="z. B. Tomaten, Huhn, Spinat" onChange={setFreshIngredients} />
          <p>Was gerade frisch im Haus ist. Mit „Leeren“ fängst du neu an.</p>
        </div>
      </div>

      <div className="recipe-page-head is-tools">
        <RecipeSearch state={filter} count={state.meals.length} />
        <FilterButton state={filter} resultCount={meals.length} compact={isMobile} />
      </div>
      <ActiveFilters state={filter} />
      <div className="recipe-page-count">
        {hasIngredients
          ? <FilterChip on={onlyCookable} count={cookableCount} onClick={() => setOnlyCookable(v => !v)}>Nur, wofür alles da ist</FilterChip>
          : <span>Noch nichts eingetragen</span>}
        <label>Sortieren
          <select className="input" value={sortBy} onChange={e => setSortBy(e.target.value as SortBy | 'match')}>
            <option value="match">Wenig Fehlendes zuerst</option>
            {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      </div>

      {meals.length === 0 ? (
        <div className="empty-hint"><p>{isLoading ? 'Rezepte werden geladen …' : onlyCookable ? 'Für kein Rezept ist alles da.' : 'Kein Rezept passt zu Suche und Filtern.'}</p></div>
      ) : (
        <div className={isMobile ? 'recipe-rows' : 'recipe-grid'}>
          {meals.map(meal => {
            const note = info && <MatchNote mode="pantry" info={info.get(meal.id)} />;
            return isMobile ? (
              <RecipeRow key={meal.id} meal={meal} note={note} onClick={() => setViewingMeal(meal)} onAddToPlan={() => setAddToPlanMeal(meal)} />
            ) : (
              <RecipeCard key={meal.id} meal={meal} note={note}
                onView={() => setViewingMeal(meal)}
                onEdit={() => setEditingMeal(meal)}
                onDelete={() => deleteMealWithUndo(meal.id)}
                onDuplicate={() => duplicateMeal(meal.id)}
                onToggleStar={() => toggleMealStar(meal.id)}
                onAddToPlan={() => setAddToPlanMeal(meal)} />
            );
          })}
        </div>
      )}

      {viewingMeal && <RecipeDetailModal meal={viewingMeal} onClose={() => setViewingMeal(null)} />}
      {editingMeal && <EditRecipeModal meal={editingMeal} onClose={() => setEditingMeal(null)} />}
      {addToPlanMeal && <SlotPickerModal meal={addToPlanMeal} onClose={() => setAddToPlanMeal(null)} />}
    </div>
  );
};

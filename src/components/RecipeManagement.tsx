import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FC } from 'react';
import { Download, Heart, ListChecks, Plus, Upload } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useRecipeFilters } from '../hooks/useRecipeFilters';
import { useRecipeMatch } from '../hooks/useRecipeMatch';
import type { MatchMode } from '../hooks/useRecipeMatch';
import type { Meal } from '../types/index.js';
import { sortMeals, SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy } from '../utils/mealFilters';
import { showToast } from '../utils/toasts';
import { ActionMenu } from './ActionMenu';
import { MatchNote } from './MatchNote';
import { RecipeCard } from './RecipeCard';
import { RecipeDetailModal } from './RecipeDetail';
import { ActiveFilters, FilterButton, FilterChip, RecipeSearch } from './RecipeFilterBar';
import { CreateRecipeModal, EditRecipeModal } from './RecipeFormModals';
import { RecipeRow } from './RecipeRow';
import { SlotPickerModal } from './SlotPickerModal';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

function buildExportData(meals: Meal[], allMeals: Meal[]): string {
  const exportObj = {
    version: 1,
    exportedAt: new Date().toISOString(),
    recipes: meals.map(m => ({
      name: m.name,
      ingredients: m.ingredients,
      defaultServings: m.defaultServings,
      rating: m.rating,
      category: m.category,
      tags: m.tags,
      recipeUrl: m.recipeUrl,
      comment: m.comment,
      recipeText: m.recipeText,
      prepTime: m.prepTime,
      totalTime: m.totalTime,
      photoUrl: m.photoUrl ? `${API_URL}${m.photoUrl}` : undefined,
      shoppingIngredients: m.shoppingIngredients,
      nutritionPerServing: m.nutritionPerServing,
      // By name: the import finds the linked recipe in the file or in the list.
      subRecipes: m.subRecipes?.map(l => ({ name: allMeals.find(x => x.id === l.mealId)?.name ?? l.name, servings: l.servings })),
    })),
  };
  return JSON.stringify(exportObj, null, 2);
}

function downloadFile(content: string, filename: string) {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const countLabel = (n: number) => `${n} ${n === 1 ? 'Rezept' : 'Rezepte'}`;

/** The recipe page: search, quick chips and the filter sheet above cards (phone: rows). */
export const RecipeManagement: FC = () => {
  const { state, activePlan, ownRecipes, pantryStaples, freshIngredients, toggleMealStar, deleteMealWithUndo, importMeals, duplicateMeal, defaultRecipeSort, isLoading } = useMealPlan();
  const isMobile = useIsMobile();
  const filter = useRecipeFilters(state.meals);
  const { filters, update } = filter;
  // null = follow the user's default sort setting until a sort is picked here.
  const [sortOverride, setSortBy] = useState<SortBy | null>(null);
  const sortBy = sortOverride ?? defaultRecipeSort;
  const [mode, setMode] = useState<MatchMode | null>(null);

  const [viewingMeal, setViewingMeal] = useState<Meal | null>(null);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [addToPlanMeal, setAddToPlanMeal] = useState<Meal | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  // Selection mode („Mehrere auswählen“, for the export); null = off.
  const [selectedIds, setSelectedIds] = useState<Set<string> | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const match = useRecipeMatch(mode, filter.filtered);
  const meals = useMemo(() => (match.info ? match.sorted : sortMeals(filter.filtered, sortBy)), [match, filter.filtered, sortBy]);
  const hasPantry = pantryStaples.length + freshIngredients.length > 0;
  const hasPlannedMeals = !!activePlan && !activePlan.archived && (activePlan.entries || []).some(e => e.enabled);
  const isFiltered = filter.active.length > 0 || mode !== null || filter.search.trim() !== '';
  const showAll = () => { filter.reset(); filter.setSearch(''); setMode(null); };

  const toggleSelect = (id: string) => setSelectedIds(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const exportMeals = (list: Meal[], name: string) => {
    if (list.length === 0) return;
    downloadFile(buildExportData(list, ownRecipes), `rezepte-${name}-${new Date().toISOString().slice(0, 10)}.essensplaner`);
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setImporting(true);
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.recipes)) throw new Error('Die Datei enthält keine Rezepte.');
      const { imported, skipped } = await importMeals(data.recipes);
      showToast({
        text: `${countLabel(imported.length)} importiert`,
        detail: skipped.length > 0 ? `${skipped.length} übersprungen, schon vorhanden: ${skipped.join(', ')}` : undefined,
      }, 8000);
    } catch (err) {
      showToast({
        text: 'Import fehlgeschlagen',
        detail: err instanceof SyntaxError ? 'Die Datei ist kein Rezept-Export.' : err instanceof Error ? err.message : undefined,
      }, 8000);
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const sortSelect = (
    <select className="input" value={sortBy} onChange={e => setSortBy(e.target.value as SortBy)} aria-label="Sortieren nach" disabled={!!match.info}>
      {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );

  return (
    <div className="recipe-page">
      <input ref={fileInputRef} type="file" accept=".essensplaner,.json" onChange={handleImportFile} hidden />
      <header className="recipe-page-head">
        <h2 className="page-title">Rezepte</h2>
        <RecipeSearch state={filter} count={state.meals.length} />
        <FilterButton state={filter} resultCount={meals.length} compact={isMobile} />
        <button type="button" className="btn btn-primary recipe-page-new" onClick={() => setShowCreate(true)}><Plus size={18} aria-hidden /> {isMobile ? 'Neu' : 'Neues Rezept'}</button>
        <ActionMenu
          className="icon-btn is-outlined"
          items={[
            { label: importing ? 'Wird importiert …' : 'Importieren', icon: Upload, hint: 'Aus einer Export-Datei', disabled: importing, onSelect: () => fileInputRef.current?.click() },
            { label: 'Alle exportieren', icon: Download, disabled: state.meals.length === 0, onSelect: () => exportMeals(state.meals, 'alle') },
            { label: 'Mehrere auswählen', icon: ListChecks, hint: 'Einzelne Rezepte exportieren', disabled: state.meals.length === 0, onSelect: () => setSelectedIds(new Set()) },
          ]}
        />
      </header>

      {selectedIds && (
        <div className="selection-bar">
          <strong>{selectedIds.size === 0 ? 'Rezepte antippen' : `${countLabel(selectedIds.size)} ausgewählt`}</strong>
          <button type="button" className="btn btn-primary" disabled={selectedIds.size === 0}
            onClick={() => { exportMeals(state.meals.filter(m => selectedIds.has(m.id)), 'export'); setSelectedIds(null); }}>Exportieren</button>
          <button type="button" className="btn btn-outline" onClick={() => setSelectedIds(null)}>Abbrechen</button>
        </div>
      )}

      <div className="quick-chips">
        <FilterChip on={!isFiltered} onClick={showAll}>Alle</FilterChip>
        <FilterChip on={filters.favorites} onClick={() => update({ favorites: !filters.favorites })}><Heart size={14} fill={filters.favorites ? 'currentColor' : 'none'} aria-hidden /> Favoriten</FilterChip>
        <FilterChip on={filters.maxTotalTime === 30} onClick={() => update({ maxTotalTime: filters.maxTotalTime === 30 ? null : 30 })}>Bis 30 Min.</FilterChip>
        {hasPantry && <FilterChip on={mode === 'pantry'} onClick={() => setMode(mode === 'pantry' ? null : 'pantry')}>Aus Vorrat</FilterChip>}
        {hasPlannedMeals && <FilterChip on={mode === 'plan'} onClick={() => setMode(mode === 'plan' ? null : 'plan')}>Passt zum Plan</FilterChip>}
      </div>
      <ActiveFilters state={filter} />
      <div className="recipe-page-count" hidden={isLoading}>
        <span role="status">{countLabel(meals.length)}{match.info && (mode === 'pantry' ? ', wenig Fehlendes zuerst' : `, passend zu „${activePlan?.name}“`)}</span>
        {!match.info && <label>Sortieren {sortSelect}</label>}
      </div>

      {meals.length === 0 ? (
        <div className="empty-hint">
          <p>{isLoading ? 'Rezepte werden geladen …' : state.meals.length === 0 ? 'Noch keine Rezepte. Lege eines an oder importiere es von einer Webseite.' : 'Kein Rezept passt zu Suche und Filtern.'}</p>
          {isFiltered && <button type="button" className="btn btn-outline" onClick={showAll}>Alle Rezepte anzeigen</button>}
        </div>
      ) : (
        <div className={isMobile && !selectedIds ? 'recipe-rows' : 'recipe-grid'}>
          {meals.map(meal => {
            const note = match.info && mode && <MatchNote mode={mode} info={match.info.get(meal.id)} />;
            return isMobile && !selectedIds ? (
              <RecipeRow key={meal.id} meal={meal} note={note} onClick={() => setViewingMeal(meal)} onAddToPlan={() => setAddToPlanMeal(meal)} />
            ) : (
              <RecipeCard
                key={meal.id}
                meal={meal}
                note={note}
                onView={() => setViewingMeal(meal)}
                onEdit={() => setEditingMeal(meal)}
                onDelete={() => deleteMealWithUndo(meal.id)}
                onDuplicate={() => duplicateMeal(meal.id)}
                onToggleStar={() => toggleMealStar(meal.id)}
                onAddToPlan={() => setAddToPlanMeal(meal)}
                selected={selectedIds?.has(meal.id)}
                onToggleSelect={selectedIds ? () => toggleSelect(meal.id) : undefined}
              />
            );
          })}
        </div>
      )}

      {viewingMeal && <RecipeDetailModal meal={viewingMeal} onClose={() => setViewingMeal(null)} />}
      {editingMeal && <EditRecipeModal meal={editingMeal} onClose={() => setEditingMeal(null)} />}
      {showCreate && <CreateRecipeModal onClose={() => setShowCreate(false)} />}
      {addToPlanMeal && <SlotPickerModal meal={addToPlanMeal} onClose={() => setAddToPlanMeal(null)} />}
    </div>
  );
};

import type { BrowserImport } from '../utils/browserImport';
import { groupBySection } from '../utils/ingredientSections';
import React, { useState, useMemo } from 'react';
import { formatIngredientAmount, hasQuantityMarkers } from '../utils/recipeQuantities';
import { FormattedRecipeText } from './RecipeText';
import { api } from '../api/client.js';
import { useMealPlan } from '../context/MealPlanContext';
import { RecipeForm } from './RecipeForm';
import { deleteRecipeQuestion } from '../utils/subRecipes';
import { ModalPortal } from './Modal';
import { RECIPE_CATEGORIES, getCategoryLabel } from '../constants/categories';
import { TAG_GROUPS, getGroupLabel, parseTag } from '../constants/tags';
import { filterMeals, sortMeals, buildTagValuesByGroup, SORT_OPTIONS } from '../utils/mealFilters';
import type { SortBy, RatingComparator } from '../utils/mealFilters';
import type { Meal, MealType } from '../types/index.js';
import type { RecipeFormData } from './RecipeForm';
import { RecipeChat } from './RecipeChat';
import { QuickMealDialog } from './QuickMealDialog';
import { ProteinUpgradeModal } from './ProteinUpgradeModal';
import { NutritionTable } from './NutritionTable';
import { RecipeNutritionDots, useRecipeNutritionColors } from './RecipeNutritionIndicator';
import { COLOR_HEX } from '../utils/nutritionColors';
import { computeNutritionScore, getScoreColor, computeProteinDensity, formatProteinDensity } from '../utils/nutritionScore';
import { formatPortionWeight, portionWeightTitle } from '../utils/portionWeight';
import { personsForDate } from '../utils/dayPersons';
import { useIsMobile } from '../hooks/useIsMobile';
import { useTicks } from '../hooks/useTicks';
import type { Ticks } from '../hooks/useTicks';
import { RotateCcw } from 'lucide-react';
import { useWakeLock } from '../hooks/useWakeLock';
import { formatMinutes, formatRecipeTime } from '../utils/displayFormat';
import { canConvertToGrams } from '../utils/ingredientGrams';
import { IngredientGramsPopover } from './IngredientGramsPopover';
import { engineUpgradeText, hasOlderEngine, RECIPE_ENGINE_VERSION } from '../constants/recipeEngine';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

export function RatingStars({ rating, size = 16, onClick }: { rating?: number; size?: number; onClick?: (rating: number) => void }) {
  return (
    <span className={`rating-stars${onClick ? ' rating-stars-interactive' : ''}`} style={{ fontSize: `${size}px` }} onClick={e => e.stopPropagation()}>
      {[1, 2, 3, 4, 5].map(s => (
        <span
          key={s}
          style={onClick ? { cursor: 'pointer' } : undefined}
          onClick={onClick ? () => onClick((rating || 0) === s ? 0 : s) : undefined}
        >
          {s <= (rating || 0) ? '★' : '☆'}
        </span>
      ))}
    </span>
  );
}

export function RecipeCard({
  meal,
  onView,
  onEdit,
  onDelete,
  onDuplicate,
  onToggleStar,
  onAddToPlan,
  onSetRating,
  selected,
  onToggleSelect,
  compact,
  hideNutrition,
  dragHandleProps,
  requiredProteinDensity,
}: {
  meal: Meal;
  /** Add mode: protein density the target day needs — badge turns green (fits) or fades (too low). */
  requiredProteinDensity?: number;
  onView?: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDuplicate?: () => void;
  onToggleStar: () => void;
  onAddToPlan?: () => void;
  onSetRating?: (rating: number) => void;
  selected?: boolean;
  onToggleSelect?: () => void;
  compact?: boolean;
  hideNutrition?: boolean;
  dragHandleProps?: Record<string, unknown>;
}) {
  const nutritionColors = useRecipeNutritionColors(meal);
  const borderStyle = nutritionColors && !hideNutrition ? { borderBottom: `3px solid ${COLOR_HEX[nutritionColors.overall]}` } : {};
  const score = computeNutritionScore(meal.nutritionPerServing);
  const proteinDensity = computeProteinDensity(meal.nutritionPerServing);

  return (
    <div className="recipe-card" onClick={!dragHandleProps && onView ? onView : undefined} style={{ ...borderStyle, ...(selected ? { outline: '2px solid var(--accent)', outlineOffset: '-2px' } : {}), cursor: !dragHandleProps && onView ? 'pointer' : undefined }}>
      <div
        className={`recipe-card-photo${compact ? ' recipe-card-photo-compact' : ''}`}
        style={{ position: 'relative', cursor: dragHandleProps ? 'grab' : undefined }}
        {...dragHandleProps}
      >
        {meal.photoUrl ? (
          <img src={`${API_URL}${meal.photoUrl}`} alt={meal.name} style={{ pointerEvents: 'none' }} />
        ) : (
          <div className="recipe-card-photo-placeholder" aria-hidden="true" />
        )}
        {!hideNutrition && <RecipeNutritionDots meal={meal} />}
        {!hideNutrition && score !== null && (
          <span className="recipe-score-badge" style={{ backgroundColor: COLOR_HEX[getScoreColor(score)] }}
            title={`Nährwert-Score: ${score}/100`}>{score}</span>
        )}
        {!hideNutrition && proteinDensity !== null && (
          <span className={`recipe-protein-badge${onToggleSelect ? ' recipe-protein-badge-shifted' : ''}${
            requiredProteinDensity === undefined ? '' : proteinDensity >= requiredProteinDensity ? ' recipe-protein-badge-fits' : ' recipe-protein-badge-short'}`}
            title={`${formatProteinDensity(proteinDensity)} g Protein pro 100 kcal`}>{formatProteinDensity(proteinDensity)}</span>
        )}
        {onToggleSelect && (
          <input
            type="checkbox"
            checked={selected || false}
            onChange={(e) => { e.stopPropagation(); onToggleSelect(); }}
            onClick={(e) => e.stopPropagation()}
            style={{ position: 'absolute', top: '8px', left: '8px', width: '18px', height: '18px', cursor: 'pointer' }}
            title="Zum Exportieren auswählen"
          />
        )}
      </div>
      <div className="recipe-card-body">
        <h4 className="recipe-card-title" onClick={onView} style={onView ? { cursor: 'pointer' } : undefined}>{meal.name}</h4>
        {(meal.category || (meal.tags && meal.tags.length > 0)) && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px', marginTop: '4px' }}>
            {meal.category && <span className="category-badge">{getCategoryLabel(meal.category)}</span>}
            {meal.tags?.slice(0, 3).map(tag => {
              const val = tag.includes(':') ? tag.split(':')[1] : tag;
              return <span key={tag} className="tag-pill tag-pill-sm">{val}</span>;
            })}
            {meal.tags && meal.tags.length > 3 && (
              <span className="tag-pill tag-pill-sm">+{meal.tags.length - 3}</span>
            )}
          </div>
        )}
        <div style={{ marginTop: 'auto', paddingTop: '4px' }}>
          <RatingStars rating={meal.rating} size={14} onClick={onSetRating} />
          <div style={{ fontSize: '12px', color: 'var(--text)', marginTop: '4px' }}>
            {meal.ingredients.length} Zutat{meal.ingredients.length !== 1 ? 'en' : ''} • {meal.defaultServings} Person{meal.defaultServings !== 1 ? 'en' : ''}
            {!!(meal.prepTime || meal.totalTime) && (
              <span>
                {' • '}⏱ {formatRecipeTime(meal.prepTime, meal.totalTime)}
              </span>
            )}
          </div>
          <div className="recipe-card-actions" onClick={(e) => e.stopPropagation()}>
            {onView && (
              <button className="btn-ghost" onClick={onView} title="Anzeigen">
                👁️
              </button>
            )}
            {onAddToPlan && (
              <button className="btn-ghost" onClick={onAddToPlan} style={{ color: 'var(--color-primary)' }} title="Zu Plan hinzufügen">
                +📋
              </button>
            )}
            <button className="btn-ghost" onClick={onToggleStar} title={meal.starred ? 'Favorit entfernen' : 'Favorit'}>
              {meal.starred ? '⭐' : '☆'}
            </button>
            <button className="btn-ghost" onClick={onEdit} style={{ color: 'var(--accent)' }} title="Bearbeiten">
              ✏️
            </button>
            {onDuplicate && (
              <button className="btn-ghost" onClick={onDuplicate} title="Duplizieren">
                📋
              </button>
            )}
            <button className="btn-ghost" onClick={onDelete} style={{ color: 'var(--color-danger)' }} title="Löschen">
              🗑️
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Formats a (possibly fractional) servings count for display: ≤1 decimal, German comma.
/** Above this per serving the recipe view asks whether the servings are right (whole cake saved as 1). */
const SERVING_KCAL_CHECK = 1500;

function formatServings(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)).replace('.', ',');
}

/** Next to a list heading once something is ticked off — ticks now stay for the whole plan. */
function TicksReset({ ticks, what }: { ticks: Ticks; what: string }) {
  const count = ticks.ticked.size;
  if (!count) return null;
  return (
    <button
      type="button"
      className="recipe-ticks-reset"
      title={`Alle abgehakten ${what} wieder freigeben`}
      onClick={() => {
        if (window.confirm(`${count === 1 ? 'Das Häkchen' : `Alle ${count} Häkchen`} bei den ${what} entfernen?`)) ticks.clear();
      }}
    >
      <RotateCcw size={12} aria-hidden="true" /> Zurücksetzen
    </button>
  );
}

type RecipeDetailModalProps = React.ComponentProps<typeof RecipeDetailContent>;

/** Recipe detail view; QuickMeals (eaten without recipe) open their own dialog instead. */
export function RecipeDetailModal(props: RecipeDetailModalProps) {
  if (props.meal.isQuick) return <QuickMealDialog meal={props.meal} onClose={props.onClose} />;
  return <RecipeDetailContent {...props} />;
}

function RecipeDetailContent({
  meal,
  servings,
  entryId,
  entryDate,
  onClose,
  onEdit,
  onDuplicate,
  onToggleStar,
  onSetRating,
  onImport,
}: {
  meal: Meal;
  servings?: number;
  entryId?: number;
  /** Plan date of the entry — the recommended-portion button scales to that day's person count. */
  entryDate?: string;
  onClose: () => void;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onToggleStar?: () => void;
  onSetRating?: (rating: number) => void;
  onImport?: () => Promise<void>;
}) {
  const { updateMeal, activePlan, allMealsForActivePlan, defaultServings, updateEntryServings, ownRecipes, setMealQuick, setMealHidden, toggleMealStar } = useMealPlan();
  const readOnly = !!onImport;
  useWakeLock(); // the screen stays on while cooking
  // A variant saved from here (protein upgrade, AI chat) opens on top of this recipe; live from
  // state so its nutrition appears once the background estimate is done. Lookups go through
  // ownRecipes: a 🥢 wok hidden from the recipe views is still the user's own recipe.
  const [openMealId, setOpenMealId] = useState<string | null>(null);
  // 🧩 A linked recipe opens scaled to the portions this dish needs. It may be someone else's
  // (shared plan) — then only to read.
  const [openLinked, setOpenLinked] = useState<{ mealId: string; servings: number } | null>(null);
  const linkedMeal = openLinked ? allMealsForActivePlan.find(m => m.id === openLinked.mealId) ?? null : null;
  const [editMealId, setEditMealId] = useState<string | null>(null);
  // „Auf vN umsteigen“: the edit form opens with the 🔄 re-parse already running.
  const [editAutoReparse, setEditAutoReparse] = useState(false);
  const openMeal = openMealId ? ownRecipes.find(m => m.id === openMealId) ?? null : null;
  const editMeal = editMealId ? ownRecipes.find(m => m.id === editMealId) ?? null : null;
  const [makingQuick, setMakingQuick] = useState(false);
  const [togglingHidden, setTogglingHidden] = useState(false);
  const [showMoreActions, setShowMoreActions] = useState(false);
  const isMobile = useIsMobile();
  const [showUpgrade, setShowUpgrade] = useState(false);
  const isOwnRecipe = !readOnly && ownRecipes.some(m => m.id === meal.id);
  // 🥢 Read live: a recipe view may hold a stale copy of the meal once it is hidden.
  const hiddenFromRecipes = !!(ownRecipes.find(m => m.id === meal.id) ?? meal).hiddenFromRecipes;
  const [duplicating, setDuplicating] = useState(false);
  const [editingComment, setEditingComment] = useState(false);
  const [commentText, setCommentText] = useState(meal.comment || '');
  type ShareState = null | 'loading' | { token: string; url: string };
  const [shareState, setShareState] = useState<ShareState>(null);
  const [copyDone, setCopyDone] = useState(false);

  const planEntriesForMeal = (activePlan?.entries || []).filter(
    e => e.mealId === meal.id && e.enabled
  );
  const planOccurrences = planEntriesForMeal.length;
  const planTotalServings = planEntriesForMeal.reduce((sum, e) => sum + e.servings, 0);
  const baseServings = servings ?? meal.defaultServings;

  // Shared scale state: multiplier relative to meal.defaultServings.
  // scale = 1 → ingredient amounts as stored; displayServings = defaultServings.
  const initialScale = baseServings / meal.defaultServings;
  const [scale, setScale] = useState(initialScale);
  const [dirty, setDirty] = useState(false);
  // Open recipe chat with a conversation — closing the view would throw it away.
  const [chatGuard, setChatGuard] = useState(false);
  const [editingIngredientIndex, setEditingIngredientIndex] = useState<number | null>(null);
  const [showFloatingIngredients, setShowFloatingIngredients] = useState(false);
  const [ingredientDraft, setIngredientDraft] = useState('');
  // ⚖️ Gram popup for a tapped amount: anchored to the tapped element; `interactive` = from the main
  // list, which also offers „Menge ändern“ there.
  const [gramsFor, setGramsFor] = useState<{ index: number; anchor: { current: HTMLElement }; interactive: boolean } | null>(null);
  // Ticks belong to the active plan (per user, kept on the server); a shared recipe page keeps
  // them per session. They go by position: other names or another order start afresh, new amounts
  // keep them; for the steps any change of the text does.
  const tickPlanId = readOnly ? null : activePlan?.id ?? null;
  const ingredientTicks = useTicks('ingredients', meal.id, meal.ingredients.map(i => i.name).join('|'), tickPlanId);
  const stepTicks = useTicks('steps', meal.id, meal.recipeText ?? '', tickPlanId);
  const [servingsDraft, setServingsDraft] = useState('');
  const [editingServings, setEditingServings] = useState(false);
  const [showSavePrompt, setShowSavePrompt] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState(false);

  const displayServings = scale * meal.defaultServings;
  const canBatchCook = planOccurrences >= 2 && planTotalServings > baseServings;
  const usePlanTotal = Math.abs(displayServings - planTotalServings) < 0.01;

  const applyScale = (newScale: number) => {
    if (!isFinite(newScale) || newScale <= 0) return;
    setScale(newScale);
    setDirty(true);
  };

  const handleClose = () => {
    if (chatGuard && !window.confirm('Rezept schließen? Der Chat mit dem KI-Assistenten geht dabei verloren.')) return;
    if (dirty && entryId != null) setShowSavePrompt(true);
    else onClose();
  };

  const handleSaveComment = () => {
    const newComment = commentText.trim() || undefined;
    if (newComment !== (meal.comment || undefined)) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id: _, ...mealWithoutId } = meal;
      updateMeal(meal.id, { ...mealWithoutId, comment: newComment });
    }
    setEditingComment(false);
  };

  // 🧩 Linked recipes on top of the ingredient list.
  const renderLinkedRecipes = () => !!meal.subRecipes?.length && (
    <ul className="recipe-linked-list">
      {meal.subRecipes.map(link => {
        const linked = allMealsForActivePlan.find(m => m.id === link.mealId);
        const amount = link.servings * scale;
        const label = `${formatServings(amount)} ${Math.abs(amount - 1) < 0.01 ? 'Portion' : 'Portionen'}`;
        return (
          <li key={link.mealId}>
            {linked ? (
              <button type="button" onClick={(e) => { e.stopPropagation(); setOpenLinked({ mealId: linked.id, servings: amount }); }}
                title="Verlinktes Rezept öffnen – seine Zutaten zählen bei Einkaufsliste und Nährwerten mit">
                🧩 <strong>{label}</strong> <span className="recipe-linked-name">{linked.name}</span> ›
              </button>
            ) : (
              <span>🧩 <strong>{label}</strong> {link.name} <small>({readOnly ? 'eigenes Rezept, kommt beim Importieren mit' : 'Rezept nicht mehr vorhanden'})</small></span>
            )}
          </li>
        );
      })}
    </ul>
  );

  // Ingredient list, grouped by subheading („Für den Teig“); `i` stays the index in meal.ingredients.
  // `interactive` = amounts are clickable to rescale; the floating mobile copy only shows them.
  // Both copies tick the same ingredients off; a tap on a row must not close the floating panel.
  const renderIngredientGroups = (interactive: boolean) => (
    groupBySection(meal.ingredients).map((group, gi) => (
      <div key={gi}>
      {group.section && <div className="recipe-ingredient-section">{group.section}</div>}
      <ul className="recipe-ingredient-list">
        {group.items.map(({ ing, index: i }) => {
          const scaled = ing.amount * scale;
          const isTaste = ing.unit === 'NB' || ing.unit === 'Nach Belieben';
          const editable = interactive && !isTaste && ing.amount > 0;
          const amountLabel = formatIngredientAmount(ing.amount, ing.amountMax, ing.unit, scale);
          // ⚖️ Amounts not already in grams open the gram popup (in both lists); grams go straight to editing.
          const convertible = !isTaste && ing.amount > 0 && canConvertToGrams(ing.unit);
          const startEditing = () => { setIngredientDraft(String(Number(scaled.toFixed(1)))); setEditingIngredientIndex(i); };
          const onAmountClick = convertible
            ? (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); /* no tick */ setGramsFor({ index: i, anchor: { current: e.currentTarget }, interactive }); }
            : editable
              ? (e: React.MouseEvent<HTMLElement>) => { e.preventDefault(); /* no tick */ startEditing(); }
              : undefined;
          return (
            <li key={i}>
              <label className={`recipe-ingredient-row${ingredientTicks.ticked.has(i) ? ' is-done' : ''}`} onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={ingredientTicks.ticked.has(i)} onChange={() => ingredientTicks.toggle(i)} />
                <span>
                  {isTaste
                    ? <>{ing.name} <span style={{ color: 'var(--text-muted)' }}>(nach Belieben)</span></>
                    : editable && editingIngredientIndex === i
                      ? <>
                          <input
                            type="number"
                            min="0"
                            step="any"
                            value={ingredientDraft}
                            autoFocus
                            onChange={(e) => setIngredientDraft(e.target.value)}
                            onBlur={() => {
                              const n = parseFloat(ingredientDraft.replace(',', '.'));
                              if (isFinite(n) && n > 0) applyScale(n / ing.amount);
                              setEditingIngredientIndex(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              if (e.key === 'Escape') setEditingIngredientIndex(null);
                            }}
                            style={{ width: '80px', fontSize: '14px', padding: '2px 6px' }}
                          />
                          {' '}{ing.unit} {ing.name}
                        </>
                      : <>
                          <strong
                            onClick={onAmountClick}
                            style={onAmountClick ? { cursor: 'pointer', borderBottom: '1px dashed var(--text-muted)' } : undefined}
                            title={convertible
                              ? `In Gramm umrechnen${editable ? ' · Menge ändern' : ''}`
                              : editable ? 'Menge bearbeiten — passt alle anderen Zutaten an' : undefined}
                          >
                            {amountLabel}
                          </strong> {ing.name}
                        </>}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      </div>
      ))
  );

  // 🥢 Woks start out of the recipe views; a wok worth keeping can be listed there (and hidden again).
  const wokVisibilityButton = isOwnRecipe && (meal.category === 'wok' || hiddenFromRecipes) ? (
    <button
      className="btn btn-muted"
      disabled={togglingHidden}
      onClick={async () => {
        setTogglingHidden(true);
        try { await setMealHidden(meal.id, !hiddenFromRecipes); } catch { /* stays as it was */ } finally { setTogglingHidden(false); }
      }}
      title={hiddenFromRecipes
        ? 'In der Rezeptliste führen – im 🥢 Wok-Fenster bleibt er trotzdem'
        : 'Nur noch im 🥢 Wok-Fenster und im Plan zeigen, nicht in der Rezeptliste'}
      style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
    >
      {togglingHidden ? '…' : hiddenFromRecipes ? '📖 In Rezepte übernehmen' : '🙈 Aus Rezepten ausblenden'}
    </button>
  ) : null;

  return (
    <ModalPortal>
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-content" style={{ maxWidth: '700px', width: '90%' }} onClick={(e) => e.stopPropagation()}>
        {gramsFor && meal.ingredients[gramsFor.index] && (() => {
          const ing = meal.ingredients[gramsFor.index];
          const lo = Number((ing.amount * scale).toFixed(1));
          return (
            <IngredientGramsPopover
              anchorRef={gramsFor.anchor}
              ingredient={ing}
              scale={scale}
              amountLabel={formatIngredientAmount(ing.amount, ing.amountMax, ing.unit, scale)}
              onEdit={gramsFor.interactive ? () => {
                setIngredientDraft(String(lo));
                setEditingIngredientIndex(gramsFor.index);
                setGramsFor(null);
              } : undefined}
              onClose={() => setGramsFor(null)}
            />
          );
        })()}
        {showSavePrompt && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
          >
            <div className="modal-content" style={{ maxWidth: '380px', width: '90%', textAlign: 'center' }}>
              <p style={{ fontSize: '15px', color: 'var(--text-h)', marginTop: 0 }}>
                Geänderte Menge in den Plan übernehmen?
              </p>
              <p style={{ fontSize: '13px', color: 'var(--text-muted)' }}>
                {formatServings(displayServings)} statt {formatServings(baseServings)} Portionen
              </p>
              <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '16px' }}>
                <button className="btn btn-muted" onClick={() => { setShowSavePrompt(false); onClose(); }}>
                  Verwerfen
                </button>
                <button
                  className="btn btn-accent"
                  onClick={() => {
                    if (entryId != null) updateEntryServings(entryId, Number(displayServings.toFixed(2)));
                    setShowSavePrompt(false);
                    onClose();
                  }}
                >
                  Übernehmen
                </button>
              </div>
            </div>
          </div>
        )}
        <div className="recipe-detail-actions">
          {onImport && (
            <button
              className="btn btn-accent"
              disabled={importing || imported}
              style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
              onClick={async () => {
                setImporting(true);
                try { await onImport(); setImported(true); } finally { setImporting(false); }
              }}
            >
              {imported ? 'Importiert ✓' : importing ? '…' : 'In Essensplaner importieren'}
            </button>
          )}
          {onToggleStar && (
            <button className="btn-ghost" onClick={onToggleStar} style={{ fontSize: '20px' }}>
              {meal.starred ? '⭐' : '☆'}
            </button>
          )}
          {isMobile ? (
            // Phone: secondary actions in a menu — in one row they ran off the screen.
            <div className="recipe-detail-more">
              <button className="btn btn-muted recipe-detail-more-btn" onClick={() => setShowMoreActions(v => !v)}
                aria-haspopup="menu" aria-expanded={showMoreActions} aria-label="Weitere Aktionen">⋯</button>
              {showMoreActions && (
                <>
                  <div className="recipe-detail-more-backdrop" onClick={() => setShowMoreActions(false)} />
                  <div className="recipe-detail-more-menu" role="menu" onClick={() => setShowMoreActions(false)}>
                    {meal.recipeUrl && (
                      <a href={meal.recipeUrl} target="_blank" rel="noopener noreferrer" className="btn btn-muted" style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}>
                        🔗 Rezept
                      </a>
                    )}
                    {!readOnly && <button
                      className="btn btn-muted"
                      style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                      onClick={async () => {
                        if (shareState && shareState !== 'loading') { setShareState(null); return; }
                        if (shareState === 'loading') return;
                        setShareState('loading');
                        try {
                          const data = await api.post<{ token: string; url: string }>(`/api/meals/${meal.id}/share`);
                          setShareState(data);
                        } catch { setShareState(null); }
                      }}
                    >
                      {shareState && shareState !== 'loading' ? 'Teilen ✓' : shareState === 'loading' ? '…' : 'Teilen'}
                    </button>}
                    {isOwnRecipe && meal.ingredients.length > 0 && (
                      <button
                        className="btn btn-muted"
                        onClick={() => setShowUpgrade(true)}
                        title="KI schlägt Tausch-Zutaten für mehr Protein bei gleichen Kalorien vor"
                        style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                      >
                        💪 Protein-Upgrade
                      </button>
                    )}
                    {isOwnRecipe && meal.category !== 'wok' && (
                      <button
                        className="btn btn-muted"
                        disabled={makingQuick}
                        onClick={async () => {
                          setMakingQuick(true);
                          try { await setMealQuick(meal.id, true); onClose(); } catch { setMakingQuick(false); }
                        }}
                        title="Kein richtiges Rezept (z.B. Fertigprodukt)? Dann steht es künftig unter QuickMeal statt in der Rezeptliste. Einkaufsliste, Nährwerte und Booster-Vorschläge bleiben."
                        style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                      >
                        {makingQuick ? '…' : '→ QuickMeal'}
                      </button>
                    )}
                    {wokVisibilityButton}
                    {onDuplicate && (
                      <button
                        className="btn btn-muted"
                        disabled={duplicating}
                        onClick={async () => { setDuplicating(true); await onDuplicate(); setDuplicating(false); onClose(); }}
                        style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                      >
                        {duplicating ? '...' : 'Duplizieren'}
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              {meal.recipeUrl && (
                <a href={meal.recipeUrl} target="_blank" rel="noopener noreferrer" className="btn btn-muted" style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}>
                  🔗 Rezept
                </a>
              )}
              {!readOnly && <button
                className="btn btn-muted"
                style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                onClick={async () => {
                  if (shareState && shareState !== 'loading') { setShareState(null); return; }
                  if (shareState === 'loading') return;
                  setShareState('loading');
                  try {
                    const data = await api.post<{ token: string; url: string }>(`/api/meals/${meal.id}/share`);
                    setShareState(data);
                  } catch { setShareState(null); }
                }}
              >
                {shareState && shareState !== 'loading' ? 'Teilen ✓' : shareState === 'loading' ? '…' : 'Teilen'}
              </button>}
              {isOwnRecipe && meal.ingredients.length > 0 && (
                <button
                  className="btn btn-muted"
                  onClick={() => setShowUpgrade(true)}
                  title="KI schlägt Tausch-Zutaten für mehr Protein bei gleichen Kalorien vor"
                  style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                >
                  💪 Protein-Upgrade
                </button>
              )}
              {isOwnRecipe && meal.category !== 'wok' && (
                <button
                  className="btn btn-muted"
                  disabled={makingQuick}
                  onClick={async () => {
                    setMakingQuick(true);
                    try { await setMealQuick(meal.id, true); onClose(); } catch { setMakingQuick(false); }
                  }}
                  title="Kein richtiges Rezept (z.B. Fertigprodukt)? Dann steht es künftig unter QuickMeal statt in der Rezeptliste. Einkaufsliste, Nährwerte und Booster-Vorschläge bleiben."
                  style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                >
                  {makingQuick ? '…' : '→ QuickMeal'}
                </button>
              )}
              {wokVisibilityButton}
              {onDuplicate && (
                <button
                  className="btn btn-muted"
                  disabled={duplicating}
                  onClick={async () => { setDuplicating(true); await onDuplicate(); setDuplicating(false); onClose(); }}
                  style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
                >
                  {duplicating ? '...' : 'Duplizieren'}
                </button>
              )}
            </>
          )}
          {showUpgrade && <ProteinUpgradeModal meal={meal} onClose={() => setShowUpgrade(false)} onOpenMeal={setOpenMealId} />}
          {onEdit && <button className="btn btn-accent" onClick={onEdit} style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}>Bearbeiten</button>}
          <button className="btn-ghost" onClick={handleClose} style={{ fontSize: '24px' }}>×</button>
        </div>
        {shareState && shareState !== 'loading' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: '12px', marginBottom: '12px' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                readOnly
                value={shareState.url}
                style={{ flex: 1, fontSize: '12px', padding: '4px 8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--text)', fontFamily: 'monospace' }}
                onClick={e => (e.target as HTMLInputElement).select()}
              />
              <button
                className="btn btn-accent"
                style={{ padding: '4px 10px', fontSize: '12px', whiteSpace: 'nowrap' }}
                onClick={() => {
                  navigator.clipboard.writeText(shareState.url);
                  setCopyDone(true);
                  setTimeout(() => setCopyDone(false), 2000);
                }}
              >
                {copyDone ? 'Kopiert!' : 'Kopieren'}
              </button>
            </div>
            <button
              style={{ marginTop: '8px', fontSize: '12px', color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
              onClick={async () => {
                await api.delete(`/api/meals/${meal.id}/share`);
                setShareState(null);
              }}
            >
              Link widerrufen
            </button>
          </div>
        )}
        <h2 style={{ margin: '0 0 16px 0', color: 'var(--text-h)', textAlign: 'center' }}>{meal.name}</h2>

        {meal.photoUrl && (
          <img
            src={`${API_URL}${meal.photoUrl}`}
            alt={meal.name}
            style={{ width: '100%', maxHeight: '300px', objectFit: 'cover', borderRadius: 'var(--radius-md)', marginBottom: '16px' }}
          />
        )}

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px', justifyContent: 'center' }}>
          {meal.category && <span className="category-badge">{getCategoryLabel(meal.category)}</span>}
          {meal.tags?.map(tag => {
            // Stored as "küche:indisch" — show the value, the group as tooltip.
            const parsed = parseTag(tag);
            return <span key={tag} className="tag-pill" title={parsed ? getGroupLabel(parsed.key) : undefined}>{parsed ? parsed.value : tag}</span>;
          })}
        </div>

        {onSetRating ? (
          <div style={{ marginBottom: '12px' }}>
            <span style={{ fontSize: '13px', color: 'var(--text)', marginRight: '8px' }}>Bewertung:</span>
            <span className="rating-stars rating-stars-interactive">
              {[1, 2, 3, 4, 5].map(s => (
                <span
                  key={s}
                  onClick={() => onSetRating(meal.rating === s ? 0 : s)}
                  style={{ cursor: 'pointer', fontSize: '20px' }}
                >
                  {s <= (meal.rating || 0) ? '★' : '☆'}
                </span>
              ))}
            </span>
          </div>
        ) : meal.rating ? (
          <div style={{ marginBottom: '12px' }}>
            <RatingStars rating={meal.rating} size={18} />
          </div>
        ) : null}

        <div style={{ fontSize: '14px', color: 'var(--text)', marginBottom: '12px' }}>
          {editingServings ? (
            <input
              type="number"
              min="0.1"
              step="0.5"
              value={servingsDraft}
              autoFocus
              onChange={(e) => setServingsDraft(e.target.value)}
              onBlur={() => {
                const n = parseFloat(servingsDraft.replace(',', '.'));
                if (isFinite(n) && n > 0) applyScale(n / meal.defaultServings);
                setEditingServings(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditingServings(false);
              }}
              style={{ width: '70px', fontSize: '14px', padding: '2px 6px' }}
            />
          ) : (
            <span
              onClick={() => { setServingsDraft(String(Number(displayServings.toFixed(1)))); setEditingServings(true); }}
              style={{ cursor: 'pointer', borderBottom: '1px dashed var(--text-muted)' }}
              title="Personenzahl bearbeiten"
            >
              {formatServings(displayServings)}
            </span>
          )}
          {' '}Person{displayServings !== 1 ? 'en' : ''}
          {Math.abs(displayServings - meal.defaultServings) > 0.01 && (
            <span style={{ fontSize: '12px', color: 'var(--text)', marginLeft: '5px' }}>
              (skaliert von {meal.defaultServings})
            </span>
          )}
          {!!(meal.prepTime || meal.totalTime) && (
            <span style={{ marginLeft: '8px' }}>
              {' • '}⏱ {meal.prepTime && meal.totalTime
                ? `Vorbereitung ${formatMinutes(meal.prepTime)} · Gesamt ${formatMinutes(meal.totalTime)}`
                : meal.prepTime
                  ? `Vorbereitung ${formatMinutes(meal.prepTime)}`
                  : formatMinutes(meal.totalTime!)}
            </span>
          )}
          {!!meal.portionWeight && (
            /* Gewicht für die GERADE ANGEZEIGTE Menge — wird das Rezept aus einem Plan-Eintrag
               mit 0,6 Portionen geöffnet, stehen hier die 0,6 Portionen, passend zur
               Zutatenliste darunter. Der Wert pro Einzelportion steht im Tooltip. */
            <span style={{ marginLeft: '8px' }} title={portionWeightTitle(meal, displayServings)}>
              {' • '}⚖️ {formatPortionWeight(meal, displayServings)}
              {Math.abs(displayServings - 1) < 0.01 ? ' pro Portion' : ''}
            </span>
          )}
        </div>

        {canBatchCook && (
          <div style={{ marginBottom: '12px' }}>
            <button
              className="btn btn-muted"
              onClick={() => setScale((usePlanTotal ? baseServings : planTotalServings) / meal.defaultServings)}
              style={{ padding: '6px 12px', fontSize: '13px', lineHeight: '1.4' }}
            >
              {usePlanTotal
                ? `↩️ Einzelportion (${baseServings})`
                : `🍲 Vorkochen: alle ${planTotalServings} Portionen anzeigen (${planOccurrences}× im Plan)`}
            </button>
          </div>
        )}

        <div style={{ marginBottom: '16px' }}>
          {editingComment ? (
            <div>
              <textarea
                className="textarea"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                onBlur={handleSaveComment}
                onKeyDown={(e) => { if (e.key === 'Escape') { setCommentText(meal.comment || ''); setEditingComment(false); } }}
                autoFocus
                rows={3}
                style={{ width: '100%', fontStyle: 'italic', fontSize: '14px' }}
                placeholder="Kommentar hinzufügen..."
              />
            </div>
          ) : meal.comment || !readOnly ? (
            <p
              onClick={() => { if (readOnly) return; setCommentText(meal.comment || ''); setEditingComment(true); }}
              style={{
                margin: 0,
                fontSize: '14px',
                whiteSpace: 'pre-wrap',
                fontStyle: 'italic',
                color: meal.comment ? 'var(--text)' : 'var(--color-muted)',
                cursor: readOnly ? 'default' : 'pointer',
              }}
              title={readOnly ? undefined : 'Klicken zum Bearbeiten'}
            >
              {meal.comment || (!readOnly && 'Kommentar hinzufügen...')}
            </p>
          ) : null}
        </div>

        <div className={`recipe-detail-grid${meal.recipeText ? ' has-steps' : ''}`} style={{ display: meal.recipeText ? 'grid' : 'block', gridTemplateColumns: meal.recipeText ? '1fr 2fr' : '1fr', gap: '20px' }}>
          <div className="recipe-detail-ingredients">
            <div className="recipe-list-head">
              <strong style={{ fontSize: '14px', color: 'var(--text-h)' }}>Zutaten</strong>
              <TicksReset ticks={ingredientTicks} what="Zutaten" />
            </div>
            {renderLinkedRecipes()}
            {renderIngredientGroups(true)}
          </div>
          {meal.recipeText && (
            <div className="recipe-detail-steps">
              {/* Phone (one column): the list above scrolls away — this pill stays at the top while cooking. */}
              <div className="recipe-floating-ingredients">
                <button
                  type="button"
                  className="recipe-floating-ingredients-toggle"
                  aria-expanded={showFloatingIngredients}
                  onClick={() => setShowFloatingIngredients(v => !v)}
                >
                  🧾 Zutaten {showFloatingIngredients ? '▴' : '▾'}
                </button>
                {showFloatingIngredients && (
                  <div className="recipe-floating-ingredients-panel" onClick={() => setShowFloatingIngredients(false)}>
                    {renderLinkedRecipes()}
                    {renderIngredientGroups(false)}
                  </div>
                )}
              </div>
              <div className="recipe-list-head">
                <strong style={{ fontSize: '14px', color: 'var(--text-h)' }}>Zubereitung</strong>
                <TicksReset ticks={stepTicks} what="Schritte" />
              </div>
              {Math.abs(scale - 1) > 0.01 && (
                <div className="recipe-scale-hint">
                  {hasQuantityMarkers(meal.recipeText)
                    ? `Mengen im Text sind auf ${formatServings(displayServings)} Portionen umgerechnet. Gefäße und Garzeiten gelten für ${formatServings(meal.defaultServings)}.`
                    : `Mengen im Text gelten für ${formatServings(meal.defaultServings)} Portionen.`}
                </div>
              )}
              <FormattedRecipeText text={meal.recipeText} scale={scale} ingredients={meal.ingredients} recipe={meal} ticks={stepTicks} />
            </div>
          )}
        </div>

        {isOwnRecipe && hasOlderEngine(meal) && (
          <div className="recipe-engine-upgrade">
            <span title="Version der Rezept-Engine (Prompts, Regeln, Modell), mit der das Rezept erstellt wurde">
              Verarbeitet mit Engine v{meal.engineVersion} – die aktuelle (v{RECIPE_ENGINE_VERSION}) {engineUpgradeText(meal.engineVersion ?? 1)}.
            </span>
            <button type="button" className="btn btn-muted btn-sm" onClick={() => { setEditAutoReparse(true); setEditMealId(meal.id); }}>
              🔄 Auf v{RECIPE_ENGINE_VERSION} umsteigen
            </button>
          </div>
        )}

        {/* A cake, a jar of jam or a tray of Lebkuchen saved as „1 Portion“: per-serving values for the whole batch. */}
        {isOwnRecipe && (meal.nutritionPerServing?.kcal ?? 0) > SERVING_KCAL_CHECK && (
          <div className="recipe-engine-upgrade is-check">
            <span>
              Eine Portion hätte laut Schätzung rund {Math.round(meal.nutritionPerServing!.kcal / 10) * 10} kcal – stimmt die Portionenzahl ({formatServings(meal.defaultServings)})?
              {' '}Bei Kuchen, Gebäck oder Marmelade besser Stücke oder übliche Portionen eintragen.
            </span>
            <button type="button" className="btn btn-muted btn-sm" onClick={() => { setEditAutoReparse(false); setEditMealId(meal.id); }}>
              Portionen ändern
            </button>
          </div>
        )}

        <NutritionTable
          meal={meal}
          date={entryDate}
          onApplyRecommendation={(M) => {
            const planPersons = entryDate
              ? personsForDate(activePlan, entryDate, defaultServings)
              : (activePlan?.defaultServings ?? defaultServings ?? baseServings);
            applyScale((M * planPersons) / meal.defaultServings);
          }}
        />

        <RecipeChat meal={meal} canEdit={isOwnRecipe} onOpenMeal={setOpenMealId} onGuardChange={setChatGuard} />
      </div>
    </div>
    {openMeal && (
      <RecipeDetailModal
        meal={openMeal}
        onClose={() => setOpenMealId(null)}
        onEdit={() => setEditMealId(openMeal.id)}
        onToggleStar={() => toggleMealStar(openMeal.id)}
        onSetRating={(r) => {
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { id: _, ...rest } = openMeal;
          updateMeal(openMeal.id, { ...rest, rating: r || undefined });
        }}
      />
    )}
    {openLinked && linkedMeal && (
      <RecipeDetailModal
        key={linkedMeal.id}
        meal={linkedMeal}
        servings={openLinked.servings}
        onClose={() => setOpenLinked(null)}
        onEdit={ownRecipes.some(m => m.id === linkedMeal.id) ? () => setEditMealId(linkedMeal.id) : undefined}
      />
    )}
    {editMeal && (
      <EditRecipeModal
        meal={editMeal}
        autoReparse={editAutoReparse && editMeal.id === meal.id}
        onClose={() => { setEditMealId(null); setEditAutoReparse(false); }}
      />
    )}
    </ModalPortal>
  );
}

/** `autoReparse`: start 🔄 „Mit aktueller Engine neu parsen“ right away (recipe view → „Auf vN umsteigen“). */
export function EditRecipeModal({ meal, onClose, autoReparse = false }: { meal: Meal; onClose: () => void; autoReparse?: boolean }) {
  const { state, updateMeal, uploadMealPhoto, deleteMealPhoto, downloadMealPhotoFromUrl } = useMealPlan();
  const allUserTags = useMemo(() => state.meals.flatMap(m => m.tags || []), [state.meals]);

  const handleSave = async (data: RecipeFormData) => {
    await updateMeal(meal.id, data.meal, data.revision);
    if (data.deletePhoto) {
      await deleteMealPhoto(meal.id);
    } else if (data.photoFile) {
      await uploadMealPhoto(meal.id, data.photoFile);
    } else if (data.remotePhotoUrl) {
      await downloadMealPhotoFromUrl(meal.id, data.remotePhotoUrl);
    }
    onClose();
  };

  return (
    <ModalPortal>
    <div className="modal-backdrop">
      <div className="modal-content recipe-modal" role="dialog" aria-modal="true" aria-label="Rezept bearbeiten" onClick={(e) => e.stopPropagation()}>
        <RecipeForm
          formId="edit-recipe-form"
          title="Rezept bearbeiten"
          initialData={meal}
          allUserTags={allUserTags}
          onSubmit={handleSave}
          onCancel={onClose}
          submitLabel="Speichern"
          showUrlParsing={true}
          autoReparse={autoReparse}
        />
      </div>
    </div>
    </ModalPortal>
  );
}

export function CreateRecipeModal({ onClose, defaultCategory, onCreated, initialImport }: {
  onClose: () => void;
  /** Page data from the 🔖 browser import (opens in the 📝 Text import, see utils/browserImport). */
  initialImport?: BrowserImport;
  /** Preset category, e.g. 'wok_sauce' from the wok builder (imports then count wok portions). */
  defaultCategory?: string;
  /** Called with the saved recipe right after it was created (before the photo upload). */
  onCreated?: (meal: Meal) => void;
}) {
  const { state, addMeal, uploadMealPhoto, downloadMealPhotoFromUrl } = useMealPlan();
  const allUserTags = useMemo(() => state.meals.flatMap(m => m.tags || []), [state.meals]);

  const handleCreate = async (data: RecipeFormData) => {
    const newMeal = await addMeal(data.meal, data.revision);
    if (newMeal) {
      onCreated?.(newMeal);
      if (data.photoFile) {
        await uploadMealPhoto(newMeal.id, data.photoFile);
      } else if (data.remotePhotoUrl) {
        await downloadMealPhotoFromUrl(newMeal.id, data.remotePhotoUrl);
      }
    }
    onClose();
  };

  const title = defaultCategory === 'wok_sauce' ? 'Neue Woksauce' : 'Neues Rezept';
  return (
    <ModalPortal>
    <div className="modal-backdrop">
      <div className="modal-content recipe-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <RecipeForm
          title={title}
          defaultCategory={defaultCategory}
          allUserTags={allUserTags}
          onSubmit={handleCreate}
          onCancel={onClose}
          submitLabel="Erstellen"
          showUrlParsing={true}
          initialImport={initialImport}
        />
      </div>
    </div>
    </ModalPortal>
  );
}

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

export function SlotPickerModal({ meal, onClose }: { meal: Meal; onClose: () => void }) {
  const { activePlan, allMealsForActivePlan, addMealToSlot, state, selectPlan } = useMealPlan();
  const activePlans = state.plans.filter(p => !p.archived);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(
    activePlan && !activePlan.archived ? activePlan.id : activePlans[0]?.id ?? null
  );

  // Load entries for selected plan if needed
  React.useEffect(() => {
    if (selectedPlanId && selectedPlanId !== activePlan?.id) {
      selectPlan(selectedPlanId);
    }
  }, [selectedPlanId]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = state.plans.find(p => p.id === selectedPlanId);
  const entries = plan?.entries || [];
  const isMenu = plan?.planType === 'menu';
  const courses = plan?.courses || [];

  const dates = plan?.startDate && plan?.endDate
    ? (() => {
        const [sy, sm, sd] = plan.startDate.split('-').map(Number);
        const [ey, em, ed] = plan.endDate.split('-').map(Number);
        const start = new Date(sy, sm - 1, sd);
        const end = new Date(ey, em - 1, ed);
        const result: string[] = [];
        const d = new Date(start);
        while (d <= end) {
          const yyyy = d.getFullYear();
          const mm = String(d.getMonth() + 1).padStart(2, '0');
          const dd = String(d.getDate()).padStart(2, '0');
          result.push(`${yyyy}-${mm}-${dd}`);
          d.setDate(d.getDate() + 1);
        }
        return result;
      })()
    : [];

  const weeklyMealTypes: Array<{ key: string; label: string }> = [
    { key: 'breakfast', label: 'Frühst.' },
    { key: 'lunch', label: 'Mittag' },
    { key: 'dinner', label: 'Abend' },
    { key: 'snacks', label: 'Snacks' },
  ];

  const menuMealTypes: Array<{ key: string; label: string }> = [
    { key: 'food', label: 'Essen' },
    { key: 'drinks', label: 'Getränke' },
  ];

  const mealTypes = isMenu ? menuMealTypes : weeklyMealTypes;

  const formatDate = (dateStr: string) => {
    const [, m, d] = dateStr.split('-');
    const dt = new Date(Number(dateStr.slice(0, 4)), Number(m) - 1, Number(d));
    const days = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    return `${days[dt.getDay()]} ${d}.${m}`;
  };

  const handleSlotClick = (date: string, mealType: string) => {
    addMealToSlot(date, mealType as MealType, meal.id);
    onClose();
  };

  const getSlotMeals = (date: string, mealType: string) => {
    return entries
      .filter(e => e.date === date && e.mealType === mealType)
      .map(e => allMealsForActivePlan.find(m => m.id === e.mealId))
      .filter(Boolean) as Meal[];
  };

  // Rows: dates for weekly plans, courses for menu plans
  const rows = isMenu
    ? courses.sort((a, b) => a.sortOrder - b.sortOrder).map(c => ({
        key: `course_${c.id}`,
        label: c.label || `Gang ${c.sortOrder + 1}`,
      }))
    : dates.map(d => ({ key: d, label: formatDate(d) }));

  const hasContent = rows.length > 0;

  return (
    <ModalPortal>
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content" style={{ maxWidth: '550px', width: '90%', padding: '16px' }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
          <h3 style={{ margin: 0, fontSize: '15px' }}>
            &ldquo;{meal.name.length > 30 ? meal.name.slice(0, 30) + '...' : meal.name}&rdquo; hinzufügen
          </h3>
          <button className="btn-ghost" onClick={onClose} style={{ fontSize: '20px' }}>×</button>
        </div>

        {activePlans.length > 1 && (
          <select
            className="input"
            value={selectedPlanId ?? ''}
            onChange={e => setSelectedPlanId(Number(e.target.value))}
            style={{ width: '100%', marginBottom: '10px', fontSize: '13px' }}
          >
            {activePlans.map(p => (
              <option key={p.id} value={p.id}>{p.name}{p.planType === 'menu' ? ' (Menü)' : ''}</option>
            ))}
          </select>
        )}

        {!hasContent ? (
          <div style={{ textAlign: 'center', color: 'var(--text)', padding: '20px' }}>
            {isMenu ? 'Keine Gänge vorhanden' : 'Kein Plan ausgewählt'}
          </div>
        ) : (
          <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
              <thead>
                <tr>
                  <th style={{ padding: '4px 6px', textAlign: 'left', borderBottom: '2px solid var(--border-light)', color: 'var(--text)', fontWeight: 600, fontSize: '11px' }}>
                    {isMenu ? 'Gang' : 'Datum'}
                  </th>
                  {mealTypes.map(mt => (
                    <th key={mt.key} style={{ padding: '4px 6px', textAlign: 'center', borderBottom: '2px solid var(--border-light)', color: 'var(--text)', fontWeight: 600, fontSize: '11px' }}>{mt.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.key}>
                    <td style={{ padding: '3px 6px', borderBottom: '1px solid var(--border-light)', whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-h)' }}>
                      {row.label}
                    </td>
                    {mealTypes.map(mt => {
                      const slotMeals = getSlotMeals(row.key, mt.key);
                      return (
                        <td
                          key={mt.key}
                          onClick={() => handleSlotClick(row.key, mt.key)}
                          style={{
                            padding: '3px 6px',
                            borderBottom: '1px solid var(--border-light)',
                            borderLeft: '1px solid var(--border-light)',
                            cursor: 'pointer',
                            textAlign: 'center',
                            maxWidth: '120px',
                          }}
                          onMouseEnter={e => (e.currentTarget.style.background = 'var(--accent-bg)')}
                          onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                          title="Klicken zum Hinzufügen"
                        >
                          {slotMeals.length > 0
                            ? slotMeals.map(m => (
                                <div key={m.id} style={{ color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '11px' }}>
                                  {m.name.slice(0, 15)}{m.name.length > 15 ? '…' : ''}
                                </div>
                              ))
                            : <span style={{ color: 'var(--text)', opacity: 0.3 }}>—</span>
                          }
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
    </ModalPortal>
  );
}

export const RecipeManagement: React.FC = () => {
  const { state, ownRecipes, toggleMealStar, deleteMeal, updateMeal, importMeals, duplicateMeal, defaultRecipeSort } = useMealPlan();
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [starFilter, setStarFilter] = useState<'all' | 'starred'>('all');
  // null = follow the user's default sort setting until a sort is picked here.
  const [sortOverride, setSortBy] = useState<SortBy | null>(null);
  const sortBy = sortOverride ?? defaultRecipeSort;
  const [maxPrepTime, setMaxPrepTime] = useState<number | ''>('');
  const [maxTotalTime, setMaxTotalTime] = useState<number | ''>('');
  const [ratingFilter, setRatingFilter] = useState<number | ''>('');
  const [ratingComparator, setRatingComparator] = useState<RatingComparator>('gte');
  const [minProtein, setMinProtein] = useState<number | ''>('');
  const [showNutritionIndicators, setShowNutritionIndicators] = useState(true);
  const [showFilters, setShowFilters] = useState(false);

  const activeFilterCount = (categoryFilter ? 1 : 0) + tagFilter.length
    + (maxPrepTime ? 1 : 0) + (maxTotalTime ? 1 : 0) + (sortBy !== defaultRecipeSort ? 1 : 0)
    + (starFilter !== 'all' ? 1 : 0) + (ratingFilter !== '' ? 1 : 0) + (minProtein !== '' ? 1 : 0);

  const [viewingMeal, setViewingMeal] = useState<Meal | null>(null);
  const [editingMeal, setEditingMeal] = useState<Meal | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [addToPlanMeal, setAddToPlanMeal] = useState<Meal | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const tagValuesByGroup = useMemo(() => buildTagValuesByGroup(state.meals), [state.meals]);

  const filteredMeals = useMemo(() =>
    filterMeals(state.meals, { starFilter, categoryFilter, tagFilter, maxPrepTime, maxTotalTime, searchQuery, ratingFilter, ratingComparator, minProtein }),
    [state.meals, starFilter, categoryFilter, tagFilter, searchQuery, maxPrepTime, maxTotalTime, ratingFilter, ratingComparator, minProtein]
  );

  const sortedMeals = useMemo(() =>
    sortMeals(filteredMeals, sortBy),
    [filteredMeals, sortBy]
  );

  const handleDelete = (meal: Meal) => {
    if (confirm(deleteRecipeQuestion(meal, ownRecipes))) {
      deleteMeal(meal.id);
    }
  };

  const handleSetRating = async (mealId: string, rating: number) => {
    const meal = ownRecipes.find(m => m.id === mealId);
    if (!meal) return;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id: _, ...mealWithoutId } = meal;
    await updateMeal(mealId, { ...mealWithoutId, rating: rating || undefined });
    // Update the viewing meal if it's the same
    if (viewingMeal?.id === mealId) {
      setViewingMeal(prev => prev ? { ...prev, rating: rating || undefined } : null);
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleExportSelected = () => {
    const mealsToExport = state.meals.filter(m => selectedIds.has(m.id));
    if (mealsToExport.length === 0) return;
    const date = new Date().toISOString().slice(0, 10);
    downloadFile(buildExportData(mealsToExport, ownRecipes), `rezepte-export-${date}.essensplaner`);
    setSelectedIds(new Set());
  };

  const handleExportAll = () => {
    if (state.meals.length === 0) return;
    const date = new Date().toISOString().slice(0, 10);
    downloadFile(buildExportData(state.meals, ownRecipes), `rezepte-alle-${date}.essensplaner`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setImporting(true);
      const text = await file.text();
      const data = JSON.parse(text);

      if (!data.recipes || !Array.isArray(data.recipes)) {
        alert('Ungültiges Dateiformat');
        return;
      }

      const result = await importMeals(data.recipes);
      let msg = `${result.imported.length} Rezept${result.imported.length !== 1 ? 'e' : ''} importiert.`;
      if (result.skipped.length > 0) {
        msg += `\n${result.skipped.length} übersprungen (bereits vorhanden): ${result.skipped.join(', ')}`;
      }
      alert(msg);
    } catch (err) {
      alert('Import fehlgeschlagen: ' + (err instanceof Error ? err.message : 'Unbekannter Fehler'));
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Keep viewingMeal in sync with state
  const currentViewingMeal = viewingMeal ? ownRecipes.find(m => m.id === viewingMeal.id) || viewingMeal : null;

  return (
    <div className="recipe-management-container" style={{ padding: '24px 32px', width: '85%', margin: '0 auto' }}>
      {/* Header */}
      <div className="recipe-management-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h2 style={{ margin: 0, color: 'var(--text-h)' }}>Rezepte ({state.meals.length})</h2>
        <div className="recipe-management-actions" style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".essensplaner,.json"
            onChange={handleImportFile}
            style={{ display: 'none' }}
          />
          <button className="btn btn-muted" onClick={() => fileInputRef.current?.click()} disabled={importing}>
            {importing ? 'Importiert...' : 'Importieren'}
          </button>
          <button className="btn btn-muted" onClick={handleExportAll} disabled={state.meals.length === 0}>
            Alle exportieren
          </button>
          <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
            + Neues Rezept
          </button>
        </div>
      </div>

      {/* Selection bar */}
      {selectedIds.size > 0 && (
        <div className="panel" style={{ marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 16px' }}>
          <span style={{ fontWeight: 500, color: 'var(--text-h)' }}>{selectedIds.size} ausgewählt</span>
          <button className="btn btn-accent btn-sm" onClick={handleExportSelected}>
            Exportieren
          </button>
          <button className="btn btn-muted btn-sm" onClick={() => setSelectedIds(new Set())}>
            Auswahl aufheben
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="panel" style={{ marginBottom: '20px' }}>
        <input
          className="input"
          type="text"
          placeholder="Rezept suchen..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          style={{ width: '100%', marginBottom: '10px' }}
        />
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            className="input"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
          >
            {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button
            className="btn-ghost"
            onClick={() => setShowFilters(!showFilters)}
            style={{ fontSize: '13px', padding: '4px 8px', color: 'var(--accent)' }}
          >
            {showFilters ? '▾' : '▸'} Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>
          <button
            className={`pill ${showNutritionIndicators ? 'pill-active' : ''}`}
            onClick={() => setShowNutritionIndicators(!showNutritionIndicators)}
            title="Nährwert-Ampel ein/ausblenden"
            style={{ marginLeft: 'auto' }}
          >
            🚦
          </button>
        </div>

        {showFilters && (
        <div style={{ marginTop: '8px', padding: '10px', background: 'var(--surface-0)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-light)' }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '8px' }}>
            <select className="input" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">Alle Kategorien</option>
              {RECIPE_CATEGORIES.map(cat => (
                <option key={cat.value} value={cat.value}>{cat.label}</option>
              ))}
            </select>
            <select className="input" value={maxPrepTime} onChange={(e) => setMaxPrepTime(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Aktive Zeit</option>
              <option value="15">⏱ ≤ 15 Min.</option>
              <option value="30">⏱ ≤ 30 Min.</option>
              <option value="60">⏱ ≤ 60 Min.</option>
            </select>
            <select className="input" value={maxTotalTime} onChange={(e) => setMaxTotalTime(e.target.value ? Number(e.target.value) : '')}>
              <option value="">Gesamtzeit</option>
              <option value="30">⏱ ≤ 30 Min.</option>
              <option value="60">⏱ ≤ 60 Min.</option>
              <option value="90">⏱ ≤ 90 Min.</option>
            </select>
          </div>

          <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', flexWrap: 'wrap' }}>
            <button className={`pill ${starFilter === 'all' ? 'pill-active' : ''}`} onClick={() => setStarFilter('all')}>Alle</button>
            <button className={`pill ${starFilter === 'starred' ? 'pill-active' : ''}`} onClick={() => setStarFilter('starred')}>⭐ Favoriten</button>
          </div>

          <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', color: 'var(--text)', flexShrink: 0 }}>Bewertung:</span>
            <select className="input" value={ratingComparator} onChange={(e) => setRatingComparator(e.target.value as RatingComparator)} style={{ width: '55px', fontSize: '12px', padding: '4px 4px' }}>
              <option value="gte">≥</option>
              <option value="eq">=</option>
              <option value="lte">≤</option>
            </select>
            <div style={{ display: 'flex', gap: '2px', alignItems: 'center' }}>
              <span onClick={() => setRatingFilter(ratingFilter === 0 ? '' : 0)}
                style={{ cursor: 'pointer', fontSize: '14px', opacity: ratingFilter === 0 ? 1 : 0.3, padding: '0 2px' }} title="Ohne Bewertung">∅</span>
              {[1, 2, 3, 4, 5].map(s => (
                <span key={s} onClick={() => setRatingFilter(ratingFilter === s ? '' : s)}
                  style={{ cursor: 'pointer', fontSize: '18px', opacity: ratingFilter !== '' && s <= ratingFilter ? 1 : 0.3 }}>★</span>
              ))}
            </div>
            <span style={{ fontSize: '13px', color: 'var(--text)', flexShrink: 0, marginLeft: '12px' }}>P≥</span>
            <input className="input" type="number" min="0" placeholder="g" value={minProtein}
              onChange={e => setMinProtein(e.target.value ? Math.max(0, parseInt(e.target.value)) : '')}
              style={{ width: '50px', fontSize: '12px', padding: '4px 6px' }} />
          </div>

        {TAG_GROUPS.map(group => {
          const values = tagValuesByGroup[group.key];
          if (!values || values.size === 0) return null;
          return (
            <div key={group.key} style={{ display: 'flex', gap: '4px', marginTop: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: '12px', color: 'var(--text)', fontWeight: 500, minWidth: '80px' }}>{group.label}:</span>
              {[...values].sort().map(value => {
                const tag = `${group.key}:${value}`;
                return (
                  <button
                    key={tag}
                    className={`pill ${tagFilter.includes(tag) ? 'pill-active' : ''}`}
                    onClick={() => {
                      setTagFilter(prev =>
                        prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
                      );
                    }}
                    style={{ fontSize: '12px', padding: '2px 8px' }}
                  >
                    {value}
                  </button>
                );
              })}
            </div>
          );
        })}
        </div>
        )}
      </div>

      {/* Recipe Grid */}
      {sortedMeals.length === 0 ? (
        <div style={{ textAlign: 'center', color: 'var(--text)', padding: '40px' }}>
          {searchQuery.trim() || categoryFilter || tagFilter.length > 0
            ? 'Keine Rezepte gefunden'
            : starFilter === 'starred'
              ? 'Keine Favoriten vorhanden'
              : 'Noch keine Rezepte vorhanden'}
        </div>
      ) : (
        <div className="recipe-grid">
          {sortedMeals.map(meal => (
            <RecipeCard
              key={meal.id}
              meal={meal}
              onView={() => setViewingMeal(meal)}
              onEdit={() => setEditingMeal(meal)}
              onDelete={() => handleDelete(meal)}
              onDuplicate={() => duplicateMeal(meal.id)}
              onToggleStar={() => toggleMealStar(meal.id)}
              onAddToPlan={() => setAddToPlanMeal(meal)}
              onSetRating={(r) => handleSetRating(meal.id, r)}
              selected={selectedIds.has(meal.id)}
              onToggleSelect={() => toggleSelect(meal.id)}
              hideNutrition={!showNutritionIndicators}
            />
          ))}
        </div>
      )}

      {/* Modals */}
      {currentViewingMeal && !editingMeal && (
        <RecipeDetailModal
          meal={currentViewingMeal}
          onClose={() => setViewingMeal(null)}
          onEdit={() => { setEditingMeal(currentViewingMeal); setViewingMeal(null); }}
          onDuplicate={() => duplicateMeal(currentViewingMeal.id)}
          onToggleStar={() => toggleMealStar(currentViewingMeal.id)}
          onSetRating={(r) => handleSetRating(currentViewingMeal.id, r)}
        />
      )}
      {editingMeal && (
        <EditRecipeModal
          meal={editingMeal}
          onClose={() => setEditingMeal(null)}
        />
      )}
      {showCreate && (
        <CreateRecipeModal onClose={() => setShowCreate(false)} />
      )}
      {addToPlanMeal && (
        <SlotPickerModal meal={addToPlanMeal} onClose={() => setAddToPlanMeal(null)} />
      )}
    </div>
  );
};

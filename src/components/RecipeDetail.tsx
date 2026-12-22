import { useState } from 'react';
import type { MouseEvent } from 'react';
import {
  BicepsFlexed, CalendarPlus, ChevronLeft, Copy, ExternalLink, Eye, EyeOff, ListChecks, MessageSquareText, Pencil,
  RotateCcw, Scale, Share2, Trash2, Utensils, X,
} from 'lucide-react';
import { api } from '../api/client.js';
import { getCategoryLabel } from '../constants/categories';
import { engineUpgradeText, hasOlderEngine, RECIPE_ENGINE_VERSION } from '../constants/recipeEngine';
import { parseTag } from '../constants/tags';
import { useMealPlan } from '../context/MealPlanContext';
import { useIsMobile } from '../hooks/useIsMobile';
import { useTicks } from '../hooks/useTicks';
import type { Ticks } from '../hooks/useTicks';
import { useWakeLock } from '../hooks/useWakeLock';
import type { Meal } from '../types/index.js';
import { personsForDate } from '../utils/dayPersons';
import { formatMinutes, formatValue } from '../utils/displayFormat';
import { canConvertToGrams } from '../utils/ingredientGrams';
import { groupBySection } from '../utils/ingredientSections';
import { planPortionFactor, portionFactorLabel } from '../utils/planPortions';
import { formatPortionWeight, portionWeightTitle } from '../utils/portionWeight';
import { formatIngredientAmount, hasQuantityMarkers } from '../utils/recipeQuantities';
import { showToast } from '../utils/toasts';
import { ActionMenu } from './ActionMenu';
import { HeartButton } from './HeartButton';
import { IngredientGramsPopover } from './IngredientGramsPopover';
import { ModalPortal } from './Modal';
import { NutritionTable } from './NutritionTable';
import { ProteinUpgradeModal } from './ProteinUpgradeModal';
import { QuickMealDialog } from './QuickMealDialog';
import { RatingStars } from './RatingStars';
import { RecipeChat } from './RecipeChat';
import { EditRecipeModal } from './RecipeFormModals';
import { FormattedRecipeText } from './RecipeText';
import { ScoreInfo } from './ScoreInfo';
import { SlotPickerModal } from './SlotPickerModal';
import { Stepper } from './Stepper';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

/** Above this per serving the recipe view asks whether the servings are right (whole cake saved as 1). */
const SERVING_KCAL_CHECK = 1500;

const portions = (n: number) => `${formatValue(n)} ${Math.abs(n - 1) < 0.01 ? 'Portion' : 'Portionen'}`;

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
      <RotateCcw size={14} aria-hidden="true" /> Zurücksetzen
    </button>
  );
}

interface RecipeDetailProps {
  meal: Meal;
  /** Portions of the plan entry (or of the dish linking to this recipe); default: the recipe's own. */
  servings?: number;
  entryId?: number;
  /** Plan date of the entry — the recommended portion scales to that day's person count. */
  entryDate?: string;
  onClose: () => void;
  /** Shared recipe page: read only, with this as the main action. */
  onImport?: () => Promise<void>;
}

/** Recipe detail view; QuickMeals (eaten without recipe) open their own dialog instead. */
export function RecipeDetailModal(props: RecipeDetailProps) {
  if (props.meal.isQuick) return <QuickMealDialog meal={props.meal} onClose={props.onClose} />;
  return <RecipeDetailContent {...props} />;
}

/**
 * Recipe view. Visible: favourite, „In den Plan“, close — everything else is in the ⋯ menu. What
 * the user may do with a recipe is decided here (own recipe or not), callers only say where it
 * was opened from.
 */
function RecipeDetailContent({ meal: openedMeal, servings, entryId, entryDate, onClose, onImport }: RecipeDetailProps) {
  const {
    updateMeal, activePlan, allMealsForActivePlan, defaultServings, updateEntryServings, ownRecipes, setMealQuick, setMealHidden,
    toggleMealStar, duplicateMeal, deleteMealWithUndo,
  } = useMealPlan();
  const readOnly = !!onImport;
  const isMobile = useIsMobile();
  useWakeLock(); // the screen stays on while cooking
  // Live from state: edits, ratings and background estimates show up while the view is open.
  // Lookups go through ownRecipes: a 🥢 wok hidden from the recipe views is still an own recipe.
  const ownMeal = readOnly ? undefined : ownRecipes.find(m => m.id === openedMeal.id);
  const meal = ownMeal ?? openedMeal;
  const isOwnRecipe = !!ownMeal;

  // A variant saved from here (protein upgrade, AI chat) opens on top of this recipe.
  const [openMealId, setOpenMealId] = useState<string | null>(null);
  const openMeal = openMealId ? ownRecipes.find(m => m.id === openMealId) ?? null : null;
  // 🧩 A linked recipe opens scaled to the portions this dish needs. It may be someone else's
  // (shared plan) — then only to read.
  const [openLinked, setOpenLinked] = useState<{ mealId: string; servings: number } | null>(null);
  const linkedMeal = openLinked ? allMealsForActivePlan.find(m => m.id === openLinked.mealId) ?? null : null;
  // 'reparse' = „Auf vN umsteigen“: the form opens with the 🔄 re-parse already running.
  const [editing, setEditing] = useState<'form' | 'reparse' | null>(null);
  const [showSlotPicker, setShowSlotPicker] = useState(false);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [share, setShare] = useState<{ url: string } | null>(null);
  const [copyDone, setCopyDone] = useState(false);

  // Portions shown; null = the recipe's own number (also after that was edited).
  const [shownServings, setShownServings] = useState<number | null>(servings ?? null);
  const displayServings = shownServings ?? meal.defaultServings;
  const baseServings = servings ?? meal.defaultServings;
  const scale = displayServings / meal.defaultServings;
  const isScaled = Math.abs(scale - 1) > 0.01;
  const [dirty, setDirty] = useState(false);
  // Open recipe chat with a conversation — closing the view would throw it away.
  const [chatGuard, setChatGuard] = useState(false);
  const [showSavePrompt, setShowSavePrompt] = useState(false);
  const [importState, setImportState] = useState<'idle' | 'running' | 'done'>('idle');

  const [editingIngredientIndex, setEditingIngredientIndex] = useState<number | null>(null);
  const [ingredientDraft, setIngredientDraft] = useState('');
  const [showFloatingIngredients, setShowFloatingIngredients] = useState(false);
  // ⚖️ Gram popup for a tapped amount: anchored to the tapped element; `interactive` = from the main
  // list, which also offers „Menge ändern“ there.
  const [gramsFor, setGramsFor] = useState<{ index: number; anchor: { current: HTMLElement }; interactive: boolean } | null>(null);
  // Ticks belong to the active plan (per user, kept on the server); a shared recipe page keeps
  // them per session. They go by position: other names or another order start afresh, new amounts
  // keep them; for the steps any change of the text does.
  const tickPlanId = readOnly ? null : activePlan?.id ?? null;
  const ingredientTicks = useTicks('ingredients', meal.id, meal.ingredients.map(i => i.name).join('|'), tickPlanId);
  const stepTicks = useTicks('steps', meal.id, meal.recipeText ?? '', tickPlanId);

  // Planned several times: offer the amounts for cooking all of it at once.
  const planned = (activePlan?.entries || []).filter(e => e.mealId === meal.id && e.enabled);
  const plannedServings = planned.reduce((sum, e) => sum + e.servings, 0);
  const canBatchCook = planned.length >= 2 && plannedServings > baseServings;
  // „Für große Esser“ is part of the entry's portions — say so, or they look like a mistake.
  const planExtra = activePlan?.entries?.find(e => e.id === entryId)?.baseServings !== undefined
    ? portionFactorLabel(planPortionFactor(activePlan)) : '';
  const showsAllPlanned = Math.abs(displayServings - plannedServings) < 0.01;

  const applyServings = (n: number) => {
    if (!Number.isFinite(n) || n <= 0) return;
    setShownServings(n);
    setDirty(true);
  };
  const applyScale = (factor: number) => applyServings(factor * meal.defaultServings);

  const handleClose = () => {
    if (chatGuard && !window.confirm('Rezept schließen? Der Chat mit dem KI-Assistenten geht dabei verloren.')) return;
    if (dirty && entryId != null && Math.abs(displayServings - baseServings) > 0.01) setShowSavePrompt(true);
    else onClose();
  };

  /**
   * Saves only these fields of the own recipe: with the ingredients in the request the server would
   * drop the nutrition and have it estimated again. null clears a field (undefined isn't sent).
   */
  const patchMeal = (patch: { rating?: number | null; comment?: string | null }) => updateMeal(meal.id, patch as Partial<Meal>);
  const saveComment = () => {
    const comment = commentDraft?.trim() ?? '';
    if (commentDraft !== null && comment !== (meal.comment ?? '')) patchMeal({ comment: comment || null });
    setCommentDraft(null);
  };

  const failed = (what: string) => () => showToast({ text: `${what} hat nicht geklappt.` });
  const openShare = () => {
    api.post<{ url: string }>(`/api/meals/${meal.id}/share`).then(setShare).catch(failed('Das Teilen'));
  };
  const handleImport = async () => {
    setImportState('running');
    try { await onImport!(); setImportState('done'); } catch { setImportState('idle'); }
  };

  const planButton = isOwnRecipe && entryId == null && (
    <button type="button" className="btn btn-primary" onClick={() => setShowSlotPicker(true)}><CalendarPlus size={18} aria-hidden /> In den Plan</button>
  );
  const menu = (
    <ActionMenu
      width={270}
      items={[
        isOwnRecipe && { label: 'Bearbeiten', icon: Pencil, onSelect: () => setEditing('form') },
        isOwnRecipe && entryId != null && { label: 'Noch einmal einplanen', icon: CalendarPlus, onSelect: () => setShowSlotPicker(true) },
        isOwnRecipe && {
          label: 'Duplizieren', icon: Copy,
          onSelect: () => { duplicateMeal(meal.id).then(copy => (copy ? showToast({ text: `„${copy.name}“ angelegt` }) : failed('Das Duplizieren')())); },
        },
        !readOnly && { label: 'Teilen', icon: Share2, onSelect: openShare },
        !!meal.recipeUrl && { label: 'Originalrezept öffnen', icon: ExternalLink, href: meal.recipeUrl },
        isOwnRecipe && meal.ingredients.length > 0 && {
          label: 'Protein-Upgrade', icon: BicepsFlexed, separator: true, hint: 'Mehr Protein bei gleichen Kalorien', onSelect: () => setShowUpgrade(true),
        },
        isOwnRecipe && meal.category !== 'wok' && {
          label: 'Als QuickMeal führen', icon: Utensils, hint: 'Für Fertiges ohne Zubereitung',
          onSelect: () => { setMealQuick(meal.id, true).then(onClose, failed('Das Umstellen')); },
        },
        // 🥢 Woks and versions made for one plan (💬 plan chat) start out of the recipe views; one worth
        // keeping can be listed there (a wok also hidden again).
        isOwnRecipe && (meal.category === 'wok' || !!meal.hiddenFromRecipes) && (meal.hiddenFromRecipes
          ? { label: 'In Rezepte übernehmen', icon: Eye, hint: meal.category === 'wok' ? 'Bleibt auch im Wok-Fenster' : 'Gibt es bisher nur in diesem Plan', onSelect: () => { setMealHidden(meal.id, false).catch(failed('Das Umstellen')); } }
          : { label: 'Aus Rezepten ausblenden', icon: EyeOff, hint: 'Nur noch im Wok-Fenster und im Plan', onSelect: () => { setMealHidden(meal.id, true).catch(failed('Das Umstellen')); } }),
        isOwnRecipe && { label: 'Löschen', icon: Trash2, danger: true, separator: true, onSelect: () => { onClose(); deleteMealWithUndo(meal.id); } },
      ]}
    />
  );

  // 🧩 Linked recipes on top of the ingredient list.
  const renderLinkedRecipes = () => !!meal.subRecipes?.length && (
    <ul className="recipe-linked-list">
      {meal.subRecipes.map(link => {
        const linked = allMealsForActivePlan.find(m => m.id === link.mealId);
        const amount = link.servings * scale;
        return (
          <li key={link.mealId}>
            {linked ? (
              <button type="button" onClick={(e) => { e.stopPropagation(); setOpenLinked({ mealId: linked.id, servings: amount }); }}
                title="Verlinktes Rezept öffnen – seine Zutaten zählen bei Einkaufsliste und Nährwerten mit">
                <strong>{portions(amount)}</strong> <span className="recipe-linked-name">{linked.name}</span>
              </button>
            ) : (
              <span><strong>{portions(amount)}</strong> {link.name} <small>({readOnly ? 'eigenes Rezept, kommt beim Importieren mit' : 'Rezept nicht mehr vorhanden'})</small></span>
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
            ? (e: MouseEvent<HTMLElement>) => { e.preventDefault(); /* no tick */ setGramsFor({ index: i, anchor: { current: e.currentTarget }, interactive }); }
            : editable
              ? (e: MouseEvent<HTMLElement>) => { e.preventDefault(); /* no tick */ startEditing(); }
              : undefined;
          return (
            <li key={i}>
              <label className={`recipe-ingredient-row${ingredientTicks.ticked.has(i) ? ' is-done' : ''}`} onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={ingredientTicks.ticked.has(i)} onChange={() => ingredientTicks.toggle(i)} />
                <span>
                  {isTaste
                    ? <>{ing.name} <span className="recipe-ingredient-taste">nach Belieben</span></>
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
                            className="recipe-amount-input"
                          />
                          {' '}{ing.unit} {ing.name}
                        </>
                      : <>
                          <strong
                            onClick={onAmountClick}
                            className={onAmountClick ? 'is-clickable' : undefined}
                            title={convertible
                              ? `In Gramm umrechnen${editable ? ' · Menge ändern' : ''}`
                              : editable ? 'Menge ändern – alle anderen Zutaten passen sich an' : undefined}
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

  const n = meal.nutritionPerServing;
  const hasPassiveTime = !!meal.prepTime && !!meal.totalTime && meal.totalTime > meal.prepTime;
  const about = [getCategoryLabel(meal.category), ...(meal.tags ?? []).map(tag => {
    const parsed = parseTag(tag);
    return parsed?.key === 'schwierigkeit' ? `Schwierigkeit ${parsed.value}` : parsed?.value ?? tag;
  })].filter(Boolean);
  const weight = formatPortionWeight(meal, displayServings);

  return (
    <ModalPortal>
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-content recipe-view" role="dialog" aria-modal="true" aria-label={meal.name} onClick={(e) => e.stopPropagation()}>
        <header className="recipe-view-head">
          {isMobile
            ? <button type="button" className="icon-btn" onClick={handleClose} aria-label="Zurück"><ChevronLeft size={24} aria-hidden /></button>
            : <h2>{meal.name}</h2>}
          <div className="recipe-view-actions">
            {onImport && (
              <button type="button" className="btn btn-primary" disabled={importState !== 'idle'} onClick={handleImport}>
                {importState === 'done' ? 'Importiert' : importState === 'running' ? 'Wird importiert …' : 'In Essensplaner importieren'}
              </button>
            )}
            {isOwnRecipe && <HeartButton active={meal.starred} name={meal.name} onToggle={() => toggleMealStar(meal.id)} />}
            {!isMobile && planButton}
            {menu}
            {!isMobile && <button type="button" className="icon-btn" onClick={handleClose} aria-label="Schließen"><X size={22} aria-hidden /></button>}
          </div>
        </header>

        <div className="recipe-view-body">
          {share && (
            <div className="recipe-share">
              <p>Mit diesem Link kann jeder das Rezept ansehen:</p>
              <div>
                <input className="input" readOnly value={share.url} aria-label="Link zum Rezept" onClick={e => e.currentTarget.select()} />
                <button type="button" className="btn btn-primary" onClick={() => {
                  navigator.clipboard.writeText(share.url).then(() => {
                    setCopyDone(true);
                    window.setTimeout(() => setCopyDone(false), 2000);
                  }, failed('Das Kopieren'));
                }}>{copyDone ? 'Kopiert' : 'Kopieren'}</button>
              </div>
              <button type="button" className="link-btn is-danger" onClick={() => {
                api.delete(`/api/meals/${meal.id}/share`).then(() => { setShare(null); showToast({ text: 'Link widerrufen' }); }, failed('Das Widerrufen'));
              }}>Link widerrufen</button>
              <button type="button" className="link-btn" onClick={() => setShare(null)}>Ausblenden</button>
            </div>
          )}

          <section className={`recipe-view-intro${meal.photoUrl ? ' has-photo' : ''}`}>
            {meal.photoUrl && <img className="recipe-view-photo" src={`${API_URL}${meal.photoUrl}`} alt="" />}
            <div className="recipe-view-facts">
              {isMobile && <h2>{meal.name}</h2>}
              {about.length > 0 && <p className="recipe-view-about">{about.join(' · ')}</p>}
              <div className="recipe-view-figures">
                {n && <span><strong>{Math.round(n.kcal)} kcal</strong>pro Portion</span>}
                {n && <span><strong>{Math.round(n.protein)} g</strong>Protein</span>}
                {n && <ScoreInfo meal={meal} className="recipe-view-score">{(score, color) => <><strong className={color}>{score}</strong>Score</>}</ScoreInfo>}
                {hasPassiveTime && <span><strong>{formatMinutes(meal.prepTime!)}</strong>Arbeitszeit</span>}
                {!!(meal.totalTime || meal.prepTime) && <span><strong>{formatMinutes((meal.totalTime || meal.prepTime)!)}</strong>{hasPassiveTime ? 'insgesamt' : 'Zeit'}</span>}
              </div>
              {(isOwnRecipe || !!meal.rating) && (
                <RatingStars rating={meal.rating} onRate={isOwnRecipe ? r => patchMeal({ rating: r || null }) : undefined} />
              )}
              {commentDraft !== null ? (
                <textarea className="textarea" value={commentDraft} autoFocus rows={3} placeholder="Was willst du dir zum Rezept merken?" aria-label="Kommentar"
                  onChange={e => setCommentDraft(e.target.value)} onBlur={saveComment}
                  onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setCommentDraft(null); } }} />
              ) : meal.comment ? (
                isOwnRecipe
                  ? <button type="button" className="recipe-view-comment" title="Kommentar ändern" onClick={() => setCommentDraft(meal.comment ?? '')}>{meal.comment}</button>
                  : <p className="recipe-view-comment">{meal.comment}</p>
              ) : isOwnRecipe && (
                <button type="button" className="link-btn" onClick={() => setCommentDraft('')}><MessageSquareText size={16} aria-hidden /> Kommentar hinzufügen</button>
              )}
              {isMobile && planButton}
            </div>
          </section>

          {isOwnRecipe && hasOlderEngine(meal) && (
            <div className="recipe-notice">
              <span title="Version der Rezept-Engine (Prompts, Regeln, Modell), mit der das Rezept erstellt wurde">
                Verarbeitet mit Engine v{meal.engineVersion} – die aktuelle (v{RECIPE_ENGINE_VERSION}) {engineUpgradeText(meal.engineVersion ?? 1)}.
              </span>
              <button type="button" className="link-btn" onClick={() => setEditing('reparse')}>Auf v{RECIPE_ENGINE_VERSION} umsteigen</button>
            </div>
          )}
          {/* A cake, a jar of jam or a tray of Lebkuchen saved as „1 Portion“: per-serving values for the whole batch. */}
          {isOwnRecipe && (n?.kcal ?? 0) > SERVING_KCAL_CHECK && (
            <div className="recipe-notice is-check">
              <span>
                Eine Portion hätte laut Schätzung rund {formatValue(Math.round(n!.kcal / 10) * 10)} kcal – stimmt die Portionenzahl ({formatValue(meal.defaultServings)})?
                {' '}Bei Kuchen, Gebäck oder Marmelade besser Stücke oder übliche Portionen eintragen.
              </span>
              <button type="button" className="link-btn" onClick={() => setEditing('form')}>Portionen ändern</button>
            </div>
          )}

          <div className={`recipe-detail-grid${meal.recipeText ? ' has-steps' : ''}`}>
            <section className="recipe-detail-ingredients">
              <div className="recipe-list-head">
                <h3>Zutaten</h3>
                <TicksReset ticks={ingredientTicks} what="Zutaten" />
              </div>
              <div className="recipe-servings">
                <Stepper value={displayServings} onChange={applyServings} unit={Math.abs(displayServings - 1) < 0.01 ? 'Portion' : 'Portionen'} label="Portionen" />
                {weight && <span className="recipe-servings-weight" title={portionWeightTitle(meal, displayServings)}><Scale size={15} aria-hidden /> {Math.abs(displayServings - 1) < 0.01 ? weight : `zusammen ${weight}`}</span>}
                {planExtra && <span className="recipe-servings-extra">inklusive {planExtra.slice(1)} für große Esser</span>}
                {canBatchCook && (
                  <button type="button" className="link-btn" onClick={() => setShownServings(showsAllPlanned ? baseServings : plannedServings)}>
                    {showsAllPlanned ? `Nur ${portions(baseServings)} anzeigen` : `Vorkochen: alle ${portions(plannedServings)} aus dem Plan`}
                  </button>
                )}
              </div>
              {renderLinkedRecipes()}
              {renderIngredientGroups(true)}
            </section>
            {meal.recipeText && (
              <section className="recipe-detail-steps">
                {/* Phone (one column): the list above scrolls away — this pill stays at the top while cooking. */}
                <div className="recipe-floating-ingredients">
                  <button
                    type="button"
                    className="recipe-floating-ingredients-toggle"
                    aria-expanded={showFloatingIngredients}
                    onClick={() => setShowFloatingIngredients(v => !v)}
                  >
                    <ListChecks size={16} aria-hidden /> Zutaten
                  </button>
                  {showFloatingIngredients && (
                    <div className="recipe-floating-ingredients-panel" onClick={() => setShowFloatingIngredients(false)}>
                      {renderLinkedRecipes()}
                      {renderIngredientGroups(false)}
                    </div>
                  )}
                </div>
                <div className="recipe-list-head">
                  <h3>Zubereitung</h3>
                  <TicksReset ticks={stepTicks} what="Schritte" />
                </div>
                {isScaled && (
                  <p className="recipe-scale-hint">
                    {hasQuantityMarkers(meal.recipeText)
                      ? `Mengen im Text sind auf ${portions(displayServings)} umgerechnet. Gefäße und Garzeiten gelten für ${formatValue(meal.defaultServings)}.`
                      : `Mengen im Text gelten für ${portions(meal.defaultServings)}.`}
                  </p>
                )}
                <FormattedRecipeText text={meal.recipeText} scale={scale} ingredients={meal.ingredients} recipe={meal} ticks={stepTicks} />
              </section>
            )}
          </div>

          <NutritionTable
            meal={meal}
            date={entryDate}
            onApplyRecommendation={(M) => {
              const planPersons = entryDate
                ? personsForDate(activePlan, entryDate, defaultServings)
                : (activePlan?.defaultServings ?? defaultServings ?? baseServings);
              applyServings(M * planPersons);
            }}
          />

          <RecipeChat meal={meal} canEdit={isOwnRecipe} onOpenMeal={setOpenMealId} onGuardChange={setChatGuard} />
        </div>
      </div>

      {gramsFor && meal.ingredients[gramsFor.index] && (() => {
        const ing = meal.ingredients[gramsFor.index];
        return (
          <IngredientGramsPopover
            anchorRef={gramsFor.anchor}
            ingredient={ing}
            scale={scale}
            amountLabel={formatIngredientAmount(ing.amount, ing.amountMax, ing.unit, scale)}
            onEdit={gramsFor.interactive ? () => {
              setIngredientDraft(String(Number((ing.amount * scale).toFixed(1))));
              setEditingIngredientIndex(gramsFor.index);
              setGramsFor(null);
            } : undefined}
            onClose={() => setGramsFor(null)}
          />
        );
      })()}
    </div>

    {showSavePrompt && (
      <div className="modal-backdrop is-centered">
        <div className="modal-content small-dialog" role="alertdialog" aria-modal="true" aria-label="Menge übernehmen">
          <h2>Menge in den Plan übernehmen?</h2>
          <p>{portions(displayServings)} statt {formatValue(baseServings)}.</p>
          <div className="small-dialog-actions">
            <button type="button" className="btn btn-outline" onClick={onClose}>Verwerfen</button>
            <button type="button" className="btn btn-primary" autoFocus onClick={() => {
              if (entryId != null) updateEntryServings(entryId, Number(displayServings.toFixed(2)));
              onClose();
            }}>Übernehmen</button>
          </div>
        </div>
      </div>
    )}
    {showUpgrade && <ProteinUpgradeModal meal={meal} onClose={() => setShowUpgrade(false)} onOpenMeal={setOpenMealId} />}
    {showSlotPicker && <SlotPickerModal meal={meal} onClose={() => setShowSlotPicker(false)} />}
    {openMeal && <RecipeDetailModal meal={openMeal} onClose={() => setOpenMealId(null)} />}
    {openLinked && linkedMeal && <RecipeDetailModal key={linkedMeal.id} meal={linkedMeal} servings={openLinked.servings} onClose={() => setOpenLinked(null)} />}
    {editing && <EditRecipeModal meal={meal} autoReparse={editing === 'reparse'} onClose={() => setEditing(null)} />}
    </ModalPortal>
  );
}

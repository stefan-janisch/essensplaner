import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { useMealPlan } from '../context/MealPlanContext';
import { EXTRA_UNITS } from '../constants/extraUnits';
import { useIngredientSuggestions } from '../hooks/useIngredientSuggestions';
import type { Meal, MealPlanEntry, MealType } from '../types/index.js';
import { personsForDate } from '../utils/dayPersons';
import { formatValue } from '../utils/displayFormat';
import { formatPlannedAmount, formatScaledAmount, parseAmountInput, plannedAmount, servingsForAmount, toIngredientAmount } from '../utils/planIngredient';
import { mealPortionFactor, portionFactorLabel } from '../utils/planPortions';
import { ModalPortal } from './Modal';

const SLOT_LABELS: Partial<Record<MealType, string>> = {
  breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snacks: 'Snacks',
};

/**
 * A single ingredient for a meal of the plan („Semmelknödel, 6 Stück“): goes on the shopping list
 * and counts for the day. With `planned` it changes an ingredient that is in the plan already.
 * The amount is the plain one; what „Für große Esser“ makes of it is said below the field.
 */
export function PlanIngredientDialog({ date, mealType, planned, onClose, onSaved }: {
  date: string;
  mealType: MealType;
  planned?: { entry: MealPlanEntry; meal: Meal };
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { activePlan, defaultServings, ownRecipes, quickMeals, savePlanIngredient, estimateNutrition, estimatingMealIds } = useMealPlan();
  const start = planned && plannedAmount(planned.meal, planned.entry.baseServings ?? planned.entry.servings);
  const [name, setName] = useState(planned?.meal.name ?? '');
  const [amount, setAmount] = useState(start ? String(start.amount).replace('.', ',') : '');
  const [unit, setUnit] = useState(start?.unit ?? EXTRA_UNITS[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const listId = useId();
  const suggestions = useIngredientSuggestions([...quickMeals.filter(m => m.isIngredient), ...ownRecipes], false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const persons = personsForDate(activePlan, date, defaultServings);
  const value = parseAmountInput(amount);
  const factor = mealPortionFactor(activePlan, mealType, { isQuick: true, isIngredient: true });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    if (value === null) { setError('Bitte gib die Menge als Zahl ein, z. B. 6 oder 1,5.'); return; }
    setSaving(true);
    setError('');
    try {
      await savePlanIngredient(date, mealType, { name: name.trim(), amount: value, unit }, planned?.entry);
      (onSaved ?? onClose)();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Die Zutat konnte nicht gespeichert werden.');
      setSaving(false);
    }
  };

  const title = planned ? 'Zutat ändern' : 'Zutat hinzufügen';
  const nutrition = planned?.meal.nutritionPerServing;
  // The nutrition follows the amount typed in, rounded as in scalePlan; another unit is another
  // product with its own values.
  const typed = value === null ? null : toIngredientAmount(value, unit);
  const eaten = planned && (typed?.unit === start?.unit && typed
    ? Number((servingsForAmount(planned.meal, typed.amount) * factor).toFixed(factor === 1 ? 4 : 2)) : planned.entry.servings);
  const estimating = !!planned && estimatingMealIds.has(planned.meal.id);
  const own = !!planned && quickMeals.some(m => m.id === planned.meal.id);

  return (
    <ModalPortal>
      <div className="modal-backdrop is-centered" onClick={onClose}>
        <form className="modal-content small-dialog plan-ingredient-dialog" role="dialog" aria-modal="true" aria-label={title}
          onSubmit={submit} onClick={e => e.stopPropagation()}>
          <h2>
            {title}
            {isDay && <small>{SLOT_LABELS[mealType] ?? 'Mahlzeit'}, {format(parseISO(date), 'EEEE, d. MMMM', { locale: de })}</small>}
          </h2>
          <label>
            <span>Zutat</span>
            <input className="input" type="text" autoFocus={!planned} required maxLength={200} list={listId} autoComplete="off"
              placeholder="z. B. Semmelknödel" value={name} onChange={e => setName(e.target.value)} />
          </label>
          <datalist id={listId}>{suggestions.map(s => <option key={s} value={s} />)}</datalist>
          <div className="plan-ingredient-amount">
            <label>
              <span>{persons === 1 ? 'Menge' : `Menge für ${persons} Personen`}</span>
              <input className="input" type="text" inputMode="decimal" autoFocus={!!planned} placeholder="1" value={amount}
                onChange={e => { setAmount(e.target.value); setError(''); }} onFocus={e => e.target.select()} />
            </label>
            <label>
              <span>Einheit</span>
              <select className="input" value={unit} onChange={e => setUnit(e.target.value)}>
                {EXTRA_UNITS.map(u => <option key={u}>{u}</option>)}
              </select>
            </label>
          </div>
          {factor > 1 && value !== null && (
            <p className="plan-ingredient-note" aria-live="polite">
              {portionFactorLabel(factor)} für große Esser: <strong>{formatScaledAmount(value, unit, factor)}</strong> im Plan.
            </p>
          )}
          <p className="plan-ingredient-note" aria-live="polite">
            {!planned ? 'Kommt auf die Einkaufsliste. Die Nährwerte werden geschätzt und zählen beim Tag mit.'
              : nutrition && eaten ? `${formatPlannedAmount(planned.meal, eaten)}: ${formatValue(nutrition.kcal * eaten)} kcal, ${formatValue(nutrition.protein * eaten)} g Protein (geschätzt)`
              : estimating ? 'Die Nährwerte werden gerade geschätzt.'
              : <>Noch ohne Nährwerte.{own && <> <button type="button" className="link-btn" onClick={() => { estimateNutrition(planned.meal.id).catch(() => setError('Die Nährwerte konnten nicht geschätzt werden.')); }}>Jetzt schätzen</button></>}</>}
          </p>
          {error && <p className="plan-ingredient-error" role="alert">{error}</p>}
          <div className="small-dialog-actions">
            <button type="button" className="btn btn-outline" onClick={onClose}>Abbrechen</button>
            <button type="submit" className="btn btn-primary" disabled={!name.trim() || saving}>{planned ? 'Speichern' : 'Hinzufügen'}</button>
          </div>
        </form>
      </div>
    </ModalPortal>
  );
}

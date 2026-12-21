import { useEffect, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import { X } from 'lucide-react';
import { useMealPlan } from '../context/MealPlanContext';
import type { Meal, MealType } from '../types/index.js';
import { planDates } from '../utils/planDates';
import { showToast } from '../utils/toasts';
import { ModalPortal } from './Modal';

const WEEK_SLOTS: { key: MealType; label: string }[] = [
  { key: 'breakfast', label: 'Frühstück' },
  { key: 'lunch', label: 'Mittag' },
  { key: 'dinner', label: 'Abend' },
  { key: 'snacks', label: 'Snacks' },
];
const MENU_SLOTS: { key: MealType; label: string }[] = [
  { key: 'food', label: 'Essen' },
  { key: 'drinks', label: 'Getränke' },
];

/** „In den Plan“: pick the plan and the slot for a recipe. */
export function SlotPickerModal({ meal, onClose }: { meal: Meal; onClose: () => void }) {
  const { activePlan, allMealsForActivePlan, addMealToSlot, state, selectPlan } = useMealPlan();
  const plans = state.plans.filter(p => !p.archived);
  const [planId, setPlanId] = useState<number | null>(activePlan && !activePlan.archived ? activePlan.id : plans[0]?.id ?? null);

  // The slots are filled in the active plan, whose entries are also the ones loaded.
  useEffect(() => {
    if (planId && planId !== activePlan?.id) selectPlan(planId);
  }, [planId]); // eslint-disable-line react-hooks/exhaustive-deps

  const plan = state.plans.find(p => p.id === planId);
  const isMenu = plan?.planType === 'menu';
  const slots = isMenu ? MENU_SLOTS : WEEK_SLOTS;
  const rows = isMenu
    ? [...(plan?.courses || [])].sort((a, b) => a.sortOrder - b.sortOrder).map(c => ({ key: `course_${c.id}`, label: c.label || `Gang ${c.sortOrder + 1}` }))
    : planDates(plan).map(d => ({ key: d, label: format(parseISO(d), 'EEEEEE dd.MM.', { locale: de }) }));
  const namesIn = (date: string, mealType: MealType) => (plan?.entries || [])
    .filter(e => e.date === date && e.mealType === mealType)
    .flatMap(e => allMealsForActivePlan.find(m => m.id === e.mealId)?.name ?? []);

  const pick = (row: { key: string; label: string }, slot: { key: MealType; label: string }) => {
    addMealToSlot(row.key, slot.key, meal.id);
    showToast({ text: `„${meal.name}“ ist im Plan`, detail: `${row.label}, ${slot.label}` });
    onClose();
  };

  return (
    <ModalPortal>
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal-content slot-picker" role="dialog" aria-modal="true" aria-label="In den Plan" onClick={e => e.stopPropagation()}>
          <header>
            <h2>In den Plan<small>{meal.name}</small></h2>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Schließen"><X size={20} aria-hidden /></button>
          </header>
          {plans.length > 1 && (
            <select className="input" value={planId ?? ''} onChange={e => setPlanId(Number(e.target.value))} aria-label="Plan">
              {plans.map(p => <option key={p.id} value={p.id}>{p.name}{p.planType === 'menu' ? ' (Menü)' : ''}</option>)}
            </select>
          )}
          {rows.length === 0 ? (
            <p className="empty-hint">{plan ? 'Dieser Plan hat noch keine Tage oder Gänge.' : 'Lege zuerst einen Plan an.'}</p>
          ) : (
            <div className="slot-picker-scroll">
              <table>
                <thead><tr><th scope="col">{isMenu ? 'Gang' : 'Tag'}</th>{slots.map(s => <th key={s.key} scope="col">{s.label}</th>)}</tr></thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.key}>
                      <th scope="row">{row.label}</th>
                      {slots.map(slot => {
                        const names = namesIn(row.key, slot.key);
                        return (
                          <td key={slot.key}>
                            <button type="button" onClick={() => pick(row, slot)} title={names.join(', ') || undefined}
                              aria-label={`${row.label}, ${slot.label}${names.length > 0 ? `: schon geplant ${names.join(', ')}` : ''}`}>
                              {names.length > 0 ? names.map((n, i) => <span key={i}>{n}</span>) : <i aria-hidden>+</i>}
                            </button>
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

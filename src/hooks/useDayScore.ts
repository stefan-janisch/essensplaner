import { useMemo } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import { calculateDayScore } from '../utils/dayScore';
import { useDayState, useScoringInputs } from './usePlanScore';
import { openMeals } from '../utils/dayStatus';

/**
 * One day of the active plan: its score (null without nutrition data), the targets it is scored
 * against, whether it is empty, still open or finished (utils/dayStatus.ts), and „Tag abschließen“
 * (`finish`): the open meals are marked „fällt aus“.
 */
export function useDayScore(date: string) {
  const { activePlan, toggleSlotDisabled } = useMealPlan();
  const { targetsFor, microRefs, mealsById, personsFor } = useScoringInputs(activePlan);

  const entries = activePlan?.entries;
  const stateOf = useDayState(activePlan);
  const targets = useMemo(() => targetsFor(date), [targetsFor, date]);
  const result = useMemo(
    () => calculateDayScore(date, entries || [], mealsById, targets, microRefs, personsFor(date)),
    [date, entries, mealsById, targets, microRefs, personsFor],
  );
  const state = stateOf(date, result?.day.components.find(c => c.key === 'kcal')?.percent ?? null);
  const finish = () => openMeals(date, entries || [], activePlan?.disabledSlots || []).forEach(m => toggleSlotDisabled(date, m));
  return { result, targets, state, finish };
}

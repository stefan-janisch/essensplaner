import { useMemo } from 'react';
import { useMealPlan } from '../context/MealPlanContext';
import { prepHintsByDate } from '../utils/planAhead';
import type { PrepHint } from '../utils/planAhead';
import { useScoringInputs } from './usePlanScore';

/** Vorab reminders of the active weekly plan, by the day they are due. */
export function usePrepHints(): Map<string, PrepHint[]> {
  const { activePlan } = useMealPlan();
  const { mealsById } = useScoringInputs(activePlan);
  return useMemo(
    () => (activePlan?.entries && activePlan.planType !== 'menu'
      ? prepHintsByDate(activePlan.entries, mealsById, activePlan.startDate)
      : new Map()),
    [activePlan, mealsById],
  );
}

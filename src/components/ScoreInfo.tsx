import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Meal } from '../types/index.js';
import type { NutritionInfo } from '../types/index.js';
import { useMealPlan } from '../context/MealPlanContext';
import { calculateOptimalMultiplier, getNutrientStatuses, getPerMealTargets, MORE_IS_BETTER, NUTRITION_KEYS } from '../utils/nutritionColors';
import type { NutrientStatus } from '../utils/nutritionColors';
import { computeNutritionScore, computeProteinDensity, formatProteinDensity, getScoreColor } from '../utils/nutritionScore';
import { DayPopover } from './DayPopover';

const FULL_LABELS: Record<keyof NutritionInfo, string> = {
  kcal: 'Kalorien',
  protein: 'Protein',
  carbs: 'Kohlenhydrate',
  fat: 'Fett',
  fiber: 'Ballaststoffe',
  sugar: 'Zugesetzter Zucker',
};

/** Words for a traffic light: the colour alone doesn't say in which direction it is off. */
function verdict(s: NutrientStatus): string {
  if (s.color === 'green') return 'passt';
  const tooLittle = MORE_IS_BETTER.has(s.key) || (s.key !== 'sugar' && s.percent < 100);
  if (tooLittle) return s.color === 'red' ? 'zu wenig' : 'etwas wenig';
  return s.color === 'red' ? 'zu viel' : 'etwas viel';
}

/**
 * The nutrition score of a recipe as a button; it opens what the number means and how the recipe
 * compares with the user's goal for one meal (at the portion size that fits best).
 */
export function ScoreInfo({ meal, className = 'score-btn', children }: {
  meal: Meal;
  className?: string;
  /** Content of the button; default „Score 63“. */
  children?: (score: number, colorClass: string) => ReactNode;
}) {
  const { todayTargets, mealsPerDay } = useMealPlan();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const n = meal.nutritionPerServing;
  const score = computeNutritionScore(n);
  if (!n || score === null) return null;

  const colorClass = `day-score-text-${getScoreColor(score)}`;
  const density = computeProteinDensity(n);

  const comparison = () => {
    const perMeal = getPerMealTargets(todayTargets, mealsPerDay);
    const factor = calculateOptimalMultiplier(n, perMeal);
    const scaled = Object.fromEntries(NUTRITION_KEYS.map(k => [k, Math.round(n[k] * factor)])) as unknown as NutritionInfo;
    return getNutrientStatuses(scaled, { ...todayTargets, ...perMeal });
  };

  return (
    <>
      <button ref={buttonRef} type="button" className={className} aria-haspopup="dialog" aria-expanded={open}
        title="Was der Score bedeutet"
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}>
        {children ? children(score, colorClass) : <>Score <strong className={colorClass}>{score}</strong></>}
      </button>
      {open && (
        <DayPopover anchorRef={buttonRef} onClose={() => setOpen(false)} label="Nährwert-Score" width={310} estimatedHeight={380} className="score-popover">
          <p className="score-popover-head"><strong className={colorClass}>{score}</strong> von 100 Punkten</p>
          <p>
            Der Score sagt, wie viel Gutes in den Kalorien steckt. Ab 70 ist er grün.
            {density !== null && <> Protein: {formatProteinDensity(density)} g je 100 kcal.</>}
          </p>
          <h4>Verglichen mit deinem Ziel</h4>
          <ul>
            {comparison().map(s => (
              <li key={s.key}>
                <span className={`score-dot is-${s.color}`} aria-hidden />
                <span>{FULL_LABELS[s.key]}</span>
                <span className="score-verdict">{verdict(s)}</span>
              </li>
            ))}
          </ul>
        </DayPopover>
      )}
    </>
  );
}

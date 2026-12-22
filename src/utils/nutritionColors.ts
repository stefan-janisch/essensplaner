import type { NutritionInfo, NutritionTargets } from '../types/index.js';

export type NutrientColor = 'green' | 'yellow' | 'red';

/** Bars, dots, borders. As text they are too light: COLOR_TEXT. */
export const COLOR_MARK: Record<NutrientColor | 'gray', string> = {
  green: 'var(--mark-good)',
  yellow: 'var(--mark-mid)',
  red: 'var(--mark-bad)',
  gray: 'var(--mark-open)',
};

/** The same scale for numbers and words (≥ 4.5:1 on every surface, light and dark). */
export const COLOR_TEXT: Record<NutrientColor, string> = {
  green: 'var(--score-text-green)',
  yellow: 'var(--score-text-yellow)',
  red: 'var(--score-text-red)',
};

/**
 * Tint for a recipe by its score, without steps: red up to 30, amber at 55, green from 80. Only for
 * backgrounds and glows (`--tone` on recipe cards and rows); the number itself keeps COLOR_TEXT.
 */
export function scoreTone(score: number): string {
  const share = (from: number) => Math.round(Math.min(1, Math.max(0, (score - from) / 25)) * 100);
  return score < 55
    ? `color-mix(in oklch, var(--mark-mid) ${share(30)}%, var(--mark-bad))`
    : `color-mix(in oklch, var(--mark-good) ${share(55)}%, var(--mark-mid))`;
}

export const MACRO_COLORS = { protein: 'var(--macro-protein)', carbs: 'var(--macro-carbs)', fat: 'var(--macro-fat)' } as const;

export const NUTRITION_KEYS: (keyof NutritionInfo)[] = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'sugar'];

export const NUTRITION_LABELS: Record<keyof NutritionInfo, string> = {
  kcal: 'Kalorien',
  protein: 'Protein',
  carbs: 'Kohlenh.',
  fat: 'Fett',
  fiber: 'Ballast.',
  sugar: 'Zug. Zucker',
};

export const MORE_IS_BETTER = new Set<keyof NutritionInfo>(['protein', 'fiber']);
export const LESS_IS_BETTER = new Set<keyof NutritionInfo>(['sugar']);

export function getNutrientColor(percent: number, key: keyof NutritionInfo): NutrientColor {
  if (MORE_IS_BETTER.has(key)) {
    if (percent < 50) return 'red';
    if (percent < 80) return 'yellow';
    return 'green';
  }
  if (LESS_IS_BETTER.has(key)) {
    if (percent <= 80) return 'green';
    if (percent <= 100) return 'yellow';
    return 'red';
  }
  if (percent < 50 || percent > 150) return 'red';
  if (percent < 80 || percent > 120) return 'yellow';
  return 'green';
}

/**
 * Calories against a DAY target, which already contains the goal (deficit/surplus): beyond
 * +10 % the planned deficit is largely gone, so over is judged stricter than under. Matches the
 * day score, which starts deducting at 110 %.
 */
export function getKcalColor(percent: number): NutrientColor {
  if (percent > 115 || percent < 80) return 'red';
  if (percent > 110 || percent < 90) return 'yellow';
  return 'green';
}

export type NutrientStatus = {
  key: keyof NutritionInfo;
  label: string;
  actual: number;
  target: number;
  percent: number;
  color: NutrientColor;
};

export function getNutrientStatuses(actual: NutritionInfo, targets: NutritionTargets): NutrientStatus[] {
  return NUTRITION_KEYS.map(key => {
    const target = targets[key] || 1;
    const percent = Math.round((actual[key] / target) * 100);
    return {
      key,
      label: NUTRITION_LABELS[key],
      actual: actual[key],
      target,
      percent,
      color: getNutrientColor(percent, key),
    };
  });
}

export function getPerMealTargets(targets: NutritionTargets, mealsPerDay: number): NutritionInfo {
  const mpd = mealsPerDay || 3;
  return {
    kcal: Math.round(targets.kcal / mpd),
    protein: Math.round(targets.protein / mpd),
    carbs: Math.round(targets.carbs / mpd),
    fat: Math.round(targets.fat / mpd),
    fiber: Math.round(targets.fiber / mpd),
    sugar: Math.round((targets.sugar ?? 25) / mpd),
  };
}

export function calculateOptimalMultiplier(nutrition: NutritionInfo, perMealTargets: NutritionInfo): number {
  const ratios = NUTRITION_KEYS.map(key => {
    const t = perMealTargets[key];
    if (t <= 0) return 0;
    const r = nutrition[key] / t;
    if (MORE_IS_BETTER.has(key)) return r >= 1 ? 0 : r;   // already satisfied → exclude
    if (LESS_IS_BETTER.has(key)) return r <= 1 ? 0 : r;   // already satisfied → exclude
    return r;
  }).filter(r => r > 0);
  if (ratios.length === 0) return 1;
  const sumR = ratios.reduce((a, r) => a + r, 0);
  const sumR2 = ratios.reduce((a, r) => a + r * r, 0);
  return sumR2 > 0 ? sumR / sumR2 : 1;
}

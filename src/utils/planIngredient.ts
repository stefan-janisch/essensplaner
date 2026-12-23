import type { Meal, MealPlan, MealPlanEntry, MealType } from '../types/index.js';
import { formatIngredientAmount, parseQuantity } from './recipeQuantities';

/**
 * Single ingredients planned with a meal („6 Stück Semmelknödel“ beside the roast). The stored meal
 * (`isIngredient`) stands for a fixed base amount — 1 Stück, 1 Packung, 100 g — as one serving
 * (server/planIngredients.js); the plan entry's `servings` say how many of them. These helpers turn
 * servings into the amount shown and back. Checks: scripts/test-shopping-list.js.
 */

const round = (n: number, digits: number) => Number(n.toFixed(digits));

/** kg and l are stored as g and ml. */
export function toIngredientAmount(amount: number, unit: string): { amount: number; unit: string } {
  if (unit === 'kg') return { amount: amount * 1000, unit: 'g' };
  if (unit === 'l') return { amount: amount * 1000, unit: 'ml' };
  return { amount, unit };
}

const baseOf = (meal: Meal) => ({ amount: meal.ingredients[0]?.amount || 1, unit: meal.ingredients[0]?.unit || 'Stück' });

/** 5 servings of 100 g → 500 g. */
export function plannedAmount(meal: Meal, servings: number): { amount: number; unit: string } {
  const base = baseOf(meal);
  return { amount: round(base.amount * servings, 2), unit: base.unit };
}

/** 500 g of a 100 g base → 5 servings. */
export function servingsForAmount(meal: Meal, amount: number): number {
  return round(amount / baseOf(meal).amount, 4);
}

/** „6 Stück“, „500 g“, „1,25 kg“, „2 Packungen“ — as entered, without kitchen rounding. */
export const formatPlannedAmount = (meal: Meal, servings: number): string => amountText(plannedAmount(meal, servings));

/**
 * What the plan will show for an amount typed in, with „Für große Esser“ on top (6 Stück at +25 % →
 * „7½ Stück“). Rounded like the entry's portions in scalePlan: whole g/ml, hundredths of a piece.
 */
export function formatScaledAmount(amount: number, unit: string, factor: number): string {
  const item = toIngredientAmount(amount, unit);
  const base = item.unit === 'g' || item.unit === 'ml' ? 100 : 1;
  const servings = round(round(item.amount / base, 4) * factor, 2);
  return amountText({ amount: round(servings * base, 2), unit: item.unit });
}

function amountText({ amount, unit }: { amount: number; unit: string }): string {
  if (unit === 'g' && amount >= 1000) return formatIngredientAmount(amount / 1000, null, 'kg');
  if (unit === 'ml' && amount >= 1000) return formatIngredientAmount(amount / 1000, null, 'l');
  return formatIngredientAmount(amount, null, unit);
}

/** What is planned for a slot: the recipes first, then the single ingredients that go with them. */
export function slotEntries(plan: Pick<MealPlan, 'entries'> | null, meals: Meal[], date: string, mealType: MealType): { entry: MealPlanEntry; meal: Meal }[] {
  const planned = (plan?.entries || [])
    .filter(e => e.date === date && e.mealType === mealType)
    .flatMap(entry => {
      const meal = meals.find(m => m.id === entry.mealId);
      return meal ? [{ entry, meal }] : [];
    });
  return [...planned.filter(p => !p.meal.isIngredient), ...planned.filter(p => p.meal.isIngredient)];
}

/** The amount field: „6“, „1,5“, „½“; empty = 1. null = not an amount. */
export function parseAmountInput(text: string): number | null {
  if (!text.trim()) return 1;
  if (!/^[\d\s.,/½¼¾⅓⅔⅛]+$/.test(text)) return null;
  const n = parseQuantity(text);
  return Number.isFinite(n) && n > 0 && n <= 100_000 ? round(n, 2) : null;
}

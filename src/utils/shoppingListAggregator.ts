import type { Ingredient, Meal, MealPlanEntry, ExtraItem } from '../types/index.js';
import { toAustrianName } from './austrianTerms';
import { mealLookup, recipeParts } from './subRecipes';
import { formatQuantity, roundMetric } from './recipeQuantities';

/**
 * The shopping list of a plan: shopping ingredients of every enabled entry (linked recipes
 * included) plus the extras, one line per product. Pure functions — the unit merge over
 * /api/convert-units lives in ShoppingList.tsx. Checks: scripts/test-shopping-list.js.
 */

export interface IngredientSource {
  mealName: string;
  mealId: string;
  amount: number;
  unit: string;
}

export interface AggregatedIngredient {
  /** Grouping key (shoppingNameKey): React key, exclusions. */
  key: string;
  /** Spelling shown: the most frequent one of the line, in Austrian kitchen language. */
  name: string;
  /** Summed amounts per unit (g, ml, Stück …) — „nach Belieben“ is never summed, see toTaste. */
  amounts: { amount: number; unit: string }[];
  /** At least one recipe wants it „nach Belieben“ (unit NB). */
  toTaste: boolean;
  /** Every spelling as stored in the recipes and extras: the ✏️ rename changes all of them. */
  rawNames: string[];
  sources: IngredientSource[];
}

// Plural and inflection endings: Zitrone/Zitronen, Zwiebel/Zwiebeln, rote/roten. Short words (Ei) stay.
const stem = (word: string) => (word.length > 3 ? word.replace(/(?:en|n|e)$/u, '') : word);

/**
 * Grouping key of a shopping line. Spellings of one product meet here: German and Austrian
 * („Sahne“ = „Schlagobers“, see austrianTerms.ts), case, brackets and commas („Majoran
 * (getrocknet)“ = „Majoran, getrocknet“ = „Majoran getrocknet“), word order („frische
 * Petersilie“ = „Petersilie frisch“) and singular/plural („Zitrone“ = „Zitronen“). Qualifiers
 * stay: „Thymian frisch“ and „Thymian getrocknet“ are two lines. A key, not a name to show.
 */
export function shoppingNameKey(name: string): string {
  return toAustrianName(name)
    .toLowerCase()
    .replace(/[(),;:]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(stem)
    .sort()
    .join(' ');
}

// Units as the server stores shopping lists today (server/utils/ingredientUnits.js,
// normalizeShoppingItem — keep in step). Older lists still say „Stk“, „kg“, „L“, „EL“ or
// „Zweige“, and recipes without a shopping list fall back to their kitchen units.
const SAME_UNIT = new Map<string, string>([
  ['g', 'g'], ['gr', 'g'], ['gramm', 'g'], ['ml', 'ml'], ['milliliter', 'ml'],
  ['stück', 'Stück'], ['stk', 'Stück'], ['stck', 'Stück'], ['st', 'Stück'], ['stücke', 'Stück'], ['', 'Stück'],
  ['nb', 'NB'], ['nach belieben', 'NB'],
]);
const SCALED_UNIT = new Map<string, [string, number]>([
  ['kg', ['g', 1000]], ['kilogramm', ['g', 1000]],
  ['l', ['ml', 1000]], ['liter', ['ml', 1000]], ['dl', ['ml', 100]], ['cl', ['ml', 10]],
  ['el', ['ml', 15]], ['tl', ['ml', 5]],
  ['prise', ['g', 0.5]], ['prisen', ['g', 0.5]], ['msp', ['g', 0.5]], ['handvoll', ['g', 30]],
  ['zehe', ['Stück', 0.1]], ['zehen', ['Stück', 0.1]],
  ['zweig', ['g', 1]], ['zweige', ['g', 1]], ['blatt', ['Stück', 1]], ['blätter', ['Stück', 1]],
]);

/** One amount in g/ml/Stück/NB where the unit is known („2 Stk“, „1 kg“, „2 EL“); others („Dose“) stay. */
export function toShoppingUnit(amount: number, unit: string | undefined): { amount: number; unit: string } {
  const raw = String(unit ?? '').trim();
  const u = raw.toLowerCase().replace(/\.$/, '');
  const same = SAME_UNIT.get(u);
  if (same) return { amount, unit: same };
  const scaled = SCALED_UNIT.get(u);
  return scaled ? { amount: amount * scaled[1], unit: scaled[0] } : { amount, unit: raw };
}

const shoppingOf = (meal: Meal): Ingredient[] =>
  (meal.shoppingIngredients?.length ? meal.shoppingIngredients : meal.ingredients);

/** „Enthalten in“ of an ingredient planned on its own: its day, not its own name once more. */
const plannedAlone = (date: string) => {
  const [, month, day] = /^\d{4}-(\d{2})-(\d{2})$/.exec(date) ?? [];
  return `Einzeln geplant${day ? ` (${Number(day)}.${Number(month)}.)` : ''}`;
};

const round2 = (x: number) => Math.round(x * 100) / 100;

type Line = {
  amounts: Map<string, number>;
  toTaste: boolean;
  spellings: Map<string, number>;
  rawNames: Set<string>;
  sources: IngredientSource[];
};

export const generateShoppingList = (
  entries: MealPlanEntry[],
  meals: Meal[],
  extras?: ExtraItem[]
): AggregatedIngredient[] => {
  const lines = new Map<string, Line>();

  const lineFor = (name: string): [string, Line] => {
    const key = shoppingNameKey(name);
    let line = lines.get(key);
    if (!line) {
      line = { amounts: new Map(), toTaste: false, spellings: new Map(), rawNames: new Set(), sources: [] };
      lines.set(key, line);
    }
    const shown = toAustrianName(name).trim();
    line.spellings.set(shown, (line.spellings.get(shown) ?? 0) + 1);
    line.rawNames.add(name);
    return [key, line];
  };

  const add = (line: Line, amount: number, unit: string) => {
    if (unit === 'NB') line.toTaste = true;
    else line.amounts.set(unit, (line.amounts.get(unit) ?? 0) + amount);
  };

  // Enabled entries as recipes to buy for: each planned recipe plus the recipes linked in it
  // („Butter Chicken“ → „Tandoori Chicken“), already scaled to the planned portions.
  const byId = mealLookup(meals);
  const parts = entries.flatMap(entry => {
    const planned = entry.enabled && entry.mealId ? byId.get(entry.mealId) : undefined;
    if (!planned) return [];
    const label = planned.isIngredient ? plannedAlone(entry.date) : undefined;
    return recipeParts(planned, byId, entry.servings / planned.defaultServings).map(part => ({ ...part, label }));
  });

  parts.forEach(({ meal, factor, label }) => {
    // One source line per ingredient + unit and recipe, even when the recipe lists it in
    // several subheading groups (60 g + 10 g Staubzucker → „Enthalten in: Tarte 70 g“).
    const partSources = new Map<string, IngredientSource>();

    shoppingOf(meal).forEach(ingredient => {
      if (!ingredient.name?.trim()) return;
      const [key, line] = lineFor(ingredient.name);
      // For ranged amounts (recipe ingredients used as shopping fallback), buy the maximum.
      const base = Number(ingredient.amountMax ?? ingredient.amount) || 0;
      const { amount, unit } = toShoppingUnit(base * factor, ingredient.unit);
      add(line, amount, unit);

      const sourceKey = `${key}|${unit}`;
      const existing = partSources.get(sourceKey);
      if (existing) {
        existing.amount += amount;
      } else {
        const source: IngredientSource = { mealName: label ?? meal.name, mealId: meal.id, amount, unit };
        partSources.set(sourceKey, source);
        line.sources.push(source);
      }
    });
  });

  (extras ?? []).forEach(extra => {
    if (!extra.enabled || !extra.name?.trim()) return;
    const [, line] = lineFor(extra.name);
    const { amount, unit } = toShoppingUnit(Number(extra.amount) || 0, extra.unit);
    add(line, amount, unit);
    line.sources.push({ mealName: extra.name, mealId: `extra:${extra.id}`, amount, unit });
  });

  const result: AggregatedIngredient[] = [...lines].map(([key, line]) => {
    // The spelling most recipes use; on a tie the first one seen.
    let name = '';
    let best = 0;
    line.spellings.forEach((count, spelling) => {
      if (count > best) { name = spelling; best = count; }
    });
    return {
      key,
      name,
      amounts: [...line.amounts].map(([unit, amount]) => ({ amount: round2(amount), unit })),
      toTaste: line.toTaste,
      rawNames: [...line.rawNames],
      sources: line.sources,
    };
  });

  result.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  return result;
};

// --- 📅 Shopping period: which plan days the list buys for ---

/** Inclusive ISO dates; null = the whole plan (every entry, also outside the plan's dates). */
export type ShoppingRange = { from: string; to: string };

const MAX_PLAN_DAYS = 120;

/** The plan's days from start to end (ISO); [] without dates. */
export function planDays(startDate: string | null | undefined, endDate: string | null | undefined): string[] {
  if (!startDate || !endDate || startDate > endDate) return [];
  const days: string[] = [];
  const d = new Date(`${startDate}T00:00:00Z`);
  while (days.length < MAX_PLAN_DAYS) {
    const iso = d.toISOString().slice(0, 10);
    if (iso > endDate) break;
    days.push(iso);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return days;
}

/**
 * Default period: from today on while the plan is running — earlier days are cooked, so bought;
 * the whole plan before it starts and after it ended.
 */
export function defaultShoppingRange(startDate: string | null | undefined, endDate: string | null | undefined, today: string): ShoppingRange | null {
  if (!startDate || !endDate) return null;
  return today > startDate && today <= endDate ? { from: today, to: endDate } : null;
}

export function entriesInRange<T extends Pick<MealPlanEntry, 'date'>>(entries: T[], range: ShoppingRange | null): T[] {
  return range ? entries.filter(e => e.date >= range.from && e.date <= range.to) : entries;
}

// --- Merging the units of one line (ShoppingList.tsx asks /api/convert-units for the factors) ---

const UNIT_RANK = ['Stück', 'g', 'ml'];
const unitRank = (unit: string) => {
  const i = UNIT_RANK.indexOf(unit);
  return i < 0 ? UNIT_RANK.length : i;
};

/**
 * Unit a line with several units is summed up in: the one most of its recipes use, on a tie
 * Stück (what you pick up), then g, then ml.
 */
export function targetUnit(item: AggregatedIngredient): string {
  const uses = new Map<string, number>();
  for (const s of item.sources) uses.set(s.unit, (uses.get(s.unit) ?? 0) + 1);
  return item.amounts
    .map(a => a.unit)
    .sort((a, b) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0) || unitRank(a) - unitRank(b))[0];
}

export type UnitConversion = { ingredient: string; fromUnit: string; toUnit: string };
export type UnitConversionResult = UnitConversion & { factor: number };

/** The conversions needed to bring every line to one unit (each asked once). */
export function conversionsNeeded(list: AggregatedIngredient[]): UnitConversion[] {
  const seen = new Set<string>();
  const out: UnitConversion[] = [];
  for (const item of list) {
    if (item.amounts.length < 2) continue;
    const toUnit = targetUnit(item);
    for (const { unit } of item.amounts) {
      const id = `${item.name}|${unit}|${toUnit}`;
      if (unit === toUnit || seen.has(id)) continue;
      seen.add(id);
      out.push({ ingredient: item.name, fromUnit: unit, toUnit });
    }
  }
  return out;
}

/** Lines summed up in their target unit where a factor is known; the rest stays as extra amounts. */
export function applyConversions(list: AggregatedIngredient[], results: UnitConversionResult[]): AggregatedIngredient[] {
  const factors = new Map<string, number>();
  for (const r of results) {
    if (r.factor > 0) factors.set(`${r.ingredient.toLowerCase()}|${r.fromUnit}|${r.toUnit}`, r.factor);
  }
  return list.map(item => {
    if (item.amounts.length < 2) return item;
    const toUnit = targetUnit(item);
    let merged = 0;
    const unmerged: { amount: number; unit: string }[] = [];
    for (const a of item.amounts) {
      const factor = a.unit === toUnit ? 1 : factors.get(`${item.name.toLowerCase()}|${a.unit}|${toUnit}`);
      if (factor) merged += a.amount * factor;
      else unmerged.push(a);
    }
    return { ...item, amounts: [{ amount: round2(merged), unit: toUnit }, ...unmerged] };
  });
}

// --- What to buy, as shown and exported ---

const COUNT_UNITS = new Set(['Stück', 'Dose', 'Packung', 'Becher', 'Beutel', 'Glas', 'Bund', 'Würfel', 'Scheibe', 'Scheiben']);
const de = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 2 });

/**
 * The amount to buy, as a number in the same unit: whole pieces rounded up (0.3 → 1, 2.4 → 3,
 * but 2.1 → 2 — a tenth of an onion is no reason to buy another one), g/ml rounded for the
 * kitchen scale, other units to quarters. For exports whose reader parses numbers (Bring!).
 */
export function purchaseAmount(amount: number, unit: string): number {
  if (!(amount > 0)) return 0;
  if (COUNT_UNITS.has(unit)) return Math.max(1, Math.ceil(amount - 0.15));
  if (unit === 'g' || unit === 'ml') return roundMetric(amount);
  return Math.max(0.25, Math.round(amount * 4) / 4);
}

/** „3 Stück“, „2 Dosen“, „285 g“, „1,25 kg“ — list, print and clipboard. */
export function formatPurchase(amount: number, unit: string): string {
  if (unit === 'g' || unit === 'ml') return formatQuantity(amount, null, unit);
  return formatQuantity(purchaseAmount(amount, unit), null, unit);
}

/** All amounts of a line: „1 Dose + 200 g“, „30 g (+ n. B.)“, „nach Belieben“; '' without any. */
export function formatAmounts(item: Pick<AggregatedIngredient, 'amounts' | 'toTaste'>): string {
  const parts = item.amounts.filter(a => a.amount > 0).map(a => formatPurchase(a.amount, a.unit));
  if (!item.toTaste) return parts.join(' + ');
  return parts.length ? `${parts.join(' + ')} (+ n. B.)` : 'nach Belieben';
}

/** One recipe's share in the ℹ️ popup — exact for pieces („0,3 Stück“ = 3 Zehen Knoblauch). */
export function formatSourceAmount(source: Pick<IngredientSource, 'amount' | 'unit'>): string {
  if (source.unit === 'NB') return 'nach Belieben';
  if (source.unit === 'g' || source.unit === 'ml') return formatQuantity(source.amount, null, source.unit);
  return `${de(round2(source.amount))} ${source.unit}`.trim();
}

import { format, parseISO } from 'date-fns';
import { de } from 'date-fns/locale';
import type { Ingredient, Meal, MealPlan, MealPlanEntry, MealType, NutritionTargets } from '../types/index.js';
import { getCategoryLabel } from '../constants/categories';
import { personsForDate } from './dayPersons';
import { sumDay } from './dayScore';
import { openMeals } from './dayStatus';
import { formatMinutes, formatValue } from './displayFormat';
import { planPortionFactor, portionFactorLabel, scalePlan } from './planPortions';
import { formatIngredientAmount } from './recipeQuantities';
import {
  defaultShoppingRange, entriesInRange, formatAmounts, formatSourceAmount, generateShoppingList, planDays, shoppingNameKey,
} from './shoppingListAggregator';
import type { AggregatedIngredient } from './shoppingListAggregator';
import { pantryMatcher } from './shoppingPantry';
import { mealLookup, recipeParts, shoppingIngredientsWithLinked } from './subRecipes';

/**
 * 💬 What the plan chat tells the AI about a plan (server/planChat.js puts it into the prompt):
 * days, shopping list, planned recipes, the rest of the collection. Planned meals and recipes get
 * short references (E12, R3) that the AI uses in its proposals; utils/planChatChanges.ts resolves
 * them. Everything countable is computed here, so the AI does not have to. Pure functions.
 * Checks: scripts/test-plan-chat.js.
 *
 * Portions are the stored ones everywhere in the chat — „Für große Esser“ is added by the app
 * (effects and shopping list include it).
 */

/** The state the chat works on. */
export type PlanSnapshot = {
  /** Entries with their stored portions (`basePlan`). */
  plan: MealPlan;
  /** Every recipe the plan may use: own ones, QuickMeals, those of plan members. */
  meals: Meal[];
  /** Ids of the user's own recipes: only these can be changed. */
  ownIds: Set<string>;
  today: string;
  defaultPersons: number;
  pantryStaples: string[];
  targetsForDate: (date: string) => NutritionTargets;
};

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  breakfast: 'Frühstück', lunch: 'Mittagessen', dinner: 'Abendessen', snacks: 'Snack', drinks: 'Getränke', misc: 'Sonstiges', food: 'Speisen',
};
const DAY_MEALS: MealType[] = ['breakfast', 'lunch', 'dinner', 'snacks'];
const COURSE_MEALS: MealType[] = ['food', 'drinks'];
/** From here on a recipe's total time is worth a remark. */
const LONG_MINUTES = 180;
/** Recipe texts beyond this many characters are left out (the server cuts at 120 000). */
const RECIPE_BUDGET = 105_000;
const LIBRARY_BUDGET = 65_000;

const isoDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date);

/** „Di 5.1.“, for a menu the name of the course. */
export function dayLabel(plan: Pick<MealPlan, 'courses'>, date: string): string {
  if (isoDate(date)) return format(parseISO(date), 'EEEEEE d.M.', { locale: de });
  const course = plan.courses?.find(c => `course_${c.id}` === date);
  return course?.label || 'Gang';
}

/** „Di 5.1., Mittagessen“. */
export const slotLabel = (plan: Pick<MealPlan, 'courses'>, date: string, mealType: MealType) =>
  `${dayLabel(plan, date)}${mealType === 'food' ? '' : `, ${MEAL_TYPE_LABELS[mealType]}`}`;

/** The plan as stored: without „Für große Esser“ on the portions and without personal cups (☕). */
export const basePlan = (plan: MealPlan): MealPlan => ({
  ...plan,
  entries: (plan.entries ?? [])
    .filter(e => !e.personal && e.id > 0)
    .map(({ baseServings, ...e }) => ({ ...e, servings: baseServings ?? e.servings })),
});

export type PlanRefs = {
  entries: Map<string, MealPlanEntry>;
  meals: Map<string, Meal>;
  mealRef: (id: string) => string | undefined;
};

export const entryRef = (entry: Pick<MealPlanEntry, 'id'>) => `E${entry.id}`;

/** References by age of the recipe: a new one does not renumber the others within a conversation. */
export function planRefs({ plan, meals }: Pick<PlanSnapshot, 'plan' | 'meals'>): PlanRefs {
  const byRef = new Map<string, Meal>();
  const byId = new Map<string, string>();
  [...meals].filter(m => !m.isDrink).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).forEach((meal, i) => {
    byRef.set(`R${i + 1}`, meal);
    byId.set(meal.id, `R${i + 1}`);
  });
  return { entries: new Map(plan.entries.map(e => [entryRef(e), e])), meals: byRef, mealRef: id => byId.get(id) };
}

/** Days of the plan (or its courses), plus dates that only have entries. */
export function planSlots(plan: MealPlan): string[] {
  if (plan.planType === 'menu') return [...(plan.courses ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map(c => `course_${c.id}`);
  const days = planDays(plan.startDate, plan.endDate);
  return [...new Set([...days, ...plan.entries.map(e => e.date).filter(isoDate)])].sort();
}

// --- Shopping list ---

export type PlanShopping = {
  buy: AggregatedIngredient[];
  /** Covered by the Vorratskammer. */
  stock: AggregatedIngredient[];
  /** Ticked off for this plan. */
  excluded: AggregatedIngredient[];
};

/** The list as the app shows it by default: from today on while the plan runs, pantry taken out. */
export function planShopping({ plan, meals, today, pantryStaples }: Pick<PlanSnapshot, 'plan' | 'meals' | 'today' | 'pantryStaples'>): PlanShopping {
  const byId = mealLookup(meals);
  const range = plan.planType === 'menu' ? null : defaultShoppingRange(plan.startDate, plan.endDate, today);
  const list = generateShoppingList(entriesInRange(scalePlan(plan, id => byId.get(id)).entries, range), meals, plan.extras ?? []);
  const inPantry = pantryMatcher(pantryStaples);
  const excludedKeys = new Set((plan.excludedIngredients ?? []).map(shoppingNameKey));
  const buys = new Set((plan.pantryBuys ?? []).map(shoppingNameKey));
  const result: PlanShopping = { buy: [], stock: [], excluded: [] };
  for (const item of list) {
    if (inPantry(item.name) && !buys.has(item.key)) result.stock.push(item);
    else if (excludedKeys.has(item.key)) result.excluded.push(item);
    else result.buy.push(item);
  }
  return result;
}

/** Lines to buy that only one recipe needs, most first: what swapping that recipe saves. */
export function linesPerRecipe(buy: AggregatedIngredient[]): { mealId: string; mealName: string; lines: string[] }[] {
  const groups = new Map<string, { mealId: string; mealName: string; lines: string[] }>();
  for (const item of buy) {
    const ids = new Set(item.sources.map(s => s.mealId));
    if (ids.size !== 1) continue;
    const { mealId, mealName } = item.sources[0];
    if (mealId.startsWith('extra:')) continue;
    const group = groups.get(mealId) ?? { mealId, mealName, lines: [] };
    group.lines.push(item.name);
    groups.set(mealId, group);
  }
  return [...groups.values()].sort((a, b) => b.lines.length - a.lines.length);
}

// --- Days ---

export type DayNutrition = { kcal: number; protein: number };

/** One day per person, with „Für große Esser“; null without nutrition data. */
export function dayNutrition(snapshot: Pick<PlanSnapshot, 'plan' | 'meals' | 'defaultPersons'>, date: string): DayNutrition | null {
  const { plan, meals, defaultPersons } = snapshot;
  const byId = mealLookup(meals);
  const entries = scalePlan({ ...plan, entries: plan.entries.filter(e => e.date === date) }, id => byId.get(id)).entries;
  const { totals, counted } = sumDay(entries, byId, personsForDate(plan, date, defaultPersons));
  return counted > 0 ? { kcal: Math.round(totals.kcal), protein: Math.round(totals.protein) } : null;
}

/** Lunches and dinners still to plan, from today on; a note („auswärts“) settles a meal. */
export function openSlots({ plan, today }: Pick<PlanSnapshot, 'plan' | 'today'>): { date: string; mealType: MealType }[] {
  if (plan.planType === 'menu') return [];
  const noted = (plan.slotNotes ?? []).filter(n => n.note.trim());
  return planSlots(plan).filter(d => d >= today)
    .flatMap(date => openMeals(date, plan.entries, [...(plan.disabledSlots ?? []), ...noted]).map(mealType => ({ date, mealType })));
}

const mealTime = (meal: Meal) => meal.totalTime || meal.prepTime || 0;
const servingsText = (n: number) => `${formatValue(n)} ${n === 1 ? 'Portion' : 'Portionen'}`;

function entryText(entry: MealPlanEntry, meal: Meal | undefined, refs: PlanRefs): string {
  const ref = `${entryRef(entry)}`;
  if (!meal) return `${ref} (Rezept nicht mehr vorhanden)`;
  const facts = [
    meal.isIngredient
      ? `einzelne Zutat, ${formatValue(entry.servings)} × ${formatIngredientAmount(meal.ingredients[0]?.amount ?? 1, null, meal.ingredients[0]?.unit ?? 'Stück')}`
      : servingsText(entry.servings),
    meal.isQuick && !meal.isIngredient && 'QuickMeal ohne Einkauf',
    !!mealTime(meal) && formatMinutes(mealTime(meal)),
    !entry.enabled && 'gekocht',
  ].filter(Boolean);
  return `${ref} ${meal.name} [${refs.mealRef(meal.id) ?? '?'}], ${facts.join(', ')}`;
}

/** What the app can see is odd: portions that do not fit the people, open meals, very long recipes. */
export function planRemarks(snapshot: PlanSnapshot): string[] {
  const { plan, meals, today, defaultPersons } = snapshot;
  const byId = mealLookup(meals);
  const isMenu = plan.planType === 'menu';
  const remarks: string[] = [];
  for (const entry of plan.entries) {
    const meal = byId.get(entry.mealId);
    if (!meal || !entry.enabled || (!isMenu && entry.date < today)) continue;
    const where = slotLabel(plan, entry.date, entry.mealType);
    const persons = personsForDate(plan, entry.date, defaultPersons);
    if (!meal.isQuick && (entry.servings < persons * 0.8 || entry.servings >= persons * 1.5)) {
      remarks.push(`${where}: „${meal.name}“ hat ${servingsText(entry.servings)} für ${persons} ${persons === 1 ? 'Person' : 'Personen'}.`);
    }
    if (mealTime(meal) >= LONG_MINUTES) remarks.push(`${where}: „${meal.name}“ dauert ${formatMinutes(mealTime(meal)).replace(/\.$/, '')}.`);
  }
  const open = openSlots(snapshot);
  if (open.length) remarks.push(`Noch nichts geplant: ${open.map(s => slotLabel(plan, s.date, s.mealType)).join('; ')}.`);
  return remarks;
}

function planText(snapshot: PlanSnapshot, refs: PlanRefs): string {
  const { plan, meals, today, defaultPersons, targetsForDate } = snapshot;
  const byId = mealLookup(meals);
  const isMenu = plan.planType === 'menu';
  const factor = planPortionFactor(plan);
  const lines = [
    `Name: ${plan.name}`,
    `Art: ${isMenu ? 'Menü mit Gängen (ohne Datum)' : 'Tagesplan'}`,
    `Heute: ${dayLabel(plan, today)} (${today})`,
    `Personen: ${plan.defaultServings ?? defaultPersons}${isMenu ? '' : ', soweit beim Tag nichts anderes steht'}`,
  ];
  if (factor > 1) lines.push(`„Für große Esser“ ist an: Die App rechnet bei allen Rezepten und einzelnen Zutaten ${portionFactorLabel(factor)} dazu (in Einkaufsliste und Nährwerten schon enthalten). Portionen und Mengen im Plan und in Vorschlägen immer OHNE diesen Zuschlag.`);

  for (const date of planSlots(plan)) {
    const persons = personsForDate(plan, date, defaultPersons);
    const head = [isMenu ? `Gang „${dayLabel(plan, date)}“ (${date})` : `${dayLabel(plan, date)} (${date})`];
    if (!isMenu) head.push(`${persons} ${persons === 1 ? 'Person' : 'Personen'}`);
    if (date < today && !isMenu) head.push('vorbei');
    if (!isMenu) {
      const sum = dayNutrition(snapshot, date);
      const target = targetsForDate(date);
      head.push(`${sum ? `pro Person ${sum.kcal} kcal, ${sum.protein} g Protein` : 'keine Nährwerte'} (Ziel ${Math.round(target.kcal)} kcal, ${Math.round(target.protein)} g)`);
    }
    const course = plan.courses?.find(c => `course_${c.id}` === date);
    lines.push('', `### ${head.join(' | ')}`);
    if (course?.comment) lines.push(`Notiz: ${course.comment}`);
    const types = isMenu ? COURSE_MEALS : [...DAY_MEALS, ...(['drinks', 'misc', 'food'] as MealType[]).filter(t => plan.entries.some(e => e.date === date && e.mealType === t))];
    for (const type of types) {
      const entries = plan.entries.filter(e => e.date === date && e.mealType === type);
      const note = plan.slotNotes?.find(n => n.date === date && n.mealType === type)?.note.trim();
      const off = plan.disabledSlots?.some(s => s.date === date && s.mealType === type);
      if (!entries.length && !note && !off && (type === 'snacks' || type === 'drinks')) continue;
      const parts = [
        off ? '„fällt aus“' : entries.length ? entries.map(e => entryText(e, byId.get(e.mealId), refs)).join(' + ') : 'leer',
        note && `Notiz: ${note.replace(/\s+/g, ' ')}`,
      ].filter(Boolean);
      lines.push(`- ${type} (${MEAL_TYPE_LABELS[type]}): ${parts.join(' | ')}`);
    }
  }
  const extras = (plan.extras ?? []).filter(e => e.enabled);
  if (extras.length) lines.push('', `Zusätzlich einkaufen (ohne Rezept): ${extras.map(e => `${formatIngredientAmount(e.amount, null, e.unit)} ${e.name}`).join(', ')}`);
  const remarks = planRemarks(snapshot);
  lines.push('', 'AUFFÄLLIGKEITEN (von der App berechnet):', ...(remarks.length ? remarks.map(r => `- ${r}`) : ['- keine']));
  return lines.join('\n');
}

function shoppingText(snapshot: PlanSnapshot, shopping: PlanShopping): string {
  const { plan, today } = snapshot;
  const { buy, stock, excluded } = shopping;
  const range = plan.planType === 'menu' ? null : defaultShoppingRange(plan.startDate, plan.endDate, today);
  const lines = [
    `${buy.length} Zeilen zu kaufen (${range ? `ab heute, bis ${dayLabel(plan, range.to)}` : 'für den ganzen Plan'}):`,
    ...buy.map(item => {
      const byMeal = new Map<string, string[]>();
      for (const s of item.sources) byMeal.set(s.mealName, [...(byMeal.get(s.mealName) ?? []), formatSourceAmount(s)]);
      return `- ${item.name}: ${formatAmounts(item)} ← ${[...byMeal].map(([name, amounts]) => `${name} (${amounts.join(' + ')})`).join('; ')}`;
    }),
  ];
  const single = linesPerRecipe(buy);
  if (single.length) {
    lines.push('', 'ZEILEN, DIE NUR EIN REZEPT BRAUCHT (so viele fallen weg, wenn es ersatzlos entfällt):',
      ...single.map(g => `- ${g.mealName} (${g.lines.length}): ${g.lines.join(', ')}`));
  }
  lines.push('', `Im Vorrat, wird nicht gekauft (${stock.length}): ${stock.map(i => i.name).join(', ') || '–'}`);
  if (snapshot.pantryStaples.length) lines.push(`Vorratskammer allgemein: ${snapshot.pantryStaples.join(', ')}`);
  if (excluded.length) lines.push(`Schon abgehakt, wird nicht gekauft: ${excluded.map(i => i.name).join(', ')}`);
  return lines.join('\n');
}

export function ingredientLine(i: Ingredient): string {
  const amount = i.unit === 'NB' || i.unit === 'Nach Belieben' ? '' : formatIngredientAmount(i.amount, i.amountMax ?? null, i.unit);
  return [amount, i.name].filter(Boolean).join(' ') + (amount ? '' : ' (nach Belieben)');
}

/** Ingredients with their subheadings as lines („Für den Teig:“). */
export function ingredientLines(ingredients: Ingredient[]): string[] {
  const lines: string[] = [];
  let section = '';
  for (const i of ingredients) {
    if ((i.section ?? '') !== section) {
      section = i.section ?? '';
      if (section) lines.push(`${section}:`);
    }
    lines.push(ingredientLine(i));
  }
  return lines;
}

const nutritionText = (meal: Meal) =>
  (meal.nutritionPerServing ? `${Math.round(meal.nutritionPerServing.kcal)} kcal, ${Math.round(meal.nutritionPerServing.protein)} g Protein` : '');
const likes = (meal: Meal) => [meal.starred && 'Favorit', meal.rating && `${meal.rating}/5 Sterne`].filter(Boolean).join(', ');

/** The planned recipes in full, linked ones included. */
function recipesText(snapshot: PlanSnapshot, refs: PlanRefs): string {
  const { plan, meals, ownIds } = snapshot;
  const byId = mealLookup(meals);
  const planned = new Map<string, Meal>();
  for (const entry of plan.entries) {
    const meal = byId.get(entry.mealId);
    if (meal && !meal.isQuick) recipeParts(meal, byId).forEach(p => planned.set(p.meal.id, p.meal));
  }
  let length = 0;
  return [...planned.values()].map(meal => {
    const facts = [
      getCategoryLabel(meal.category), `Rezept für ${servingsText(meal.defaultServings)}`, nutritionText(meal) && `pro Portion ${nutritionText(meal)}`,
      meal.prepTime && `Arbeitszeit ${formatMinutes(meal.prepTime)}`, meal.totalTime && `gesamt ${formatMinutes(meal.totalTime)}`,
      likes(meal), !ownIds.has(meal.id) && 'Rezept eines anderen Plan-Mitglieds',
    ].filter(Boolean);
    const links = (meal.subRecipes ?? []).map(l => `${l.name} [${refs.mealRef(l.mealId) ?? '?'}] (${servingsText(l.servings)})`);
    const head = [
      `### ${refs.mealRef(meal.id)} ${meal.name}`,
      facts.join(' | '),
      links.length && `Enthält verlinkt (eigenes Rezept, bleibt verlinkt; seine Zutaten stehen dort): ${links.join(', ')}`,
      `Zutaten: ${ingredientLines(meal.ingredients).join('; ')}`,
      meal.comment && `Kommentar: ${meal.comment.replace(/\s+/g, ' ').slice(0, 400)}`,
    ].filter(Boolean).join('\n');
    const text = meal.recipeText?.trim() ?? '';
    length += head.length + text.length;
    return text && length < RECIPE_BUDGET ? `${head}\nZubereitung:\n${text}` : head;
  }).join('\n\n');
}

/** Own recipes that are not planned, one line each, with what they would add to the list. */
function libraryText(snapshot: PlanSnapshot, refs: PlanRefs, shopping: PlanShopping): string {
  const { plan, meals, ownIds, pantryStaples } = snapshot;
  const byId = mealLookup(meals);
  const planned = new Set(plan.entries.map(e => e.mealId));
  const onList = new Set([...shopping.buy, ...shopping.excluded].map(i => i.key));
  const inPantry = pantryMatcher(pantryStaples);
  const names = (list: string[]) => (list.length > 12 ? `${list.slice(0, 12).join(', ')} …` : list.join(', '));
  const lines = meals
    .filter(m => ownIds.has(m.id) && !m.isQuick && !m.hiddenFromRecipes && !planned.has(m.id))
    .map(meal => {
      const needed = new Map(shoppingIngredientsWithLinked(meal, byId).filter(i => i.name?.trim()).map(i => [shoppingNameKey(i.name), i.name]));
      const shared = [...needed].filter(([key]) => onList.has(key)).map(([, name]) => name);
      const extra = [...needed].filter(([key, name]) => !onList.has(key) && !inPantry(name)).map(([, name]) => name);
      const facts = [
        getCategoryLabel(meal.category), likes(meal), mealTime(meal) && formatMinutes(mealTime(meal)), nutritionText(meal),
        `zusätzlich zu kaufen (${extra.length}): ${names(extra) || '–'}`, shared.length && `nutzt von der Liste: ${names(shared)}`,
      ].filter(Boolean);
      return { rank: (meal.starred ? 2 : 0) + (meal.rating ?? 0), text: `${refs.mealRef(meal.id)} ${meal.name} | ${facts.join(' | ')}` };
    })
    // A very large collection is cut at the end: favourites and well rated ones come first.
    .sort((a, b) => b.rank - a.rank);
  let length = 0;
  return lines.map(l => l.text).filter(text => (length += text.length + 1) < LIBRARY_BUDGET).join('\n');
}

/** The context sent with every message. */
export function planChatContext(snapshot: PlanSnapshot, refs: PlanRefs) {
  const shopping = planShopping(snapshot);
  return {
    plan: planText(snapshot, refs),
    shopping: shoppingText(snapshot, shopping),
    recipes: recipesText(snapshot, refs),
    library: libraryText(snapshot, refs, shopping),
  };
}

/**
 * The AI is told to keep references and the {…} of recipe texts out of its answers; if one slips in,
 * the reference becomes the name (or goes) and the braces go.
 */
export function withoutRefs(text: string, names: Record<string, string>): string {
  return text
    .replace(/\{([^{}\n]{1,40})\}/g, '$1')
    .replace(/\s*[([](?:[ERN]\d+(?:\s*[,/+]\s*)?)+[)\]]/g, '')
    .replace(/\b([ERN]\d+)\b:?(\s+)?/g, (match, ref: string, space = '', offset: number, whole: string) => {
      const name = names[ref];
      if (!name) return match;
      return whole.slice(offset + match.length).replace(/^[„"*]+/, '').startsWith(name) ? '' : `${name}${space}`;
    });
}

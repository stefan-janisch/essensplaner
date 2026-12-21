import type { Ingredient, Meal, MealRevisionInput, SubRecipe } from '../types/index.js';

/**
 * Linked recipes („Butter Chicken“ contains „Tandoori Chicken“): `meal.subRecipes`, stored and
 * explained in server/linkedRecipes.js. Links are followed live, over several levels.
 */

/** One recipe of a dish: the dish itself (factor 1) or a linked one, `factor` × its own amounts. */
export type RecipePart = { meal: Meal; factor: number };

type MealLookup = Map<string, Meal>;

/** The dish itself, then every recipe it links to. Deleted recipes are skipped, cycles are cut. */
export function recipeParts(meal: Meal, byId: MealLookup, factor = 1, path: string[] = [meal.id]): RecipePart[] {
  const parts: RecipePart[] = [{ meal, factor }];
  for (const link of meal.subRecipes ?? []) {
    const linked = path.includes(link.mealId) ? undefined : byId.get(link.mealId);
    if (linked) parts.push(...recipeParts(linked, byId, factor * link.servings / (linked.defaultServings || 1), [...path, linked.id]));
  }
  return parts;
}

export const mealLookup = (meals: Meal[]): MealLookup => new Map(meals.map(m => [m.id, m]));

const shoppingOf = (meal: Meal): Ingredient[] => (meal.shoppingIngredients?.length ? meal.shoppingIngredients : meal.ingredients);

/** Everything to buy for the dish, linked recipes included (amounts as stored, not scaled). */
export const shoppingIngredientsWithLinked = (meal: Meal, byId: MealLookup): Ingredient[] =>
  recipeParts(meal, byId).flatMap(part => shoppingOf(part.meal));

/** Recipes that contain the given one directly. */
export const recipesUsing = (mealId: string, meals: Meal[]): Meal[] =>
  meals.filter(m => m.subRecipes?.some(link => link.mealId === mealId));

/** Question before deleting a recipe; names the recipes that link to it. */
export function deleteRecipeQuestion(meal: Meal, meals: Meal[]): string {
  const users = recipesUsing(meal.id, meals).map(m => `„${m.name}“`);
  const note = users.length > 0 ? `\n\nEs ist in ${users.join(', ')} verlinkt – dort fehlen dann seine Zutaten.` : '';
  return `Rezept "${meal.name}" wirklich löschen?${note}`;
}

const urlKey = (url: string | undefined | null): string | null => {
  try {
    const u = new URL(url ?? '');
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return null;
  }
};

/** The user's own recipe imported from this page, if there is one. */
export function findByRecipeUrl(meals: Meal[], url: string | undefined | null): Meal | undefined {
  const key = urlKey(url);
  return key ? meals.find(m => urlKey(m.recipeUrl) === key) : undefined;
}

// "1 recipe pizza dough", "1 Portion Grundteig": the whole linked recipe, not a measured amount of it.
const WHOLE_RE = /^\s*(1|one|an?|eine?)\s+(recipe|batch|quantity|rezept|grundrezept|portion|menge)\b/i;

/**
 * Portions of a linked recipe when it is first linked: all of it when the source just says "follow
 * my recipe for …"; with a measured amount ("½ cup") one portion per portion of the dish.
 */
export const initialLinkServings = (linkedServings: number, dishServings: number, sourceLine?: string | null): number =>
  (!sourceLine || WHOLE_RE.test(sourceLine) ? linkedServings : dishServings) || 1;

/** Links for the AI prompts (clean-up, chat): names and portions only. */
export const linkNames = (links: SubRecipe[] | undefined) => (links ?? []).map(({ name, servings }) => ({ name, servings }));

/** A recipe imported for a link. It is saved together with the recipe it belongs to. */
export type SubRecipeDraft = { meal: Omit<Meal, 'id'>; photoUrl?: string | null; revision: MealRevisionInput };

/**
 * A row of „🧩 Verlinkte Rezepte“: linked (`mealId` = own recipe, `draft` = new one) or still open —
 * a component the import found (server/subRecipes.js) that has no recipe yet.
 */
export type SubRecipeRow = {
  key: string;
  name: string;
  servings: number;
  mealId?: string;
  draft?: SubRecipeDraft;
  /** Open rows: page of the recipe, if the source links it. */
  url?: string | null;
  /** The source's ingredient line for it ("½ cup tahini sauce"), and whether that line was taken out of the list. */
  sourceLine?: string | null;
  lineRemoved?: boolean;
  loading?: boolean;
  error?: string;
};

export const isLinked = (row: SubRecipeRow) => Boolean(row.mealId || row.draft);

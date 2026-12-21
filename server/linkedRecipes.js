/**
 * Linked recipes: a recipe can contain other recipes of the same user (butter chicken → tandoori
 * chicken, pizza → dough). Stored on the containing recipe as meals.sub_recipes, JSON
 * [{ mealId, name, servings }] — `servings` of the linked recipe go into the containing recipe at
 * ITS default_servings; `name` is a snapshot for when the linked recipe is gone. Links are
 * followed live (several levels, cycles are cut), so a change in the linked recipe reaches the
 * shopping list (client: src/utils/subRecipes.ts) and the next nutrition estimate.
 */
import crypto from 'crypto';
import db from './db.js';

const MAX_LINKS = 10;
const ownMeal = db.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?');

/** The stored links of a meals row (malformed JSON → none). */
export function linksOf(row) {
  try {
    const links = JSON.parse(row?.sub_recipes || '[]');
    return Array.isArray(links) ? links.filter(l => l && typeof l.mealId === 'string' && Number(l.servings) > 0) : [];
  } catch {
    return [];
  }
}

/**
 * `subRecipes` of a create/update request → JSON for the column, or null. Only the user's own
 * recipes can be linked (GET /api/plans/:id hands linked recipes to plan members), never the recipe itself.
 */
export function subRecipesForSave(value, userId, selfId = null) {
  const out = [];
  for (const link of Array.isArray(value) ? value : []) {
    const servings = Math.round(Number(link?.servings) * 100) / 100;
    if (typeof link?.mealId !== 'string' || link.mealId === selfId || !(servings > 0 && servings <= 200)) continue;
    const meal = ownMeal.get(link.mealId, userId);
    if (!meal || out.some(l => l.mealId === meal.id)) continue;
    out.push({ mealId: meal.id, name: meal.name, servings });
    if (out.length >= MAX_LINKS) break;
  }
  return out.length > 0 ? JSON.stringify(out) : null;
}

/** All recipes linked from a meals row: [{ row, factor }], factor = × its own ingredient amounts. */
export function linkedRecipeRows(row, factor = 1, path = [row.id]) {
  return linksOf(row).flatMap(link => {
    const linked = path.includes(link.mealId) ? null : ownMeal.get(link.mealId, row.user_id);
    if (!linked) return [];
    const linkedFactor = factor * link.servings / (linked.default_servings || 1);
    return [{ row: linked, factor: linkedFactor }, ...linkedRecipeRows(linked, linkedFactor, [...path, linked.id])];
  });
}

const scaleAmount = (amount, factor) => Math.round(Number(amount) * factor * 1000) / 1000;

export function scaledIngredients(row, factor) {
  let ingredients = [];
  try { ingredients = JSON.parse(row.ingredients || '[]'); } catch { /* none */ }
  return ingredients.map(ing => (ing.unit === 'NB' ? ing : {
    ...ing, amount: scaleAmount(ing.amount, factor),
    ...(ing.amountMax != null ? { amountMax: scaleAmount(ing.amountMax, factor) } : {}),
  }));
}

/** Own ingredients plus those of all linked recipes, for the recipe's default servings (nutrition, weight). */
export function ingredientsWithLinked(row) {
  return [...scaledIngredients(row, 1), ...linkedRecipeRows(row).flatMap(l => scaledIngredients(l.row, l.factor))];
}

const insertCopy = db.prepare(`
  INSERT INTO meals (id, user_id, name, ingredients, shopping_ingredients, default_servings, category, tags,
    photo_url, recipe_url, comment, recipe_text, prep_time, total_time, nutrition_per_serving, sub_recipes)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

/**
 * Copies a shared recipe to another user, its linked recipes first. Returns the ids of all new
 * meals, the shared recipe itself last. `copied` maps original → new id (also cuts cycles).
 */
export const copyMealWithLinked = db.transaction((original, userId, copied = new Map()) => {
  const newId = `meal_${Date.now()}_${crypto.randomBytes(8).toString('hex')}`;
  copied.set(original.id, newId);
  const links = [];
  for (const link of linksOf(original)) {
    const linked = ownMeal.get(link.mealId, original.user_id);
    if (!linked) continue;
    if (linked.user_id !== userId && !copied.has(linked.id)) copyMealWithLinked(linked, userId, copied);
    links.push({ mealId: linked.user_id === userId ? linked.id : copied.get(linked.id), name: linked.name, servings: link.servings });
  }
  insertCopy.run(
    newId, userId, original.name, original.ingredients, original.shopping_ingredients, original.default_servings,
    original.category, original.tags, original.photo_url, original.recipe_url, original.comment, original.recipe_text,
    original.prep_time, original.total_time, original.nutrition_per_serving, links.length > 0 ? JSON.stringify(links) : null,
  );
  return [...copied.values()].filter(id => id !== newId).concat(newId);
});

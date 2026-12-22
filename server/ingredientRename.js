/**
 * Renaming an ingredient in all recipes of a user („Schinken“ → „Kochschinken“): the ✏️ of the
 * shopping list (PUT /api/meals/rename-ingredient) and the merged lines of the plan chat
 * (server/planChanges.js). Returns the way back as positions, so undoing never touches a recipe
 * that already used the new name.
 */
import db from './db.js';
import { recordMealChange } from './mealRevisions.js';

const mealsOf = db.prepare('SELECT * FROM meals WHERE user_id = ?');
const mealOf = db.prepare('SELECT * FROM meals WHERE id = ? AND user_id = ?');
const save = db.prepare('UPDATE meals SET name = ?, ingredients = ?, shopping_ingredients = ? WHERE id = ?');

const LISTS = { ingredients: 'ingredients', shopping: 'shopping_ingredients' };
const parse = json => { try { return json ? JSON.parse(json) : null; } catch { return null; } };

/** Content history — a failure there must never fail the rename itself. */
function record(before, userId) {
  if (before.is_ingredient) return;
  try {
    recordMealChange({ before, after: mealOf.get(before.id, userId), userId, revision: { source: 'edit' }, defaultSource: 'edit' });
  } catch (err) {
    console.error('Recording meal revision failed:', err.message);
  }
}

/** Every spelling in `oldNames` (exactly as stored) becomes `newName`. → `{ mealIds, back }` */
export const renameIngredient = db.transaction((userId, oldNames, newName) => {
  const names = new Set(oldNames);
  const mealIds = [];
  const back = [];
  for (const meal of mealsOf.all(userId)) {
    const lists = Object.fromEntries(Object.entries(LISTS).map(([key, column]) => [key, parse(meal[column])]));
    const hits = [];
    for (const [list, items] of Object.entries(lists)) {
      (Array.isArray(items) ? items : []).forEach((ing, index) => {
        if (!names.has(ing.name)) return;
        hits.push({ mealId: meal.id, list, index, name: ing.name });
        ing.name = newName;
      });
    }
    if (hits.length === 0) continue;
    save.run(
      // An ingredient planned on its own is called like its only ingredient.
      meal.is_ingredient ? newName : meal.name,
      JSON.stringify(lists.ingredients ?? []),
      lists.shopping ? JSON.stringify(lists.shopping) : meal.shopping_ingredients,
      meal.id,
    );
    record(meal, userId);
    mealIds.push(meal.id);
    back.push(...hits);
  }
  return { mealIds, back };
});

/** Undoes `renameIngredient`: only where the renamed ingredient still stands. → changed meal ids */
export const renameBack = db.transaction((userId, items, currentName) => {
  const byMeal = new Map();
  for (const item of items) {
    if (!LISTS[item?.list] || typeof item.name !== 'string' || !item.name.trim()) continue;
    byMeal.set(item.mealId, [...(byMeal.get(item.mealId) ?? []), item]);
  }
  const mealIds = [];
  for (const [mealId, hits] of byMeal) {
    const meal = typeof mealId === 'string' ? mealOf.get(mealId, userId) : undefined;
    if (!meal) continue;
    const lists = { ingredients: parse(meal.ingredients) ?? [], shopping: parse(meal.shopping_ingredients) };
    let changed = false;
    for (const { list, index, name } of hits) {
      const ing = lists[list]?.[index];
      if (ing?.name !== currentName) continue;
      ing.name = name.slice(0, 200);
      changed = true;
    }
    if (!changed) continue;
    save.run(meal.is_ingredient ? lists.ingredients[0]?.name ?? meal.name : meal.name, JSON.stringify(lists.ingredients),
      lists.shopping ? JSON.stringify(lists.shopping) : meal.shopping_ingredients, meal.id);
    record(meal, userId);
    mealIds.push(meal.id);
  }
  return mealIds;
});

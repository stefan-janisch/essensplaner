/** Optional JSON column; a malformed value must not break loading the whole recipe list. */
function parseOptionalJson(value) {
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

export function rowToMeal(row) {
  return {
    id: row.id,
    name: row.name,
    ingredients: JSON.parse(row.ingredients),
    shoppingIngredients: row.shopping_ingredients ? JSON.parse(row.shopping_ingredients) : undefined,
    defaultServings: row.default_servings,
    starred: row.starred === 1,
    rating: row.rating,
    category: row.category,
    tags: row.tags ? JSON.parse(row.tags) : undefined,
    photoUrl: row.photo_url,
    recipeUrl: row.recipe_url,
    comment: row.comment,
    recipeText: row.recipe_text,
    prepTime: row.prep_time,
    totalTime: row.total_time,
    nutritionPerServing: row.nutrition_per_serving ? JSON.parse(row.nutrition_per_serving) : undefined,
    portionWeight: row.portion_weight_g ?? undefined,
    isQuick: row.is_quick === 1 || undefined,
    isDrink: row.is_drink === 1 || undefined,
    isIngredient: row.is_ingredient === 1 || undefined,
    hiddenFromRecipes: row.hidden_from_recipes === 1 || undefined,
    wokCombo: parseOptionalJson(row.wok_combo),
    subRecipes: parseOptionalJson(row.sub_recipes),
    // Recipe engine that made / last re-parsed it (server/recipeStyle.js); undefined = unknown.
    engineVersion: row.engine_version ?? undefined,
    createdAt: row.created_at ?? undefined,
  };
}

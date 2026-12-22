/**
 * Single ingredients planned with a meal („6 Stück Semmelknödel“ beside the roast). Such an
 * ingredient is a QuickMeal with is_ingredient = 1 and exactly one ingredient, stored for a fixed
 * base (1 Stück, 1 Packung, 100 g, 100 ml) as ONE serving; the plan entry's `servings` say how many
 * of them. So nutrition, shopping list and nutrition log treat it like any other meal, and one row
 * serves every plan. The client's counterpart is src/utils/planIngredient.ts.
 */

/** Units and the base amount one serving stands for (kg and l arrive as g and ml). */
const BASE_AMOUNT = new Map([
  ['Stück', 1], ['Packung', 1], ['Flasche', 1], ['Dose', 1], ['g', 100], ['ml', 100],
]);

/** Validated `{ name, unit, amount }` (amount = the base), or `{ error }`. */
export function parsePlanIngredient(body) {
  const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  if (!name) return { error: 'Name ist erforderlich' };
  const amount = BASE_AMOUNT.get(body.unit);
  if (!amount) return { error: 'Unbekannte Einheit' };
  return { name, unit: body.unit, amount };
}

/** The user's stored row for the same product and unit, if there is one („semmelknödel“ = „Semmelknödel“). */
export function findPlanIngredient(rows, { name, unit }) {
  const wanted = name.toLocaleLowerCase('de');
  return rows.find(row => {
    try {
      return row.name.toLocaleLowerCase('de') === wanted && JSON.parse(row.ingredients)[0]?.unit === unit;
    } catch {
      return false;
    }
  });
}

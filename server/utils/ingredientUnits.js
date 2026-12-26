/**
 * Units of parsed ingredients (POST /api/parse-ingredients) and of every saved shopping list.
 *
 * The recipe list keeps kitchen units (EL, Zehen, Dose …); the shopping list knows only g, ml,
 * Stück and NB. Foreign units (cup, lb, Tasse …) are converted on the server, never by the model,
 * so their amounts can be rounded like a cook would: „1 lb“ is 450 g, not 454 g.
 */

export const ALLOWED_DISPLAY_UNITS = new Set(['g', 'kg', 'ml', 'l', 'EL', 'TL', 'Stück', 'Zehe', 'Zehen', 'Scheibe', 'Scheiben', 'Bund', 'Dose', 'Packung', 'Becher', 'Beutel', 'Glas', 'Prise', 'Handvoll', 'Würfel', 'NB']);
export const ALLOWED_SHOPPING_UNITS = new Set(['g', 'ml', 'Stück', 'NB']);

// Allowed spellings regardless of case ("L", "el", "zehen"): unknown units fall back to
// "Stück" with the number unchanged, so "1 L Milch" used to become "1 Stück Milch".
const CANONICAL_UNITS = new Map([...ALLOWED_DISPLAY_UNITS, 'cup'].map(u => [u.toLowerCase(), u]));

/** "L" → "l", "zehen" → "Zehen"; anything else unchanged (trimmed). */
export function canonicalUnit(unit) {
  const u = String(unit ?? '').trim();
  return CANONICAL_UNITS.get(u.toLowerCase()) ?? u;
}

const SAME_AMOUNT = {
  'teaspoon': 'TL', 'teaspoons': 'TL', 'tsp': 'TL', 'teelöffel': 'TL',
  'tablespoon': 'EL', 'tablespoons': 'EL', 'tbsp': 'EL', 'tbl': 'EL', 'esslöffel': 'EL', 'eßlöffel': 'EL',
  'gramm': 'g', 'gram': 'g', 'grams': 'g', 'gr': 'g',
  'kilogramm': 'kg', 'kilogram': 'kg', 'kilograms': 'kg',
  'milliliter': 'ml', 'milliliters': 'ml', 'millilitre': 'ml', 'millilitres': 'ml',
  'liter': 'l', 'liters': 'l', 'litre': 'l', 'litres': 'l',
  'piece': 'Stück', 'pieces': 'Stück', 'stk': 'Stück', 'stck': 'Stück', 'stücke': 'Stück',
  'clove': 'Zehe', 'cloves': 'Zehen',
  'dosen': 'Dose', 'packungen': 'Packung', 'päckchen': 'Packung', 'pck': 'Packung', 'gläser': 'Glas', 'prisen': 'Prise',
  'msp': 'Prise', 'messerspitze': 'Prise', 'messerspitzen': 'Prise',
  'slice': 'Scheibe', 'slices': 'Scheiben',
  'bunch': 'Bund', 'bunches': 'Bund',
  'can': 'Dose', 'cans': 'Dose',
  'pack': 'Packung', 'package': 'Packung', 'packages': 'Packung',
  'jar': 'Glas', 'jars': 'Glas',
  'pinch': 'Prise', 'pinches': 'Prise',
  'handful': 'Handvoll', 'handfuls': 'Handvoll',
};

const SCALED = {
  'tasse': { unit: 'ml', factor: 240 }, 'tassen': { unit: 'ml', factor: 240 },
  'oz': { unit: 'g', factor: 28 }, 'ounce': { unit: 'g', factor: 28 }, 'ounces': { unit: 'g', factor: 28 },
  'fl oz': { unit: 'ml', factor: 30 }, 'fluid ounce': { unit: 'ml', factor: 30 }, 'fluid ounces': { unit: 'ml', factor: 30 },
  'lb': { unit: 'g', factor: 454 }, 'lbs': { unit: 'g', factor: 454 }, 'pound': { unit: 'g', factor: 454 }, 'pounds': { unit: 'g', factor: 454 },
  'pfund': { unit: 'g', factor: 500 },
  'pint': { unit: 'ml', factor: 470 }, 'pints': { unit: 'ml', factor: 470 }, 'pt': { unit: 'ml', factor: 470 },
  'quart': { unit: 'ml', factor: 950 }, 'quarts': { unit: 'ml', factor: 950 }, 'qt': { unit: 'ml', factor: 950 },
  'gallon': { unit: 'ml', factor: 3800 }, 'gallons': { unit: 'ml', factor: 3800 }, 'gal': { unit: 'ml', factor: 3800 },
  'cup': { unit: 'ml', factor: 240 }, 'cups': { unit: 'ml', factor: 240 }, 'c': { unit: 'ml', factor: 240 },
};

/** Foreign or English unit → { unit, factor } in the app's units, or null when unknown. */
export function aliasUnit(unit) {
  const u = String(unit || '').trim().toLowerCase().replace(/\.$/, '');
  if (SAME_AMOUNT[u]) return { unit: SAME_AMOUNT[u], factor: 1 };
  return SCALED[u] || null;
}

const SHOPPING_DOWNGRADE = {
  'TL': { unit: 'ml', factor: 5 },
  'EL': { unit: 'ml', factor: 15 },
  'l': { unit: 'ml', factor: 1000 },
  'kg': { unit: 'g', factor: 1000 },
  'Prise': { unit: 'g', factor: 0.5 },
  'Handvoll': { unit: 'g', factor: 30 },
  'Zehe': { unit: 'Stück', factor: 0.1 },
  'Zehen': { unit: 'Stück', factor: 0.1 },
};
// Kitchen units that are not in the display set but turn up in older or hand-made lists.
const SHOPPING_EXTRA = {
  'zweig': { unit: 'g', factor: 1 }, 'zweige': { unit: 'g', factor: 1 },
  'blatt': { unit: 'Stück', factor: 1 }, 'blätter': { unit: 'Stück', factor: 1 },
};

/**
 * Shopping path only: remaining kitchen units → g/ml/Stück. The shopping list applies the same
 * table to older stored lists (src/utils/shoppingListAggregator.ts, toShoppingUnit) — keep in step.
 */
export function toShoppingUnit(unit) {
  return SHOPPING_DOWNGRADE[unit] || SHOPPING_EXTRA[String(unit || '').toLowerCase()] || null;
}

/**
 * A converted g/ml amount the way a cook writes it: 454 → 450, 514.99 → 510, 55.02 → 55,
 * 79.21 → 80. Steps grow with the amount, so the error stays within a few percent —
 * less than the density estimate behind a cup → g conversion anyway.
 */
export function kitchenRound(x) {
  if (!(x > 0) || !Number.isFinite(x)) return x;
  const step = x < 2 ? 0.1 : x < 10 ? 0.5 : x < 30 ? 1 : x < 100 ? 5 : x < 1000 ? 10 : 50;
  return Number((Math.round(x / step) * step).toFixed(1));
}

const round2 = x => Math.round(x * 100) / 100;

// Gram/ml values that are US measures in disguise (1 lb = 454 g, 1 cup = 237 ml …).
const US_SIGNATURES = new Set([113, 227, 340, 341, 454, 680, 681, 907, 908, 1134, 1361, 118, 237, 473, 946, 158, 177, 316, 355, 710]);
const decimalPlaces = x => (String(x).split('.')[1] || '').length;

/**
 * A g/ml amount that only looks precise — a conversion leftover (283.25 g Milch, 454 g Bulgur).
 * Small amounts (22.5 g Petersilie, 1.25 g Kardamom) and round ones stay as they are.
 */
export function looksConverted(amount) {
  return amount > 0 && ((amount >= 30 && !Number.isInteger(amount)) || (amount >= 10 && decimalPlaces(amount) >= 2) || US_SIGNATURES.has(amount));
}

/**
 * „2 Zehen Knoblauchzehen“ → „2 Zehen Knoblauch“, „2 Stück Knoblauchzehen“ → „2 Zehen Knoblauch“.
 * Recipe list only (the shopping list buys bulbs).
 */
export function normalizeGarlic(ing) {
  const match = /^knoblauchzehen?\b/i.exec(ing.name);
  if (!match || !['Zehe', 'Zehen', 'Stück'].includes(ing.unit)) return ing;
  const name = `Knoblauch${ing.name.slice(match[0].length)}`;
  return { ...ing, name, unit: ing.amount > 1 || (ing.amountMax ?? 0) > 1 ? 'Zehen' : 'Zehe' };
}

/**
 * One shopping item in g/ml/Stück/NB with a rounded amount, whatever path built it (parser,
 * wok, recipe chat, older data): „1 [EL] Öl“ → 15 ml, „1 [L] Milch“ → 1000 ml, „3 [Zweige] Thymian“
 * → 3 g, an unknown or empty unit → Stück with the number unchanged.
 */
export function normalizeShoppingItem(ing) {
  let unit = canonicalUnit(ing.unit);
  let amount = Number(ing.amount) || 0;
  if (unit === 'Nach Belieben') unit = 'NB';
  let factor = 1;
  if (!ALLOWED_SHOPPING_UNITS.has(unit)) {
    const aliased = aliasUnit(unit);
    if (aliased) { unit = aliased.unit; factor *= aliased.factor; }
  }
  if (!ALLOWED_SHOPPING_UNITS.has(unit)) {
    const down = toShoppingUnit(unit);
    if (down) { unit = down.unit; factor *= down.factor; }
  }
  if (!ALLOWED_SHOPPING_UNITS.has(unit)) unit = 'Stück';
  // Rounded where a unit was converted here or the amount only looks precise; 22.5 g stays 22.5 g.
  const round = x => ((unit === 'g' || unit === 'ml') && (factor !== 1 || looksConverted(x)) ? kitchenRound(x * factor) : round2(x * factor));
  // The shopping list is one flat list: no subheadings.
  const { section: _section, ...rest } = ing;
  const out = { ...rest, amount: round(amount), unit };
  if (ing.amountMax != null && Number.isFinite(Number(ing.amountMax))) out.amountMax = round(Number(ing.amountMax));
  return out;
}

/** normalizeShoppingItem over a list; anything that is not a list of named items stays as it is. */
export function normalizeShoppingList(list) {
  if (!Array.isArray(list)) return list;
  return list.map(ing => (ing && typeof ing === 'object' && typeof ing.name === 'string' ? normalizeShoppingItem(ing) : ing));
}

const baseName = name => String(name || '').split(/[,(]/)[0].trim().toLowerCase();
const WEIGHT_IN_NAME = /\(\s*(?:ca\.?|etwa|je)?\s*(\d+(?:[.,]\d+)?)\s*(kg|g|l|ml)\b/i;
const GRAMS = { g: 1, ml: 1, kg: 1000, l: 1000 };

/** Grams (or ml) a recipe line states: its own g/ml/kg/l amount or „(ca. 2 kg)“ in the name. */
function statedGrams(ing) {
  const unit = canonicalUnit(ing.unit);
  if (GRAMS[unit] && ing.amount > 0) return ing.amount * GRAMS[unit];
  const inName = WEIGHT_IN_NAME.exec(ing.name);
  if (!inName) return null;
  const each = parseFloat(inName[1].replace(',', '.')) * GRAMS[inName[2].toLowerCase()];
  return unit === 'Stück' && ing.amount > 0 ? each * ing.amount : each;
}

/**
 * The shopping model sometimes slips by a factor of ten („22 kg Suppenhuhn“ from „1 Suppenhuhn
 * (ca. 2 kg)“). Where the recipe list states the weight of the same ingredient, a shopping amount
 * more than 3× off is replaced by it — at import, when both lists come from the same source line.
 * `onlyWeightInName`: for stored recipes, where either list may have been edited since, only the
 * unambiguous case is fixed (weight in the name of a piece line); the rest is reported in
 * `conflicts`. Returns the fixed list, what was fixed (`fixes`) and what was left (`conflicts`).
 */
export function fixShoppingOutliers(display, shopping, { onlyWeightInName = false } = {}) {
  const fixes = [];
  const conflicts = [];
  const fixed = shopping.map(item => {
    if (item.unit !== 'g' && item.unit !== 'ml') return item;
    const key = baseName(item.name);
    const lines = display.filter(d => baseName(d.name) === key);
    const weights = lines.map(statedGrams);
    if (!lines.length || weights.some(w => w == null)) return item;
    const total = weights.reduce((a, b) => a + b, 0);
    if (!(total > 0) || (item.amount <= total * 3 && item.amount >= total / 3)) return item;
    const note = `${item.name}: ${item.amount} ${item.unit} → ${kitchenRound(total)} ${item.unit}`;
    if (onlyWeightInName && lines.some(l => GRAMS[canonicalUnit(l.unit)])) {
      conflicts.push(`${item.name}: Einkauf ${item.amount} ${item.unit}, Rezept ${lines.map(l => `${l.amount} ${l.unit}`).join(' + ')}`);
      return item;
    }
    fixes.push(note);
    return { ...item, amount: kitchenRound(total) };
  });
  return { shopping: fixed, fixes, conflicts };
}

// A conversion factor as the model answers it. It often writes the German way („0,45“), which
// parseFloat read as 0 — and a 0 is neither cached nor converted (cups then stayed ml).
export function parseFactor(text) {
  const m = String(text || '').match(/\d+(?:[.,]\d+)?/);
  return m ? parseFloat(m[0].replace(',', '.')) || 0 : 0;
}

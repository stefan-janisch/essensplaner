/**
 * Recipe categories on the server: the allowed values, the category block of the AI import
 * prompts and the wok-portion rule for wok sauces. Keep the values in sync with
 * src/constants/categories.ts (same values, same order).
 */

export const RECIPE_CATEGORY_VALUES = [
  'hauptgericht', 'wok', 'beilage', 'vorspeise', 'suppe', 'salat', 'dessert', 'snack',
  'fruehstueck', 'getraenk', 'brot_gebaeck', 'sauce_dip', 'wok_sauce', 'sonstiges',
];

// 'wok' is reserved for dishes built in the Wokplaner (POST /api/meals/wok). An imported
// stir-fry recipe is a normal 'hauptgericht', so the AI imports never get to choose it.
export const IMPORT_CATEGORY_VALUES = RECIPE_CATEGORY_VALUES.filter(c => c !== 'wok');

const CATEGORY_DEFINITIONS = {
  hauptgericht: 'sättigendes Hauptgericht, auch fertige Wok- und Pfannengerichte, Currys, Pasta, Bowls',
  beilage: 'Beilage zu einem Hauptgericht (z.B. Reis, Kartoffeln, Knödel, Gemüsebeilage)',
  vorspeise: 'Vorspeise oder Fingerfood',
  suppe: 'Suppe oder Eintopf',
  salat: 'Salat',
  dessert: 'Dessert oder Süßspeise',
  snack: 'Snack für zwischendurch',
  fruehstueck: 'Frühstück (z.B. Porridge, Müsli, Pancakes, Eierspeisen)',
  getraenk: 'Getränk (z.B. Smoothie, Shake, Cocktail)',
  brot_gebaeck: 'Brot, Brötchen oder Gebäck',
  sauce_dip: 'Dips, Dressings, kalte Saucen und Saucen zum Servieren/Übergießen (z.B. Tzatziki, Hollandaise, Pesto, Bratensauce, Salatdressing) — NICHT für den Wok',
  wok_sauce: 'Sauce/Würzsauce, die beim Braten im Wok/Stir-Fry ins Gericht kommt (zum Ablöschen, Glasieren, Schwenken), z.B. Teriyaki-, Gochujang-, Erdnuss-, Pad-See-Ew-, Pad-Thai-, Kung-Pao-, Black-Bean-, Hoisin- oder Austernsaucen-Mischungen. Auch wenn die Quelle sie „Dipping Sauce“, „Condiment“ oder „Topping“ nennt, solange sie typischerweise für Wok-/Pfannengerichte, Bowls oder Nudeln asiatischer Art verwendet wird',
  sonstiges: 'alles andere (z.B. Gewürzmischungen, Grundrezepte)',
};

/**
 * Category block for the import prompts, used like RECIPE_TAGS_DOC: placed indented under the
 * "category" rule. Lists only IMPORT values, each with a one-line definition, and ends with the
 * tie-breaker between the two sauce categories (the Wokplaner only offers wok_sauce recipes).
 */
export const RECIPE_CATEGORY_DOC = `Erlaubte Werte:
${IMPORT_CATEGORY_VALUES.map(v => `  - ${v}: ${CATEGORY_DEFINITIONS[v]}`).join('\n')}
  Abgrenzung sauce_dip ↔ wok_sauce: Entscheidend ist die Basis der Sauce, NICHT wie die Quelle sie nennt („Dip“, „Dipping Sauce“, „Condiment“, „Topping“ sind bei asiatischen Saucen üblich).
  - wok_sauce: asiatische Würzsaucen auf Basis von Sojasauce/Tamari, Austern-, Fisch- oder Hoisinsauce, Gochujang, Miso oder Erdnuss/Satay (auch Teriyaki-, Sweet-Chili- und Black-Bean-Saucen) — damit kann man Wok-, Pfannen- und Nudelgerichte schwenken.
  - sauce_dip: alles auf Mayonnaise-, Joghurt-, Quark-, Ei-, Sahne- oder Butterbasis sowie Salatdressings — auch wenn Sojasauce oder Sesam darin ist (z.B. Sesam-Mayo-Dressing, Sriracha-Mayo) —, außerdem Tzatziki, Hummus, Guacamole, Pesto, Aioli, Hollandaise, Bratensaucen und BBQ-Sauce.`;

// A wok sauce's servings are WOK portions, so the Wokplaner can take "1 portion of sauce per
// wok portion" (× weniger/normal/mehr) without knowing the sauce. The JSON-LD classifier returns
// the same number under another field name.
const wokPortionsRule = (field) => `Ist category = wok_sauce, dann ist ${field} die Anzahl WOK-PORTIONEN, für die die GESAMTE Saucenmenge reicht — nicht die Portionsangabe der Quelle. Richtwert: 60–80 ml fertige Sauce (ca. 4–5 EL) pro Person für ein Wok-Hauptgericht; dickflüssige, sehr intensive Saucen (Pasten-, Erdnuss-, Austernsaucen-Basis) eher 40–60 ml. Rechne die Gesamtmenge aus den Zutaten (Flüssigkeiten, Pasten, Zucker usw.; Wasser zählt mit) und runde auf ganze Portionen, mindestens 1.`;

export const WOK_SAUCE_SERVINGS_RULE = wokPortionsRule('servings');
export const WOK_PORTIONS_RULE = wokPortionsRule('wokPortions');

/** categoryHint of the import endpoints: only 'wok_sauce' (set by the wok builder / the form) counts. */
export function isWokSauceHint(categoryHint) {
  return categoryHint === 'wok_sauce';
}

/** Prompt line for an import the user started as a wok sauce. */
export function wokSauceHint(field = 'servings') {
  return `Hinweis: Der Benutzer legt eine WOKSAUCE an — category ist wok_sauce, ${field} nach der Wok-Portionen-Regel.`;
}

export function normalizeImportCategory(value) {
  return IMPORT_CATEGORY_VALUES.includes(value) ? value : null;
}

/** Final category of an AI import: the wok-sauce hint wins over the model's choice. */
export function resolveImportCategory(value, categoryHint) {
  return isWokSauceHint(categoryHint) ? 'wok_sauce' : normalizeImportCategory(value);
}

/** Wok portions of a wok sauce: integer 1–20, or null when there is no usable number. */
export function clampWokPortions(n) {
  if (n === null || n === undefined || n === '') return null;
  const value = Number(n);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(20, Math.max(1, Math.round(value)));
}

/** Servings of an AI-imported recipe (1–100, default 2); for a wok sauce these are wok portions (1–20). */
export function importServings(category, raw) {
  const servings = Math.max(1, Math.min(100, Number(raw) || 2));
  return category === 'wok_sauce' ? (clampWokPortions(raw) ?? servings) : servings;
}

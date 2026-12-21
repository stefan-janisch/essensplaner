import { api } from '../api/client';

/**
 * ⚖️ Amount → grams for the gram popup of the recipe view ("1 TL Zimt ≈ 2,6 g").
 * Fixed factors are computed here; everything else goes to /api/convert-units, whose factors
 * come from the shared density cache `ingredient_conversions` (AI only on a miss, keyed by the
 * full ingredient name). Cached lookups don't count against the AI rate limit.
 */

/** Units with a fixed gram factor — no request. (kg is a weight already: a tap edits it like g.) */
const FIXED_GRAMS: Record<string, number> = { Pfund: 500 };

/** Spellings → the unit names the server's density cache knows (CONVERT_ALLOWED_UNITS). */
const UNIT_ALIASES: Record<string, string> = {
  Stk: 'Stück', 'Stk.': 'Stück', mL: 'ml', L: 'l', Msp: 'Messerspitze', 'Msp.': 'Messerspitze',
};

const SERVER_UNITS = new Set([
  'ml', 'l', 'EL', 'TL', 'cup', 'cups', 'Tasse', 'Tassen', 'Stück', 'Zehe', 'Zehen', 'Scheibe', 'Scheiben',
  'Bund', 'Dose', 'Packung', 'Becher', 'Beutel', 'Glas', 'Prise', 'Messerspitze', 'Spritzer', 'Handvoll', 'Würfel',
]);

const serverUnit = (unit: string) => UNIT_ALIASES[unit] ?? unit;

/** Whether an amount in this unit can be shown in grams (g itself and „nach Belieben“ not). */
export function canConvertToGrams(unit: string): boolean {
  return unit in FIXED_GRAMS || SERVER_UNITS.has(serverUnit(unit));
}

/** Whether the factor is a fixed one (Pfund) rather than an estimate. */
export function isExactGramUnit(unit: string): boolean {
  return unit in FIXED_GRAMS;
}

// Per page load; a failed request is dropped from the cache so a later tap can retry.
const factorCache = new Map<string, Promise<number>>();

/** Grams per 1 `unit` of the ingredient; 0 = not convertible. Rejects when the request fails. */
export function gramsPerUnit(ingredient: string, unit: string): Promise<number> {
  if (unit in FIXED_GRAMS) return Promise.resolve(FIXED_GRAMS[unit]);
  const fromUnit = serverUnit(unit);
  if (!SERVER_UNITS.has(fromUnit)) return Promise.resolve(0);
  const key = `${ingredient.trim().toLowerCase()}|${fromUnit}`;
  let pending = factorCache.get(key);
  if (!pending) {
    pending = api.post<{ results: { factor: number }[] }>('/api/convert-units', {
      conversions: [{ ingredient, fromUnit, toUnit: 'g' }],
    }).then(data => {
      const factor = Number(data.results?.[0]?.factor);
      return isFinite(factor) && factor > 0 ? factor : 0;
    });
    pending.catch(() => factorCache.delete(key));
    factorCache.set(key, pending);
  }
  return pending;
}

const de = (n: number) => String(n).replace('.', ',');

/** Grams for reading off a scale — always g, even past 1 kg: under 10 g one decimal, under 100 whole, then steps of 5. */
export function formatGrams(lo: number, hi: number | null = null): string {
  const values = hi != null ? [lo, hi] : [lo];
  const round = (v: number) => (v >= 100 ? Math.round(v / 5) * 5 : v >= 10 ? Math.round(v) : Math.round(v * 10) / 10);
  return `${values.map(v => de(round(v))).join('–')} g`;
}

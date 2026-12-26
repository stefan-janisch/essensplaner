/**
 * Plain water stays in the recipe but is never bought. Bottled or flavoured waters (Mineralwasser,
 * Sodawasser, Kokoswasser, Rosenwasser, Tonic Water) and "Wasser oder Brühe" stay on the list.
 * Server copy: isPlainWater in server/utils/ingredientLines.js — keep both in step.
 */
import type { Ingredient } from '../types';
import { stripCallouts } from './recipeCallouts';
import { firstMentions } from './ingredientOrder';

const WATER_WORDS = new Set(['wasser', 'leitungswasser', 'trinkwasser', 'eiswasser', 'kochwasser', 'nudelwasser', 'pastawasser', 'salzwasser', 'water']);
const WATER_QUALIFIERS = new Set([
  'kalt', 'kaltes', 'kalter', 'kalte', 'kaltem', 'eiskalt', 'eiskaltes', 'eiskaltem', 'kühl', 'kühles', 'lauwarm', 'lauwarmes', 'lauwarmem',
  'warm', 'warmes', 'warmem', 'heiß', 'heißes', 'heißem', 'heiss', 'heisses', 'kochend', 'kochendes', 'kochendem', 'siedend', 'siedendes',
  'zimmerwarm', 'zimmerwarmes', 'gefiltert', 'gefiltertes', 'abgekocht', 'abgekochtes', 'frisch', 'frisches', 'etwas', 'mehr', 'extra',
  'cold', 'iced', 'ice', 'hot', 'boiling', 'lukewarm', 'tap', 'filtered', 'room', 'temperature', 'more', 'plus',
]);

/** True for plain water ("Wasser", "heißes Wasser", "Wasser (bei Bedarf mehr)", "Eiswasser zum Abschrecken"). */
export function isPlainWater(name: string | undefined | null): boolean {
  const base = String(name || '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ').split(/[,;]/)[0]
    .replace(/\s(?:für|zum|zur|zu|nach|bei|als|falls|wenn|optional|for|to|as|if)\b.*$/, '');
  const words = base.replace(/[.:+/–-]/g, ' ').split(/\s+/).filter(Boolean);
  return words.some(w => WATER_WORDS.has(w)) && words.every(w => WATER_WORDS.has(w) || WATER_QUALIFIERS.has(w));
}

// Sections after the steps (server/recipeStyle.js A5) and the source's notes: water there is no use.
const EXTRA_SECTION_RE = /^##\s+(?:Tipps?|Vorbereiten|Aufbewahren|Varianten?|Zeitplan|Hinweise|Anmerkungen|Notes)\b.*$/im;
// „{120 ml} Wasser“, „{1 l} kaltes Wasser“, „2 EL heißes Wasser“ (up to two words in between).
const NUM = String.raw`\d+(?:[.,]\d+)?|\d*\s?[½¼¾]|\d+\/\d+`;
const AMOUNT = String.raw`(${NUM})(?:\s*[–-]\s*(${NUM}))?\s*(ml|l|g|EL|TL)\.?`;
const WATER_AMOUNT_RE = new RegExp(String.raw`(?:\{\s*${AMOUNT}\s*\}|\b${AMOUNT})\s+(?:\p{Ll}+\s+){0,2}Wasser\b`, 'gu');
const WATER_RE = /(?<![\p{L}-])Wasser(?![\p{L}-])/u;
const GRAMS: Record<string, number> = { ml: 1, l: 1000, g: 1, EL: 15, TL: 5 };

const number = (raw: string) => {
  const t = raw.replace(/\s+/g, '');
  const glyph = t.match(/^(\d*)([½¼¾])$/);
  if (glyph) return Number(glyph[1] || 0) + { '½': 0.5, '¼': 0.25, '¾': 0.75 }[glyph[2]]!;
  const frac = t.match(/^(\d+)\/(\d+)$/);
  return frac ? Number(frac[1]) / Number(frac[2]) : parseFloat(t.replace(',', '.'));
};

/**
 * The water the steps use, when the source listed none („Mit Hühnersuppe und Wasser aufgießen …
 * falls nötig {120 ml} Wasser zugießen“): the amounts in front of „Wasser“ summed up (in g like the
 * other liquids, EL/TL as they are), else „nach Belieben“. Compounds (Wasserbad, Salzwasser,
 * Rosenwasser) are no plain water; null when the steps never use it.
 */
export function waterFromSteps(recipeText: string | undefined | null): Ingredient | null {
  const text = String(recipeText || '');
  const cut = text.search(EXTRA_SECTION_RE);
  const steps = cut >= 0 ? text.slice(0, cut) : text;
  if (!WATER_RE.test(steps.replace(/^#{1,6}\s.*$/gm, ''))) return null;
  const amounts = [...steps.matchAll(WATER_AMOUNT_RE)].map(m => {
    const [lo, hi, unit] = m[1] ? [m[1], m[2], m[3]] : [m[4], m[5], m[6]];
    return { lo: number(lo), hi: hi ? number(hi) : null, unit };
  }).filter(a => a.lo > 0);
  if (!amounts.length) return { name: 'Wasser', amount: 1, unit: 'NB' };
  const spoon = amounts.every(a => a.unit === amounts[0].unit && (a.unit === 'EL' || a.unit === 'TL')) ? amounts[0].unit : null;
  const factor = (unit: string) => (spoon ? 1 : GRAMS[unit]);
  const amount = amounts.reduce((sum, a) => sum + a.lo * factor(a.unit), 0);
  const amountMax = amounts.some(a => a.hi != null) ? amounts.reduce((sum, a) => sum + (a.hi ?? a.lo) * factor(a.unit), 0) : null;
  const round = (v: number) => (spoon ? Math.round(v * 4) / 4 : Math.round(v));
  return { name: 'Wasser', amount: round(amount), ...(amountMax != null && amountMax > amount ? { amountMax: round(amountMax) } : {}), unit: spoon ?? 'g' };
}

/**
 * The list with the steps' water added, when it lists none: placed after the ingredient the steps
 * name last before the water (its section too), so the sort by order of use keeps it there.
 */
export function withWaterFromSteps(ingredients: Ingredient[], recipeText: string | undefined | null): { ingredients: Ingredient[]; added: boolean } {
  if (!ingredients.length || ingredients.some(i => isPlainWater(i.name))) return { ingredients, added: false };
  const water = waterFromSteps(recipeText);
  if (!water) return { ingredients, added: false };
  const steps = stripCallouts(String(recipeText)).replace(/^#{1,6}\s.*$/gm, '');
  const at = steps.search(WATER_RE);
  const first = firstMentions(ingredients, steps);
  let after = -1;
  first.forEach((pos, i) => { if (pos >= 0 && (at < 0 || pos <= at) && (after < 0 || pos >= first[after])) after = i; });
  if (after < 0) after = ingredients.length - 1;
  const section = ingredients[after].section;
  const item: Ingredient = { ...water, ...(section ? { section } : {}) };
  return { ingredients: [...ingredients.slice(0, after + 1), item, ...ingredients.slice(after + 1)], added: true };
}

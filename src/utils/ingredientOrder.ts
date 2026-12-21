import type { Ingredient } from '../types/index.js';
import { groupBySection } from './ingredientSections';
import { toAustrianName } from './austrianTerms';
import { stripCallouts } from './recipeCallouts';

/**
 * Ingredient list in order of use („Zutaten in Reihenfolge der Verwendung“, the rule
 * INGREDIENT_ORDER_RULE in server/recipeStyle.js). The AI prompts that write a list follow the
 * rule themselves; imports copy the source's list, so the recipe form sorts it afterwards by where
 * the text first names each ingredient. Works on German nouns (capitalized words): the main noun
 * of an ingredient name ("Rote Linsen" → Linsen, "Tomaten aus der Dose" → Tomaten) is matched
 * against every noun of the text, also cut forms and tails ("Zwiebelwürfel", "Öl" for Olivenöl).
 * A text noun counts only for the ingredient(s) it matches best. The recipe view finds the
 * tappable ingredients with the same matching (recipeInline.ts).
 *
 * Sections stay as they are; sorting happens inside each one. An ingredient the text never names
 * stays right after the one it followed. With too few matches the list is left alone.
 */

const NOUN_RE = /\p{Lu}\p{Ll}+/gu;
/** Container and counting words: never the noun that names an ingredient. */
const GENERIC = new Set(['dose', 'dosen', 'glas', 'gläser', 'packung', 'packungen', 'pkg', 'bund', 'stück', 'stk',
  'prise', 'prisen', 'becher', 'tasse', 'tassen', 'handvoll', 'scheibe', 'scheiben', 'zehe', 'zehen', 'liter',
  'gramm', 'msp', 'beutel', 'würfel', 'schuss', 'spritzer', 'tl', 'el', 'blatt', 'blätter']);
const SUFFIXES = ['innen', 'en', 'er', 'es', 'e', 'n', 's'];

/** Lower case, plural umlauts folded („Walnüsse“ → walnuss, „Hühner“ → huhn); „öl“ stays. The
 * word lists below are written in this folded form. */
const fold = (word: string) => word.toLowerCase().replace(/ä/g, 'a').replace(/ü/g, 'u').replace(/ö(?!l)/g, 'o');

function stem(word: string): string {
  const w = fold(word);
  for (const suffix of SUFFIXES) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) return w.slice(0, -suffix.length);
  }
  return w;
}

/** The main noun of an ingredient name (stemmed), or null. Cut before „in/aus/mit …“ and „oder“:
 * "Tomaten getrocknet in Öl" → Tomaten, "Öl oder Ghee" → Öl. */
export function ingredientKeyword(name: string): string | null {
  const base = name.split(/[,(]/)[0].split(/\s(?:in|im|aus|mit|vom|von|für|zum|zur|nach|ohne|oder|und)\s/)[0];
  const words = base.split(/[\s/-]+/).filter(Boolean);
  const nouns = words.filter(w => /^\p{Lu}/u.test(w) && !GENERIC.has(w.toLowerCase()));
  const pick = nouns.length ? nouns[nouns.length - 1] : words.filter(w => w.length >= 3 && !GENERIC.has(w.toLowerCase())).pop();
  if (!pick) return null;
  const clean = pick.replace(/[^\p{L}]/gu, '');
  return clean.length >= 2 ? stem(clean) : null;
}

/** Keywords of a name as written and in Austrian: lists and texts may use either („Hefe“ / „Germ“). */
export function ingredientKeywords(name: string): string[] {
  const keywords = [ingredientKeyword(toAustrianName(name)), ingredientKeyword(name)];
  return [...new Set(keywords.filter((k): k is string => !!k))];
}

const INFLECTION_RE = /^(?:e|i|n|s|r|er|en|es|ns|rn)$/;
/** Cut and form words (stems) that may separate the word in the text from the one in the list. */
const FORM_RE = /^(?:e|n|en|er|s|es)?(?:wurfel|scheib|streif|stuck|ring|zeh|spalt|halft|viertel|filet|blatt|kern|knoll|schot|stang|flock|korn|zweig|ros|teil|grun|fleisch)/;
/** Spices where the powder IS the ingredient — Back-, Milch- or Knoblauchpulver are another one. */
const POWDER_RE = /^(?:paprika|chili|curry|kakao|kurkuma|zimt|kreuzkummel)pulv/;
/** „Ingwerwurzel“ is Ingwer, „Petersilienwurzel“ is not Petersilie. */
const ROOT_SPICE_RE = /^(?:ingwer|kurkuma|galgant)wurz/;
/** Nouns that only share their tail with an ingredient: „Sauce“ is the dish, not the Sojasauce. */
const VAGUE_TAILS = new Set(['sauc', 'soß', 'teig', 'supp', 'crem', 'creme', 'mass', 'wass', 'pfeff', 'marinad', 'pulv',
  'mischung', 'past', 'saft', 'salat', 'nuss', 'schal', 'blatt', 'stuck', 'scheib', 'zeh', 'wurfel']);
/** Erdäpfel are potatoes, Granatäpfel no apples. */
const FALSE_TAIL_RE = /(?:erd|granat)apfel$/;

/**
 * How well a noun of the text names an ingredient: 3 same word, 2 a form of it („Zwiebelwürfel“,
 * „Knoblauch“ for Knoblauchzehen), 1 only the same tail („Öl“ for Olivenöl), 0 no. Strict on
 * purpose: a shared beginning alone says nothing („Weißen“ / Weißweinessig, „Bohnenflüssigkeit“).
 */
export function matchScore(textNoun: string, keyword: string): number {
  const a = stem(textNoun);
  const b = keyword;
  if (a === b) return 3;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (long.startsWith(short)) {
    const rest = long.slice(short.length);
    // Inflected forms the stemmer leaves apart ("Eier" / "Ei"), not "Sesam" / "Sesamöl" or "Eis" / "Ei".
    if (short.length >= 2 && INFLECTION_RE.test(rest) && long !== 'eis') return 3;
    if (POWDER_RE.test(long) || ROOT_SPICE_RE.test(long)) return 2;
    return short.length >= 4 && FORM_RE.test(rest) ? 2 : 0;
  }
  // "Öl" for Olivenöl, "Dosentomaten" for Tomaten.
  if (long.endsWith(short) && (short.length >= 3 || short === 'öl') && long.length >= short.length + 3) {
    return VAGUE_TAILS.has(short) || FALSE_TAIL_RE.test(long) ? 0 : 1;
  }
  return 0;
}

/** The entries (by index) a noun names best; none when only a shared tail fits several of them. */
export function bestMatches(noun: string, keywordsOf: string[][]): number[] {
  let top = 0;
  let hits: number[] = [];
  keywordsOf.forEach((keywords, i) => {
    const score = Math.max(0, ...keywords.map(k => matchScore(noun, k)));
    if (score === 0 || score < top) return;
    if (score > top) { top = score; hits = []; }
    hits.push(i);
  });
  return top < 3 && hits.length > 1 ? [] : hits;
}

const ELLIPSIS_RE = /^-\s(?:und|oder|bzw\.)\s(\p{Lu}\p{L}+)/u;
/** „Ober-/Unterhitze“, „Rinder-/Kalbsfond“: the first half of a slashed pair is no word of its own
 * (else „Ober“ would name the Schlagobers). Shared with the recipe view's chips (recipeInline.ts). */
export const SLASHED_PART_RE = /^-\//;

/** Position of each ingredient's first mention in the text (-1: not found). */
export function firstMentions(ingredients: Ingredient[], text: string): number[] {
  const keywords = ingredients.map(i => ingredientKeywords(i.name));
  const first = ingredients.map(() => -1);
  for (const m of text.matchAll(NOUN_RE)) {
    // „Rinds- und Schweinsfaschiertes“: the first half is the beginning of a name.
    const after = text.slice(m.index + m[0].length);
    if (SLASHED_PART_RE.test(after)) continue;
    const second = after.match(ELLIPSIS_RE)?.[1];
    const half = fold(m[0]);
    const completes = (k: string) => k.startsWith(half) && k.length >= half.length + 3 && stem(second!).endsWith(k.slice(half.length));
    const hits = second ? keywords.flatMap((ks, i) => (ks.some(completes) ? [i] : [])) : bestMatches(m[0], keywords);
    for (const i of hits) if (first[i] < 0) first[i] = m.index;
  }
  return first;
}

/** Share of ingredients the text must name before the list is sorted (else guessing does harm). */
const MIN_FOUND_SHARE = 0.8;

/**
 * The list sorted by first use in `recipeText`. Returned as it was (`changed` false) when nothing
 * moved, when the text names too few of the ingredients (spices summed up as „die Gewürze“), or
 * when two entries of a section share their main noun ("Mehl griffig" … "Mehl glatt" for the
 * Béchamel, or the same item for two components without subheadings) — both would land on the
 * same first mention.
 */
export function sortByOrderOfUse<T extends Ingredient>(ingredients: T[], recipeText: string): { ingredients: T[]; changed: boolean } {
  const unchanged = { ingredients, changed: false };
  if (!recipeText?.trim() || ingredients.length < 2) return unchanged;
  const seen = new Set<string>();
  for (const ing of ingredients) {
    const key = `${ing.section ?? ''}|${ingredientKeyword(ing.name) ?? ing.name.trim().toLowerCase()}`;
    if (seen.has(key)) return unchanged;
    seen.add(key);
  }
  // Headings („### Melanzani“) and boxes (a Vorab line about the beans) name ingredients too early.
  const steps = stripCallouts(recipeText).replace(/^#{1,6}\s.*$/gm, '');
  const first = firstMentions(ingredients, steps);
  const found = first.filter(p => p >= 0).length;
  if (found < 2 || found < ingredients.length * MIN_FOUND_SHARE) return unchanged;

  const sorted: T[] = [];
  for (const group of groupBySection(ingredients)) {
    let prevKey = -1;
    const keyed = group.items.map(({ ing, index }, order) => {
      const key = first[index] >= 0 ? first[index] : prevKey;
      prevKey = key;
      return { ing, key, order };
    });
    keyed.sort((a, b) => a.key - b.key || a.order - b.order);
    sorted.push(...keyed.map(k => k.ing));
  }
  const changed = sorted.some((ing, i) => ing !== ingredients[i]);
  return changed ? { ingredients: sorted, changed } : unchanged;
}

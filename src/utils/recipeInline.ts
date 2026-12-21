import type { Ingredient } from '../types/index.js';
import { splitQuantities } from './recipeQuantities';
import { SLASHED_PART_RE, bestMatches, ingredientKeyword, ingredientKeywords } from './ingredientOrder';

/**
 * Finds what the recipe view makes tappable in a step, without AI and in every stored recipe:
 * times („25–30 Min.“ → timer), temperatures („180 °C“ → badge) and the ingredients of the list
 * (tap → amount). Scaled {…} quantities are handled on the way (recipeQuantities.ts).
 */

export type InlinePart =
  | { type: 'text'; text: string }
  | { type: 'qty'; text: string; original: string }
  /** `id`: running number of the time in the text, set by the view to tell its timers apart. */
  | { type: 'time'; text: string; seconds: number; id?: number }
  | { type: 'temp'; text: string }
  | { type: 'ing'; text: string; indexes: number[] };

const NUM = String.raw`(?:\d+(?:[.,]\d+)?\s?[½¼¾]?|[½¼¾])`;
const UNIT = String.raw`(?:Stunden?|Std\.?|hours?|h|Minuten?|Min\.?|minutes?|mins?\.?|Sekunden?|Sek\.?|seconds?)(?!\p{L})`;
const TIME = String.raw`(?:ca\.\s?)?(?<!\p{L}|\d|[.,/–-])${NUM}(?:\s?(?:[–-]|bis)\s?${NUM})?\s?${UNIT}(?:\s(?:und\s)?${NUM}\s?(?:Minuten?|Min\.?|min)(?!\p{L}))?`;
const TEMP = String.raw`(?<!\p{L}|\d|[.,/–-])[−-]?\d{1,3}(?:[.,]\d)?(?:\s?[–-]\s?\d{1,3}(?:[.,]\d)?)?\s?(?:°(?:\s?[CF](?!\p{L}))?|Grad(?:\s(?:Celsius|Fahrenheit))?(?!\p{L}|-))`;
const TOKEN_RE = new RegExp(`(?<time>${TIME})|(?<temp>${TEMP})`, 'gu');
const NOUN_RE = /\p{Lu}\p{L}+/gu;

/** „8 Min. vor Ende“, „20 Min. pro 500 g“: a point in time or a rule of thumb, nothing to set. */
const NOT_A_TIMER_AFTER = /^\s*(?:pro|je)\s|^\s*(?:vor|before)\s/;
const MIN_TIMER_SECONDS = 30;
const MAX_TIMER_SECONDS = 24 * 3600;
const GLYPHS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75 };

function toNumber(raw: string): number {
  const glyph = raw.match(/[½¼¾]/)?.[0];
  const digits = raw.replace(/[½¼¾\s]/g, '').replace(',', '.');
  return (digits ? parseFloat(digits) : 0) + (glyph ? GLYPHS[glyph] : 0);
}

const unitSeconds = (unit: string) => (/^(?:S(?:td|tu)|h)/.test(unit) ? 3600 : /^(?:Sek|s)/.test(unit) ? 1 : 60);

/** Timer length of a time expression in seconds — the longer value of a range. Null: no timer. */
export function timeToSeconds(text: string): number | null {
  const parts = [...text.matchAll(new RegExp(`(?:(${NUM})\\s?(?:[–-]|bis)\\s?)?(${NUM})\\s?(${UNIT})`, 'gu'))];
  if (!parts.length) return null;
  const total = parts.reduce((sum, m) => sum + Math.max(m[1] ? toNumber(m[1]) : 0, toNumber(m[2])) * unitSeconds(m[3]), 0);
  const seconds = Math.round(total);
  return seconds >= MIN_TIMER_SECONDS && seconds <= MAX_TIMER_SECONDS ? seconds : null;
}

/** „Für den Teig“ → „teig“ */
const sectionKey = (s: string) => {
  const name = s.replace(/^für\s+(?:den|die|das)\s+/i, '').trim();
  return ingredientKeyword(name) ?? name.toLowerCase();
};

export interface IngredientFinder {
  /** List indexes of the ingredient(s) a noun names, in the given step section first. */
  find: (noun: string, section?: string) => number[];
}

export function createIngredientFinder(ingredients: Ingredient[]): IngredientFinder {
  const entries = ingredients.map((ing, index) => ({
    index,
    keywords: ingredientKeywords(ing.name),
    section: ing.section ? sectionKey(ing.section) : '',
    hasAmount: ing.amount > 0 && ing.unit !== 'NB' && ing.unit !== 'Nach Belieben',
  }));
  const best = (noun: string, pool: typeof entries) => {
    const hits = bestMatches(noun, pool.map(e => e.keywords)).map(i => pool[i]);
    // An unmeasured namesake („Salz, nach Belieben“) makes the amount misleading.
    return hits.some(h => !h.hasAmount) ? [] : hits.map(h => h.index);
  };
  return {
    find(noun, section) {
      const key = section ? sectionKey(section) : '';
      const own = key ? entries.filter(e => e.section && (e.section === key || e.section.includes(key) || key.includes(e.section))) : [];
      const hits = own.length ? best(noun, own) : [];
      return hits.length ? hits : best(noun, entries);
    },
  };
}

export interface InlineOptions {
  scale: number;
  finder?: IngredientFinder;
  section?: string;
  /** Ingredients already marked in this step — only the first mention gets the dotted line. */
  seen?: Set<string>;
}

/** Amount written right before the noun („200 g kalte“): the tap would only repeat it. */
const WRITTEN_AMOUNT_RE = /(?:^|[\s(])(?:\d[\d.,/]*|[½¼¾])\s?(?:g|kg|ml|l|EL|TL|Stück|Prisen?|Dosen?|Zehen?)?\s+(?:\p{Ll}+,?\s+){0,2}$/u;
const AFTER_QTY_RE = /^\s+(?:\p{Ll}+,?\s+){0,2}$/u;
/** „2 EL vom Öl“ is a part of it — there the total is worth a tap. */
const PART_OF_RE = /\s(?:vom|von|der|des)\s/;

function pushNouns(text: string, afterQty: boolean, parts: InlinePart[], opts: InlineOptions) {
  const push = (t: string) => { if (t) parts.push({ type: 'text', text: t }); };
  if (!opts.finder) return push(text);
  let last = 0;
  for (const m of text.matchAll(NOUN_RE)) {
    const after = text.slice(m.index + m[0].length);
    if (/^-\s/.test(after) || SLASHED_PART_RE.test(after)) continue; // „Rinds- und Schweinsfaschiertes“, „Ober-/Unterhitze“
    const indexes = opts.finder.find(m[0], opts.section);
    if (!indexes.length) continue;
    const key = indexes.join(',');
    if (opts.seen?.has(key)) continue;
    opts.seen?.add(key);
    const before = text.slice(0, m.index);
    const amountGiven = !PART_OF_RE.test(before.slice(-20))
      && ((afterQty && AFTER_QTY_RE.test(before)) || (Math.abs(opts.scale - 1) < 1e-6 && WRITTEN_AMOUNT_RE.test(before)));
    if (amountGiven) continue;
    push(text.slice(last, m.index));
    parts.push({ type: 'ing', text: m[0], indexes });
    last = m.index + m[0].length;
  }
  push(text.slice(last));
}

/** One run of recipe text → plain text, scaled quantities, timers, temperatures, ingredients. */
export function splitInline(text: string, opts: InlineOptions): InlinePart[] {
  const parts: InlinePart[] = [];
  let afterQty = false;
  for (const piece of splitQuantities(text, opts.scale)) {
    if (typeof piece !== 'string') {
      parts.push(piece.scaled ? { type: 'qty', text: piece.text, original: piece.original } : { type: 'text', text: piece.text });
      afterQty = true;
      continue;
    }
    let last = 0;
    for (const m of piece.matchAll(TOKEN_RE)) {
      const before = piece.slice(0, m.index);
      const after = piece.slice(m.index + m[0].length);
      let part: InlinePart;
      if (m.groups?.time) {
        const seconds = NOT_A_TIMER_AFTER.test(after) ? null : timeToSeconds(m[0]);
        if (seconds == null) continue;
        part = { type: 'time', text: m[0], seconds };
      } else {
        // „um 45 Grad drehen“ is an angle.
        if (/\bum\s$/.test(before)) continue;
        part = { type: 'temp', text: m[0] };
      }
      pushNouns(piece.slice(last, m.index), afterQty, parts, opts);
      afterQty = false;
      parts.push(part);
      last = m.index + m[0].length;
    }
    pushNouns(piece.slice(last), afterQty, parts, opts);
    afterQty = false;
  }
  return parts;
}

/** „250 g“, „2–3 EL“, „2“ (pieces) at the shown servings — same rounding as the ingredient list. */
export function ingredientAmount(ing: Ingredient, scale: number): string {
  const num = (n: number) => String(Number((n * scale).toFixed(n * scale < 1 ? 2 : 1))).replace('.', ',');
  const range = ing.amountMax != null ? `–${num(ing.amountMax)}` : '';
  return `${num(ing.amount)}${range}${ing.unit && ing.unit !== 'Stück' ? ` ${ing.unit}` : ''}`;
}

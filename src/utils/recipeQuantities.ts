/**
 * Scalable quantities in recipe texts: "{200 g} Butter", "{2 EL} vom Öl", "{1–2} Zwiebeln"
 * (writing rules: server/recipeStyle.js). The recipe view multiplies them with the same factor
 * as the ingredient list; temperatures, times and sizes are written without braces and stay.
 */

export type QuantityPart = string | { text: string; original: string; scaled: boolean };

const NUM = String.raw`(?:\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d*\s?[½¼¾⅓⅔⅛]|\d+\/\d+)`;
const BODY_RE = new RegExp(String.raw`^\s*(${NUM})(?:\s*[–-]\s*(${NUM}))?(?:\s+([A-Za-zÄÖÜäöüß.]{1,12}))?\s*$`);
const MARKER_RE = /\{([^{}\n]{1,24})\}/g;

const GLYPHS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const QUARTERS: Record<number, string> = { 0.25: '¼', 0.5: '½', 0.75: '¾' };

const SPOON_UNITS = new Set(['el', 'tl', 'prise', 'prisen', 'msp', 'msp.']);
// Unit words that change with the number ("1 Prise", "2 Prisen").
const PLURALS: [string, string][] = [
  ['Prise', 'Prisen'], ['Dose', 'Dosen'], ['Zehe', 'Zehen'], ['Packung', 'Packungen'],
  ['Flasche', 'Flaschen'],  ['Scheibe', 'Scheiben'], ['Stange', 'Stangen'], ['Glas', 'Gläser'], ['Tasse', 'Tassen'],
];

/** "1,5" / "1 1/2" / "1½" / "½" / "3/4" → number. */
export function parseQuantity(raw: string): number {
  const t = raw.replace(/\s+/g, ' ').trim();
  let m = t.match(/^(\d+)? ?([½¼¾⅓⅔⅛])$/);
  if (m) return (m[1] ? Number(m[1]) : 0) + GLYPHS[m[2]];
  m = t.match(/^(?:(\d+) )?(\d+)\/(\d+)$/);
  if (m) return (m[1] ? Number(m[1]) : 0) + Number(m[2]) / Number(m[3]);
  return parseFloat(t.replace(',', '.'));
}

const de = (n: number) => String(Number(n.toFixed(2))).replace('.', ',');

/** Nearest step (¼ for spoons, ½ for counts), at least one step, with ½/¼/¾ glyphs. */
function stepped(v: number, step: number): string {
  const q = Math.max(step, Math.round(v / step) * step);
  const whole = Math.floor(q + 1e-9);
  const frac = Math.round((q - whole) * 100) / 100;
  return frac ? `${whole || ''}${QUARTERS[frac]}` : String(whole);
}

/** Grams/ml for the kitchen scale: under 10 to ½, under 100 whole, from 100 on to 5. */
export function roundMetric(v: number): number {
  if (v >= 100) return Math.round(v / 5) * 5;
  if (v >= 10) return Math.round(v);
  return Math.max(0.5, Math.round(v * 2) / 2);
}

function unitFor(unit: string, top: number): string {
  for (const [one, many] of PLURALS) {
    if (unit === one || unit === many) return top > 1 ? many : one;
  }
  return unit;
}

/** Scaled marker value, e.g. (150, null, 'g') → "150 g", (1500, null, 'g') → "1,5 kg". */
export function formatQuantity(lo: number, hi: number | null, unit: string): string {
  const u = unit.toLowerCase();
  const values = hi != null ? [lo, hi] : [lo];
  const top = hi ?? lo;
  if (u === 'g' || u === 'kg' || u === 'ml' || u === 'l') {
    const toBase = u === 'kg' || u === 'l' ? 1000 : 1;
    const isWeight = u === 'g' || u === 'kg';
    if (top * toBase >= 1000) {
      return `${values.map(v => de(Math.round((v * toBase) / 50) * 50 / 1000)).join('–')} ${isWeight ? 'kg' : 'l'}`;
    }
    return `${values.map(v => de(roundMetric(v * toBase))).join('–')} ${isWeight ? 'g' : 'ml'}`;
  }
  const step = SPOON_UNITS.has(u) ? 0.25 : 0.5;
  const nums = values.map(v => stepped(v, step)).join('–');
  return unit ? `${nums} ${unitFor(unit, top)}` : nums;
}

/** A saved amount as written in a recipe: ½/¼/¾ for spoons and pieces, else a German decimal. */
function asSaved(n: number, metric: boolean): string {
  const whole = Math.floor(n + 1e-9);
  const frac = Math.round((n - whole) * 100) / 100;
  if (!metric && QUARTERS[frac]) return `${whole || ''}${QUARTERS[frac]}`;
  return de(n);
}

/**
 * An ingredient's amount in the recipe view and its chips: at the saved servings as saved
 * („1½ EL“, „0,5 g“), scaled with the same kitchen rounding as the {…} markers in the text
 * („¾ Prise“, „1,5 kg“) — never „0.7 Stück“.
 */
export function formatIngredientAmount(amount: number, amountMax: number | null | undefined, unit: string, scale = 1): string {
  const hi = amountMax != null && amountMax > amount ? amountMax : null;
  if (Math.abs(scale - 1) >= 1e-6) return formatQuantity(amount * scale, hi != null ? hi * scale : null, unit);
  const metric = ['g', 'kg', 'ml', 'l'].includes(unit.toLowerCase());
  const nums = [amount, ...(hi != null ? [hi] : [])].map(n => asSaved(n, metric)).join('–');
  return unit ? `${nums} ${unitFor(unit, hi ?? amount)}` : nums;
}

/** The text of one marker body at `scale`, or null when "{…}" is not a quantity. */
export function scaleQuantity(body: string, scale: number): string | null {
  const m = body.match(BODY_RE);
  if (!m) return null;
  if (Math.abs(scale - 1) < 1e-6) return body.trim().replace(/\s+/g, ' ');
  const lo = parseQuantity(m[1]) * scale;
  const hi = m[2] ? parseQuantity(m[2]) * scale : null;
  if (!isFinite(lo) || (hi != null && !isFinite(hi))) return null;
  return formatQuantity(lo, hi, m[3] || '');
}

/** Splits a text into plain strings and (scaled) quantities; non-quantity braces stay text. */
export function splitQuantities(text: string, scale: number): QuantityPart[] {
  const parts: QuantityPart[] = [];
  let last = 0;
  for (const m of text.matchAll(MARKER_RE)) {
    const value = scaleQuantity(m[1], scale);
    if (value == null) continue;
    if (m.index! > last) parts.push(text.slice(last, m.index));
    parts.push({ text: value, original: m[1].trim(), scaled: Math.abs(scale - 1) >= 1e-6 });
    last = m.index! + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** The text with every quantity scaled and its braces removed (print, plain-text views). */
export function scaleQuantityMarkers(text: string, scale = 1): string {
  return splitQuantities(text, scale).map(p => (typeof p === 'string' ? p : p.text)).join('');
}

export function hasQuantityMarkers(text: string | undefined): boolean {
  if (!text) return false;
  for (const m of text.matchAll(MARKER_RE)) if (BODY_RE.test(m[1])) return true;
  return false;
}

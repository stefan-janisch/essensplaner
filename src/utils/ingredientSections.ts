import type { Ingredient } from '../types/index.js';

/**
 * Ingredient subheadings („Zwischenüberschriften“). Stored as `section` on each recipe ingredient;
 * the recipe form edits them as separate heading rows, the recipe view renders them as groups.
 */

/** A row of the recipe form: an ingredient, or a heading row (`isHeading`, text in `name`). */
export type SectionRow<T extends Ingredient = Ingredient> = T & { isHeading?: boolean };

const cleanSection = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').replace(/:\s*$/, '').trim();

/** Ingredients → form rows: a heading row wherever the section changes to a non-empty one. */
export function toFormRows<T extends Ingredient>(ingredients: T[], makeHeading: (name: string) => T): SectionRow<T>[] {
  const rows: SectionRow<T>[] = [];
  let current = '';
  for (const ing of ingredients) {
    const section = cleanSection(ing.section);
    if (section && section !== current) rows.push({ ...makeHeading(section), isHeading: true });
    current = section;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { section: _section, ...rest } = ing;
    rows.push(rest as T);
  }
  return rows;
}

/** Form rows → ingredients: each heading row sets the section of the rows after it. */
export function fromFormRows<T extends Ingredient>(rows: SectionRow<T>[]): T[] {
  const out: T[] = [];
  let current = '';
  for (const row of rows) {
    if (row.isHeading) { current = cleanSection(row.name); continue; }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { isHeading: _h, section: _s, ...rest } = row;
    out.push((current ? { ...rest, section: current.slice(0, 80) } : rest) as T);
  }
  return out;
}

export type IngredientGroup<T extends Ingredient = Ingredient> = { section?: string; items: { ing: T; index: number }[] };

/** Consecutive runs of the same section, keeping each ingredient's ORIGINAL index. */
export function groupBySection<T extends Ingredient>(ingredients: T[]): IngredientGroup<T>[] {
  const groups: IngredientGroup<T>[] = [];
  ingredients.forEach((ing, index) => {
    const section = cleanSection(ing.section) || undefined;
    const last = groups[groups.length - 1];
    if (last && last.section === section) last.items.push({ ing, index });
    else groups.push({ section, items: [{ ing, index }] });
  });
  return groups;
}

/** True when any ingredient carries a subheading. */
export const hasSections = (ingredients: Ingredient[]) => ingredients.some(i => cleanSection(i.section));

/**
 * Headings of a Markdown recipe text that can name an ingredient group („### Teig“) — not tips,
 * storage, schedules or days. Twin of componentHeadings in server/ingredientGroups.js.
 */
const NOT_A_COMPONENT = /^(tipps?|varianten?|vorbereiten|aufbewahr|zeitplan|tag\s*\d|nährwerte|hinweis|servieren|anrichten|zubereitung|vorbereitung)\b/i;

export function componentHeadings(text: string): string[] {
  const out: string[] = [];
  for (const m of (text || '').matchAll(/^#{2,4}\s+(.+?)\s*#*\s*$/gm)) {
    const heading = m[1].replace(/\*\*/g, '').replace(/:\s*$/, '').trim();
    if (heading && heading.length <= 60 && !NOT_A_COMPONENT.test(heading) && !out.includes(heading)) out.push(heading);
  }
  return out;
}

/**
 * One heading per ingredient (POST /api/ingredient-sections) → the list grouped in the order the
 * headings appear in the text, keeping the order inside each group; „Außerdem“ (what only comes
 * in when the components are put together) last.
 */
export function withSections<T extends Ingredient>(ingredients: T[], sections: string[], headings: string[]): T[] {
  const rank = (s: string) => { const i = headings.indexOf(s); return i < 0 ? headings.length : i; };
  return ingredients
    .map((ing, i) => ({ ing: { ...ing, section: sections[i] } as T, i }))
    .sort((a, b) => rank(a.ing.section ?? '') - rank(b.ing.section ?? '') || a.i - b.i)
    .map(x => x.ing);
}

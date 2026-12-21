import { INGREDIENT_GROUPS } from '../constants/ingredientGroups';
import { toAustrianName } from './austrianTerms';
import { ingredientKeyword, ingredientKeywords, matchScore } from './ingredientOrder';
import { shoppingNameKey } from './shoppingListAggregator';

/**
 * 🥫 Which shopping lines the user's Vorratskammer (settings `pantryStaples`, edited in „Was kann
 * ich kochen?“) already covers. Stricter than the cook-from-pantry match (ingredientMatch.ts):
 * a line the pantry hides is not bought, so a wrong hit costs a missing ingredient. Compared is
 * the main noun of the line (ingredientOrder.ts — „Getrocknete Tomaten in Öl“ → Tomaten):
 * - a free one-word pantry entry only as the same word: „Eier“ covers „Eier (Größe M)“ and
 *   „Zwiebeln“ „Rote Zwiebeln“, but „Milch“ not „Kokosmilch“, „Zucker“ not „Zuckerschoten“;
 * - a longer free entry („Getrocknete Tomaten in Öl“, added with 🥫) only its own line; a
 *   processed form is another product („Eingelegte rote Zwiebeln“, „vegane Butter“, „Erbsen (TK)“);
 * - an umbrella term („Gewürze“, „Öle“, „Backzutaten“ …) also as the compound tail: „Öle“ covers
 *   „Olivenöl“, „Backzutaten“ covers „Staubzucker“ — but never a member as a prefix („Salzstangen“).
 * Lines that say „frisch“ are perishable: only „Frische Kräuter“ covers them („Koriander frisch“
 * is no spice, „Germ frisch“ no Backzutat).
 */

export type PantryMatch = { term: string };

const FRESH_RE = /(?<!\p{L})frisch/iu;
const PROCESSED_RE = /(?<!\p{L})(?:eingelegt|getrocknet|geröstet|gekocht|tiefgekühlt|tk(?!\p{L})|vegan)/iu;
const FRESH_GROUP = 'Frische Kräuter';

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Same word (score 3), or with `tail` a compound ending in the word („Olivenöl“ for öl) — never
 * the other way round („Beeren“ is no Wacholderbeeren) and not for short stems („Melanzani“ ends
 * in „ani(s)“). A form or prefix (score 2: „Zuckerschoten“, „Salzstangen“) never counts.
 */
function covers(word: string, lineKeywords: string[], tail: boolean): boolean {
  const own = ingredientKeyword(capitalized(word)) ?? word;
  return lineKeywords.some(kw => {
    const score = matchScore(word, kw);
    if (score === 3) return true;
    return tail && score === 1 && kw.length > own.length && (own.length >= 4 || own === 'öl');
  });
}

/** A matcher for one pantry list: line name → the pantry entry that covers it, or null. */
export function pantryMatcher(pantryStaples: string[]): (name: string) => PantryMatch | null {
  const free: { term: string; key: string; keywords: string[] }[] = [];
  const groups: { term: string; fresh: boolean; members: string[] }[] = [];
  for (const raw of pantryStaples) {
    const term = raw.trim();
    if (!term) continue;
    const group = INGREDIENT_GROUPS.find(g => g.aliases.includes(term.toLowerCase()));
    if (group) {
      // Members are written in German; lines may be Austrian („hefe“ → Germ, „puderzucker“ → Staubzucker).
      const members = [...new Set(group.members.flatMap(m => [m, toAustrianName(m)]))];
      groups.push({ term, fresh: group.key === FRESH_GROUP, members });
    } else {
      const oneWord = !/\s/.test(term);
      free.push({ term, key: shoppingNameKey(term), keywords: oneWord ? ingredientKeywords(capitalized(term)) : [] });
    }
  }
  if (free.length === 0 && groups.length === 0) return () => null;

  return (name: string) => {
    const key = shoppingNameKey(name);
    const lineKeywords = ingredientKeywords(name);
    const processed = PROCESSED_RE.test(name);
    for (const { term, key: termKey, keywords } of free) {
      if (termKey === key) return { term };
      if (!processed && keywords.some(k => lineKeywords.includes(k) || covers(k, lineKeywords, false))) return { term };
    }
    if (lineKeywords.length === 0) return null;
    const fresh = FRESH_RE.test(name);
    for (const group of groups) {
      if (fresh && !group.fresh) continue;
      if (group.members.some(m => covers(m.split(/\s+/).pop() ?? m, lineKeywords, true))) return { term: group.term };
    }
    return null;
  };
}

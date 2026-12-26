/**
 * Ingredient lines with a "<section>:" line before each subheading group (recipe ingredients may
 * carry `section`), so AI rewrites (chat, protein upgrade) see — and keep — the grouping.
 */
export function withSectionLines(ingredients, formatLine) {
  const lines = [];
  let current = '';
  for (const ing of ingredients) {
    const section = typeof ing.section === 'string' ? ing.section.trim() : '';
    if (section && section !== current) lines.push(`${section}:`);
    current = section;
    lines.push(formatLine(ing));
  }
  return lines;
}

// Plain salt and pepper are assumed at home and kept off shopping lists (they stay in the recipe).
// A name counts when it consists only of these words and qualifiers like "schwarzer … gemahlen"
// or "aus der Mühle"; specialities (Szechuanpfeffer, grüner/rosa Pfeffer, Fleur de Sel,
// Kräutersalz) do not, nor does anything else that merely contains the word ("Pistazien ungesalzen").
const BASIC_SEASONINGS = new Set([
  'salz', 'meersalz', 'speisesalz', 'tafelsalz', 'jodsalz', 'kochsalz', 'koschersalz', 'steinsalz',
  'pfeffer', 'pfefferkörner', 'salt', 'pepper', 'peppercorns',
]);
const SEASONING_QUALIFIERS = new Set([
  'schwarz', 'schwarzer', 'schwarze', 'schwarzes', 'schwarzen', 'weiß', 'weißer', 'weiße', 'weißen', 'weiss', 'weisser', 'weisse',
  'bunt', 'bunter', 'bunte', 'bunten', 'gemahlen', 'gemahlener', 'gemahlene', 'gemahlenes', 'frisch', 'frischer', 'frisches',
  'grob', 'grober', 'grobes', 'grobe', 'fein', 'feiner', 'feines', 'feine', 'ganz', 'ganze', 'ganzer', 'körner',
  'koscher', 'koscheres', 'kosher', 'jodiert', 'jodiertes', 'aus', 'der', 'mühle', 'und', '&', 'nach', 'geschmack', 'belieben',
  'zum', 'würzen', 'etwas', 'optional', 'black', 'white', 'ground', 'freshly', 'fresh', 'sea', 'table', 'coarse', 'and', 'to', 'taste',
]);

/** True for plain salt/pepper names ("Schwarzer Pfeffer, gemahlen", "Salz und Pfeffer", "Meersalz"). */
export function isBasicSeasoning(name) {
  const words = String(name || '').toLowerCase().replace(/[(),;:+/.]/g, ' ').split(/\s+/).filter(Boolean);
  return words.some(w => BASIC_SEASONINGS.has(w))
    && words.every(w => BASIC_SEASONINGS.has(w) || SEASONING_QUALIFIERS.has(w));
}

// Plain water stays in the recipe but is never bought (tap water). Bottled or flavoured waters
// (Mineralwasser, Sodawasser, Kokoswasser, Rosenwasser, Tonic Water) and "Wasser oder Brühe" stay
// on the list. Client copy: isPlainWater in src/utils/shoppingListAggregator.ts — keep both in step.
const WATER_WORDS = new Set(['wasser', 'leitungswasser', 'trinkwasser', 'eiswasser', 'kochwasser', 'nudelwasser', 'pastawasser', 'salzwasser', 'water']);
const WATER_QUALIFIERS = new Set([
  'kalt', 'kaltes', 'kalter', 'kalte', 'kaltem', 'eiskalt', 'eiskaltes', 'eiskaltem', 'kühl', 'kühles', 'lauwarm', 'lauwarmes', 'lauwarmem',
  'warm', 'warmes', 'warmem', 'heiß', 'heißes', 'heißem', 'heiss', 'heisses', 'kochend', 'kochendes', 'kochendem', 'siedend', 'siedendes',
  'zimmerwarm', 'zimmerwarmes', 'gefiltert', 'gefiltertes', 'abgekocht', 'abgekochtes', 'frisch', 'frisches', 'etwas', 'mehr', 'extra',
  'cold', 'iced', 'ice', 'hot', 'boiling', 'lukewarm', 'warm', 'tap', 'filtered', 'room', 'temperature', 'more', 'plus',
]);

/** True for plain water ("Wasser", "heißes Wasser", "Wasser (bei Bedarf mehr)", "Eiswasser zum Abschrecken"). */
export function isPlainWater(name) {
  const base = String(name || '').toLowerCase()
    .replace(/\([^)]*\)/g, ' ').split(/[,;]/)[0]
    .replace(/\s(?:für|zum|zur|zu|nach|bei|als|falls|wenn|optional|for|to|as|if)\b.*$/, '');
  const words = base.replace(/[.:+/–-]/g, ' ').split(/\s+/).filter(Boolean);
  return words.some(w => WATER_WORDS.has(w)) && words.every(w => WATER_WORDS.has(w) || WATER_QUALIFIERS.has(w));
}

// "(Note 2)", "siehe Hinweis 3", "Anmerkung 1 und 4": the source's numbered notes. Their content
// goes into the recipe text, where the clean-up rewrites it without numbers — so a number left in
// an ingredient name or subheading would point nowhere.
const NOTE_REF_RE = /\s*[,;]?\s*\b(?:siehe|s\.|vgl\.|see)?\s*\b(?:hinweise?|anmerkung(?:en)?|fußnote|notiz|notes?)\s*(?:nr\.\s*)?\d+[a-z]?(?:\s*(?:,|und|&|and|\/)\s*\d+[a-z]?)*\b/gi;

/** An ingredient name or subheading without references to numbered notes of the source. */
export function stripNoteRefs(text) {
  const out = String(text ?? '').replace(NOTE_REF_RE, '')
    .replace(/\(\s*[,;]?\s*\)/g, '')
    .replace(/\(\s*[,;]\s*/g, '(')
    .replace(/\s*[,;]\s*\)/g, ')')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,;)])/g, '$1')
    .replace(/[\s,;]+$/, '')
    .trim();
  return out || String(text ?? '').trim();
}
